// Claude through the Anthropic API. The SDK finds the credential itself: an API key passed in
// (saved in Codophon), `ANTHROPIC_API_KEY`, or the sign-in from `ant auth login`.

import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Anthropic from '@anthropic-ai/sdk';
import type { Conversation } from './agent-loop.ts';
import { findExecutableOnPath } from './agent-shared.ts';

export const ANTHROPIC_MODELS = [
  { id: 'claude-opus-5-5', label: 'Claude Opus 5.5' },
  { id: 'claude-sonnet-5-5', label: 'Claude Sonnet 5.5' },
  { id: 'claude-haiku-5-5', label: 'Claude Haiku 5.5' },
  { id: 'claude-fable-5-1', label: 'Claude Fable 5.1' },
];

// A key saved in Codophon only ever goes to Anthropic, whatever `ANTHROPIC_BASE_URL` says.
export const createAnthropicClient = (apiKey?: string) =>
  new Anthropic(apiKey ? { apiKey, baseURL: 'https://api.anthropic.com' } : {});

/** After a mid-answer fallback, only text and the switch markers before the last switch go back. */
const echoContent = (content: Array<Anthropic.Beta.BetaContentBlock>) => {
  const boundary = content.findLastIndex((block) => block.type === 'fallback');
  return content.filter(
    (block, index) => index > boundary || block.type === 'text' || block.type === 'fallback',
  );
};

export const startAnthropicConversation = (client: Anthropic, model: string): Conversation => {
  const abort = new AbortController();
  const messages: Array<Anthropic.Beta.BetaMessageParam> = [];
  return {
    close: () => abort.abort(),
    send: async (text) => {
      messages.push({ content: text, role: 'user' });
      const reply = await client.beta.messages
        .stream(
          {
            // A declined request re-runs on Anthropic's recommended model; Haiku has no fallback.
            ...(model.startsWith('claude-haiku')
              ? {}
              : { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const }),
            max_tokens: 64_000,
            messages,
            model,
            output_config: { effort: 'high' },
          },
          { signal: abort.signal },
        )
        .finalMessage();
      if (reply.stop_reason === 'refusal') {
        throw new Error('Claude declined to answer this request.');
      }
      if (reply.stop_reason !== 'end_turn') {
        throw new Error(`Claude stopped before finishing its answer (${reply.stop_reason}).`);
      }
      // Thinking blocks go back so the model keeps its reasoning across turns.
      messages.push({ content: echoContent(reply.content), role: 'assistant' });
      return reply.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('');
    },
  };
};

/** No credential was found, or the one found was refused. */
export const isAnthropicSignInError = (error: unknown) =>
  error instanceof Anthropic.CredentialsError ||
  error instanceof Anthropic.AuthenticationError ||
  error instanceof Anthropic.PermissionDeniedError;

export const anthropicSignInError = (message: string) => new Anthropic.CredentialsError(message);

/**
 * Runs the official `ant auth login`, which opens the browser and stores the sign-in. It starts
 * in an empty folder, so an unrelated `ant` (Apache Ant) finds no build file and fails.
 */
export const signInWithAnthropicCli = async (env: NodeJS.ProcessEnv) => {
  const ant = findExecutableOnPath('ant', env.PATH);
  if (!ant) throw new Error('Install the Anthropic CLI (ant) to sign in, or save an API key.');
  const cwd = await mkdtemp(join(tmpdir(), 'codophon-ant-'));
  try {
    await new Promise<void>((resolve, reject) => {
      spawn(ant, ['auth', 'login'], { cwd, env, stdio: 'ignore' })
        .on('error', reject)
        .on('exit', (code) =>
          code === 0 ? resolve() : reject(new Error('Anthropic sign-in did not finish.')),
        );
    });
  } finally {
    await rm(cwd, { force: true, recursive: true });
  }
};
