import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { RepositoryState, ReviewAssistantRequest } from '../core/types.ts';
import { getAgentPrompt } from './agent-prompts.ts';
import type { AgentOptions, AgentRunner } from './agent.ts';
import type { ContextRead } from './review-assist-context.ts';
import { createReviewAssistantContext } from './review-assist-context.ts';

const instructions = readFileSync(
  join(import.meta.dirname, 'prompts', 'review-assistant.md'),
  'utf8',
);
const views = new Set(['files', 'changes', 'before', 'after']);

/** A `COMMAND:` is one read in the shape the instructions describe. */
const parseRead = (command: string): ContextRead => {
  let read;
  try {
    read = JSON.parse(command);
  } catch {
    throw new Error('A command must be one read written as a JSON object.');
  }
  if (
    typeof read?.path !== 'string' ||
    typeof read.search !== 'string' ||
    read.search.length > 2000 ||
    !Number.isSafeInteger(read.startLine) ||
    read.startLine < 1 ||
    !views.has(read.view)
  ) {
    throw new Error('A read needs `view`, `path`, `startLine` and `search`, as described.');
  }
  return read;
};

const readReviewAssistantReply = async (
  state: RepositoryState,
  request: ReviewAssistantRequest,
  agent: AgentRunner,
  agentOptions: AgentOptions,
  prompts?: import('../core/config/types.ts').AgentPromptOverrides,
): Promise<import('../core/types.ts').ReviewAssistantResult> => {
  let context;
  try {
    if (!request?.comment?.body?.trim() || request.comment.body.length > 16_000) {
      throw new Error('Ask a question of no more than 16,000 characters.');
    }
    const previousTurns = request.previousTurns === undefined ? [] : request.previousTurns;
    if (
      !Array.isArray(previousTurns) ||
      previousTurns.some(
        (turn) =>
          !turn ||
          typeof turn.question !== 'string' ||
          !turn.question.trim() ||
          typeof turn.reply !== 'string' ||
          !turn.reply.trim(),
      )
    ) {
      throw new Error(
        'The earlier conversation is incomplete. Use Ask on the original note to start again.',
      );
    }
    if (
      previousTurns.reduce((size, turn) => size + turn.question.length + turn.reply.length, 0) >
      64_000
    ) {
      throw new Error(
        'This conversation is too long to send in full. Use Ask on the original note to start a new conversation.',
      );
    }
    context = await createReviewAssistantContext(state, request);
    const source = state.source;
    const description = source.type === 'pull-request' ? source.description || '' : '';
    if (description.length > 6000) context.warn('The PR description was shortened for length.');
    const location = request.comment;
    const overview = [
      '# Reviewer’s question',
      location.body,
      previousTurns.length
        ? `# Earlier conversation\n\n${previousTurns
            .map(
              (turn, index) =>
                `## Exchange ${index + 1}\n\n### Reviewer\n${turn.question}\n\n### Assistant\n${turn.reply}`,
            )
            .join('\n\n')}`
        : '',
      '# Selected location',
      `${location.filePath}${location.lineNumber ? `:${location.startLineNumber || location.lineNumber}–${location.lineNumber}` : ''}${location.side ? ` (${location.side})` : ''}`,
      '# Review',
      source.type === 'pull-request'
        ? `${source.title || 'Pull request'}\n${source.url}`
        : source.type,
      context.summary().version ? `Before → after commits: ${context.summary().version}` : '',
      description
        ? `## Author’s description\n${description.slice(0, 6000)}${description.length > 6000 ? '\n[Description shortened for length.]' : ''}`
        : '',
      request.walkthroughNote
        ? `## Earlier review notes\nWhat to check: ${request.walkthroughNote.context}\nWhy: ${request.walkthroughNote.reason}`
        : '',
    ]
      .filter(Boolean)
      .join('\n\n');
    const values = {
      AGENT_NAME: agent.label,
      ASK_GUIDANCE: getAgentPrompt('ask', prompts),
      REVIEW_MATERIAL: `${overview}\n\n${context.material}\n\n# Context limits\n${
        context
          .summary()
          .warnings.map((warning) => `- ${warning}`)
          .join('\n') || 'All changed files and their text changes are included.'
      }`,
    };
    const reviewContext = context;
    const reply = await agent.run<string>(
      instructions.replace(
        /{{(AGENT_NAME|ASK_GUIDANCE|REVIEW_MATERIAL)}}/g,
        (_placeholder, key) => values[key as keyof typeof values],
      ),
      {
        ...agentOptions,
        commands: async (command) => reviewContext.read(parseRead(command)),
        timeoutMessage: `${agent.label} review reply timed out.`,
      },
    );
    return {
      context: context.summary(),
      reply: reply.replace(/\n{3,}/g, '\n\n').trim(),
      status: 'ready',
    };
  } catch (error) {
    return {
      ...(context ? { context: context.summary() } : {}),
      ...(agent.isNotFoundError(error) ? { code: agent.notFoundCode } : {}),
      reason: error instanceof Error ? error.message : String(error),
      status: 'unavailable',
    };
  }
};

export { readReviewAssistantReply };
