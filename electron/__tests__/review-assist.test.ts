import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { createChangedFile, repositoryState } from '../../core/__tests__/helpers/fixtures.ts';
import type { ReviewAssistantRequest } from '../../core/types.ts';
import { runConversation, type AgentRunner, type RunOptions } from '../agent.ts';
import type { ContextRead } from '../review-assist-context.ts';
import { readReviewAssistantReply } from '../review-assist.ts';
type Run = (prompt: string, options: RunOptions<any>) => Promise<any>;
const request: ReviewAssistantRequest = {
  comment: {
    body: 'How do these changes work together?',
    filePath: 'selected.ts',
    sectionId: 'selected',
    lineNumber: 1,
    side: 'additions',
  },
};
const file = (path: string, patch: string) =>
  createChangedFile(path, { kind: 'pull-request', patch });
const state = (files = [file('selected.ts', '+const value = shared();')]) =>
  repositoryState({ files });
const runner = (run: Run): AgentRunner => ({
  id: 'anthropic',
  isNotFoundError: () => false,
  label: 'Claude',
  notFoundCode: 'ANTHROPIC_NOT_FOUND',
  run,
});
/**
 * Plays a model through the real agent loop: each read is a command, and a string is the final
 * answer. `outputs` is everything the reads returned.
 */
const model = (...steps: Array<ContextRead | string>) => {
  const sent: Array<string> = [];
  const replies = steps.map((step) =>
    typeof step === 'string' ? `FINAL ANSWER\n${step}` : `COMMAND: ${JSON.stringify(step)}`,
  );
  const send = async (text: string) => {
    sent.push(text);
    return replies.shift() ?? 'FINAL ANSWER\nUse the shared helper.';
  };
  const run = vi.fn<Run>((prompt, options) =>
    runConversation({ close: () => {}, send }, prompt, options),
  );
  return { agent: runner(run), outputs: () => sent.slice(1).join('\n'), run };
};
const ask = async (
  input = state(),
  question: ReviewAssistantRequest = request,
  ...steps: Array<ContextRead | string>
) => {
  const { agent, outputs, run } = model(...steps);
  const result = await readReviewAssistantReply(input, question, agent, {});
  return { outputs: outputs(), prompt: run.mock.calls[0]?.[0] as string, result, run };
};
const reading = (view: string, path: string, startLine = 1, search = '') =>
  ({ path, search, startLine, view }) as ContextRead;
const repositories: string[] = [];
afterEach(() => {
  for (const root of repositories.splice(0)) rmSync(root, { force: true, recursive: true });
});

test('another Ask reaches the agent and can finish while the first answer is pending', async () => {
  const first = Promise.withResolvers<unknown>();
  const second = Promise.withResolvers<unknown>();
  const question = 'What calls the shared helper?';
  const run = vi.fn<Run>((prompt) => (prompt.includes(question) ? second.promise : first.promise));
  const backend = runner(run);
  const firstReply = readReviewAssistantReply(state(), request, backend, {});
  const laterRequest = { comment: { ...request.comment, body: question } };
  const secondReply = readReviewAssistantReply(state(), laterRequest, backend, {});
  let firstFinished = false;
  void firstReply.then(() => {
    firstFinished = true;
  });

  try {
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2));
    second.resolve('The caller is in selected.ts.');
    expect(await secondReply).toMatchObject({
      reply: 'The caller is in selected.ts.',
      status: 'ready',
    });
    expect(firstFinished).toBe(false);
  } finally {
    first.resolve('Done.');
    second.resolve('Done.');
    await Promise.all([firstReply, secondReply]);
  }
});

test('uses custom Ask guidance without replacing the evidence or context-read protocol', async () => {
  const { agent, run } = model();
  const overrides = { ask: 'Lead with a short answer. Keep {{REVIEW_MATERIAL}} literal here.' };
  await readReviewAssistantReply(state(), request, agent, {}, overrides);
  const prompt = run.mock.calls[0]?.[0];
  expect(prompt).toContain(overrides.ask);
  expect(prompt).toContain(request.comment.body);
  expect(prompt).toContain('COMMAND: {"view"');
  expect(prompt).toContain('Read additional review');
  expect(prompt).not.toContain('Explain your reasoning in plain English.');
});

test('asks the actual question using changes across the review, including files beyond forty', async () => {
  const files = Array.from({ length: 75 }, (_, index) =>
    file(`file-${index}.ts`, `+relatedChange${index}();`),
  );
  const { prompt, result } = await ask(
    state([file('selected.ts', '+const value = shared();'), ...files]),
  );
  expect(result.status).toBe('ready');
  expect(prompt).toContain('# Reviewer’s question\n\nHow do these changes work together?');
  expect(prompt).toContain('# Selected location\n\nselected.ts:1–1 (additions)');
  expect(prompt).toContain('relatedChange74();');
  expect(prompt).toContain('not limit which parts of the review');
  expect(prompt).toContain('Only suggest wording for a review comment if asked.');
  expect(prompt).not.toContain('180 words');
  expect(result.context).toMatchObject({ fileCount: 76, filesRead: 76, warnings: [] });
});

test('does not invent a line for a file-level question and preserves answer Markdown', async () => {
  const { prompt, result } = await ask(
    state(),
    {
      comment: {
        anchor: 'file',
        body: 'Explain this file.',
        filePath: 'selected.ts',
        sectionId: 'selected',
      },
    },
    '  See both files.\n\n\n- **Caller**\n- Helper  ',
  );
  expect(prompt).toContain('# Selected location\n\nselected.ts\n');
  expect(result).toMatchObject({
    reply: 'See both files.\n\n- **Caller**\n- Helper',
    status: 'ready',
  });
});

test('preserves replacement-string characters in code supplied to the readable prompt', async () => {
  const patch = `+value.replace(pattern, "$& $$ $' $\`");`;
  const { prompt } = await ask(state([file('selected.ts', patch)]));
  expect(prompt).toContain(patch);
  expect(prompt).not.toContain('{{REVIEW_MATERIAL}}');
});

test('carries earlier questions and answers through follow-up context reads in clear order', async () => {
  const previousTurns = [
    { question: 'Why is this needed?', reply: 'The caller uses shared state.' },
    { question: 'Does that change the helper?', reply: 'The helper now checks the new limit.' },
  ];
  const { outputs, prompt, result } = await ask(
    state(),
    {
      ...request,
      comment: { ...request.comment, body: 'Could your suggestion break the caller?' },
      previousTurns,
    },
    reading('changes', 'selected.ts'),
  );
  expect(result.status).toBe('ready');
  expect(prompt).toContain('# Reviewer’s question\n\nCould your suggestion break the caller?');
  expect(prompt).toContain('# Earlier conversation');
  expect(prompt).toContain('### Reviewer\nWhy is this needed?');
  expect(prompt).toContain('### Assistant\nThe helper now checks the new limit.');
  expect(prompt.indexOf('## Exchange 1')).toBeLessThan(prompt.indexOf('## Exchange 2'));
  expect(prompt).toContain('Earlier answers are not proof');
  expect(outputs).toContain('+const value = shared();');
});

test.each([
  null,
  {},
  [{ question: 'Earlier question', reply: '' }],
  [{ question: 'Earlier question', reply: 'x'.repeat(64_001) }],
])(
  'rejects invalid or oversized conversation history without silently discarding it',
  async (previousTurns) => {
    const { result, run } = await ask(state(), {
      ...request,
      previousTurns: previousTurns as ReviewAssistantRequest['previousTurns'],
    });
    expect(result).toMatchObject({
      status: 'unavailable',
      reason: expect.stringContaining('original note'),
    });
    expect(run).not.toHaveBeenCalled();
  },
);

test('treats descriptions as intent and visibly discloses shortened material', async () => {
  const { prompt, result } = await ask(
    {
      ...state(),
      source: {
        description: `${'A'.repeat(6100)}HIDDEN_TAIL`,
        provider: 'github' as const,
        type: 'pull-request' as const,
        url: 'https://github.com/example/repo/pull/42',
      },
    },
    request,
  );
  expect(prompt).toContain('not proof that the code');
  expect(prompt).toContain('[Description shortened for length.]');
  expect(prompt).not.toContain('HIDDEN_TAIL');
  expect(result.context?.warnings).toContain('The PR description was shortened for length.');
});

test('retrieves omitted changes, source lines, and the rest of a large file list', async () => {
  const files = Array.from({ length: 250 }, (_, index) =>
    file(`file-${index}.ts`, `+change${index}();`),
  );
  const large = Array.from({ length: 1000 }, (_, index) => `+line${index} ${'x'.repeat(100)}`).join(
    '\n',
  );
  const input = state([file('selected.ts', large), ...files]);
  const { outputs, prompt, result } = await ask(
    input,
    request,
    reading('files', '', 200),
    reading('changes', 'selected.ts', 900),
    reading('changes', '', 201, 'change249'),
  );
  expect(prompt).not.toContain('+line899 ');
  expect(outputs).toContain('+line899 ');
  expect(outputs).toContain('file-249.ts');
  expect(outputs).toContain('+change249();');
  expect(result.status).toBe('ready');
  expect(result.context?.warnings.length).toBeGreaterThan(0);
});

test('keeps the selected lines in view when a large patch needs paging', async () => {
  const patch = [
    'diff --git a/selected.ts b/selected.ts',
    '--- a/selected.ts',
    '+++ b/selected.ts',
    '@@ -1 +1,1000 @@',
    '-oldValue',
    ...Array.from({ length: 1000 }, (_, index) => `+line${index} ${'x'.repeat(100)}`),
  ].join('\n');
  const { prompt, result } = await ask(state([file('selected.ts', patch)]), {
    comment: { ...request.comment, lineNumber: 900 },
  });
  expect(result.status).toBe('ready');
  expect(prompt).toContain('+line899 ');
  expect(prompt).not.toContain('+line1 ');
});

test('explains a read Codophon does not offer instead of serving it', async () => {
  const { outputs, result } = await ask(
    state(),
    request,
    reading('shell', 'selected.ts'),
    reading('changes', 'selected.ts', 0),
  );
  const failed =
    'The command failed: A read needs `view`, `path`, `startLine` and `search`, as described.';
  expect(outputs).toBe(`${failed}\n${failed}`);
  expect(result.status).toBe('ready');
});

test('uses pinned commits and the actual Git file list without reading a dirty, unrelated checkout', async () => {
  const root = mkdtempSync(join(tmpdir(), 'codophon-review-assist-'));
  repositories.push(root);
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  writeFileSync(join(root, 'selected.ts'), 'oldValue();\n');
  writeFileSync(join(root, 'old.ts'), 'renameMe();\n');
  writeFileSync(join(root, 'helper.ts'), 'export const shared = "UNCHANGED_HELPER";\n');
  writeFileSync(join(root, 'removed.ts'), 'removedValue();\n');
  git('add', '.');
  git('commit', '-qm', 'Before');
  const baseSha = git('rev-parse', 'HEAD');
  writeFileSync(join(root, 'selected.ts'), 'newValue(shared());\n');
  git('mv', 'old.ts', 'renamed.ts');
  git('rm', '-q', 'removed.ts');
  git('add', '.');
  git('commit', '-qm', 'After');
  const headSha = git('rev-parse', 'HEAD');
  git('checkout', '-q', baseSha);
  writeFileSync(join(root, 'selected.ts'), 'WRONG_DIRTY_CHECKOUT\n');
  writeFileSync(join(root, 'helper.ts'), 'WRONG_DIRTY_HELPER\n');
  const source = {
    baseSha,
    headSha,
    provider: 'github' as const,
    type: 'pull-request' as const,
    url: 'https://github.com/example/repo/pull/42',
  };
  const input = { ...state([file('selected.ts', '+WRONG_API_PATCH')]), root, source };
  const reads = await ask(
    input,
    { ...request, source },
    reading('after', 'helper.ts'),
    reading('before', 'renamed.ts'),
    reading('after', 'removed.ts'),
    reading('before', '..\\outside.txt'),
  );
  const { result } = reads;
  const prompt = `${reads.prompt}\n${reads.outputs}`;
  expect(prompt).toContain('+newValue(shared());');
  expect(prompt).toContain('UNCHANGED_HELPER');
  expect(prompt).toContain('renameMe();');
  expect(prompt).toContain('removed.ts');
  expect(prompt).not.toContain('WRONG_');
  expect(result.context).toMatchObject({ fileCount: 3, filesRead: 3 });
  expect(result.context?.warnings.join('\n')).toContain('absent');
  expect(result.context?.warnings.join('\n')).toContain('Invalid repository path');
  expect(git('diff')).toContain('WRONG_DIRTY_CHECKOUT');
  expect(result.status).toBe('ready');
});

const createSearchRepository = () => {
  const root = mkdtempSync(join(tmpdir(), 'codophon-review-search-'));
  repositories.push(root);
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const write = (path: string, contents: string | Buffer) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), contents);
  };
  git('init', '-q');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  git('config', 'core.autocrlf', 'false');
  write('selected.ts', 'oldValue();\n');
  write(
    'src/Services/BillingService.cs',
    'public class BillingService { string Mode = "BASE_ONLY"; }\n',
  );
  write('src/Startup.cs', 'services.AddSingleton<IBillingService, BillingService>();\n');
  write('docs/odd name (v2).md', 'Notes about the BILLINGSERVICE client.\n');
  write('assets/blob.dat', Buffer.from('BillingService\0binary'));
  for (let index = 0; index < 50; index += 1)
    write(`bulk/file-${String(index).padStart(2, '0')}.txt`, `bulkcaller ${index}\n`);
  git('add', '.');
  git('commit', '-qm', 'Before');
  const baseSha = git('rev-parse', 'HEAD');
  write('selected.ts', 'newValue();\n');
  write(
    'src/Services/BillingService.cs',
    'public class BillingService { string Mode = "HEAD_ONLY"; }\n',
  );
  git('add', '.');
  git('commit', '-qm', 'After');
  const headSha = git('rev-parse', 'HEAD');
  git('checkout', '-q', baseSha);
  write('src/Startup.cs', 'WRONG_DIRTY_STARTUP\n');
  write('src/Dirty.cs', 'BillingService WRONG_DIRTY_UNTRACKED\n');
  const source = {
    baseSha,
    headSha,
    provider: 'github' as const,
    type: 'pull-request' as const,
    url: 'https://github.com/example/repo/pull/42',
  };
  return { input: { ...state([file('selected.ts', '+newValue();')]), root, source }, source };
};

test('finds unchanged code by name in the exact PR commits, ignoring case and the checkout', async () => {
  const { input, source } = createSearchRepository();
  const { outputs: prompt, result } = await ask(
    input,
    { ...request, source },
    reading('after', '', 1, 'billingservice'),
    reading('before', '', 1, 'BASE_ONLY'),
    reading('after', 'src/Services/', 1, 'BillingService'),
    reading('after', ''),
    reading('after', '', 1, 'name-that-is-nowhere'),
    reading('after', '../outside/', 1, 'BillingService'),
  );
  expect(result.status).toBe('ready');
  expect(prompt).toContain('File names containing the text:\n- src/Services/BillingService.cs');
  expect(prompt).toContain('src/Services/BillingService.cs:1: public class BillingService');
  expect(prompt).toContain('HEAD_ONLY');
  expect(prompt).toContain(
    'src/Startup.cs:1: services.AddSingleton<IBillingService, BillingService>();',
  );
  expect(prompt).toContain('docs/odd name (v2).md:1: Notes about the BILLINGSERVICE client.');
  expect(prompt).toContain('BASE_ONLY');
  expect(prompt).toContain('under src/Services/');
  expect(prompt).toContain('does not prove the code does not exist');
  expect(prompt).toContain('needs one line of text');
  expect(prompt).toContain('Invalid repository path');
  expect(prompt).not.toContain('WRONG_DIRTY');
  expect(prompt).not.toContain('assets/blob.dat');
});

test('pages through repository search results without losing the rest', async () => {
  const { input, source } = createSearchRepository();
  const { agent, run } = model();
  const pages: Array<string> = [];
  run.mockImplementation(async (_prompt, { commands }) => {
    for (const startLine of [1, 41]) {
      pages.push(await commands!(JSON.stringify(reading('after', '', startLine, 'bulkcaller'))));
    }
    return 'Done.';
  });
  await readReviewAssistantReply(input, { ...request, source }, agent, {});
  expect(pages[0]).toContain('Matching lines 1–40 of 50. Continue at startLine 41.');
  expect(pages[0]).not.toContain('bulk/file-49.txt');
  expect(pages[1]).toContain('Matching lines 41–50 of 50.');
  expect(pages[1]).toContain('bulk/file-49.txt:1: bulkcaller 49');
});

test('explains when a repository search is unavailable instead of failing the answer', async () => {
  const { outputs, result } = await ask(state(), request, reading('after', '', 1, 'shared'));
  expect(result.status).toBe('ready');
  expect(outputs).toContain('needs the saved before/after commits');
});

test('rejects changed PR commits before asking the assistant', async () => {
  const { agent, run } = model();
  const source = {
    baseSha: 'a'.repeat(40),
    headSha: 'b'.repeat(40),
    provider: 'github' as const,
    type: 'pull-request' as const,
    url: 'https://github.com/example/repo/pull/42',
  };
  const result = await readReviewAssistantReply(
    { ...state(), source },
    {
      ...request,
      source: { ...source, headSha: 'c'.repeat(40) },
    },
    agent,
    {},
  );
  expect(run).not.toHaveBeenCalled();
  expect(result).toMatchObject({
    reason: expect.stringContaining('Refresh'),
    status: 'unavailable',
  });
});
