import { expect, test } from 'vite-plus/test';
import { changedFiles, repositoryState } from '../../core/__tests__/helpers/fixtures.ts';
import type { WalkthroughContext } from '../../core/types.ts';
import narrativeSchemaJson from '../../core/walkthrough/narrative-walkthrough.schema.json' with { type: 'json' };
import { getAgent, type AgentRunner } from '../agent.ts';
import {
  assertWalkthroughHunkIdsResolve,
  buildNarrativeWalkthroughPrompt,
  getNarrativeWalkthroughCacheKey,
  narrativeWalkthroughSchema,
  normalizeNarrativeWalkthrough,
  readNarrativeWalkthrough,
  resolveNarrativeWalkthroughModel,
} from '../narrative-walkthrough.ts';
import { readCommitMessageReply } from '../walkthrough-commit-message.ts';

const addedPatch = (count: number) =>
  `@@ -0,0 +1,${count} @@\n${Array.from({ length: count }, (_, index) => `+line ${index + 1}`).join('\n')}\n`;
const fourHunkPatch = Array.from(
  { length: 4 },
  (_, index) => `@@ -${index + 1} +${index + 1} @@\n-old ${index + 1}\n+new ${index + 1}\n`,
).join('');
const manyHunkPatch = Array.from(
  { length: 18 },
  (_, index) => `@@ -${index + 1} +${index + 1} @@\n-old ${index + 1}\n+new ${index + 1}\n`,
).join('');

const files = changedFiles([
  {
    path: 'src/App.tsx',
    sections: [
      {
        id: 'src/App.tsx:staged',
        kind: 'staged',
        patch: '@@ -310,3 +310,3 @@\n context\n-old order\n+new order\n context\n',
      },
    ],
    status: 'modified',
  },
  {
    path: 'src/__tests__/hunkNavigation.test.ts',
    sections: [
      {
        id: 'src/__tests__/hunkNavigation.test.ts:staged',
        kind: 'staged',
        patch: addedPatch(14),
      },
    ],
    status: 'added',
  },
  {
    path: 'pnpm-lock.yaml',
    sections: [{ id: 'pnpm-lock.yaml:staged', kind: 'staged', patch: addedPatch(3) }],
    status: 'modified',
  },
  {
    path: 'wide.py',
    sections: [{ id: 'wide.py:staged', kind: 'staged', patch: fourHunkPatch }],
    status: 'modified',
  },
]);

test('reports only the long-running walkthrough generation phases', async () => {
  const phases: Array<string> = [];
  let runOptions: any;
  let runSchema: any;
  const state = repositoryState({
    branch: 'main',
    files,
    generatedAt: 1,
    root: '/repo',
    source: { type: 'working-tree' },
  });
  const agent: AgentRunner = {
    ...getAgent('codex'),
    run: async (_root, _prompt, schema, _outputName, _timeoutMessage, options) => {
      runOptions = options;
      runSchema = schema;
      return {
        ...baseInput(),
        chapters: [
          {
            ...baseInput().chapters[0],
            stops: [
              { ...baseInput().chapters[0].stops[0], hunkIds: ['h1'] },
              { ...baseInput().chapters[0].stops[1], hunkIds: ['h2'] },
            ],
          },
        ],
        support: [{ hunkIds: ['h3'], id: 'lock', reason: 'Lockfile' }],
      };
    },
  };

  await expect(
    readNarrativeWalkthrough(
      state,
      agent,
      {
        onProgress: (phase: string) => phases.push(phase),
      },
      null,
    ),
  ).resolves.toMatchObject({
    status: 'ready',
    walkthrough: {
      chapters: [
        {
          stops: [
            { hunkIds: ['src/App.tsx:staged:h1'] },
            { hunkIds: ['src/__tests__/hunkNavigation.test.ts:staged:h1'] },
          ],
        },
      ],
      support: [
        { hunkIds: ['pnpm-lock.yaml:staged:h1'] },
        {
          hunkIds: [
            'wide.py:staged:h1',
            'wide.py:staged:h2',
            'wide.py:staged:h3',
            'wide.py:staged:h4',
          ],
        },
      ],
    },
  });

  expect(phases).toEqual(['agent-generation', 'response-received']);
  expect(runOptions.reasoningEffort).toBeUndefined();
  expect(runOptions.timeoutMs).toBe(90_000);
  expect(runSchema.required).toEqual(Object.keys(runSchema.properties));
  expect(runSchema.properties.agent).toBeUndefined();
  expect(runSchema.properties.generatedAt).toBeUndefined();
  expect(runSchema.properties.meta).toBeUndefined();
  expect(runSchema.properties.repo).toBeUndefined();
  expect(runSchema.properties.source).toBeUndefined();
  expect(runSchema.properties.support).toBeUndefined();
  expect(runSchema.properties.commit.required).toEqual(['body', 'title']);
  expect(runSchema.properties.commit.type).toContain('null');

  const chapters = runSchema.properties.chapters;
  const stopProperties = chapters.items.properties.stops.items.properties;
  expect(chapters.maxItems).toBe(6);
  expect(chapters.items.properties.title.maxLength).toBe(16);
  expect(chapters.items.properties.stops.maxItems).toBe(14);
  expect(stopProperties).not.toHaveProperty('added');
  expect(stopProperties).not.toHaveProperty('deleted');
  expect(stopProperties).not.toHaveProperty('path');
  expect(stopProperties).not.toHaveProperty('status');
  expect(stopProperties).not.toHaveProperty('changeType');
  expect(stopProperties).not.toHaveProperty('commitNote');
  expect(stopProperties).not.toHaveProperty('notes');
  expect(stopProperties).not.toHaveProperty('summary');
  expect(stopProperties.title.maxLength).toBe(80);
  expect(chapters.items.properties.stops.items.required).toContain('title');
  expect(stopProperties.hunkIds.minItems).toBe(1);
  expect(stopProperties.hunkIds.maxItems).toBe(14);
  expect(stopProperties).not.toHaveProperty('comments');
});

const baseInput = () => ({
  chapters: [
    {
      blurb: 'Where it breaks.',
      icon: 'bug',
      id: 'bug',
      stops: [
        {
          hunkIds: ['src/App.tsx:staged:h1'],
          id: 's1',
          importance: 'critical',
          prose: 'The root cause line.',
          title: 'Collapsed file ordering' as string | undefined,
        },
        {
          hunkIds: ['src/__tests__/hunkNavigation.test.ts:staged:h1'],
          id: 's6',
          importance: 'normal',
          prose: 'The regression test.',
          title: 'Navigation regression test',
        },
      ],
      title: 'The bug',
    },
  ],
  focus: 'A one-line ordering bug let j/k skip collapsed files.',
  kind: 'narrative',
  support: [{ hunkIds: ['pnpm-lock.yaml:staged:h1'], id: 'lock', reason: 'Lockfile' }],
  title: 'Hunk navigation skips collapsed files',
  version: 4,
});

test('exposes a schema requiring the hunk-based narrative fields', () => {
  expect(narrativeWalkthroughSchema.type).toBe('object');
  expect(narrativeWalkthroughSchema.required).toContain('chapters');
  expect(narrativeWalkthroughSchema.required).not.toContain('segments');
  expect(narrativeWalkthroughSchema.required).not.toContain('orders');
  expect(narrativeWalkthroughSchema.required).not.toContain('defaultOrder');
  expect(narrativeWalkthroughSchema.properties).not.toHaveProperty('agent');
  expect(narrativeWalkthroughSchema.properties).not.toHaveProperty('repo');
  const stopProperties =
    narrativeWalkthroughSchema.properties.chapters.items.properties.stops.items.properties;
  expect(stopProperties).not.toHaveProperty('added');
  expect(stopProperties).not.toHaveProperty('anchor');
});

test('keeps the renderer JSON schema in sync with the live narrative schema', () => {
  expect(narrativeSchemaJson).toEqual(narrativeWalkthroughSchema);
});

test('asks for each chapter title before its stops so a long stop list cannot crowd it out', () => {
  const keys = Object.keys(narrativeWalkthroughSchema.properties.chapters.items.properties);
  expect(keys.indexOf('title')).toBeLessThan(keys.indexOf('stops'));
});

test('generates an overview with snapshot evidence and resolves only real hunk links', async () => {
  const state = repositoryState({
    branch: 'main',
    files: [
      ...files,
      {
        path: 'large.ts',
        sections: [{ id: 'large.ts:staged', kind: 'staged', patch: addedPatch(3_000) }],
        status: 'added',
      },
    ],
    generatedAt: 1,
    root: '/repo',
    source: {
      baseSha: 'old-base',
      description: 'Keep navigation working for collapsed files.',
      headSha: 'new-head',
      type: 'pull-request',
      provider: 'github',
      url: 'https://github.com/example/repo/pull/1',
    },
  });
  const diagram = {
    mermaid: 'flowchart LR\n  Keyboard --> NextVisibleFile',
    title: 'How keyboard navigation picks the next file',
  };
  const mechanism = {
    description: 'The keyboard handler filters collapsed files before calculating the next row.',
    hunkId: 'h1',
    title: 'Filter the traversal list',
  };
  const result = await readNarrativeWalkthrough(
    state,
    {
      ...getAgent('codex'),
      id: 'codex' as const,
      isNotFoundError: () => false,
      label: 'Codex',
      run: async (_root, prompt, rawSchema) => {
        const schema = rawSchema as typeof narrativeWalkthroughSchema;
        expect(prompt).toContain('Some patch text was omitted');
        expect(prompt).toContain('"baseSha":"old-base"');
        expect(schema.properties.designOverview.type).toContain('null');
        expect(prompt).toContain('Explain the main mechanisms');
        expect(schema.properties.designOverview.properties.implementation.items.required).toContain(
          'hunkId',
        );
        expect(schema.properties.designOverview.properties).not.toHaveProperty('gap');
        expect(schema.properties.designOverview.properties).not.toHaveProperty('decisions');
        return {
          ...baseInput(),
          designOverview: {
            after: 'Traversal considers visible files only.',
            before: 'Collapsed items could interfere with keyboard traversal.',
            diagram,
            goal: 'Keep keyboard navigation working when files are collapsed.',
            goalSource: 'stated',
            implementation: [
              mechanism,
              { ...mechanism, hunkId: 'h999', title: 'Invented link' },
              { ...mechanism, description: 'Duplicate mechanism title.' },
            ],
            partialEvidence: false,
          },
        };
      },
    },
    {},
  );
  expect(result).toMatchObject({
    status: 'ready',
    walkthrough: {
      designOverview: {
        implementation: [
          {
            ...mechanism,
            hunkId: 'src/App.tsx:staged:h1',
          },
        ],
        diagram,
        goalSource: 'stated',
        partialEvidence: true,
      },
    },
  });
});

test('keeps old overview summaries without attributing unstated goals or displaying legacy critique', () => {
  const result = normalizeNarrativeWalkthrough(
    {
      ...baseInput(),
      designOverview: {
        after: 'The next visible file is selected.',
        before: 'Navigation could skip visible files.',
        decisions: [
          {
            implementationHunkId: 'src/App.tsx:staged:h1',
            question: 'Who should filter the files?',
            rationale: 'Not backed by a PR description.',
            tradeoff: 'Centralizes filtering.',
          },
        ],
        diagram: { mermaid: 'mindmap\n root', title: 'Out-of-scope diagram' },
        gap: 'A legacy review finding.',
        goal: 'Keep keyboard traversal predictable.',
        goalSource: 'stated',
      },
    },
    files,
    {
      source: {
        type: 'pull-request',
        provider: 'github',
        url: 'https://github.com/example/repo/pull/1',
      },
    },
  );
  expect(result.designOverview?.goalSource).toBe('inferred');
  expect(result.designOverview?.implementation).toEqual([]);
  expect(result.designOverview).not.toHaveProperty('decisions');
  expect(result.designOverview).not.toHaveProperty('gap');
  expect(result.designOverview).not.toHaveProperty('diagram');
});

test('keeps an overview background, drops an empty one, and bounds its length', () => {
  const normalize = (background: unknown) =>
    normalizeNarrativeWalkthrough(
      {
        ...baseInput(),
        designOverview: {
          after: 'The next visible file is selected.',
          background,
          before: 'Navigation could skip visible files.',
          goal: 'Keep keyboard traversal predictable.',
          goalSource: 'inferred',
          implementation: [],
        },
      },
      files,
      { source: { type: 'pull-request', url: 'https://github.com/example/repo/pull/1' } },
    ).designOverview;

  expect(normalize('  A seal   records\n which events were captured.  ')?.background).toBe(
    'A seal records which events were captured.',
  );
  expect(normalize('   ')).not.toHaveProperty('background');
  expect(normalize(undefined)).not.toHaveProperty('background');
  expect(normalize('x'.repeat(2_000))?.background?.length).toBeLessThan(700);
});

const overviewState = () =>
  repositoryState({
    branch: 'main',
    files,
    generatedAt: 1,
    root: '/repo',
    source: {
      title: 'Skip collapsed files in keyboard navigation',
      type: 'pull-request',
      provider: 'github',
      url: 'https://github.com/example/repo/pull/1',
    },
  });

const longAfter = Array.from(
  { length: 20 },
  (_, index) => `Step ${index + 1} of the new traversal skips collapsed files.`,
).join(' ');

const responseWithOverview = (after: string) => ({
  ...baseInput(),
  designOverview: {
    after,
    before: 'Navigation could land on collapsed files.',
    goal: 'Keep keyboard traversal predictable.',
    goalSource: 'stated',
    implementation: [],
  },
});

test('asks for overview fields within word budgets', () => {
  const prompt = buildNarrativeWalkthroughPrompt(overviewState(), null, 'Codex');

  expect(prompt).toContain('background at most 70 words, goal 40, before 55, after 80');
});

test('rewrites an overview field that is too long with a small model instead of cutting it', async () => {
  const calls: Array<{ options: any; prompt: string; schema: any }> = [];
  const result = await readNarrativeWalkthrough(
    overviewState(),
    {
      ...getAgent('opencode'),
      run: async (_root, prompt, schema, _outputName, _timeoutMessage, options) => {
        calls.push({ options, prompt, schema });
        return calls.length === 1
          ? responseWithOverview(longAfter)
          : { after: 'The new traversal skips collapsed files at every step.' };
      },
    },
    { model: 'github-copilot/gemini-4-neon', onProgress: () => {} },
    null,
  );

  expect(calls).toHaveLength(2);
  expect(calls[1].schema.required).toEqual(['after']);
  expect(calls[1].prompt).toContain('Pull request: Skip collapsed files in keyboard navigation');
  expect(calls[1].prompt).toContain(`at most 80 words:\n${longAfter}`);
  expect(calls[1].options).toEqual({
    fallbackModel: 'github-copilot/gemini-4-neon',
    model: 'github-copilot/claude-haiku-5.5',
    timeoutMs: 60_000,
  });
  expect(result).toMatchObject({
    status: 'ready',
    walkthrough: {
      designOverview: {
        after: 'The new traversal skips collapsed files at every step.',
        before: 'Navigation could land on collapsed files.',
      },
    },
  });
});

test('ends a long overview field at a sentence when the rewrite fails', async () => {
  let runs = 0;
  const result = await readNarrativeWalkthrough(
    overviewState(),
    {
      ...getAgent('claude'),
      run: async () => {
        runs += 1;
        if (runs > 1) {
          throw new Error('Claude Code timed out.');
        }
        return responseWithOverview(longAfter);
      },
    },
    {},
    null,
  );

  expect(runs).toBe(2);
  const after = result.status === 'ready' ? result.walkthrough.designOverview?.after : '';
  expect(after?.length).toBeLessThanOrEqual(680);
  expect(after).toMatch(/collapsed files\.$/);
  expect(after).not.toContain('[truncated]');
});

test('does not run the rewrite when the overview already fits', async () => {
  let runs = 0;
  await readNarrativeWalkthrough(
    overviewState(),
    {
      ...getAgent('codex'),
      run: async () => {
        runs += 1;
        return responseWithOverview('Traversal skips collapsed files.');
      },
    },
    {},
    null,
  );

  expect(runs).toBe(1);
});

test('scales walkthrough timeouts passed to the agent', async () => {
  const createState = (count: number) =>
    repositoryState({
      branch: 'main',
      files: Array.from({ length: count }, (_, index) => ({
        path: `file-${index}.ts`,
        sections: [
          {
            id: `file-${index}.ts:staged`,
            kind: 'staged',
            patch: `@@ -1 +1 @@\n-old ${index}\n+new ${index}\n`,
          },
        ],
        status: 'modified',
      })),
      generatedAt: 1,
      root: '/repo',
      source: { type: 'working-tree' },
    });
  const readTimeout = async (count: number, defaultTimeoutMs: number) => {
    let timeoutMs = 0;
    await readNarrativeWalkthrough(
      createState(count),
      {
        ...getAgent('codex'),
        defaultTimeoutMs,
        id: 'codex' as const,
        isNotFoundError: () => false,
        label: 'Codex',
        run: async (_root, _prompt, _schema, _outputName, _timeoutMessage, options) => {
          // An empty response is retried, and only the first call carries the full budget.
          timeoutMs ||= options?.timeoutMs ?? 0;
          return {
            chapters: [],
            focus: 'Review the change.',
            kind: 'narrative',
            title: 'Review',
            version: 4,
          };
        },
      },
      {},
    );
    return timeoutMs;
  };

  const smallTimeout = await readTimeout(4, 90_000);
  const mediumTimeout = await readTimeout(32, 90_000);
  const largeTimeout = await readTimeout(100, 90_000);

  expect(smallTimeout).toBe(90_000);
  expect(mediumTimeout).toBeGreaterThan(smallTimeout);
  expect(mediumTimeout).toBeLessThan(300_000);
  expect(largeTimeout).toBe(300_000);
  expect(await readTimeout(4, 180_000)).toBe(180_000);
});

const unusableResponse = () => {
  const input = baseInput();
  return {
    ...input,
    chapters: [
      { ...input.chapters[0], stops: [{ ...input.chapters[0].stops[0], hunkIds: ['h99'] }] },
    ],
  };
};

const retryState = () =>
  repositoryState({
    branch: 'main',
    files,
    generatedAt: 1,
    root: '/repo',
    source: { type: 'working-tree' },
  });

test('asks the agent again, saying what was wrong, when none of its stops can be applied', async () => {
  const prompts: Array<string> = [];
  const unusable: Array<string> = [];
  const agent: AgentRunner = {
    ...getAgent('codex'),
    run: async (_root, prompt) => {
      prompts.push(prompt);
      return prompts.length === 1
        ? unusableResponse()
        : {
            ...baseInput(),
            chapters: [
              {
                ...baseInput().chapters[0],
                stops: [{ ...baseInput().chapters[0].stops[0], hunkIds: ['h1'] }],
              },
            ],
          };
    },
  };

  const result = await readNarrativeWalkthrough(
    retryState(),
    agent,
    { onUnusableResponse: ({ reason }) => unusable.push(reason) },
    null,
  );

  expect(result.status).toBe('ready');
  expect(prompts).toHaveLength(2);
  expect(prompts[0]).not.toContain('could not be used');
  expect(prompts[1]).toContain(
    'Your previous response could not be used. The response had 1 stop; 1 used hunk ids that are not in this diff (h99).',
  );
  expect(unusable).toEqual([
    'Narrative walkthrough has no chapters with resolvable stops. The response had 1 stop; 1 used hunk ids that are not in this diff (h99).',
  ]);
});

test('gives up after a second unusable response and explains why', async () => {
  let runs = 0;
  const unusable: Array<string> = [];
  const agent: AgentRunner = {
    ...getAgent('codex'),
    run: async () => {
      runs += 1;
      return runs === 1
        ? unusableResponse()
        : { ...baseInput(), chapters: [{ ...baseInput().chapters[0], stops: [] }] };
    },
  };

  const result = await readNarrativeWalkthrough(
    retryState(),
    agent,
    { onUnusableResponse: ({ reason }) => unusable.push(reason) },
    null,
  );

  expect(runs).toBe(2);
  expect(result).toEqual({
    reason:
      'Narrative walkthrough has no chapters with resolvable stops. The response had no stops.',
    status: 'unavailable',
  });
  expect(unusable).toHaveLength(2);
});

test('does not ask again for a failure that a new response would not fix', async () => {
  let runs = 0;
  const agent: AgentRunner = {
    ...getAgent('codex'),
    run: async () => {
      runs += 1;
      throw new Error('Codex walkthrough timed out after 90 seconds.');
    },
  };

  await expect(readNarrativeWalkthrough(retryState(), agent, {}, null)).resolves.toMatchObject({
    reason: 'Codex walkthrough timed out after 90 seconds.',
    status: 'unavailable',
  });
  expect(runs).toBe(1);
});

test('prompts generated walkthroughs to use deterministic hunk groups', () => {
  const prompt = buildNarrativeWalkthroughPrompt(
    repositoryState({
      branch: 'main',
      files: Array.from({ length: 28 }, (_, index) => ({
        path: `file-${index}.ts`,
        sections: [
          {
            id: `file-${index}.ts:staged`,
            kind: 'staged',
            patch: `@@ -1 +1 @@\n-old ${index}\n+new ${index}\n`,
          },
        ],
        status: 'modified',
      })),
      generatedAt: 1,
      root: '/repo',
      source: { type: 'working-tree' },
    }),
  );

  expect(prompt).toContain('digest has 28 files');
  expect(prompt).toContain('Aim for 6-9 main-path stops');
  expect(prompt).toContain('Define chapters[] in display order');
  expect(prompt).toContain('Default to one review idea per stop');
  expect(prompt).toContain("Use each hunk's own bounded patch excerpt");
  expect(prompt).toContain('A stop may contain at most 14 hunkIds');
  expect(prompt).toContain('Use multiple hunkIds when the prose needs those hunks read together');
  expect(prompt).toContain('A Git hunk boundary is not a walkthrough boundary');
  expect(prompt).toContain(
    'never create a stop whose explanation depends primarily on code assigned to another stop',
  );
  expect(prompt).toContain('compact request-local aliases');
  expect(prompt).toContain('Generated-like files have "generated": true');
  expect(prompt).toContain('Never split them');
  expect(prompt).toContain('main-path them only when they explain behavior');
  expect(prompt).toContain('Put hunkIds in the exact display order');
  expect(prompt).toContain('automatically places every unreferenced hunk in support');
  expect(prompt).toContain('include commit.title and commit.body by default');
});

test('prompts small walkthroughs to group similar hunks into compact chapters', () => {
  const prompt = buildNarrativeWalkthroughPrompt(
    repositoryState({
      branch: 'main',
      files: [
        {
          path: 'src/App.tsx',
          sections: [
            {
              id: 'src/App.tsx:staged',
              kind: 'staged',
              patch: '@@ -1 +1 @@\n-old title\n+new title\n@@ -10 +10 @@\n-old label\n+new label\n',
            },
          ],
          status: 'modified',
        },
        {
          path: 'src/App.test.tsx',
          sections: [
            {
              id: 'src/App.test.tsx:staged',
              kind: 'staged',
              patch: '@@ -4 +4 @@\n-old assertion\n+new assertion\n',
            },
          ],
          status: 'modified',
        },
      ],
      generatedAt: 1,
      root: '/repo',
      source: { type: 'working-tree' },
    }),
  );

  expect(prompt).toContain('digest has 2 files and 3 reviewable hunks');
  expect(prompt).toContain('Use at most 2 main-path stops');
  expect(prompt).toContain('this is a ceiling, not a target');
  expect(prompt).toContain('Use 1 story chapter');
  expect(prompt).toContain('For one- or two-file diffs, prefer one chapter');
  expect(prompt).toContain('Similar same-file hunks should usually be one stop');
});

test.each([
  { chapters: 'Use 1 story chapter', files: 2, hunks: 5, stops: 'at most 3' },
  { chapters: 'at most 2 story chapters', files: 3, hunks: 8, stops: 'at most 3' },
  { chapters: 'at most 2 story chapters', files: 3, hunks: 9, stops: 'at most 3' },
  { chapters: 'at most 2 story chapters', files: 3, hunks: 16, stops: 'at most 3' },
  { chapters: 'at most 2 story chapters', files: 4, hunks: 10, stops: 'at most 3' },
  { chapters: 'at most 2 story chapters', files: 5, hunks: 5, stops: 'at most 3' },
])(
  'keeps $files-file/$hunks-hunk walkthrough guidance compact',
  ({ chapters, files: fileCount, hunks: hunkCount, stops }) => {
    let remainingHunks = hunkCount;
    const prompt = buildNarrativeWalkthroughPrompt(
      repositoryState({
        branch: 'main',
        files: Array.from({ length: fileCount }, (_, fileIndex) => {
          const fileHunks = Math.ceil(remainingHunks / (fileCount - fileIndex));
          remainingHunks -= fileHunks;
          return {
            path: `file-${fileIndex}.ts`,
            sections: [
              {
                id: `file-${fileIndex}.ts:staged`,
                kind: 'staged',
                patch: Array.from(
                  { length: fileHunks },
                  (_, hunkIndex) =>
                    `@@ -${hunkIndex * 10 + 1} +${hunkIndex * 10 + 1} @@\n-old\n+new\n`,
                ).join(''),
              },
            ],
            status: 'modified',
          };
        }),
        generatedAt: 1,
        root: '/repo',
        source: { type: 'working-tree' },
      }),
    );

    expect(prompt).toContain(`digest has ${fileCount} files and ${hunkCount} reviewable hunks`);
    expect(prompt).toContain(`Use ${stops} main-path stops`);
    expect(prompt).toContain(chapters);
  },
);

test('sizes the review path by changed lines when new files are one long hunk each', () => {
  const prompt = buildNarrativeWalkthroughPrompt(
    repositoryState({
      branch: 'main',
      files: Array.from({ length: 6 }, (_, index) => ({
        path: `src/contract-${index}.ts`,
        sections: [
          { id: `src/contract-${index}.ts:staged`, kind: 'staged', patch: addedPatch(400) },
        ],
        status: 'added',
      })),
      generatedAt: 1,
      root: '/repo',
      source: { type: 'working-tree' },
    }),
  );

  expect(prompt).toContain('digest has 6 files and 6 reviewable hunks');
  expect(prompt).toContain('Use at most 5 main-path stops');
  expect(prompt).toContain('Use at most 3 story chapters');
});

test('outlines declarations that a long hunk excerpt omits', () => {
  const body = (count: number, name: string) =>
    Array.from({ length: count }, (_, i) => `+    var ${name}${i} = ${i};`);
  const prompt = buildNarrativeWalkthroughPrompt(
    repositoryState({
      branch: 'main',
      files: [
        {
          path: 'src/Records.cs',
          sections: [
            {
              id: 'src/Records.cs:staged',
              kind: 'staged',
              patch: [
                '@@ -0,0 +1,600 @@',
                '+public sealed record FirstRecord(string Id);',
                ...body(250, 'first'),
                '+public sealed record TurnRecord(JsonElement Payload);',
                '+    public enum StopReason { Done, Timeout }',
                ...body(250, 'second'),
                '+public sealed record LastRecord(string Id);',
                '',
              ].join('\n'),
            },
          ],
          status: 'added',
        },
      ],
      generatedAt: 1,
      root: '/repo',
      source: { type: 'working-tree' },
    }),
  );
  const digest = JSON.parse(prompt.split('Repository change digest:\n')[1] ?? '{}') as {
    files: ReadonlyArray<{
      sections: ReadonlyArray<{ hunks: ReadonlyArray<{ patch: string }> }>;
    }>;
  };
  const patch = digest.files[0]?.sections[0]?.hunks[0]?.patch ?? '';

  expect(patch).toContain('declarations among them:]');
  expect(patch).toContain('+public sealed record TurnRecord(JsonElement Payload);');
  expect(patch).toContain('+    public enum StopReason { Done, Timeout }');
  expect(patch).not.toContain('first240');
  expect(patch).not.toContain('second10 ');
  expect(patch).toContain('+public sealed record LastRecord(string Id);');
  expect(patch.length).toBeLessThanOrEqual(8_000);
});

test('uses GPT-5.5 for large walkthroughs only with automatic effort on the default model', () => {
  const createState = (hunkCount: number) =>
    repositoryState({
      branch: 'main',
      files: [
        {
          path: 'large.ts',
          sections: [
            {
              id: 'large.ts:staged',
              kind: 'staged',
              patch: Array.from(
                { length: hunkCount },
                (_, index) => `@@ -${index + 1} +${index + 1} @@\n-old ${index}\n+new ${index}\n`,
              ).join(''),
            },
          ],
          status: 'modified',
        },
      ],
      generatedAt: 1,
      root: '/repo',
      source: { type: 'working-tree' },
    });
  const codexAgent = {
    defaultModel: 'gpt-5.6-terra',
    fallbackModel: 'gpt-5.5',
    id: 'codex' as const,
    normalizeModel: (model: unknown) => String(model),
  };

  expect(resolveNarrativeWalkthroughModel(createState(99), codexAgent, 'gpt-5.6-terra')).toBe(
    'gpt-5.6-terra',
  );
  expect(resolveNarrativeWalkthroughModel(createState(100), codexAgent, 'gpt-5.6-terra')).toBe(
    'gpt-5.5',
  );
  expect(
    resolveNarrativeWalkthroughModel(createState(100), codexAgent, 'gpt-5.6-terra', 'max'),
  ).toBe('gpt-5.6-terra');
  expect(resolveNarrativeWalkthroughModel(createState(100), codexAgent, 'gpt-5.6-sol')).toBe(
    'gpt-5.6-sol',
  );
  expect(
    resolveNarrativeWalkthroughModel(
      createState(100),
      { ...codexAgent, id: 'claude' },
      'claude-sonnet',
    ),
  ).toBe('claude-sonnet');
});

test('prompts generated walkthroughs with custom user guidance without replacing core constraints', () => {
  const prompt = buildNarrativeWalkthroughPrompt(
    repositoryState({
      branch: 'main',
      files: files.slice(0, 1),
      generatedAt: 1,
      root: '/repo',
      source: { type: 'working-tree' },
    }),
    null,
    'Claude Code',
    'Answer in Japanese and use concise reviewer-facing explanations.',
  );

  expect(prompt).toContain('Custom walkthrough instructions:');
  expect(prompt).toContain('Answer in Japanese and use concise reviewer-facing explanations.');
  expect(prompt).toContain('Return JSON only.');
  expect(prompt).toContain('Repository change digest:');
});

test('walkthrough titles must stand alone, even when the previous prose is already clear', () => {
  const previous = normalizeNarrativeWalkthrough(baseInput(), files);
  const prompt = buildNarrativeWalkthroughPrompt(
    repositoryState({
      branch: 'main',
      files: files.slice(0, 1),
      generatedAt: 1,
      root: '/repo',
      source: { type: 'working-tree' },
    }),
    null,
    'Claude Code',
    undefined,
    {
      ...previous,
      chapters: [
        {
          ...previous.chapters[0],
          blurb: 'Entry point',
          stops: [
            {
              ...previous.chapters[0].stops[0],
              hunkIds: ['stale-hunk'],
              prose: 'The retry settings cap the number of attempts and the total wait time.',
              title: 'Bound follow-up work',
            },
          ],
          title: 'Runtime',
        },
      ],
      commit: {
        body: 'Preserve the behavior.',
        title: 'Guard duplicate submits',
      },
      focus: 'Harden the submit path.',
      title: 'Submit hardening',
    },
  );

  expect(prompt).toContain('Previous walkthrough to update:');
  expect(prompt).toContain('Name the feature, flow, or review topic that ties the stops together');
  expect(prompt).toContain('Never use a filename or path as a stop title');
  expect(prompt).toContain('scanning the sidebar without the prose');
  expect(prompt).toContain('"Set retry attempt and time limits" to "Bound follow-up work"');
  expect(prompt).toContain("don't claim enforcement the diff doesn't show");
  expect(prompt).toContain('preserve clear, still-accurate prose');
  expect(prompt).toContain('Rewrite titles that do not make sense on their own');
  expect(prompt).toContain(
    'The retry settings cap the number of attempts and the total wait time.',
  );
  expect(prompt).toContain('Guard duplicate submits');
  expect(prompt).toContain('Re-anchor every stop');
  expect(prompt).not.toContain('stale-hunk');
});

test('replaces the walkthrough summary guidance and invalidates the generation cache', () => {
  const state = repositoryState({
    branch: 'main',
    files: files.slice(0, 1),
    generatedAt: 1,
    root: '/repo',
    source: { type: 'working-tree' },
  });
  const agent = { id: 'claude' as const, label: 'Claude Code', normalizeModel: String };
  const overrides = { walkthroughSummary: 'Start by naming the main tradeoff.' };
  const prompt = buildNarrativeWalkthroughPrompt(
    state,
    null,
    agent.label,
    'Use Japanese.',
    undefined,
    overrides,
  );
  expect(prompt).toContain(overrides.walkthroughSummary);
  expect(prompt).not.toContain('Write the walkthrough title, focus');
  expect(prompt).toContain('Use Japanese.');
  expect(prompt).toContain('Do not invent hunk ids.');
  expect(
    getNarrativeWalkthroughCacheKey(state, agent, 'sonnet', null, undefined, undefined, overrides),
  ).not.toBe(getNarrativeWalkthroughCacheKey(state, agent, 'sonnet', null));
});

test('shares the commit guidance between the working tree walkthrough and rewrite', async () => {
  const state = repositoryState({
    branch: 'main',
    files: files.slice(0, 1),
    generatedAt: 1,
    root: '/repo',
    source: { type: 'working-tree' },
  });
  const overrides = { commitMessage: 'Use Conventional Commits.' };
  let prompt = '';
  await readCommitMessageReply(
    state,
    { paths: [files[0].path], subject: '', body: '' },
    {
      label: 'Codex',
      run: async (_root, input) => {
        prompt = input;
        return { subject: 'Update sample', body: '' };
      },
    },
    {},
    overrides,
  );
  expect(prompt).toContain(overrides.commitMessage);
  expect(prompt).toContain('+new order');
  expect(prompt).not.toContain('git diff --');
  expect(prompt).toContain('Do not mention or describe any file under "droppedFiles"');
  expect(
    buildNarrativeWalkthroughPrompt(state, null, 'Codex', undefined, undefined, overrides),
  ).toContain(overrides.commitMessage);
});

test('builds cache keys from semantic generation inputs', () => {
  const state = repositoryState({
    branch: 'main',
    files: [{ ...files[0], fingerprint: 'fingerprint-1' }],
    generatedAt: 1,
    root: '/repo',
    source: {
      description: 'Explain the change.',
      headSha: 'head-1',
      number: 42,
      reviewStatus: { approve: { disabled: false } },
      type: 'pull-request',
      provider: 'github',
      url: 'https://github.com/raels0/codophon/pull/42',
    },
  });
  const agent = {
    id: 'claude' as const,
    label: 'Claude Code',
    normalizeModel: (model: unknown) => String(model || 'default'),
  };
  const key = getNarrativeWalkthroughCacheKey(state, agent, 'claude-sonnet', null);
  if (state.source.type !== 'pull-request') throw new Error('Expected PR source');
  const metadataChangedKey = getNarrativeWalkthroughCacheKey(
    {
      ...state,
      generatedAt: 2,
      source: {
        ...state.source,
        reviewStatus: { approve: { disabled: true } },
      },
    },
    agent,
    'claude-sonnet',
    null,
  );
  const diffChangedKey = getNarrativeWalkthroughCacheKey(
    {
      ...state,
      files: [
        {
          ...files[0],
          sections: [
            {
              ...files[0].sections[0],
              patch: '@@ -1 +1 @@\n-old\n+new behavior\n',
            },
          ],
        },
      ],
    },
    agent,
    'claude-sonnet',
    null,
  );
  const unexcerptedDiffChangedKey = getNarrativeWalkthroughCacheKey(
    {
      ...state,
      files: [{ ...state.files[0], fingerprint: 'fingerprint-2' }],
    },
    agent,
    'claude-sonnet',
    null,
  );
  const anchorsChangedKey = getNarrativeWalkthroughCacheKey(
    {
      ...state,
      files: [
        {
          ...state.files[0],
          sections: [{ ...state.files[0].sections[0], id: 'rebased:src/App.tsx:staged' }],
        },
      ],
    },
    agent,
    'claude-sonnet',
    null,
  );

  expect(metadataChangedKey).toBe(key);
  expect(diffChangedKey).not.toBe(key);
  expect(unexcerptedDiffChangedKey).not.toBe(key);
  expect(anchorsChangedKey).not.toBe(key);
  expect(getNarrativeWalkthroughCacheKey(state, agent, 'claude-opus', null)).not.toBe(key);
  expect(
    getNarrativeWalkthroughCacheKey(state, agent, 'claude-sonnet', null, 'Be concise.'),
  ).not.toBe(key);
  expect(
    getNarrativeWalkthroughCacheKey(state, agent, 'claude-sonnet', {
      version: 1,
      source: { generatedAt: '2026-06-19', type: 'claude-session' },
      implementationSummary: 'Prior discussion',
    }),
  ).not.toBe(key);
  const codex = { ...agent, id: 'codex' as const, label: 'Codex' };
  const automatic = getNarrativeWalkthroughCacheKey(state, codex, 'gpt-6.1-sol', null);
  const low = getNarrativeWalkthroughCacheKey(state, codex, 'gpt-6.1-sol', null, undefined, 'low');
  const high = getNarrativeWalkthroughCacheKey(
    state,
    codex,
    'gpt-6.1-sol',
    null,
    undefined,
    'high',
  );
  expect(high).not.toBe(low);
  expect(high).not.toBe(automatic);
  expect(getNarrativeWalkthroughCacheKey(state, codex, 'gpt-6.1-sol', null, undefined, '')).toBe(
    automatic,
  );
  expect(
    getNarrativeWalkthroughCacheKey(state, agent, 'claude-sonnet', null, undefined, 'high'),
  ).toBe(key);
});

test('omits blank custom walkthrough prompt guidance', () => {
  const prompt = buildNarrativeWalkthroughPrompt(
    repositoryState({
      branch: 'main',
      files: files.slice(0, 1),
      generatedAt: 1,
      root: '/repo',
      source: { type: 'working-tree' },
    }),
    null,
    'Codex',
    '   ',
  );

  expect(prompt).not.toContain('Custom walkthrough instructions:');
});

test('prompts generated walkthroughs with PR descriptions as orientation only', () => {
  const prompt = buildNarrativeWalkthroughPrompt(
    repositoryState({
      branch: 'main',
      files: files.slice(0, 1),
      generatedAt: 1,
      root: '/repo',
      source: {
        description: '## Intent\n\nKeep reviewers oriented.',
        number: 42,
        provider: 'github',
        type: 'pull-request',
        url: 'https://github.com/raels0/codophon/pull/42',
      },
    }),
  );

  expect(prompt).toContain('"description":"## Intent\\n\\nKeep reviewers oriented."');
  expect(prompt).toContain('author-written PR/MR intent and orientation');
  expect(prompt).toContain('not proof of behavior');
  expect(prompt).toContain(
    'The changed files, patches, and hunk data remain the source of truth for what changed.',
  );
});

test('truncates long PR descriptions in generated walkthrough prompts', () => {
  const prompt = buildNarrativeWalkthroughPrompt(
    repositoryState({
      branch: 'main',
      files: files.slice(0, 1),
      generatedAt: 1,
      root: '/repo',
      source: {
        description: `${'A'.repeat(4100)}UNTRUNCATED_TAIL`,
        number: 42,
        provider: 'github',
        type: 'pull-request',
        url: 'https://github.com/raels0/codophon/pull/42',
      },
    }),
  );

  expect(prompt).toContain('...[truncated]');
  expect(prompt).not.toContain('UNTRUNCATED_TAIL');
});

test('repository digest exposes compact hunk aliases and counts', () => {
  const prompt = buildNarrativeWalkthroughPrompt(
    repositoryState({
      branch: 'main',
      files: files.slice(0, 1),
      generatedAt: 1,
      root: '/repo',
      source: { type: 'working-tree' },
    }),
  );

  expect(prompt).toContain('"id":"h1"');
  expect(prompt).not.toContain('"id":"src/App.tsx:staged:h1"');
  expect(prompt).toContain('"added":1');
  expect(prompt).toContain('"deleted":1');
  expect(prompt).toContain('Do not provide added/deleted counts');
});

test('repository digest associates every hunk alias with its own patch excerpt', () => {
  const prompt = buildNarrativeWalkthroughPrompt(
    repositoryState({
      branch: 'main',
      files: [
        {
          path: 'src/callback.ts',
          sections: [
            {
              id: 'src/callback.ts:staged',
              kind: 'staged',
              patch: [
                '@@ -40,3 +40,5 @@',
                ' context',
                '+  return () => {',
                '+    onCommit?.();',
                '   broadcast();',
                '@@ -60,3 +62,4 @@',
                '   finish();',
                '+  };',
                ' }',
                '',
              ].join('\n'),
            },
          ],
          status: 'modified',
        },
      ],
      generatedAt: 1,
      root: '/repo',
      source: { type: 'working-tree' },
    }),
  );
  const digest = JSON.parse(prompt.split('Repository change digest:\n')[1] ?? '{}') as {
    files: ReadonlyArray<{
      sections: ReadonlyArray<{ hunks: ReadonlyArray<{ id: string; patch: string }> }>;
    }>;
  };
  const hunks = digest.files[0]?.sections[0]?.hunks ?? [];

  expect(hunks).toHaveLength(2);
  expect(hunks[0]).toMatchObject({ id: 'h1' });
  expect(hunks[0]?.patch).toContain('+  return () => {');
  expect(hunks[0]?.patch).not.toContain('+  };');
  expect(hunks[1]).toMatchObject({ id: 'h2' });
  expect(hunks[1]?.patch).toContain('+  };');
  expect(hunks[1]?.patch).not.toContain('+  return () => {');
});

test('repository digest strictly enforces section and total patch budgets', () => {
  const prompt = buildNarrativeWalkthroughPrompt(
    repositoryState({
      branch: 'main',
      files: Array.from({ length: 100 }, (_, index) => ({
        path: `src/file-${index}.ts`,
        sections: [
          {
            id: `src/file-${index}.ts:staged`,
            kind: 'staged',
            patch: `@@ -1 +1 @@\n-${'x'.repeat(3_500)}\n+${'y'.repeat(3_500)}\n`,
          },
        ],
        status: 'modified',
      })),
      generatedAt: 1,
      root: '/repo',
      source: { type: 'working-tree' },
    }),
  );
  const digest = JSON.parse(prompt.split('Repository change digest:\n')[1] ?? '{}') as {
    files: ReadonlyArray<{
      sections: ReadonlyArray<{ hunks: ReadonlyArray<{ patch?: string }> }>;
    }>;
  };
  const lengths = digest.files.flatMap((file) =>
    file.sections.flatMap((section) => section.hunks.map((hunk) => hunk.patch?.length ?? 0)),
  );

  expect(Math.max(...lengths)).toBeLessThanOrEqual(3_500);
  expect(lengths.reduce((total, length) => total + length, 0)).toBeLessThanOrEqual(110_000);
  expect(lengths.at(-1)).toBeGreaterThan(0);
});

test('repository digest retains short config changes at both ends of a long hunk', () => {
  const prompt = buildNarrativeWalkthroughPrompt(
    repositoryState({
      branch: 'main',
      files: [
        {
          path: 'settings.json',
          sections: [
            {
              id: 'settings.json:staged',
              kind: 'staged',
              patch: [
                '@@ -0,0 +1,303 @@',
                '+  "template": "invoice",',
                ...Array.from(
                  { length: 300 },
                  (_, index) => `+  "p${index}": "${'x'.repeat(40)}",`,
                ),
                '+  "UseNewSender": true',
                '+}',
                '',
              ].join('\n'),
            },
          ],
          status: 'added',
        },
      ],
      generatedAt: 1,
      root: '/repo',
      source: { type: 'working-tree' },
    }),
  );
  const digest = JSON.parse(prompt.split('Repository change digest:\n')[1] ?? '{}') as {
    files: ReadonlyArray<{
      sections: ReadonlyArray<{ hunks: ReadonlyArray<{ patch: string }> }>;
    }>;
  };
  const patch = digest.files[0]?.sections[0]?.hunks[0]?.patch;

  expect(patch).toMatch(/^@@ -0,0 \+1,303 @@\n\+  "template": "invoice",/);
  expect(patch).toContain('\n…\n+  "p');
  expect(patch).toMatch(/\+  "UseNewSender": true\n\+}\n$/);
});

test('repository digest keeps summaries separate from bounded hunk patches', () => {
  const prompt = buildNarrativeWalkthroughPrompt(
    repositoryState({
      branch: 'main',
      files: [
        {
          path: 'src/summary.ts',
          sections: [
            {
              id: 'src/summary.ts:staged',
              kind: 'staged',
              patch: `@@ -1 +1 @@\n-${'x'.repeat(5_000)}\n+${'y'.repeat(5_000)}\n`,
              summary: { reason: 'R'.repeat(1_000) },
            },
          ],
          status: 'modified',
        },
      ],
      generatedAt: 1,
      root: '/repo',
      source: { type: 'working-tree' },
    }),
  );
  const digest = JSON.parse(prompt.split('Repository change digest:\n')[1] ?? '{}') as {
    files: ReadonlyArray<{
      sections: ReadonlyArray<{
        hunks: ReadonlyArray<{ patch?: string }>;
        summary?: string;
      }>;
    }>;
  };
  const section = digest.files[0]?.sections[0];

  expect(section?.hunks[0]?.patch?.length).toBeLessThanOrEqual(8_000);
  expect(section?.summary).toBe('R'.repeat(1_000));
});

test('repository digest collapses generated files to one synthetic hunk', () => {
  const prompt = buildNarrativeWalkthroughPrompt(
    repositoryState({
      branch: 'main',
      files: [
        {
          path: 'pnpm-lock.yaml',
          sections: [
            {
              id: 'pnpm-lock.yaml:staged',
              kind: 'staged',
              patch: manyHunkPatch,
            },
          ],
          status: 'modified',
        },
      ],
      generatedAt: 1,
      root: '/repo',
      source: { type: 'working-tree' },
    }),
  );

  expect(prompt).toContain('"generated":true');
  expect(prompt).toContain('"id":"h1"');
  expect(prompt).toContain('"kind":"synthetic"');
  expect(prompt).toContain('"added":18');
  expect(prompt).toContain('"deleted":18');
  expect(prompt).not.toContain('"id":"h2"');
});

test('repository digest honors generated metadata that disables path heuristics', () => {
  const prompt = buildNarrativeWalkthroughPrompt(
    repositoryState({
      branch: 'main',
      files: [
        {
          generated: false,
          path: 'pnpm-lock.yaml',
          sections: [
            {
              id: 'pnpm-lock.yaml:staged',
              kind: 'staged',
              patch: manyHunkPatch,
            },
          ],
          status: 'modified',
        },
      ],
      generatedAt: 1,
      root: '/repo',
      source: { type: 'working-tree' },
    }),
  );

  expect(prompt).not.toContain('"generated":true');
  expect(prompt).toContain('"kind":"patch"');
  expect(prompt).toContain('"id":"h2"');
});

test('repository digest exposes synthetic hunk ids for non-text sections', () => {
  const prompt = buildNarrativeWalkthroughPrompt(
    repositoryState({
      branch: 'main',
      files: [
        {
          path: 'public/logo.png',
          sections: [
            {
              binary: true,
              id: 'public/logo.png:staged',
              kind: 'staged',
              loadState: 'binary',
              patch: '',
              summary: { reason: 'Binary file changed.' },
            },
          ],
          status: 'modified',
        },
      ],
      generatedAt: 1,
      root: '/repo',
      source: { type: 'working-tree' },
    }),
  );

  expect(prompt).toContain('"id":"h1"');
  expect(prompt).toContain('"kind":"synthetic"');
  expect(prompt).toContain('"summary":"Binary file changed."');
});

test('repository digest exposes synthetic hunk ids for metadata-only renames', () => {
  const prompt = buildNarrativeWalkthroughPrompt(
    repositoryState({
      branch: 'main',
      files: [
        {
          oldPath: 'old.txt',
          path: 'new.txt',
          sections: [
            {
              binary: false,
              id: 'new.txt:staged',
              kind: 'staged',
              loadState: 'ready',
              patch: '',
            },
          ],
          status: 'renamed',
        },
      ],
      generatedAt: 1,
      root: '/repo',
      source: { type: 'working-tree' },
    }),
  );

  expect(prompt).toContain('"id":"h1"');
  expect(prompt).toContain('"kind":"synthetic"');
});

test('normalizes a well-formed narrative walkthrough', () => {
  const result = normalizeNarrativeWalkthrough(baseInput(), files, {
    agent: 'claude',
    branch: 'fix/hunk-nav',
    generatedAt: 1,
    root: '/repo',
    source: { type: 'working-tree' },
  });

  expect(result.version).toBe(4);
  expect(result.kind).toBe('narrative');
  expect(result.agent).toBe('claude');
  expect(result.generatedAt).toBe('1970-01-01T00:00:00.001Z');
  expect(result.repo).toEqual({ branch: 'fix/hunk-nav', root: '/repo' });
  expect(result.source).toEqual({ type: 'working-tree' });
  expect(result.meta).toBe('2 stops · 1 chapters');
  expect(result.chapters).toHaveLength(1);
  expect(result.chapters[0].stops.map((stop: any) => stop.id)).toEqual(['s1', 's6']);
  expect(result.support.map((item: any) => item.id)).toEqual(['lock', 'support-2']);
  expect(result.chapters[0].stops[0]).toMatchObject({
    added: 1,
    deleted: 1,
    hunkIds: ['src/App.tsx:staged:h1'],
    title: 'Collapsed file ordering' as string | undefined,
  });
  expect(result.chapters[0].stops[0].hunks[0]).toMatchObject({
    added: 1,
    additionEnd: 312,
    additionStart: 310,
    anchor: {
      display: 'src/App.tsx:310-312',
      sectionId: 'src/App.tsx:staged',
      sectionKind: 'staged',
    },
    deleted: 1,
    deletionEnd: 312,
    deletionStart: 310,
    path: 'src/App.tsx',
    status: 'modified',
  });
  expect(result.chapters[0].stops[1]).toMatchObject({ added: 14, deleted: 0 });
  expect(result.chapters[0].stops[1].hunks[0].anchor.startLine).toBe(1);
});

test('preserves OpenCode as the narrative walkthrough agent', () => {
  const context: WalkthroughContext = {
    messages: [{ role: 'user', text: 'Keep the OpenCode session linked.' }],
    source: {
      generatedAt: '2026-06-19T00:00:00.000Z',
      threadId: 'ses_121b4816bffebMr9YE52O4870p',
      type: 'opencode-session-excerpt',
    },
    version: 1,
  };
  const result = normalizeNarrativeWalkthrough(baseInput(), files, {
    agent: 'opencode',
    context,
    source: { type: 'working-tree' },
  });

  expect(result.agent).toBe('opencode');
  expect(result.context).toBe(context);
});

test('generates ids for otherwise valid chapters that omit them', () => {
  const input = baseInput();
  const { id: _id, ...withoutId } = input.chapters[0];

  const result = normalizeNarrativeWalkthrough({ ...input, chapters: [withoutId] }, files, {
    agent: 'opencode',
  });

  expect(result.chapters[0].id).toBe('chapter-1');
  expect(result.chapters[0].stops).toHaveLength(2);
});

test('normalizes walkthroughs made only of synthetic hunks', () => {
  const syntheticFiles = changedFiles([
    {
      path: 'public/logo.png',
      sections: [
        {
          binary: true,
          id: 'public/logo.png:staged',
          kind: 'staged',
          loadState: 'binary',
          patch: '',
          summary: { reason: 'Binary file changed.' },
        },
      ],
      status: 'modified',
    },
    {
      path: 'large.txt',
      sections: [
        {
          binary: false,
          id: 'large.txt:unstaged',
          kind: 'unstaged',
          loadState: 'deferred',
          patch: '',
          summary: { canLoad: true, reason: 'File is 2 MiB and will be loaded on demand.' },
        },
      ],
      status: 'modified',
    },
  ]);
  const result = normalizeNarrativeWalkthrough(
    {
      chapters: [
        {
          blurb: 'Non-text review units.',
          icon: 'path',
          id: 'assets',
          stops: [
            {
              hunkIds: ['public/logo.png:staged:h1'],
              id: 'logo',
              importance: 'normal',
              prose: 'Review the shipped image asset.',
            },
            {
              hunkIds: ['large.txt:unstaged:h1'],
              id: 'large',
              importance: 'context',
              prose: 'Review why this file is summarized.',
            },
          ],
          title: 'Assets',
        },
      ],
      focus: 'Review non-text changes.',
      kind: 'narrative',
      support: [],
      title: 'Synthetic hunk walkthrough',
      version: 4,
    },
    syntheticFiles as any,
  );

  expect(result.chapters[0].stops.map((stop: any) => stop.hunks[0])).toMatchObject([
    {
      added: 0,
      anchor: { display: 'public/logo.png', sectionId: 'public/logo.png:staged' },
      deleted: 0,
      id: 'public/logo.png:staged:h1',
      kind: 'synthetic',
    },
    {
      anchor: { display: 'large.txt', sectionId: 'large.txt:unstaged' },
      id: 'large.txt:unstaged:h1',
      kind: 'synthetic',
    },
  ]);
  expect(result.support).toEqual([]);
});

test('computes line counts and status from hunkIds instead of trusting agent math', () => {
  const input = baseInput() as any;
  input.chapters[0].stops[0].added = 110;
  input.chapters[0].stops[0].deleted = 99;
  input.chapters[0].stops[0].status = 'added';

  const result = normalizeNarrativeWalkthrough(input, files);

  expect(result.chapters[0].stops[0]).toMatchObject({
    added: 1,
    deleted: 1,
  });
  expect(result.chapters[0].stops[0].hunks[0].status).toBe('modified');
});

test('normalizes hunk header notes only for selected hunks', () => {
  const input = baseInput() as any;
  input.chapters[0].stops[0].notes = [
    { body: 'Explain the exact root-cause line.', hunkId: 'src/App.tsx:staged:h1' },
    { body: 'Invalid stale note.', hunkId: 'src/App.tsx:staged:h2' },
    { body: '', hunkId: 'src/App.tsx:staged:h1' },
  ];

  const result = normalizeNarrativeWalkthrough(input, files);

  expect(result.chapters[0].stops[0].notes).toEqual([
    { body: 'Explain the exact root-cause line.', hunkId: 'src/App.tsx:staged:h1' },
  ]);
});

test('drops stops and support items with unresolvable hunk ids', () => {
  const input = baseInput();
  input.chapters[0].stops.push({
    title: undefined,
    hunkIds: ['src/removed.ts:staged:h1'],
    id: 'stale',
    importance: 'normal',
    prose: 'Points at a stale file.',
  });
  input.support.push({ hunkIds: ['missing.ts:staged:h1'], id: 'missing', reason: 'Generated' });

  const result = normalizeNarrativeWalkthrough(input, files);

  expect(result.chapters[0].stops.map((stop: any) => stop.id)).toEqual(['s1', 's6']);
  expect(result.support.map((item: any) => item.id)).toEqual(['lock', 'support-2']);
});

test('drops hunk groups that overlap already-covered hunks', () => {
  const input = baseInput();
  input.chapters[0].stops.push({
    title: undefined,
    hunkIds: ['src/App.tsx:staged:h1', 'wide.py:staged:h1'],
    id: 'overlap',
    importance: 'normal',
    prose: 'Reuses an already annotated hunk.',
  });
  input.support.push({
    hunkIds: ['src/__tests__/hunkNavigation.test.ts:staged:h1'],
    id: 'duplicate-support',
    reason: 'Duplicate',
  });

  const result = normalizeNarrativeWalkthrough(input, files);

  expect(result.chapters[0].stops.map((stop: any) => stop.id)).toEqual(['s1', 's6']);
  expect(result.support.map((item: any) => item.id)).toEqual(['lock', 'support-2']);
});

test('adds unreferenced live hunks to support so changed code remains visible', () => {
  const input = baseInput();
  input.support = [];

  const result = normalizeNarrativeWalkthrough(input, files);

  expect(result.support.map((item: any) => item.reason)).toEqual([
    'Generated files',
    'Other changes',
  ]);
  expect(result.support.map((item: any) => item.hunkIds)).toEqual([
    ['pnpm-lock.yaml:staged:h1'],
    ['wide.py:staged:h1', 'wide.py:staged:h2', 'wide.py:staged:h3', 'wide.py:staged:h4'],
  ]);
});

test('adds unreferenced generated files to support as one review unit', () => {
  const input = baseInput();
  input.support = [];
  const [generatedFile] = changedFiles([
    {
      path: 'src/__generated__/api.ts',
      sections: [{ id: 'src/__generated__/api.ts:staged', kind: 'staged', patch: manyHunkPatch }],
      status: 'modified',
    },
  ]);

  const result = normalizeNarrativeWalkthrough(input, [...files, generatedFile]);
  const generatedSupport = result.support.find(
    (item: any) => item.hunks[0]?.path === 'src/__generated__/api.ts',
  );

  expect(generatedSupport).toMatchObject({
    added: 18,
    deleted: 18,
    hunkIds: ['src/__generated__/api.ts:staged:h1'],
    hunks: [{ kind: 'synthetic', path: 'src/__generated__/api.ts' }],
    reason: 'Generated files',
  });
});

test('uses generated metadata for files without generated-looking paths', () => {
  const input = baseInput();
  input.support = [];
  const [generatedFile] = changedFiles([
    {
      generated: true,
      path: 'api/client.ts',
      sections: [{ id: 'api/client.ts:staged', kind: 'staged', patch: manyHunkPatch }],
      status: 'modified',
    },
  ]);

  const result = normalizeNarrativeWalkthrough(input, [...files, generatedFile]);
  const generatedSupport = result.support.find(
    (item: any) => item.hunks[0]?.path === 'api/client.ts',
  );

  expect(generatedSupport).toMatchObject({
    hunkIds: ['api/client.ts:staged:h1'],
    hunks: [{ kind: 'synthetic', path: 'api/client.ts' }],
    reason: 'Generated files',
  });
});

test('groups authored generated support under the generated-files reason', () => {
  const input = baseInput();
  input.support = [
    {
      hunkIds: ['pnpm-lock.yaml:staged:h1'],
      id: 'lockfile',
      reason: 'Dependency updates',
    },
  ];

  const result = normalizeNarrativeWalkthrough(input, files);

  expect(result.support.find((item: any) => item.id === 'lockfile')?.reason).toBe(
    'Generated files',
  );
});

test('keeps explicitly selected generated files in the main walkthrough path', () => {
  const input = baseInput();
  input.chapters[0].stops.push({
    title: undefined,
    hunkIds: ['pnpm-lock.yaml:staged:h1'],
    id: 'lockfile-stop',
    importance: 'normal',
    prose: 'The lockfile records the resolved dependency update.',
  });
  input.support = [];

  const result = normalizeNarrativeWalkthrough(input, files);

  expect(result.chapters[0].stops.map((stop: any) => stop.id)).toContain('lockfile-stop');
  expect(
    result.support.some((item: any) => item.hunkIds.includes('pnpm-lock.yaml:staged:h1')),
  ).toBe(false);
});

test('normalizes ordered cross-file hunk groups under one stop', () => {
  const input = baseInput();
  input.chapters[0].stops = [
    {
      title: undefined,
      hunkIds: ['src/__tests__/hunkNavigation.test.ts:staged:h1', 'src/App.tsx:staged:h1'],
      id: 'combo',
      importance: 'critical',
      prose: 'The proof and root cause are one review idea.',
    },
  ];

  const result = normalizeNarrativeWalkthrough(input, files);
  const stop = result.chapters[0].stops[0];

  expect(stop).toMatchObject({
    added: 15,
    deleted: 1,
    hunkIds: ['src/__tests__/hunkNavigation.test.ts:staged:h1', 'src/App.tsx:staged:h1'],
  });
  expect(stop.hunks.map((hunk: any) => hunk.path)).toEqual([
    'src/__tests__/hunkNavigation.test.ts',
    'src/App.tsx',
  ]);
});

test('drops hunk groups that exceed the hunk group size limit', () => {
  const input = baseInput();
  const overLimitPatch = Array.from(
    { length: 15 },
    (_, index) => `@@ -${index + 1} +${index + 1} @@\n-old ${index + 1}\n+new ${index + 1}\n`,
  ).join('');
  const [overLimitFile] = changedFiles([
    {
      path: 'too-wide.py',
      sections: [{ id: 'too-wide.py:staged', kind: 'staged', patch: overLimitPatch }],
      status: 'modified',
    },
  ]);
  input.chapters[0].stops.push({
    title: undefined,
    hunkIds: Array.from({ length: 15 }, (_, index) => `too-wide.py:staged:h${index + 1}`),
    id: 'wide',
    importance: 'normal',
    prose: 'Too broad.',
  });

  const result = normalizeNarrativeWalkthrough(input, [...files, overLimitFile]);

  expect(result.chapters[0].stops.map((stop: any) => stop.id)).toEqual(['s1', 's6']);
});

test('throws when no chapters have resolvable stops', () => {
  const input = baseInput();
  input.chapters = input.chapters.map((chapter) => ({
    ...chapter,
    stops: chapter.stops.map((stop) => ({
      ...stop,
      hunkIds: ['nope.ts:staged:h1'],
    })),
  }));

  expect(() => normalizeNarrativeWalkthrough(input, files)).toThrow(/no chapters/i);
});

test('rejects a walkthrough when any stop or support hunk id is unresolved', () => {
  expect(() => assertWalkthroughHunkIdsResolve(baseInput(), files)).not.toThrow();

  const input = baseInput();
  input.chapters[0].stops[1].hunkIds = ['src/__tests__/hunkNavigation.test.ts:.1'];
  input.support[0].hunkIds = ['pnpm-lock.yaml:staged:h1', 'missing.ts:staged:h1'];

  // Normalization would silently drop the stop, so the assertion is what surfaces it.
  expect(normalizeNarrativeWalkthrough(input, files).chapters[0].stops).toHaveLength(1);
  expect(() => assertWalkthroughHunkIdsResolve(input, files)).toThrow(
    /^Unresolved hunk ids: src\/__tests__\/hunkNavigation\.test\.ts:\.1, missing\.ts:staged:h1\. This diff's hunk ids: src\/App\.tsx:staged:h1, /,
  );
});

test('throws an explicit error for legacy v3 anchor walkthroughs', () => {
  const input = {
    chapters: [
      {
        blurb: 'Legacy.',
        icon: 'path',
        id: 'legacy',
        stops: [
          {
            anchors: [
              {
                added: 1,
                anchor: { display: 'src/App.tsx:310' },
                deleted: 1,
                granularity: 'line',
                id: 'a1',
                path: 'src/App.tsx',
                status: 'modified',
              },
            ],
            body: 'Legacy body.',
            id: 's1',
            importance: 'normal',
            summary: 'Legacy summary.',
            title: 'Legacy',
          },
        ],
        title: 'Legacy',
      },
    ],
    focus: 'Legacy walkthrough.',
    kind: 'narrative',
    support: [],
    title: 'Legacy',
    version: 3,
  };

  expect(() => normalizeNarrativeWalkthrough(input, files)).toThrow(/legacy v3 anchors\[\]/i);
  expect(() => normalizeNarrativeWalkthrough(input, files)).toThrow(/v4 hunkIds\[\]/i);
});

test('normalizes per-item commit tags', () => {
  const input = baseInput() as any;
  input.chapters[0].stops[0].changeType = 'fix';
  input.chapters[0].stops[0].commitNote = 'derive a collapse-independent hunk order';
  input.support[0].changeType = 'not-a-tag';

  const result = normalizeNarrativeWalkthrough(input, files);

  expect(result.chapters[0].stops[0].changeType).toBe('fix');
  expect(result.chapters[0].stops[0].commitNote).toBe('derive a collapse-independent hunk order');
  expect(result.support[0].changeType).toBeUndefined();
});

test('keeps the commit composer for a working-tree staging set', () => {
  const input = baseInput() as any;
  input.commit = {
    body: 'Hunk order is now collapse-independent.\n\nNavigation expands a collapsed target before scrolling.',
    title: 'Fix hunk nav',
  };

  const result = normalizeNarrativeWalkthrough(input, files);

  expect(result.commit).toEqual({
    body: 'Hunk order is now collapse-independent.\n\nNavigation expands a collapsed target before scrolling.',
    title: 'Fix hunk nav',
  });
});

test('derives a missing commit title from a title-like body first line', () => {
  const input = baseInput() as any;
  input.commit = {
    body: 'Fix hunk nav\n\nNavigation expands a collapsed target before scrolling.',
  };

  const result = normalizeNarrativeWalkthrough(input, files);

  expect(result.commit).toEqual({
    body: 'Navigation expands a collapsed target before scrolling.',
    title: 'Fix hunk nav',
  });
});

test('strips a duplicated commit title from the body', () => {
  const input = baseInput() as any;
  input.commit = {
    body: 'Fix hunk nav\n\nNavigation expands a collapsed target before scrolling.',
    title: 'Fix hunk nav',
  };

  const result = normalizeNarrativeWalkthrough(input, files);

  expect(result.commit).toEqual({
    body: 'Navigation expands a collapsed target before scrolling.',
    title: 'Fix hunk nav',
  });
});

test('adds an empty commit composer for a working-tree walkthrough without commit seeds', () => {
  const input = baseInput() as any;
  delete input.commit;

  const result = normalizeNarrativeWalkthrough(input, files);

  expect(result.commit).toEqual({});
});

test('strips the commit composer when the source is not a working tree', () => {
  const input = baseInput() as any;
  input.commit = { title: 'Fix hunk nav' };

  const result = normalizeNarrativeWalkthrough(input, files, {
    source: { ref: 'abc1234', type: 'commit' },
  });

  expect(result.commit).toBeUndefined();
});
