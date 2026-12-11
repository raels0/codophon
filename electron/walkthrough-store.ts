import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isAgentBackend } from '../core/config/agents.ts';

const MAX_STORED_WALKTHROUGH_BYTES = 8 * 1024 * 1024;
const STORED_WALKTHROUGH_VERSION = 1;

const getWalkthroughStoreDir = () => join(homedir(), '.codophon', 'walkthroughs');

const getWalkthroughStorePath = (cacheKey: string) =>
  join(getWalkthroughStoreDir(), `${createHash('sha256').update(cacheKey).digest('hex')}.json`);

const isHunkGroup = (value: unknown) => {
  const group = value as any;
  return (
    group &&
    typeof group === 'object' &&
    typeof group.id === 'string' &&
    Array.isArray(group.hunkIds) &&
    group.hunkIds.every((id: any) => typeof id === 'string') &&
    Array.isArray(group.hunks) &&
    group.hunks.every(
      (hunk: { id: any; path: any }) =>
        hunk &&
        typeof hunk === 'object' &&
        typeof hunk.id === 'string' &&
        typeof hunk.path === 'string',
    )
  );
};

const isNarrativeWalkthrough = (value: unknown) => {
  const walkthrough = value as any;
  return (
    walkthrough &&
    typeof walkthrough === 'object' &&
    isAgentBackend(walkthrough.agent) &&
    walkthrough.kind === 'narrative' &&
    walkthrough.version === 4 &&
    typeof walkthrough.focus === 'string' &&
    typeof walkthrough.generatedAt === 'string' &&
    typeof walkthrough.title === 'string' &&
    walkthrough.repo &&
    typeof walkthrough.repo === 'object' &&
    typeof walkthrough.repo.root === 'string' &&
    walkthrough.source &&
    typeof walkthrough.source === 'object' &&
    typeof walkthrough.source.type === 'string' &&
    Array.isArray(walkthrough.chapters) &&
    walkthrough.chapters.length > 0 &&
    walkthrough.chapters.every(
      (chapter: { id: any; title: any; stops: any[] }) =>
        chapter &&
        typeof chapter === 'object' &&
        typeof chapter.id === 'string' &&
        typeof chapter.title === 'string' &&
        Array.isArray(chapter.stops) &&
        chapter.stops.length > 0 &&
        chapter.stops.every(isHunkGroup),
    ) &&
    Array.isArray(walkthrough.support) &&
    walkthrough.support.every(isHunkGroup)
  );
};

const readStoredWalkthrough = (
  cacheKey: string,
): import('../core/types.ts').NarrativeWalkthrough | null => {
  const path = getWalkthroughStorePath(cacheKey);
  if (!existsSync(path)) {
    return null;
  }

  try {
    if (statSync(path).size > MAX_STORED_WALKTHROUGH_BYTES) {
      return null;
    }
    const text = readFileSync(path, 'utf8');
    const record = JSON.parse(text);
    if (
      !record ||
      typeof record !== 'object' ||
      record.version !== STORED_WALKTHROUGH_VERSION ||
      record.cacheKey !== cacheKey ||
      !isNarrativeWalkthrough(record.walkthrough)
    ) {
      return null;
    }
    return record.walkthrough;
  } catch {
    return null;
  }
};

const writeStoredWalkthrough = (
  cacheKey: string,
  walkthrough: import('../core/types.ts').NarrativeWalkthrough,
) => {
  const directory = getWalkthroughStoreDir();
  mkdirSync(directory, { recursive: true });
  const path = getWalkthroughStorePath(cacheKey);
  const temporaryPath = `${path}.${process.pid}.${randomUUID()}.tmp`;
  try {
    writeFileSync(
      temporaryPath,
      JSON.stringify({
        cacheKey,
        version: STORED_WALKTHROUGH_VERSION,
        walkthrough,
      }),
    );
    try {
      renameSync(temporaryPath, path);
    } catch (error) {
      const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
      if (!existsSync(path) || (code !== 'EEXIST' && code !== 'EPERM')) {
        throw error;
      }
      rmSync(path, { force: true });
      renameSync(temporaryPath, path);
    }
  } finally {
    rmSync(temporaryPath, { force: true });
  }
};

const MAX_SAVED_UNUSABLE_WALKTHROUGHS = 10;

const getUnusableWalkthroughDir = () => join(homedir(), '.codophon', 'walkthrough-failures');

let savedUnusableWalkthroughs = 0;

/**
 * Keeps the latest agent responses that could not be applied, so a failed walkthrough can be
 * diagnosed afterwards. Diagnostics must never affect the walkthrough itself.
 */
const saveUnusableWalkthrough = (
  details: { reason: string; response: unknown },
  source: Record<string, unknown>,
  directory = getUnusableWalkthroughDir(),
) => {
  try {
    mkdirSync(directory, { recursive: true });
    const savedAt = new Date().toISOString();
    // The counter keeps names in save order when several land in the same millisecond.
    const sequence = String((savedUnusableWalkthroughs += 1) % 10_000).padStart(4, '0');
    const name = `${savedAt.replaceAll(/[:.]/g, '-')}-${sequence}-${randomUUID().slice(0, 8)}.json`;
    writeFileSync(join(directory, name), JSON.stringify({ ...details, savedAt, source }, null, 2));
    const saved = readdirSync(directory)
      .filter((file) => file.endsWith('.json'))
      .toSorted();
    for (const file of saved.slice(0, -MAX_SAVED_UNUSABLE_WALKTHROUGHS)) {
      rmSync(join(directory, file), { force: true });
    }
  } catch {
    // Ignored on purpose.
  }
};

export {
  getWalkthroughStorePath,
  readStoredWalkthrough,
  saveUnusableWalkthrough,
  writeStoredWalkthrough,
};
