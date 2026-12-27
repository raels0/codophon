// GitHub Copilot through Copilot CLI's Agent Client Protocol server (`copilot --acp`), which uses
// the CLI's own GitHub sign-in. Codophon runs the agent loop itself, so Copilot gets no tools:
// every permission kind is denied at launch (deny rules beat any allow-all setting), the only
// tool left available is a denied read, any permission request is refused, and each session
// starts in an empty folder.

import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import type { Conversation } from './agent-loop.ts';
import { findExecutableOnPath, isExecutableFile } from './agent-shared.ts';

const SIGN_IN_HELP =
  'Install GitHub Copilot CLI, run `copilot` in a terminal and sign in with `/login`, then try again.';

const COPILOT_ARGUMENTS = [
  '--acp',
  '--available-tools=view',
  ...['memory', 'read', 'shell', 'url', 'write'].map((kind) => `--deny-tool=${kind}`),
  '--disable-builtin-mcps',
  '--disable-client-telemetry',
  '--no-ask-user',
];

// Settings that grant tools, and credentials Copilot has no use for.
const WITHHELD_VARIABLE = /^(ANTHROPIC_|COPILOT_ALLOW_ALL$|COPILOT_ASSISTED_APPROVAL$)/;

const MODEL_LIST_TIMEOUT_MS = 15_000;

const copilotUnavailable = (detail: string) =>
  Object.assign(new Error(`${detail} ${SIGN_IN_HELP}`), { code: 'COPILOT_NOT_FOUND' });

export const isCopilotUnavailableError = (error: unknown) =>
  (error as { code?: unknown } | null)?.code === 'COPILOT_NOT_FOUND';

const getCopilotCommand = (env: NodeJS.ProcessEnv) => {
  const override = env.CODOPHON_COPILOT_PATH?.trim();
  if (override) return isExecutableFile(override) ? override : null;
  // `spawn` can't start the `.cmd` shims npm installs on Windows, only the executable.
  return findExecutableOnPath(process.platform === 'win32' ? 'copilot.exe' : 'copilot', env.PATH);
};

export const isCopilotInstalled = (env: NodeJS.ProcessEnv) => getCopilotCommand(env) !== null;

type Session = {
  close: () => void;
  models: ReadonlyArray<{ _meta?: { copilotEnablement?: string }; modelId: string; name?: string }>;
  prompt: (text: string) => Promise<string>;
};

/**
 * Starts the ACP server and opens one session on `model` (empty for the CLI's choice). Aborting
 * `signal` stops the server at once, which fails whatever is still waiting on it.
 */
const openSession = async (
  env: NodeJS.ProcessEnv,
  model: string,
  signal: AbortSignal,
): Promise<Session> => {
  const command = getCopilotCommand(env);
  if (!command) throw copilotUnavailable('GitHub Copilot CLI was not found.');
  const cwd = await mkdtemp(join(tmpdir(), 'codophon-copilot-'));
  const child = spawn(command, COPILOT_ARGUMENTS, {
    cwd,
    env: Object.fromEntries(Object.entries(env).filter(([name]) => !WITHHELD_VARIABLE.test(name))),
    stdio: ['pipe', 'pipe', 'ignore'],
    windowsHide: true,
  });
  const pending = new Map<
    number,
    { reject: (error: Error) => void; resolve: (value: any) => void }
  >();
  let nextId = 0;
  let sessionId: unknown;
  let stopped: Error | undefined;
  let onText = (_text: string) => {};
  const write = (message: object) =>
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  const request = (method: string, params: object) =>
    new Promise<any>((resolve, reject) => {
      if (stopped) return reject(stopped);
      pending.set((nextId += 1), { reject, resolve });
      write({ id: nextId, method, params });
    });
  // Every request still waiting fails, and so does every later one.
  const stop = (error: Error) => {
    stopped ??= error;
    for (const { reject } of pending.values()) reject(stopped);
    pending.clear();
  };
  const close = () => child.kill();
  // Fails what is waiting at once, even if the process is slow to exit.
  const abort = () => {
    stop(new Error('GitHub Copilot was stopped.'));
    close();
  };
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();

  createInterface({ input: child.stdout }).on('line', (line) => {
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      return;
    }
    if (!message || typeof message !== 'object') return;
    if (message.method === 'session/request_permission') {
      write({ id: message.id, result: { outcome: { outcome: 'cancelled' } } });
    } else if (message.method && message.id != null) {
      write({ error: { code: -32601, message: 'Not supported.' }, id: message.id });
    } else if (message.method === 'session/update') {
      if (sessionId === undefined || message.params?.sessionId !== sessionId) return;
      const { content, sessionUpdate } = message.params.update ?? {};
      if (sessionUpdate === 'agent_message_chunk' && content?.type === 'text') onText(content.text);
    } else if (pending.has(message.id)) {
      const { reject, resolve } = pending.get(message.id)!;
      pending.delete(message.id);
      if (message.error) reject(new Error(message.error.message ?? 'GitHub Copilot failed.'));
      else resolve(message.result ?? {});
    }
  });
  child.on('error', () => stop(copilotUnavailable('GitHub Copilot CLI could not start.')));
  // `close` follows the last output, so replies written just before exiting still arrive.
  child.on('close', () => {
    signal.removeEventListener('abort', abort);
    stop(new Error('GitHub Copilot CLI stopped.'));
    // Windows can hold the folder until the process is fully gone.
    void rm(cwd, { force: true, maxRetries: 5, recursive: true }).catch(() => {});
  });
  child.stdin.on('error', () => {});

  try {
    const { protocolVersion } = await request('initialize', {
      clientCapabilities: {},
      clientInfo: { name: 'codophon', version: '1' },
      protocolVersion: 1,
    });
    if (protocolVersion !== 1) throw new Error(`it speaks ACP version ${protocolVersion}`);
    const session = await request('session/new', { cwd, mcpServers: [] });
    sessionId = session.sessionId;
    if (model) {
      await request('session/set_model', { modelId: model, sessionId }).catch((error: Error) => {
        throw new Error(`GitHub Copilot can't use the model ${model}: ${error.message}`);
      });
    }
    return {
      close,
      models: session.models?.availableModels ?? [],
      prompt: async (text) => {
        let reply = '';
        onText = (chunk) => (reply += chunk);
        const { stopReason } = await request('session/prompt', {
          prompt: [{ text, type: 'text' }],
          sessionId,
        });
        if (stopReason === 'refusal') throw new Error('GitHub Copilot declined this request.');
        if (stopReason !== 'end_turn') {
          throw new Error(`GitHub Copilot stopped before finishing its answer (${stopReason}).`);
        }
        return reply;
      },
    };
  } catch (error) {
    close();
    // Once the session is open, Copilot is there; the failure is about the request.
    throw isCopilotUnavailableError(error) || sessionId !== undefined
      ? error
      : copilotUnavailable(
          `GitHub Copilot is not ready: ${(error as Error).message.replace(/\.$/, '')}.`,
        );
  }
};

/** The models the signed-in account can use. */
export const listCopilotModels = async (env: NodeJS.ProcessEnv) => {
  const session = await openSession(env, '', AbortSignal.timeout(MODEL_LIST_TIMEOUT_MS));
  session.close();
  return session.models
    .filter(({ _meta }) => (_meta?.copilotEnablement ?? 'enabled') === 'enabled')
    .map(({ modelId, name }) => ({ id: modelId, label: name?.trim() || modelId }));
};

export const startCopilotConversation = (
  getEnv: () => Promise<NodeJS.ProcessEnv>,
  model: string,
): Conversation => {
  const abort = new AbortController();
  let session: Promise<Session> | undefined;
  return {
    close: () => abort.abort(),
    send: async (text) => {
      if (abort.signal.aborted) throw new Error('The conversation was closed.');
      session ??= getEnv().then((env) => openSession(env, model, abort.signal));
      return (await session).prompt(text);
    },
  };
};
