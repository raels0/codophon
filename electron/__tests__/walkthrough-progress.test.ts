import { expect, test, vi } from 'vite-plus/test';
import { WalkthroughProgressPhase } from '../../core/lib/walkthrough-progress-phase.ts';
import { createWalkthroughProgressReporter } from '../walkthrough-progress.ts';

test('forwards repeated real progress events while the request is current', () => {
  let destroyed = false;
  let current = true;
  const send = vi.fn();
  const reportProgress = createWalkthroughProgressReporter(
    {
      isDestroyed: () => destroyed,
      send,
    },
    () => current,
  );

  reportProgress(WalkthroughProgressPhase.ResponseReceived);
  reportProgress(WalkthroughProgressPhase.ResponseReceived);

  expect(send.mock.calls).toEqual([
    ['codophon:walkthroughProgress', { phase: WalkthroughProgressPhase.ResponseReceived }],
    ['codophon:walkthroughProgress', { phase: WalkthroughProgressPhase.ResponseReceived }],
  ]);

  destroyed = true;
  reportProgress(WalkthroughProgressPhase.AgentGeneration);
  expect(send).toHaveBeenCalledTimes(2);

  destroyed = false;
  current = false;
  reportProgress(WalkthroughProgressPhase.AgentGeneration);
  expect(send).toHaveBeenCalledTimes(2);
});
