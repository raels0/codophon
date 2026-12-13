export type ExpandContextDirection = 'up' | 'down' | 'both';

interface VerticalSpan {
  bottom: number;
  top: number;
}

// Context lines left visible below the revealed block, so the reader keeps
// their place relative to what they were already looking at.
export const expandContextOverlapLines = 5;
const minExpandContextLines = 16;
const maxExpandContextLines = 80;

// One screenful of unchanged lines per click, calibrated to the viewport
// instead of a fixed count. `viewportHeight` excludes the sticky file header.
export function getExpandContextStep(viewportHeight: number, lineHeight: number) {
  const visibleLines = Math.floor(viewportHeight / Math.max(lineHeight, 1));
  return Math.min(
    maxExpandContextLines,
    Math.max(minExpandContextLines, visibleLines - expandContextOverlapLines),
  );
}

export interface ExpandContextRequest {
  // The "Expand all" control or shift-click: reveal the whole gap on both sides.
  all: boolean;
  // Small gaps have a single control that reveals the whole gap; larger ones
  // are paged by `step`.
  chunked: boolean;
  direction: ExpandContextDirection;
  // Hidden lines in the gap, or null when the viewer does not know the count.
  hiddenLines: number | null;
  lineHeight: number;
  separator: VerticalSpan;
  step: number;
  view: VerticalSpan;
}

export interface ExpandContextPlan {
  // Lines to reveal after the previous hunk and before the next hunk;
  // Infinity reveals everything that is hidden on that side.
  fromEnd: number;
  fromStart: number;
  // How far to scroll (positive scrolls down) to keep the revealed lines on screen.
  scrollDelta: number;
}

export function planExpandContext({
  all,
  chunked,
  direction,
  hiddenLines,
  lineHeight,
  separator,
  step,
  view,
}: ExpandContextRequest): ExpandContextPlan {
  const wholeGap = all || !chunked;
  const lines = wholeGap ? (hiddenLines ?? step) : Math.min(step, hiddenLines ?? step);
  const sides = all ? 'both' : direction;
  const before = sides === 'down' ? 0 : sides === 'up' ? lines : Math.ceil(lines / 2);
  const after = sides === 'up' ? 0 : sides === 'down' ? lines : Math.floor(lines / 2);

  // Lines revealed before the separator grow down from its top; lines after
  // it grow down from its bottom. Together they form one block on screen,
  // unless they use up the gap and the separator disappears.
  const clearsGap = hiddenLines !== null && lines >= hiddenLines;
  const block = clearsGap
    ? { bottom: separator.top + lines * lineHeight, top: separator.top }
    : {
        bottom: (after > 0 ? separator.bottom : separator.top) + (before + after) * lineHeight,
        top: before > 0 ? separator.top : separator.bottom,
      };

  return {
    fromEnd: wholeGap && after > 0 ? Infinity : after,
    fromStart: wholeGap && before > 0 ? Infinity : before,
    scrollDelta: getScrollDelta(
      { bottom: block.bottom + expandContextOverlapLines * lineHeight, top: block.top },
      view,
    ),
  };
}

// Scrolls only as far as needed to show the block, never past its first line.
function getScrollDelta(block: VerticalSpan, view: VerticalSpan) {
  if (block.top < view.top || block.bottom - block.top >= view.bottom - view.top) {
    return block.top - view.top;
  }
  return Math.max(block.bottom - view.bottom, 0);
}
