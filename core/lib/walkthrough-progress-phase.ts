/**
 * Stages an agent reports while it generates a walkthrough. The main process sends these values to
 * the renderer over IPC, so use these names instead of spelling the strings out.
 */
export const WalkthroughProgressPhase = {
  /** The agent is reading the change and writing its reply. */
  AgentGeneration: 'agent-generation',
  /** The agent's reply has arrived and Codophon is turning it into a walkthrough. */
  ResponseReceived: 'response-received',
} as const;

export type WalkthroughProgressPhase =
  (typeof WalkthroughProgressPhase)[keyof typeof WalkthroughProgressPhase];

const phases: ReadonlyArray<unknown> = Object.values(WalkthroughProgressPhase);

/** Checks a phase received over IPC before the renderer trusts it. */
export const isWalkthroughProgressPhase = (value: unknown): value is WalkthroughProgressPhase =>
  phases.includes(value);
