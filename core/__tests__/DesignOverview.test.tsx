/**
 * @vitest-environment jsdom
 */

import { expect, test } from 'vite-plus/test';
import { DesignOverview } from '../app/components/walkthrough/DesignOverview.tsx';
import type { WalkthroughDesignOverview } from '../types.ts';
import { renderReact } from './helpers/react.tsx';

const overview: WalkthroughDesignOverview = {
  after: 'The next visible file is selected.',
  before: 'Navigation could skip visible files.',
  goal: 'Keep keyboard traversal predictable.',
  goalSource: 'inferred',
  implementation: [],
};

const labels = (container: HTMLElement) =>
  [...container.querySelectorAll('dt')].map((term) => term.textContent);

test('shows the background first, and only when the overview has one', async () => {
  await using view = await renderReact(
    <DesignOverview
      canOpenEvidence={() => false}
      onOpenEvidence={() => {}}
      overview={{ ...overview, background: 'A seal records which events were captured.' }}
    />,
  );

  expect(labels(view.container)).toEqual(['Background', 'Inferred goal', 'Before', 'After']);
  expect(view.container.querySelector('dd')?.textContent).toBe(
    'A seal records which events were captured.',
  );

  await view.rerender(
    <DesignOverview canOpenEvidence={() => false} onOpenEvidence={() => {}} overview={overview} />,
  );
  expect(labels(view.container)).toEqual(['Inferred goal', 'Before', 'After']);
});
