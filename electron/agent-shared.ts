import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, join } from 'node:path';

// Provider-neutral helpers for the agent and the CLIs Codophon runs.

const oneLine = (value: unknown, fallback: string = '') =>
  (typeof value === 'string' ? value : fallback).replace(/\s+/g, ' ').trim();

const truncate = (value: string, maxLength: number) => {
  if (value.length <= maxLength) {
    return value;
  }

  return `${value.slice(0, maxLength)}\n...[truncated]`;
};

const cleanText = (value: unknown, fallback: string = '') =>
  oneLine(value, fallback).replace(/\s*\.{3}\[truncated]$/i, '');

const normalizeEnum = <T>(value: unknown, allowed: ReadonlySet<T>, fallback: T) =>
  allowed.has(value as T) ? (value as T) : fallback;

const schemaRequiredFields = (schema: unknown): ReadonlyArray<string> => {
  const required = (schema as { required?: unknown } | null)?.required;
  return Array.isArray(required) ? required.filter((field) => typeof field === 'string') : [];
};

const buildSchemaReminder = (schema: unknown): string => {
  const required = schemaRequiredFields(schema);
  const requiredInstruction = required.length
    ? ` It must include the field${required.length === 1 ? '' : 's'} ${required
        .map((field) => `\`${field}\``)
        .join(', ')}.`
    : '';
  return `\n\nYour final answer must be a single JSON object.${requiredInstruction} Do not include any prose outside the JSON. Follow this JSON Schema exactly:\n${JSON.stringify(schema)}`;
};

/** The JSON object a final answer consists of, bare or fenced; each caller checks its fields. */
const readJsonAnswer = (answer: string): unknown => {
  // Only a fence around the whole answer; strings inside the JSON can contain fences too.
  const text = /^```(?:json)?\s*([\s\S]*?)```$/i.exec(answer.trim())?.[1] ?? answer;
  let value;
  try {
    value = JSON.parse(text);
  } catch (error) {
    throw new Error(`The answer is not valid JSON: ${(error as Error).message}.`);
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('The answer must be a single JSON object.');
  }
  return value;
};

const isExecutableFile = (path: string) => {
  try {
    return statSync(path).isFile() && (accessSync(path, constants.X_OK), true);
  } catch {
    return false;
  }
};

const getExecutableNames = (command: string) => {
  if (process.platform !== 'win32') {
    return [command];
  }

  const extensions = (process.env.PATHEXT || '.EXE;.CMD;.BAT;.COM').split(';').filter(Boolean);
  return [command, ...extensions.map((extension) => `${command}${extension.toLowerCase()}`)];
};

const findExecutableOnPath = (command: string, path = process.env.PATH) => {
  if (!path) {
    return null;
  }

  for (const directory of path.split(delimiter)) {
    if (!directory) {
      continue;
    }

    for (const executable of getExecutableNames(command)) {
      const candidate = join(directory, executable);
      if (isExecutableFile(candidate)) {
        return candidate;
      }
    }
  }

  return null;
};

export {
  buildSchemaReminder,
  cleanText,
  findExecutableOnPath,
  isExecutableFile,
  normalizeEnum,
  oneLine,
  readJsonAnswer,
  truncate,
};
