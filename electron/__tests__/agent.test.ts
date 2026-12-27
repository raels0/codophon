import { once } from 'node:events';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join, resolve } from 'node:path';
import { expect, test } from 'vite-plus/test';
import {
  createTemporaryDirectory,
  createTemporaryEnvironment,
} from '../../core/__tests__/helpers/resources.ts';
import { runAgentLoop } from '../agent-loop.ts';
import { createAgents } from '../agent.ts';
import { createAnthropicClient } from '../anthropic.ts';
import { listCopilotModels } from '../copilot.ts';

const schema = { required: ['subject'], type: 'object' };

/** A conversation that replies from a script and records what it was sent. */
const scripted = (...replies: Array<string>) => {
  const sent: Array<string> = [];
  return {
    conversation: {
      close: () => {},
      send: async (text: string) => {
        sent.push(text);
        return replies.shift() ?? 'FINAL ANSWER\ndone';
      },
    },
    sent,
  };
};

test('the loop runs one command per turn and returns the final answer', async () => {
  const { conversation, sent } = scripted(
    'Let me look.\nCOMMAND: read a.ts',
    'FINAL ANSWER\nAll good.',
  );
  const result = await runAgentLoop({
    commands: async (command) => `output of ${command}`,
    conversation,
    prompt: 'Review this.',
    readAnswer: (answer) => answer,
    timeoutMessage: 'timed out',
    timeoutMs: 5_000,
  });
  expect(result).toBe('All good.');
  expect(sent[0]).toContain('COMMAND: <command>');
  expect(sent[1]).toBe('output of read a.ts');
});

test('the loop sends a rejected answer or a malformed reply back to the model', async () => {
  const { conversation, sent } = scripted(
    'No marker here.',
    'For example:\nCOMMAND: read a.ts\nis how I would read it.',
    'COMMAND: read a.ts\nFINAL ANSWER\ngood',
    'FINAL ANSWER\nbad',
    'FINAL ANSWER\ngood',
  );
  const commands = async () => 'never run';
  const result = await runAgentLoop({
    commands,
    conversation,
    prompt: 'Answer.',
    readAnswer: (answer) => {
      if (answer !== 'good') throw new Error('Say good.');
      return answer;
    },
    timeoutMessage: 'timed out',
    timeoutMs: 5_000,
  });
  expect(result).toBe('good');
  expect(sent.slice(1, 4).every((text) => text.includes('did not follow the format'))).toBe(true);
  expect(sent[4]).toContain('Your answer could not be used: Say good.');
});

test('the loop gives up with the last problem, or the timeout message', async () => {
  const readAnswer = () => {
    throw new Error('Still wrong.');
  };
  await expect(
    runAgentLoop({
      ...scripted(),
      maxSteps: 2,
      prompt: 'p',
      readAnswer,
      timeoutMessage: 't',
      timeoutMs: 5_000,
    }),
  ).rejects.toThrow('Still wrong.');
  // A reply that never comes, even once the conversation is closed.
  const hanging = { close: () => {}, send: () => new Promise<string>(() => {}) };
  await expect(
    runAgentLoop({
      conversation: hanging,
      prompt: 'p',
      readAnswer,
      timeoutMessage: 'Took too long.',
      timeoutMs: 20,
    }),
  ).rejects.toThrow('Took too long.');
});

const useFakeCopilot = async () => {
  const directory = await createTemporaryDirectory('codophon-copilot-');
  const log = join(directory.path, 'calls.jsonl');
  writeFileSync(log, '');
  const environment = createTemporaryEnvironment({
    CODOPHON_COPILOT_PATH: resolve('e2e/fake-copilot.mjs'),
    FAKE_AGENT_LOG: log,
  });
  return {
    [Symbol.asyncDispose]: async () => {
      environment[Symbol.dispose]();
      await directory[Symbol.asyncDispose]();
    },
    calls: () =>
      readFileSync(log, 'utf8')
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line)),
  };
};

const copilot = () => createAgents({ getAnthropicApiKey: () => undefined }).getAgent('copilot');

test.skipIf(process.platform === 'win32')(
  'Copilot answers through its ACP server with the chosen model, no tools and no other secrets',
  async () => {
    await using fake = await useFakeCopilot();
    await using _secrets = createTemporaryEnvironment({
      ANTHROPIC_API_KEY: 'secret',
      COPILOT_ALLOW_ALL: 'true',
    });
    const answer = await copilot().run('Write a commit message: "subject"', {
      model: 'claude-sonnet-5.5',
      schema,
      timeoutMessage: 'timed out',
    });
    expect(answer).toMatchObject({ subject: 'Add subtraction helper' });
    const [call, permission] = fake.calls();
    expect(call).toMatchObject({ env: [], model: 'claude-sonnet-5.5' });
    expect(call.args).toEqual(expect.arrayContaining(['--deny-tool=shell', '--deny-tool=write']));
    expect(permission).toEqual({ permission: 'cancelled' });
    await expect(listCopilotModels(process.env)).resolves.toEqual([
      { id: 'claude-sonnet-5.5', label: 'Claude Sonnet 5.5' },
    ]);
  },
);

test.skipIf(process.platform === 'win32')(
  'Copilot fails a model it cannot select, an answer cut short, and a server that never answers',
  async () => {
    await using _fake = await useFakeCopilot();
    const run = (model: string, timeoutMs?: number) =>
      copilot().run('Hi', { model, timeoutMessage: 'Copilot timed out.', timeoutMs });
    const retired = await run('retired').catch((error: unknown) => error);
    expect(String(retired)).toContain("can't use the model retired: Unknown model.");
    expect(copilot().isNotFoundError(retired)).toBe(false);
    await expect(run('cut-off')).rejects.toThrow(
      'stopped before finishing its answer (max_tokens)',
    );
    await using _hang = createTemporaryEnvironment({ FAKE_COPILOT_HANG: '1' });
    await expect(run('', 300)).rejects.toThrow('Copilot timed out.');
  },
);

test('Copilot reports how to sign in when its CLI is missing', async () => {
  await using _environment = createTemporaryEnvironment({
    CODOPHON_COPILOT_PATH: '/missing/copilot',
  });
  const agent = createAgents({ getAnthropicApiKey: () => undefined }).getAgent('copilot');
  const error = await agent.run('Hi', { timeoutMessage: 't' }).catch((caught: unknown) => caught);
  expect(agent.isNotFoundError(error)).toBe(true);
  expect(String(error)).toContain('/login');
});

/** A local Messages API that streams each scripted reply and records the requests. */
const serveMessages = async (...replies: Array<{ stop_reason: string; text: string }>) => {
  const requests: Array<{ body: any; headers: IncomingMessage['headers'] }> = [];
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += chunk;
    requests.push({ body: JSON.parse(body), headers: request.headers });
    const { stop_reason, text } = replies.shift()!;
    const event = (type: string, data: object) =>
      `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(
      event('message_start', {
        message: {
          content: [],
          id: 'msg_1',
          model: 'claude-opus-5-5',
          role: 'assistant',
          stop_reason: null,
          stop_sequence: null,
          type: 'message',
          usage: { input_tokens: 1, output_tokens: 0 },
        },
      }) +
        event('content_block_start', { content_block: { text: '', type: 'text' }, index: 0 }) +
        event('content_block_delta', { delta: { text, type: 'text_delta' }, index: 0 }) +
        event('content_block_stop', { index: 0 }) +
        event('message_delta', {
          delta: { stop_reason, stop_sequence: null },
          usage: { output_tokens: 3 },
        }) +
        event('message_stop', {}),
    );
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const environment = createTemporaryEnvironment({
    ANTHROPIC_API_KEY: 'env-key',
    ANTHROPIC_BASE_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
  });
  return {
    [Symbol.asyncDispose]: async () => {
      environment[Symbol.dispose]();
      server.close();
      await once(server, 'close');
    },
    requests,
  };
};

const claude = () => createAgents({ getAnthropicApiKey: () => undefined }).getAgent('anthropic');

test('Claude streams through the Anthropic API and keeps the conversation', async () => {
  await using api = await serveMessages(
    { stop_reason: 'end_turn', text: 'COMMAND: read a.ts' },
    { stop_reason: 'end_turn', text: 'FINAL ANSWER\n{"subject": "Fix it"}' },
  );
  const agent = claude();
  const answer = await agent.run('Commit message, please.', {
    commands: async () => 'a.ts contents',
    schema,
    timeoutMessage: 'timed out',
  });
  expect(answer).toEqual({ subject: 'Fix it' });
  const [first, second] = api.requests;
  expect(first.headers.authorization).toBe('Bearer env-key');
  expect(first.headers['anthropic-beta']).toContain('server-side-fallback-2026-07-01');
  expect(first.body).toMatchObject({
    fallbacks: 'default',
    model: 'claude-opus-5-5',
    output_config: { effort: 'high' },
    stream: true,
  });
  expect(second.body.messages.map(({ role }: { role: string }) => role)).toEqual([
    'user',
    'assistant',
    'user',
  ]);
  expect(second.body.messages[2].content).toBe('a.ts contents');
});

test('a Claude refusal or cut-off answer is reported instead of retried', async () => {
  await using _api = await serveMessages(
    { stop_reason: 'refusal', text: '' },
    { stop_reason: 'max_tokens', text: 'FINAL ANSWER\nIt fails when' },
  );
  await expect(claude().run('Hi', { timeoutMessage: 't' })).rejects.toThrow('Claude declined');
  await expect(claude().run('Hi', { timeoutMessage: 't' })).rejects.toThrow(
    'stopped before finishing its answer (max_tokens)',
  );
  // A key saved in Codophon never follows ANTHROPIC_BASE_URL.
  expect(createAnthropicClient('saved-key').baseURL).toBe('https://api.anthropic.com');
});
