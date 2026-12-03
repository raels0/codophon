import { existsSync, realpathSync } from 'node:fs';
import { mkdir, rename, rm } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import type { RepositoryPreparation } from '../core/types.ts';
import { gitStreaming } from './git-state/common.ts';
import { getReviewCloneUrl, type ParsedReview } from './review-source.ts';

const progressLabels: Record<string, string> = {
  'compressing objects': 'Compressing objects',
  'counting objects': 'Counting objects',
  'filtering content': 'Preparing files',
  'receiving objects': 'Downloading history',
  'resolving deltas': 'Processing history',
  'updating files': 'Preparing files',
};

const parseCloneProgress = (line: string): { label: string; percent: number } | null => {
  const match = /^(?:remote:\s*)?([A-Za-z ]+?):\s+(\d{1,3})%/.exec(line.trim());
  const label = match ? progressLabels[match[1].toLowerCase()] : undefined;
  return match && label ? { label, percent: Math.min(100, Number(match[2])) } : null;
};

const safeSegment = (value: string) =>
  value
    .toLowerCase()
    .replace(/[^\w.\- ]+/g, '_')
    .replace(/^\.+/, '_')
    .replace(/[. ]+$/, '') || '_';

const delay = (milliseconds: number) =>
  new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));

// `output` is everything Git printed; its last `fatal:` or `error:` line says what went wrong.
const describeFailure = (repository: string, url: string, output: string) => {
  const host = new URL(url).host || url;
  const lines = output.split('\n').filter((line) => line.trim());
  const detail = (lines.findLast((line) => /^(fatal|error):/i.test(line)) ?? lines.at(-1) ?? '')
    .replace(/^(fatal|error):\s*/i, '')
    .trim();
  const hint =
    /authenticat|could not read (?:username|password)|terminal prompts are disabled|access denied|\b40[13]\b/i.test(
      detail,
    )
      ? ` Sign in to ${host} in Git (for example with Git Credential Manager), then try again.`
      : /not found|does not exist/i.test(detail)
        ? ' Check that the repository exists and that you have access to it.'
        : '';
  return new Error(`Could not download ${repository} from ${host}. ${detail}${hint}`);
};

const renameWithRetry = async (from: string, to: string) => {
  for (let attempt = 0; ; attempt += 1) {
    try {
      await rename(from, to);
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (attempt >= 4 || !['EACCES', 'EBUSY', 'EPERM'].includes(code ?? '')) throw error;
      await delay(250 * (attempt + 1));
    }
  }
};

/**
 * Keeps one lightweight copy of each repository whose reviews are opened from a link, so a pull
 * request does not require its repository to be cloned beforehand. The copy has the full history
 * but downloads file contents only when they are read, and checks out only top-level files.
 */
const createManagedRepositories = ({
  resolveCloneUrl = getReviewCloneUrl,
  root,
  signal,
}: {
  resolveCloneUrl?: (review: ParsedReview) => string;
  root: string;
  signal?: AbortSignal;
}) => {
  type Listener = (preparation: RepositoryPreparation) => void;
  type Download = {
    latest?: RepositoryPreparation;
    listeners: Set<Listener>;
    promise: Promise<string>;
  };
  const downloads = new Map<string, Download>();

  const locate = (review: ParsedReview) =>
    join(root, review.provider, ...review.projectPath.split('/').map(safeSegment));

  // Git reports the canonical spelling of a path, so compare canonical spellings, including for
  // a folder that does not exist yet.
  const canonical = (path: string): string => {
    const resolved = resolve(path);
    try {
      return realpathSync.native(resolved);
    } catch {
      const parent = dirname(resolved);
      return parent === resolved ? resolved : join(canonical(parent), basename(resolved));
    }
  };

  const contains = (path: string) => {
    const location = relative(canonical(root), canonical(path));
    return location !== '' && !location.startsWith('..') && !isAbsolute(location);
  };

  const download = async (review: ParsedReview, target: string, report: Listener) => {
    const url = resolveCloneUrl(review);
    const repository = review.projectPath;
    const partial = `${target}.partial`;
    let lastLabel = '';
    let lastPercent = -1;
    report({ label: 'Connecting', repository, stage: 'downloading' });
    await mkdir(dirname(target), { recursive: true });
    // A folder without Git data is left over from an interrupted download, never a usable copy.
    await rm(partial, { force: true, recursive: true });
    await rm(target, { force: true, recursive: true });
    let pending = '';
    try {
      await gitStreaming(
        dirname(target),
        [
          '-c',
          'core.longpaths=true',
          'clone',
          '--progress',
          '--filter=blob:none',
          '--sparse',
          '--single-branch',
          '--no-tags',
          '--',
          url,
          partial,
        ],
        (chunk) => {
          const lines = (pending + chunk).split('\n');
          pending = lines.pop() ?? '';
          for (const line of lines) {
            const progress = parseCloneProgress(line);
            if (progress && (progress.label !== lastLabel || progress.percent !== lastPercent)) {
              lastLabel = progress.label;
              lastPercent = progress.percent;
              report({ ...progress, repository, stage: 'downloading' });
            }
          }
        },
        { env: { ...process.env, GIT_TERMINAL_PROMPT: '0' }, signal },
      );
      await renameWithRetry(partial, target);
    } catch (error) {
      await rm(partial, { force: true, recursive: true }).catch(() => {});
      throw error instanceof Error && error.name === 'AbortError'
        ? error
        : describeFailure(repository, url, error instanceof Error ? error.message : String(error));
    }
    return target;
  };

  const ensure = (review: ParsedReview, onProgress?: Listener) => {
    const target = locate(review);
    if (existsSync(join(target, '.git'))) return Promise.resolve(target);
    let current = downloads.get(target);
    if (!current) {
      const next: Download = {
        listeners: new Set(),
        promise: Promise.resolve(''),
      };
      next.promise = download(review, target, (preparation) => {
        next.latest = preparation;
        next.listeners.forEach((listener) => listener(preparation));
      }).finally(() => downloads.delete(target));
      downloads.set(target, next);
      current = next;
    }
    if (onProgress) {
      current.listeners.add(onProgress);
      if (current.latest) onProgress(current.latest);
    }
    return current.promise;
  };

  return { contains, ensure, locate };
};

type ManagedRepositories = ReturnType<typeof createManagedRepositories>;

export type { ManagedRepositories };
export { createManagedRepositories, parseCloneProgress };
