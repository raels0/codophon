import { expect, test, vi } from 'vite-plus/test';
import type { RepositoryPreparation, ReviewSource } from '../../core/types.ts';
import { RepositoryMismatchError } from '../git-state/common.ts';
import { readWithManagedRepository } from '../main/pull-request-repository.ts';

const pullRequest: ReviewSource = {
  provider: 'github',
  type: 'pull-request',
  url: 'https://github.com/acme/widgets/pull/9',
};

const setup = (firstRead: () => Promise<string>) => {
  const reports: Array<RepositoryPreparation | null> = [];
  const ensure = vi.fn(async (_review, onProgress?: (p: RepositoryPreparation) => void) => {
    onProgress?.({
      label: 'Downloading history',
      percent: 50,
      repository: 'acme/widgets',
      stage: 'downloading',
    });
    return '/managed/acme/widgets';
  });
  const read = vi.fn(async (path: string) =>
    path === '/work' ? firstRead() : `loaded from ${path}`,
  );
  const run = (...args: [ReviewSource?]) =>
    readWithManagedRepository({
      managed: { ensure },
      onPreparation: (preparation) => reports.push(preparation),
      read,
      repositoryPath: '/work',
      source: args.length ? args[0] : pullRequest,
    });
  return { ensure, read, reports, run };
};

test('loads a pull request from the repository it was opened in when that matches', async () => {
  const { ensure, read, reports, run } = setup(async () => 'loaded from /work');
  expect(await run()).toBe('loaded from /work');
  expect(read).toHaveBeenCalledOnce();
  expect(ensure).not.toHaveBeenCalled();
  expect(reports).toEqual([]);
});

test.each([
  new RepositoryMismatchError('Pull request acme/widgets does not match a GitHub remote.'),
  new Error('Command failed: git rev-parse\nfatal: not a git repository (or any parent): .git'),
])(
  'downloads the repository and reports it when the pull request is elsewhere: %s',
  async (error) => {
    const { ensure, read, reports, run } = setup(async () => {
      throw error;
    });
    expect(await run()).toBe('loaded from /managed/acme/widgets');
    expect(ensure.mock.calls[0][0]).toMatchObject({
      projectPath: 'acme/widgets',
      provider: 'github',
    });
    expect(read.mock.calls.map(([path]) => path)).toEqual(['/work', '/managed/acme/widgets']);
    expect(reports).toEqual([
      {
        label: 'Downloading history',
        percent: 50,
        repository: 'acme/widgets',
        stage: 'downloading',
      },
      { repository: 'acme/widgets', stage: 'opening' },
      null,
    ]);
  },
);

test('does not hide other failures behind a download', async () => {
  const { ensure, run } = setup(async () => {
    throw new Error('GitHub rejected the request.');
  });
  await expect(run()).rejects.toThrow('GitHub rejected the request.');
  expect(ensure).not.toHaveBeenCalled();
});

test('clears the download notice when the download fails', async () => {
  const { ensure, reports, run } = setup(async () => {
    throw new RepositoryMismatchError('elsewhere');
  });
  ensure.mockRejectedValueOnce(new Error('Could not download acme/widgets from github.com.'));
  await expect(run()).rejects.toThrow('Could not download acme/widgets');
  expect(reports.at(-1)).toBeNull();
});

test.each([undefined, { type: 'working-tree' } as const])(
  'leaves reviews that are not pull requests alone: %j',
  async (source) => {
    const { ensure, run } = setup(async () => {
      throw new Error('fatal: not a git repository');
    });
    await expect(run(source)).rejects.toThrow('not a git repository');
    expect(ensure).not.toHaveBeenCalled();
  },
);
