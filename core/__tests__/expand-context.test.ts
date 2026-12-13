import { expect, test } from 'vite-plus/test';
import { getExpandContextStep, planExpandContext } from '../lib/expand-context.ts';

const view = { bottom: 910, top: 54 };
const request = {
  all: false,
  chunked: true,
  direction: 'down' as const,
  hiddenLines: 293,
  lineHeight: 20,
  step: 37,
  view,
};

test('reveals about a screenful per click, within sane bounds', () => {
  expect(getExpandContextStep(856, 20)).toBe(37);
  expect(getExpandContextStep(200, 20)).toBe(16);
  expect(getExpandContextStep(4000, 20)).toBe(80);
});

test('scrolls down just enough to show lines revealed below the separator', () => {
  const plan = planExpandContext({ ...request, separator: { bottom: 386, top: 354 } });

  expect(plan).toMatchObject({ fromEnd: 37, fromStart: 0 });
  // The block starts at the separator's bottom edge and gets a few lines of
  // context after it: 386 + 37 * 20 + 5 * 20 - 910.
  expect(plan.scrollDelta).toBe(316);
});

test('keeps lines revealed above the separator in place when they already fit', () => {
  const plan = planExpandContext({
    ...request,
    direction: 'up',
    separator: { bottom: 92, top: 60 },
  });

  expect(plan).toMatchObject({ fromEnd: 0, fromStart: 37, scrollDelta: 0 });
});

test('brings the revealed lines into view when the separator is under the sticky header', () => {
  const plan = planExpandContext({ ...request, separator: { bottom: 40, top: 8 } });

  expect(plan.scrollDelta).toBe(-14);
});

test('reveals a small gap in one go and aligns to where the separator was', () => {
  const plan = planExpandContext({
    ...request,
    chunked: false,
    hiddenLines: 90,
    separator: { bottom: 471, top: 439 },
  });

  expect(plan).toMatchObject({ fromEnd: Infinity, fromStart: 0 });
  // 90 lines are taller than the viewport, so the first one goes to the top.
  expect(plan.scrollDelta).toBe(439 - 54);
});

test('splits a page across both sides when the separator text is clicked', () => {
  const plan = planExpandContext({
    ...request,
    direction: 'both',
    separator: { bottom: 386, top: 354 },
  });

  expect(plan).toMatchObject({ fromEnd: 18, fromStart: 19 });
});

test('expands everything for the expand-all control', () => {
  const plan = planExpandContext({
    ...request,
    all: true,
    direction: 'both',
    separator: { bottom: 386, top: 354 },
  });

  expect(plan).toMatchObject({ fromEnd: Infinity, fromStart: Infinity });
});
