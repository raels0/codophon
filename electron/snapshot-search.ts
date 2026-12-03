import { parseGrepOutput, runBoundedGit } from './definition-search.ts';

type Stopped = 'limit' | 'timeout' | null;

const SEARCH_TIMEOUT_MS = 8000;
const MAX_TREE_BYTES = 32 * 1024 * 1024;
const MAX_COLLECTED_LINES = 500;
const MAX_OUTPUT_BYTES = 512 * 1024;
const MAX_MATCHES_PER_FILE = 5;
const MAX_PATH_HITS = 20;
const PAGE_MATCHES = 40;
const MAX_LINE_CHARS = 220;

// A search that hits a limit or the time cap still reports what it found, flagged as incomplete.
const search = async (
  root: string,
  args: ReadonlyArray<string>,
  limits: { maxMatches?: number; maxOutputBytes: number },
) => {
  let stopped = null as Stopped;
  const output = await runBoundedGit(root, args, {
    ...limits,
    onStop: (reason) => {
      stopped = reason;
    },
    onTimeout: 'partial',
    timeoutMs: SEARCH_TIMEOUT_MS,
  });
  return { output, stopped };
};

const findPaths = async (root: string, ref: string, needle: string, directory: string) => {
  const { output, stopped } = await search(
    root,
    ['ls-tree', '-r', '-z', '--name-only', '--full-tree', ref],
    { maxMatches: Infinity, maxOutputBytes: MAX_TREE_BYTES },
  );
  const names = output.split('\0');
  // A cut-off listing can end in the middle of a name.
  if (stopped) names.pop();
  const hits = names.filter(
    (name) => name.toLowerCase().includes(needle) && (!directory || name.startsWith(directory)),
  );
  return { hits: hits.slice(0, MAX_PATH_HITS), stopped, truncated: hits.length > MAX_PATH_HITS };
};

const findLines = async (root: string, ref: string, term: string, pathspecs: string[]) => {
  const { output, stopped } = await search(
    root,
    [
      'grep',
      '--no-recurse-submodules',
      '--no-color',
      '--full-name',
      '-n',
      '--null',
      '-I',
      '-i',
      '-F',
      `--max-count=${MAX_MATCHES_PER_FILE}`,
      '-e',
      term,
      ref,
      '--',
      ...pathspecs,
    ],
    { maxMatches: MAX_COLLECTED_LINES, maxOutputBytes: MAX_OUTPUT_BYTES },
  );
  // A search cut off by size can end mid-record.
  const complete = stopped ? output.slice(0, output.lastIndexOf('\n') + 1) : output;
  return { matches: parseGrepOutput(complete, ref), stopped };
};
const literal = (path: string) => `:(literal)${path}`;

const clip = (line: string, needle: string) => {
  const text = line.trim();
  if (text.length <= MAX_LINE_CHARS) return text;
  const start = Math.max(0, text.toLowerCase().indexOf(needle) - 60);
  return `${start ? '… ' : ''}${text.slice(start, start + MAX_LINE_CHARS)} …`;
};

/**
 * Searches file names and text lines of tracked files in one commit, ignoring case. The working
 * folder, the index, and untracked files are never read. In a partial copy, which downloads file
 * contents on demand, text is only searched inside a folder or in files with matching names, so a
 * search cannot start downloading the entire repository.
 */
const searchSnapshot = async ({
  directory,
  label,
  partial = false,
  ref,
  root,
  startLine,
  term,
}: {
  directory: string;
  label: string;
  partial?: boolean;
  ref: string;
  root: string;
  startLine: number;
  term: string;
}): Promise<{ text: string; warnings: string[] }> => {
  const needle = term.toLowerCase();
  const warnings: string[] = [];
  const namesOnly = partial && !directory;
  const title = `Search for "${term}" in the ${label} version (${ref.slice(0, 7)})${directory ? ` under ${directory}` : ''}, ignoring case.`;
  let names;
  let lines;
  try {
    const found = findPaths(root, ref, needle, directory);
    [names, lines] = await Promise.all([
      found,
      namesOnly
        ? found.then(({ hits }) =>
            hits.length
              ? findLines(root, ref, term, hits.map(literal))
              : { matches: [], stopped: null },
          )
        : findLines(root, ref, term, directory ? [literal(directory)] : []),
    ]);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    warnings.push(`Repository search failed: ${reason}`);
    return { text: `${title}\nThe search could not run: ${reason}`, warnings };
  }
  if (namesOnly) {
    warnings.push(
      'This repository is a partial copy, so text is searched only in files whose names match. Set a folder to search text elsewhere.',
    );
  }

  const named = (path: string) => path.toLowerCase().includes(needle);
  const matches = lines.matches.sort(
    (a, b) =>
      Number(named(b.path)) - Number(named(a.path)) ||
      a.path.localeCompare(b.path) ||
      a.lineNumber - b.lineNumber,
  );
  const incomplete = names.stopped !== null || lines.stopped !== null;
  if (incomplete) {
    warnings.push(
      names.stopped === 'timeout' || lines.stopped === 'timeout'
        ? 'A repository search timed out, so its results may be incomplete.'
        : 'A repository search matched too much text to list everything. Use a more specific term or a folder.',
    );
  }

  const out = [title];
  if (names.hits.length) {
    out.push(
      `File names containing the text${names.truncated ? ` (first ${names.hits.length})` : ''}:`,
      ...names.hits.map((path) => `- ${path}`),
    );
  }
  const page = matches.slice(startLine - 1, startLine - 1 + PAGE_MATCHES);
  if (page.length) {
    const end = startLine - 1 + page.length;
    const more = end < matches.length;
    out.push(
      `Matching lines ${startLine}–${end} of ${matches.length}${incomplete ? '+' : ''}.${more ? ` Continue at startLine ${end + 1}.` : ''} At most ${MAX_MATCHES_PER_FILE} lines are listed per file; read a file for the rest.`,
      ...page.map((match) => `${match.path}:${match.lineNumber}: ${clip(match.line, needle)}`),
    );
  } else if (matches.length) {
    out.push(`No more matching lines. ${matches.length} were found.`);
  }
  if (!names.hits.length && !matches.length) {
    out.push(
      `Nothing found${incomplete ? ' before the search stopped' : ''}. This covers tracked text files in this repository at that version only. Other repositories, packages, generated or untracked files are not included, so this does not prove the code does not exist.`,
    );
  }
  return { text: out.join('\n'), warnings };
};

export { searchSnapshot };
