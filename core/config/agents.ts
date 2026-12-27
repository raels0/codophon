/**
 * The model providers Codophon's agent can use. Everything that varies by provider (labels,
 * settings keys, error codes, CLI flags) derives from this list.
 */
export const AGENT_BACKENDS = ['anthropic', 'copilot'] as const;

export type AgentBackend = (typeof AGENT_BACKENDS)[number];

/** Reported when a provider can't be reached, e.g. `COPILOT_NOT_FOUND`. */
export type AgentNotFoundCode = `${Uppercase<AgentBackend>}_NOT_FOUND`;

export const DEFAULT_AGENT_BACKEND: AgentBackend = 'anthropic';

export const AGENT_LABELS: Readonly<Record<AgentBackend, string>> = {
  anthropic: 'Claude',
  copilot: 'GitHub Copilot',
};

export const isAgentBackend = (value: unknown): value is AgentBackend =>
  (AGENT_BACKENDS as ReadonlyArray<unknown>).includes(value);

// Earlier versions named the agent CLI; Claude Code always used Anthropic. OpenCode could use
// any provider, so config.ts reads its provider from the saved model.
export const normalizeAgentBackend = (value: unknown): AgentBackend =>
  isAgentBackend(value) ? value : value === 'claude' ? 'anthropic' : DEFAULT_AGENT_BACKEND;

export const isAgentNotFoundCode = (code: unknown): code is AgentNotFoundCode =>
  AGENT_BACKENDS.some((agent) => code === `${agent.toUpperCase()}_NOT_FOUND`);
