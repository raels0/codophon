import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import { createChangedFile, repositoryState } from '../../core/__tests__/helpers/fixtures.ts';
import type { ReviewAssistantRequest } from '../../core/types.ts';
import type { AgentRunner } from '../agent.ts';
import { readReviewAssistantReply } from '../review-assist.ts';
const answer = { reply: 'Use the shared helper.', requests: [], version: 1 };
type Run = AgentRunner['run'];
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
const agent = (run: Run): AgentRunner => ({
  id: 'codex',
  defaultTimeoutMs: 300_000,
  isNotFoundError: () => false,
  label: 'Codex',
  notFoundCode: 'CODEX_NOT_FOUND',
  run,
});
const read = async (
  input = state(),
  response: unknown = answer,
  question: ReviewAssistantRequest = request,
) => {
  const run = vi.fn<Run>().mockResolvedValue(response);
  const result = await readReviewAssistantReply(input, question, agent(run), {});
  return { prompt: run.mock.calls[0]?.[1] as string, result, run };
};
const requestMore = (view: string, path: string, startLine = 1, search = '') => ({
  reply: '',
  requests: [{ path, search, startLine, view }],
  version: 1,
});
const repositories: string[] = [];
afterEach(() => {
  for (const root of repositories.splice(0)) rmSync(root, { force: true, recursive: true });
});

test('another Ask reaches the agent and can finish while the first answer is pending', async () => {
  const first = Promise.withResolvers<unknown>();
  const second = Promise.withResolvers<unknown>();
  const question = 'What calls the shared helper?';
  const run = vi.fn<Run>((_root, prompt) =>
    prompt.includes(question) ? second.promise : first.promise,
  );
  const backend = agent(run);
  const firstReply = readReviewAssistantReply(state(), request, backend, {});
  const laterRequest = { comment: { ...request.comment, body: question } };
  const secondReply = readReviewAssistantReply(state(), laterRequest, backend, {});
  let firstFinished = false;
  void firstReply.then(() => {
    firstFinished = true;
  });

  try {
    await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2));
    second.resolve({ ...answer, reply: 'The caller is in selected.ts.' });
    expect(await secondReply).toMatchObject({
      reply: 'The caller is in selected.ts.',
      status: 'ready',
    });
    expect(firstFinished).toBe(false);
  } finally {
    first.resolve(answer);
    second.resolve(answer);
    await Promise.all([firstReply, secondReply]);
  }
});

test('uses custom Ask guidance without replacing the evidence or context-read protocol', async () => {
  const run = vi.fn<Run>().mockResolvedValue(answer);
  const overrides = { ask: 'Lead with a short answer. Keep {{REVIEW_MATERIAL}} literal here.' };
  await readReviewAssistantReply(state(), request, agent(run), {}, overrides);
  const prompt = run.mock.calls[0]?.[1];
  expect(prompt).toContain(overrides.ask);
  expect(prompt).toContain(request.comment.body);
  expect(prompt).toContain('Always return `version: 1`');
  expect(prompt).toContain('Request additional review');
  expect(prompt).not.toContain('Explain your reasoning in plain English.');
});

test('asks the actual question using changes across the review, including files beyond forty', async () => {
  const files = Array.from({ length: 75 }, (_, index) =>
    file(`file-${index}.ts`, `+relatedChange${index}();`),
  );
  const { prompt, result } = await read(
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
  const { prompt, result } = await read(
    state(),
    {
      ...answer,
      reply: '  See both files.\n\n\n- **Caller**\n- Helper  ',
    },
    {
      comment: {
        anchor: 'file',
        body: 'Explain this file.',
        filePath: 'selected.ts',
        sectionId: 'selected',
      },
    },
  );
  expect(prompt).toContain('# Selected location\n\nselected.ts\n');
  expect(result).toMatchObject({
    reply: 'See both files.\n\n- **Caller**\n- Helper',
    status: 'ready',
  });
});

test('preserves replacement-string characters in code supplied to the readable prompt', async () => {
  const patch = `+value.replace(pattern, "$& $$ $' $\`");`;
  const { prompt } = await read(state([file('selected.ts', patch)]));
  expect(prompt).toContain(patch);
  expect(prompt).not.toContain('{{REVIEW_MATERIAL}}');
});

test('carries earlier questions and answers through follow-up context reads in clear order', async () => {
  const previousTurns = [
    { question: 'Why is this needed?', reply: 'The caller uses shared state.' },
    { question: 'Does that change the helper?', reply: 'The helper now checks the new limit.' },
  ];
  const run = vi
    .fn<Run>()
    .mockResolvedValueOnce(requestMore('changes', 'selected.ts'))
    .mockResolvedValueOnce(answer);
  const result = await readReviewAssistantReply(
    state(),
    {
      ...request,
      comment: { ...request.comment, body: 'Could your suggestion break the caller?' },
      previousTurns,
    },
    agent(run),
    {},
  );
  expect(result.status).toBe('ready');
  expect(run).toHaveBeenCalledTimes(2);
  for (const call of run.mock.calls) {
    const prompt = call[1];
    expect(prompt).toContain('# Reviewer’s question\n\nCould your suggestion break the caller?');
    expect(prompt).toContain('# Earlier conversation');
    expect(prompt).toContain('### Reviewer\nWhy is this needed?');
    expect(prompt).toContain('### Assistant\nThe helper now checks the new limit.');
    expect(prompt.indexOf('## Exchange 1')).toBeLessThan(prompt.indexOf('## Exchange 2'));
    expect(prompt).toContain('Earlier answers are not proof');
    expect(prompt).toContain('+const value = shared();');
  }
});

test.each([
  null,
  {},
  [{ question: 'Earlier question', reply: '' }],
  [{ question: 'Earlier question', reply: 'x'.repeat(64_001) }],
])(
  'rejects invalid or oversized conversation history without silently discarding it',
  async (previousTurns) => {
    const { result, run } = await read(state(), answer, {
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
  const run = vi.fn<Run>().mockResolvedValue(answer);
  const result = await readReviewAssistantReply(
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
    agent(run),
    {},
  );
  const prompt = run.mock.calls[0]?.[1] as string;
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
  const run = vi
    .fn<Run>()
    .mockResolvedValueOnce({
      reply: '',
      requests: [
        { path: '', search: '', startLine: 200, view: 'files' },
        { path: 'selected.ts', search: '', startLine: 900, view: 'changes' },
        { path: '', search: 'change249', startLine: 201, view: 'changes' },
      ],
      version: 1,
    })
    .mockResolvedValueOnce(answer);
  const result = await readReviewAssistantReply(input, request, agent(run), {});
  expect(run).toHaveBeenCalledTimes(2);
  expect(run.mock.calls[0][1]).not.toContain('+line899 ');
  expect(run.mock.calls[1][1]).toContain('+line899 ');
  expect(run.mock.calls[1][1]).toContain('file-249.ts');
  expect(run.mock.calls[1][1]).toContain('+change249();');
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
  const { prompt, result } = await read(state([file('selected.ts', patch)]), answer, {
    comment: { ...request.comment, lineNumber: 900 },
  });
  expect(result.status).toBe('ready');
  expect(prompt).toContain('+line899 ');
  expect(prompt).not.toContain('+line1 ');
});

test('keeps additional context reads bounded and does not invent an answer on failure', async () => {
  const run = vi.fn<Run>().mockResolvedValue(requestMore('changes', 'selected.ts'));
  const result = await readReviewAssistantReply(state(), request, agent(run), {
    timeoutMs: 20_000,
  });
  expect(run).toHaveBeenCalledTimes(4);
  expect(result).toMatchObject({
    reason: expect.stringContaining('Ask a narrower question'),
    status: 'unavailable',
  });
  for (const call of run.mock.calls) expect(call[5]?.timeoutMs).toBeLessThanOrEqual(20_000);
});

test.each([
  { text: 'raw model text', version: 1 },
  { reply: '', requests: [], version: 1 },
  requestMore('shell', 'selected.ts'),
  requestMore('changes', 'selected.ts', 0),
])('reports malformed replies and invalid reads as errors: %j', async (response) => {
  const { result } = await read(state(), response);
  expect(result.status).toBe('unavailable');
  expect('reply' in result).toBe(false);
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
  const run = vi
    .fn<Run>()
    .mockResolvedValueOnce({
      reply: '',
      requests: [
        { path: 'helper.ts', search: '', startLine: 1, view: 'after' },
        { path: 'renamed.ts', search: '', startLine: 1, view: 'before' },
        { path: 'removed.ts', search: '', startLine: 1, view: 'after' },
        { path: '..\\outside.txt', search: '', startLine: 1, view: 'before' },
      ],
      version: 1,
    })
    .mockResolvedValueOnce(answer);
  const result = await readReviewAssistantReply(input, { ...request, source }, agent(run), {});
  const prompt = run.mock.calls[1][1];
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
  const run = vi
    .fn<Run>()
    .mockResolvedValueOnce({
      reply: '',
      requests: [
        { path: '', search: 'billingservice', startLine: 1, view: 'after' },
        { path: '', search: 'BASE_ONLY', startLine: 1, view: 'before' },
        { path: 'src/Services/', search: 'BillingService', startLine: 1, view: 'after' },
        { path: '', search: '', startLine: 1, view: 'after' },
        { path: '', search: 'name-that-is-nowhere', startLine: 1, view: 'after' },
        { path: '../outside/', search: 'BillingService', startLine: 1, view: 'after' },
      ],
      version: 1,
    })
    .mockResolvedValueOnce(answer);
  const result = await readReviewAssistantReply(input, { ...request, source }, agent(run), {});
  const prompt = run.mock.calls[1][1];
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
  const run = vi
    .fn<Run>()
    .mockResolvedValueOnce({
      reply: '',
      requests: [{ path: '', search: 'bulkcaller', startLine: 1, view: 'after' }],
      version: 1,
    })
    .mockResolvedValueOnce({
      reply: '',
      requests: [{ path: '', search: 'bulkcaller', startLine: 41, view: 'after' }],
      version: 1,
    })
    .mockResolvedValueOnce(answer);
  await readReviewAssistantReply(input, { ...request, source }, agent(run), {});
  expect(run.mock.calls[1][1]).toContain('Matching lines 1–40 of 50. Continue at startLine 41.');
  expect(run.mock.calls[1][1]).not.toContain('bulk/file-49.txt');
  expect(run.mock.calls[2][1]).toContain('Matching lines 41–50 of 50.');
  expect(run.mock.calls[2][1]).toContain('bulk/file-49.txt:1: bulkcaller 49');
});

test('explains when a repository search is unavailable instead of failing the answer', async () => {
  const run = vi
    .fn<Run>()
    .mockResolvedValueOnce(requestMore('after', '', 1, 'shared'))
    .mockResolvedValueOnce(answer);
  const result = await readReviewAssistantReply(state(), request, agent(run), {});
  expect(result.status).toBe('ready');
  expect(run.mock.calls[1][1]).toContain('needs the saved before/after commits');
});

test('shows a plain Markdown answer instead of failing, but not a damaged JSON attempt', async () => {
  const markdown = '`assess` is the entry point.\n\n\n- It runs the triage.';
  const plain = await read(state(), { text: markdown });
  expect(plain.result).toMatchObject({
    reply: '`assess` is the entry point.\n\n- It runs the triage.',
    status: 'ready',
  });
  const damaged = await read(state(), { text: '```json\n{"version":1,"reply":"Cut off' });
  expect(damaged.result.status).toBe('unavailable');
});

test('keeps a finished answer that leaves out the empty request list', async () => {
  const { result } = await read(state(), { reply: 'Use the helper.', version: 1 });
  expect(result).toMatchObject({ reply: 'Use the helper.', status: 'ready' });
});

test('rejects changed PR commits before asking the assistant', async () => {
  const run = vi.fn<Run>();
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
    agent(run),
    {},
  );
  expect(run).not.toHaveBeenCalled();
  expect(result).toMatchObject({
    reason: expect.stringContaining('Refresh'),
    status: 'unavailable',
  });
});
