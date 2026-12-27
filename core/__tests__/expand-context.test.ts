import { expect, test } from 'vite-plus/test';
import { getExpandContextStep, planExpandContext } from '../lib/expand-context.ts';

test('reveals about a screenful per click, within sane bounds', () => {
  expect([856, 200, 4000].map((height) => getExpandContextStep(height, 20))).toEqual([37, 16, 80]);
});

// A 37-line step in an 856px view below a 54px sticky header, with 293 hidden lines.
const request = { all: false, chunked: true, direction: 'down' as const, hiddenLines: 293 };
const geometry = { lineHeight: 20, step: 37, view: { bottom: 910, top: 54 } };

test.each([
  // Below the separator: scroll just enough to show the block plus 5 lines (386 + 37*20 + 100 - 910).
  ['down', {}, { bottom: 386, top: 354 }, { fromEnd: 37, fromStart: 0, scrollDelta: 316 }],
  // Above the separator, already on screen: stay put.
  [
    'up',
    { direction: 'up' },
    { bottom: 92, top: 60 },
    { fromEnd: 0, fromStart: 37, scrollDelta: 0 },
  ],
  // Separator under the sticky header: bring the block's top into view.
  ['under header', {}, { bottom: 40, top: 8 }, { scrollDelta: -14 }],
  // A gap that isn't paged opens whole; taller than the view, so its first line goes to the top.
  [
    'small gap',
    { chunked: false, hiddenLines: 90 },
    { bottom: 471, top: 439 },
    { fromEnd: Infinity, fromStart: 0, scrollDelta: 385 },
  ],
  // Clicking the separator text splits a page across both sides.
  ['both sides', { direction: 'both' }, { bottom: 386, top: 354 }, { fromEnd: 18, fromStart: 19 }],
  [
    'expand all',
    { all: true, direction: 'both' },
    { bottom: 386, top: 354 },
    { fromEnd: Infinity, fromStart: Infinity },
  ],
] as const)('plans %s', (_name, overrides, separator, plan) => {
  expect(planExpandContext({ ...request, ...geometry, ...overrides, separator })).toMatchObject(
    plan,
  );
});
