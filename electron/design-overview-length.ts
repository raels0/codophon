// Keeps the walkthrough design overview readable: each field has a word budget the agent is asked
// to follow, and text that still runs over is rewritten by a small model instead of being cut off.

import { oneLine } from './agent-shared.ts';
import type { AgentOptions, AgentRunner } from './agent.ts';

type DesignTextLimit = { chars: number; label: string; words: number };

/** Word budgets for the prompt, and the character caps that enforce them (about 8 characters per word). */
const DESIGN_TEXT_LIMITS = {
  after: { chars: 680, label: 'what the change does now', words: 80 },
  background: { chars: 600, label: 'background for a reader new to this code', words: 70 },
  before: { chars: 480, label: 'how it worked before', words: 55 },
  goal: { chars: 360, label: 'what the change is trying to achieve', words: 40 },
  implementation: { chars: 400, label: 'how one part of the implementation works', words: 45 },
  unchanged: { chars: 360, label: 'important behavior that stays the same', words: 40 },
} as const satisfies Record<string, DesignTextLimit>;

/** Limit for short labels such as implementation and diagram titles. */
const DESIGN_TITLE_CHARS = 120;

const CONDENSE_TIMEOUT_MS = 60_000;
const MIN_SENTENCE_FRACTION = 0.5;

/** Shortens text to `maxChars`, ending at a sentence when that keeps most of it, otherwise at a word. */
const fitDesignText = (value: unknown, maxChars: number) => {
  const text = oneLine(value);
  if (text.length <= maxChars) {
    return text;
  }

  const head = text.slice(0, maxChars);
  const sentenceEnd = Math.max(
    ...['. ', '! ', '? '].map((mark) => head.lastIndexOf(mark)),
    /[.!?]$/.test(head) ? head.length - 1 : -1,
  );
  if (sentenceEnd >= maxChars * MIN_SENTENCE_FRACTION) {
    return head.slice(0, sentenceEnd + 1);
  }
  const wordEnd = head.slice(0, maxChars - 1).lastIndexOf(' ');
  return `${(wordEnd > 0 ? head.slice(0, wordEnd) : head.slice(0, maxChars - 1)).replace(/[\s,;:]+$/, '')}…`;
};

type OverlongField = { key: string; limit: DesignTextLimit; text: string };

const FIELD_KEYS = ['background', 'goal', 'before', 'after', 'unchanged'] as const;

/** Overview fields, from an agent's raw output, that are longer than they may be shown. */
const findOverlongDesignFields = (overview: any): Array<OverlongField> => {
  if (!overview || typeof overview !== 'object') {
    return [];
  }
  const fields: Array<OverlongField> = [];
  for (const key of FIELD_KEYS) {
    const text = oneLine(overview[key]);
    if (text.length > DESIGN_TEXT_LIMITS[key].chars) {
      fields.push({ key, limit: DESIGN_TEXT_LIMITS[key], text });
    }
  }
  const implementation: Array<any> = Array.isArray(overview.implementation)
    ? overview.implementation
    : [];
  implementation.forEach((item, index) => {
    const text = oneLine(item?.description);
    if (text.length > DESIGN_TEXT_LIMITS.implementation.chars) {
      fields.push({
        key: `implementation.${index + 1}`,
        limit: DESIGN_TEXT_LIMITS.implementation,
        text,
      });
    }
  });
  return fields;
};

/** A fast model on the same agent for the rewrite, or the walkthrough's own model when there is none. */
const getCondenseModel = (agentId: AgentRunner['id'], model: string | undefined) => {
  if (agentId === 'claude') {
    return 'haiku';
  }
  if (agentId === 'codex') {
    return 'gpt-5.6-luna';
  }
  if (model?.startsWith('github-copilot/')) {
    return 'github-copilot/claude-haiku-5.5';
  }
  return model;
};

const buildCondensePrompt = (fields: ReadonlyArray<OverlongField>, title: string) =>
  `Rewrite these parts of a pull request overview so that each fits its word limit. Reviewers read them to get oriented before reading code they may not know.
- Keep the meaning, the order of ideas, and the names of the components, types, and settings the text relies on.
- Drop repetition, secondary detail, and hedging first. Use short, plain sentences.
- Do not add anything that is not in the original text.
- Return plain text for each field, without Markdown.
${title ? `\nPull request: ${title}\n` : ''}
${fields
  .map(
    ({ key, limit, text }) =>
      `Field "${key}" (${limit.label}), at most ${limit.words} words:\n${text}`,
  )
  .join('\n\n')}`;

/**
 * Rewrites overview fields that are too long with a small model, so they fit without being cut off.
 * Returns the overview unchanged when nothing is too long or the rewrite fails; display still
 * shortens any remaining long text at a sentence.
 */
const condenseDesignOverview = async (
  overview: any,
  {
    agent,
    model,
    root,
    title,
  }: { agent: AgentRunner; model: string | undefined; root: string; title: string },
) => {
  const fields = findOverlongDesignFields(overview);
  if (fields.length === 0) {
    return overview;
  }

  const schema = {
    additionalProperties: false,
    properties: Object.fromEntries(fields.map(({ key }) => [key, { type: 'string' }])),
    required: fields.map(({ key }) => key),
    type: 'object',
  };
  // Leave out progress and model-fallback callbacks: this pass must not change the visible stage
  // or the model the user selected.
  const options: AgentOptions = {
    fallbackModel: model,
    model: getCondenseModel(agent.id, model),
    timeoutMs: CONDENSE_TIMEOUT_MS,
  };
  let response: any;
  try {
    response = await agent.run(
      root,
      buildCondensePrompt(fields, oneLine(title)),
      schema,
      'design-overview.json',
      'Shortening the design overview timed out.',
      options,
    );
  } catch {
    return overview;
  }

  const condensed = { ...overview };
  const implementation: Array<any> = Array.isArray(overview.implementation)
    ? overview.implementation.map((item: any) => ({ ...item }))
    : [];
  for (const { key, limit } of fields) {
    const text = oneLine(response?.[key]);
    if (!text) {
      continue;
    }
    const fitted = fitDesignText(text, limit.chars);
    const item = /^implementation\.(\d+)$/.exec(key);
    if (item) {
      implementation[Number(item[1]) - 1].description = fitted;
    } else {
      condensed[key] = fitted;
    }
  }
  if (implementation.length > 0) {
    condensed.implementation = implementation;
  }
  return condensed;
};

export {
  DESIGN_TEXT_LIMITS,
  DESIGN_TITLE_CHARS,
  condenseDesignOverview,
  findOverlongDesignFields,
  fitDesignText,
  getCondenseModel,
};
