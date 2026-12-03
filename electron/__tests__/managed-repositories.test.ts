import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import type { RepositoryPreparation } from '../../core/types.ts';
import { isPartialClone, prefetchComparisonBlobs } from '../git-state/common.ts';
import { createManagedRepositories, parseCloneProgress } from '../managed-repositories.ts';
import { parseReviewUrl } from '../review-source.ts';
import { searchSnapshot } from '../snapshot-search.ts';

const directories: string[] = [];
// These tests run real Git clones, which can be slow while the whole suite runs in parallel.
vi.setConfig({ testTimeout: 30_000 });
afterEach(() => {
  for (const directory of directories.splice(0))
    rmSync(directory, { force: true, recursive: true });
});

const temporaryDirectory = () => {
  const directory = mkdtempSync(join(tmpdir(), 'codophon-managed-'));
  directories.push(directory);
  return directory;
};

const review = (url = 'https://github.com/acme/widgets/pull/1') => {
  const parsed = parseReviewUrl(url);
  if (!parsed) throw new Error(`Expected ${url} to be a review URL.`);
  return parsed;
};

// A remote that, like GitHub and Azure DevOps, serves partial clones.
const createRemote = () => {
  const root = temporaryDirectory();
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  const write = (path: string, contents: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), contents);
  };
  git('init', '-q');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.com');
  git('config', 'core.autocrlf', 'false');
  git('config', 'uploadpack.allowFilter', 'true');
  git('config', 'uploadpack.allowAnySHA1InWant', 'true');
  write('README.md', '# Widgets\n');
  write('src/FooService.cs', 'class FooService { }\n');
  write('src/Other.cs', 'class Other { }\n');
  write('deep/nested/file.txt', 'nested\n');
  git('add', '.');
  git('commit', '-qm', 'Before');
  const baseSha = git('rev-parse', 'HEAD');
  write('src/Other.cs', 'class Other { FooService service; }\n');
  git('add', '.');
  git('commit', '-qm', 'After');
  return {
    baseSha,
    headSha: git('rev-parse', 'HEAD'),
    root,
    url: pathToFileURL(root).href,
  };
};

const readGit = (cwd: string, ...args: string[]) =>
  execFileSync('git', args, { cwd, encoding: 'utf8' }).trim();

test.each([
  ['Receiving objects:  45% (450/1000), 12.00 MiB | 3.00 MiB/s', 'Downloading history', 45],
  ['remote: Counting objects: 100% (10/10), done.', 'Counting objects', 100],
  ['Resolving deltas:   7% (1/13)', 'Processing history', 7],
  ['Updating files: 100% (12/12), done.', 'Preparing files', 100],
])('reads Git download progress from %j', (line, label, percent) => {
  expect(parseCloneProgress(line)).toEqual({ label, percent });
});

test.each(["Cloning into 'repo'...", 'remote: Enumerating objects: 5, done.', 'Total 5 (delta 0)'])(
  'ignores Git output without progress: %j',
  (line) => expect(parseCloneProgress(line)).toBeNull(),
);

test('keeps each repository in its own folder inside the managed folder', () => {
  const root = temporaryDirectory();
  const managed = createManagedRepositories({ root });
  const github = managed.locate(review('https://github.com/Acme/Widgets/pull/1'));
  const azure = managed.locate(
    review('https://dev.azure.com/acme/My%20Project/_git/Widgets/pullrequest/7'),
  );
  expect(github).toBe(join(root, 'github', 'acme', 'widgets'));
  expect(azure).toBe(join(root, 'azure-devops', 'acme', 'my project', 'widgets'));
  expect(managed.contains(github)).toBe(true);
  expect(managed.contains(root)).toBe(false);
  expect(managed.contains(join(root, '..', 'elsewhere'))).toBe(false);
  // Git reports the canonical spelling of a folder, which can differ from how the root was written.
  mkdirSync(github, { recursive: true });
  expect(managed.contains(realpathSync.native(github))).toBe(true);
});

test('downloads a partial copy that is clean, reports progress, and is reused', async () => {
  const remote = createRemote();
  const resolveCloneUrl = vi.fn(() => remote.url);
  const managed = createManagedRepositories({ resolveCloneUrl, root: temporaryDirectory() });
  const progress: RepositoryPreparation[] = [];
  const path = await managed.ensure(review(), (preparation) => progress.push(preparation));

  expect(progress[0]).toEqual({
    label: 'Connecting',
    repository: 'acme/widgets',
    stage: 'downloading',
  });
  expect(readGit(path, 'config', '--get', 'remote.origin.promisor')).toBe('true');
  expect(await isPartialClone(path)).toBe(true);
  expect(await isPartialClone(remote.root)).toBe(false);
  expect(existsSync(join(path, 'README.md'))).toBe(true);
  expect(existsSync(join(path, 'deep'))).toBe(false);
  expect(readGit(path, 'status', '--porcelain')).toBe('');
  expect(existsSync(`${path}.partial`)).toBe(false);

  expect(await managed.ensure(review())).toBe(path);
  expect(resolveCloneUrl).toHaveBeenCalledOnce();
});

test('shares one download between windows that open the same repository', async () => {
  const remote = createRemote();
  const resolveCloneUrl = vi.fn(() => remote.url);
  const managed = createManagedRepositories({ resolveCloneUrl, root: temporaryDirectory() });
  const lateProgress: RepositoryPreparation[] = [];
  const first = managed.ensure(review());
  const second = managed.ensure(review(), (preparation) => lateProgress.push(preparation));
  expect(await second).toBe(await first);
  expect(resolveCloneUrl).toHaveBeenCalledOnce();
  expect(lateProgress.length).toBeGreaterThan(0);
});

test('explains a failed download and leaves nothing half-downloaded', async () => {
  const root = temporaryDirectory();
  const managed = createManagedRepositories({
    resolveCloneUrl: () => pathToFileURL(join(root, 'missing')).href,
    root: join(root, 'managed'),
  });
  await expect(managed.ensure(review())).rejects.toThrow(/Could not download acme\/widgets/);
  expect(existsSync(managed.locate(review()))).toBe(false);
  expect(existsSync(`${managed.locate(review())}.partial`)).toBe(false);
});

test('downloads changed files in one request so reading them stays fast', async () => {
  const remote = createRemote();
  const managed = createManagedRepositories({
    resolveCloneUrl: () => remote.url,
    root: temporaryDirectory(),
  });
  const path = await managed.ensure(review());
  const blob = readGit(path, 'rev-parse', `${remote.headSha}:src/Other.cs`);
  // Listing objects reports the ones a partial copy has not downloaded without fetching them.
  const hasBlob = () =>
    !readGit(path, 'rev-list', '--objects', '--missing=print', remote.headSha).includes(`?${blob}`);
  expect(hasBlob()).toBe(false);
  await prefetchComparisonBlobs(path, remote.baseSha, remote.headSha);
  expect(hasBlob()).toBe(true);
});

test('searches a partial copy by file name everywhere but by text only where it is safe', async () => {
  const remote = createRemote();
  const managed = createManagedRepositories({
    resolveCloneUrl: () => remote.url,
    root: temporaryDirectory(),
  });
  const root = await managed.ensure(review());
  const search = (directory: string) =>
    searchSnapshot({
      directory,
      label: 'after',
      partial: true,
      ref: remote.headSha,
      root,
      startLine: 1,
      term: 'fooservice',
    });

  const everywhere = await search('');
  expect(everywhere.text).toContain('- src/FooService.cs');
  expect(everywhere.text).toContain('src/FooService.cs:1: class FooService');
  expect(everywhere.text).not.toContain('src/Other.cs:');
  expect(everywhere.warnings.join('\n')).toContain('partial copy');

  const inFolder = await search('src/');
  expect(inFolder.text).toContain('src/Other.cs:1: class Other { FooService service; }');
  expect(inFolder.warnings).toEqual([]);
});
