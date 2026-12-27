import {
  AGENT_BACKENDS,
  AGENT_LABELS,
  normalizeAgentBackend,
  type AgentBackend,
  type AgentNotFoundCode,
} from '../core/config/agents.ts';
import { runAgentLoop, type Conversation } from './agent-loop.ts';
import { buildSchemaReminder, readJsonAnswer } from './agent-shared.ts';
import {
  ANTHROPIC_MODELS,
  createAnthropicClient,
  isAnthropicSignInError,
  startAnthropicConversation,
} from './anthropic.ts';
import {
  isCopilotInstalled,
  isCopilotUnavailableError,
  startCopilotConversation,
} from './copilot.ts';
import { getCommandEnvironment } from './login-shell-environment.ts';

export type AgentOptions = {
  model?: string;
  onProgress?: (phase: import('../core/types.ts').WalkthroughProgressPhase) => void;
  /** The agent answered, but its response could not be used; lets the caller keep it for diagnosis. */
  onUnusableResponse?: (details: { reason: string; response: unknown }) => void;
  timeoutMs?: number;
};

export type RunOptions<T = unknown> = AgentOptions & {
  /** Commands the agent may run while it works, e.g. reading more of the review. */
  commands?: (command: string) => Promise<string>;
  maxSteps?: number;
  /** The JSON Schema the final answer must match; without one the answer is Markdown. */
  schema?: unknown;
  timeoutMessage: string;
  /** Turns the parsed answer into the result, or throws with what the agent should fix. */
  validate?: (answer: unknown) => T;
};

/** What generating a reply needs from an agent: run it and recognise when it can't be reached. */
export type AgentRunner = Pick<Agent, 'id' | 'isNotFoundError' | 'label' | 'notFoundCode' | 'run'>;

export type Agent = {
  id: AgentBackend;
  isNotFoundError: (error: unknown) => boolean;
  label: string;
  models: ReadonlyArray<{ id: string; label: string }>;
  normalizeModel: (value: unknown) => string;
  notFoundCode: AgentNotFoundCode;
  run: <T = unknown>(prompt: string, options: RunOptions<T>) => Promise<T>;
};

const DEFAULT_TIMEOUT_MS = 5 * 60_000;

const readTextAnswer = (answer: string) => {
  if (!answer) throw new Error('The answer was empty.');
  return answer;
};

/** Runs the agent loop over one conversation; every provider's `run` comes down to this. */
export const runConversation = <T>(
  conversation: Conversation,
  prompt: string,
  { commands, maxSteps, schema, timeoutMessage, timeoutMs, validate }: RunOptions<T>,
) =>
  runAgentLoop({
    commands,
    conversation,
    maxSteps,
    prompt: `${prompt}${schema ? buildSchemaReminder(schema) : ''}`,
    readAnswer: (answer) => {
      const parsed = schema ? readJsonAnswer(answer) : readTextAnswer(answer);
      return (validate ? validate(parsed) : parsed) as T;
    },
    timeoutMessage,
    timeoutMs: timeoutMs ?? DEFAULT_TIMEOUT_MS,
  });

const defineAgent = (
  id: AgentBackend,
  {
    start,
    ...implementation
  }: Pick<Agent, 'isNotFoundError' | 'models' | 'normalizeModel'> & {
    start: (model: string) => Conversation;
  },
): Agent => ({
  ...implementation,
  id,
  label: AGENT_LABELS[id],
  notFoundCode: `${id.toUpperCase()}_NOT_FOUND` as AgentNotFoundCode,
  run: async (prompt, options) =>
    runConversation(start(implementation.normalizeModel(options.model)), prompt, options),
});

const normalizeModel = (fallback: string) => (value: unknown) =>
  (typeof value === 'string' && value.trim()) || fallback;

/** The agents, one per model provider. Anthropic uses the API key saved in Codophon, if any. */
export const createAgents = ({
  getAnthropicApiKey,
}: {
  getAnthropicApiKey: () => string | undefined;
}) => {
  const agents: Record<AgentBackend, Agent> = {
    anthropic: defineAgent('anthropic', {
      isNotFoundError: isAnthropicSignInError,
      models: ANTHROPIC_MODELS,
      normalizeModel: normalizeModel(ANTHROPIC_MODELS[0].id),
      start: (model) =>
        startAnthropicConversation(createAnthropicClient(getAnthropicApiKey()), model),
    }),
    copilot: defineAgent('copilot', {
      isNotFoundError: isCopilotUnavailableError,
      models: [],
      // Empty means the model Copilot CLI picks.
      normalizeModel: normalizeModel(''),
      start: (model) => startCopilotConversation(getCommandEnvironment, model),
    }),
  };
  return {
    getAgent: (backend: unknown) => agents[normalizeAgentBackend(backend)],
    listAgents: () => AGENT_BACKENDS.map((id) => agents[id]),
  };
};

/** On first run, prefer Copilot when its CLI is installed. */
export const detectInitialAgentBackend = (): AgentBackend =>
  isCopilotInstalled(process.env) ? 'copilot' : 'anthropic';
