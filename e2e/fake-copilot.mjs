#!/usr/bin/env node
// Stands in for `copilot --acp` in tests. It speaks the Agent Client Protocol over stdio, records
// each prompt (with the selected model and how it was launched) to $FAKE_AGENT_LOG, and answers
// from what the prompt asks for, so Walkthrough and Ask run their real pipelines without a model
// or network. The model `retired` can't be selected, `cut-off` stops early, and
// $FAKE_COPILOT_HANG makes it never answer.
import { appendFileSync } from 'node:fs';
import process from 'node:process';
import { createInterface } from 'node:readline';

const send = (message) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const log = (entry) => appendFileSync(process.env.FAKE_AGENT_LOG, `${JSON.stringify(entry)}\n`);
const prompts = [];
let model = '';
let pendingPrompt;

const walkthrough = (digest) => {
  const hunkIds = [...digest.matchAll(/"id":"(h\d+)"/g)].map((match) => match[1]);
  return {
    chapters: [
      {
        blurb: 'Adds subtraction next to addition.',
        icon: 'wrench',
        id: 'c1',
        stops: [
          {
            hunkIds,
            id: 's1',
            importance: 'normal',
            prose: 'The new sub helper mirrors add.',
            title: 'A sub helper',
          },
        ],
        title: 'Math helpers',
      },
    ],
    commit: { body: 'Adds sub next to add.', title: 'Add subtraction helper' },
    designOverview: {
      after: 'Callers can subtract.',
      before: 'Only addition existed.',
      diagram: { mermaid: 'flowchart LR\n  Review --> Merge', title: 'Review flow' },
      goal: 'Support subtraction.',
      goalSource: 'inferred',
      implementation: hunkIds
        .slice(0, 1)
        .map((hunkId) => ({ description: 'Adds sub.', hunkId, title: 'sub' })),
    },
    focus: 'math helpers',
    kind: 'narrative',
    title: 'Add subtraction',
    version: 4,
  };
};

const reply = () => {
  const [first] = prompts;
  if (first.includes('"chapters"')) {
    return `FINAL ANSWER\n${JSON.stringify(walkthrough(first))}`;
  }
  if (first.includes('"subject"')) {
    return `FINAL ANSWER\n${JSON.stringify({ body: 'Adds sub next to add.', subject: 'Add subtraction helper', version: 1 })}`;
  }
  // Ask reads the changed file once before answering.
  if (prompts.length === 1) {
    return 'COMMAND: {"view": "after", "path": "math.ts", "startLine": 1, "search": ""}';
  }
  return first.includes('What about Infinity?')
    ? 'FINAL ANSWER\nInfinity minus Infinity is NaN too.'
    : 'FINAL ANSWER\nYes: NaN propagates through subtraction.';
};

const answer = ({ id }) => {
  const text = reply();
  for (const chunk of [text.slice(0, 8), text.slice(8)]) {
    send({
      method: 'session/update',
      params: {
        sessionId: 's1',
        update: { content: { text: chunk, type: 'text' }, sessionUpdate: 'agent_message_chunk' },
      },
    });
  }
  send({ id, result: { stopReason: model === 'cut-off' ? 'max_tokens' : 'end_turn' } });
};

createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line);
  if (process.env.FAKE_COPILOT_HANG) {
    return;
  }
  if (message.method === 'initialize') {
    // An update for no session must be ignored, however it is shaped.
    send({ method: 'session/update' });
    send({ id: message.id, result: { protocolVersion: 1 } });
  } else if (message.method === 'session/new') {
    const availableModels = [
      { modelId: 'claude-sonnet-5.5', name: 'Claude Sonnet 5.5' },
      { _meta: { copilotEnablement: 'disabled' }, modelId: 'gpt-6.3-astra', name: 'GPT-6.3 Astra' },
    ];
    send({
      id: message.id,
      result: { models: { availableModels, currentModelId: 'claude-sonnet-5.5' }, sessionId: 's1' },
    });
  } else if (message.method === 'session/set_model') {
    model = message.params.modelId;
    send(
      model === 'retired'
        ? { error: { code: -32_602, message: 'Unknown model.' }, id: message.id }
        : { id: message.id, result: {} },
    );
  } else if (message.method === 'session/prompt') {
    prompts.push(message.params.prompt[0].text);
    const env = Object.keys(process.env).filter((name) => /^(ANTHROPIC|COPILOT_ALLOW)/.test(name));
    log({ args: process.argv.slice(2), env, model, prompt: prompts.at(-1) });
    if (prompts.length === 1) {
      // A real agent asks before using a tool; Codophon must refuse.
      pendingPrompt = message;
      send({
        id: 'permission',
        method: 'session/request_permission',
        params: { sessionId: 's1', toolCall: { title: 'Run a shell command' } },
      });
    } else {
      answer(message);
    }
  } else if (message.id === 'permission') {
    log({ permission: message.result?.outcome?.outcome });
    answer(pendingPrompt);
  }
});
