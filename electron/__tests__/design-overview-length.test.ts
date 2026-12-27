import { expect, test } from 'vite-plus/test';
import { fitDesignText } from '../design-overview-length.ts';

test('keeps text that fits, collapsing whitespace', () => {
  expect(fitDesignText('  Retries   stop\n after three attempts. ', 100)).toBe(
    'Retries stop after three attempts.',
  );
});

test('shortens long text at the last sentence that fits instead of cutting mid-sentence', () => {
  const text =
    'The runner now validates the request first. It then streams each turn and records faults. Finally it commits the manifest.';

  expect(fitDesignText(text, 95)).toBe(
    'The runner now validates the request first. It then streams each turn and records faults.',
  );
});

test('falls back to a word boundary with an ellipsis when no sentence ends early enough', () => {
  const fitted = fitDesignText(
    'The runner validates each request against the shared endpoint policy before streaming turns',
    40,
  );

  expect(fitted).toBe('The runner validates each request…');
  expect(fitted.length).toBeLessThanOrEqual(40);
});
