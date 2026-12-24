import { useEffect, useState } from 'react';
import { WalkthroughProgressPhase } from '../../../lib/walkthrough-progress-phase.ts';

export const walkthroughResponseLabels = [
  'Building walkthrough…',
  'Composing walkthrough…',
  'Writing walkthrough…',
  'Assembling walkthrough…',
  'Creating walkthrough…',
  'Producing walkthrough…',
] as const;

export const nextWalkthroughResponseLabelIndex = (current: number) =>
  (current + 1) % walkthroughResponseLabels.length;

const TIMER_THRESHOLD_SECONDS = 3;

const getProgressLabel = (phase: WalkthroughProgressPhase | null, responseLabelIndex: number) => {
  switch (phase) {
    case null:
      return 'Generating walkthrough…';
    case WalkthroughProgressPhase.AgentGeneration:
      return 'Analyzing changes…';
    case WalkthroughProgressPhase.ResponseReceived:
      return walkthroughResponseLabels[
        Math.abs(responseLabelIndex) % walkthroughResponseLabels.length
      ];
    default: {
      // A new phase must get a label here.
      const unhandled: never = phase;
      return unhandled;
    }
  }
};

export function WalkthroughProgress({
  phase,
  responseLabelIndex,
  startedAt,
}: {
  phase: WalkthroughProgressPhase | null;
  responseLabelIndex: number;
  /** When the current stage began. Kept by the caller so switching views does not restart it. */
  startedAt: number;
}) {
  const [now, setNow] = useState(Date.now);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 250);
    return () => window.clearInterval(timer);
  }, []);

  const elapsedSeconds = Math.max(0, Math.floor((now - startedAt) / 1000));
  const showTimer = elapsedSeconds >= TIMER_THRESHOLD_SECONDS;
  const label = getProgressLabel(phase, responseLabelIndex);

  return (
    <span aria-live="polite" className="walkthrough-progress" role="status">
      <span className="walkthrough-progress-label">{label}</span>
      <span
        aria-hidden={!showTimer}
        className={`walkthrough-progress-timer${showTimer ? ' visible' : ''}`}
      >
        {showTimer ? `${elapsedSeconds}s` : '0s'}
      </span>
    </span>
  );
}
