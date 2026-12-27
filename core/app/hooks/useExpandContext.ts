import type { CodeViewHandle } from '@pierre/diffs/react';
import { useEffect, type RefObject } from 'react';
import type { ReviewAnnotationMetadata } from '../../lib/app-types.ts';
import {
  getExpandContextStep,
  planExpandContext,
  type ExpandContextDirection,
} from '../../lib/expand-context.ts';

const expandingAttribute = 'data-codophon-expanding';
// Patch-only diffs fetch the full file first; stop waiting after about four seconds.
const settleFrameLimit = 240;

interface ExpandTarget {
  all: boolean;
  chunked: boolean;
  direction: ExpandContextDirection;
  hiddenLines: number | null;
  hunkIndex: number;
  separator: HTMLElement;
}

// Mirrors how the viewer resolves a click on a hunk separator's controls.
function readExpandTarget(event: MouseEvent): ExpandTarget | null {
  let control: HTMLElement | null = null;
  for (const node of event.composedPath()) {
    // oxlint-disable-next-line @nkzw/no-instanceof
    if (!(node instanceof HTMLElement)) {
      continue;
    }
    if (!control) {
      if (node.hasAttribute('data-expand-button') || node.hasAttribute('data-unmodified-lines')) {
        control = node;
      }
      continue;
    }
    const index = node.getAttribute('data-expand-index');
    if (index === null || Number.isNaN(Number(index))) {
      continue;
    }
    const hidden = /^\d+/.exec(
      node.querySelector('[data-unmodified-lines]')?.textContent?.trim() ?? '',
    );
    return {
      all: control.hasAttribute('data-expand-all-button') || event.shiftKey,
      chunked: node.querySelector('[data-expand-all-button]') !== null,
      direction: control.hasAttribute('data-expand-up')
        ? 'up'
        : control.hasAttribute('data-expand-down')
          ? 'down'
          : 'both',
      hiddenLines: hidden ? Number(hidden[0]) : null,
      hunkIndex: Number(index),
      separator: node,
    };
  }
  return null;
}

// Replaces the viewer's fixed-size "expand context" step with about one
// screenful per click, and keeps the revealed lines on screen: the viewer
// otherwise anchors the content below the separator, which hides lines that
// were revealed above the viewport.
export function useExpandContext({
  codeViewRef,
  container,
  headerHeight,
  lineHeight,
}: {
  codeViewRef: RefObject<CodeViewHandle<ReviewAnnotationMetadata, undefined> | null>;
  container: HTMLElement | null;
  headerHeight: number;
  lineHeight: number;
}) {
  useEffect(() => {
    if (!container) {
      return;
    }

    const expandingHosts = new Set<HTMLElement>();
    const cancelWaiting = new Set<() => void>();

    const handleClick = (event: MouseEvent) => {
      const target = readExpandTarget(event);
      const handle = codeViewRef.current;
      const viewer = handle?.getInstance();
      if (!target || !handle || !viewer) {
        return;
      }
      const path = event.composedPath();
      const item = viewer.getRenderedItems().find((rendered) => path.includes(rendered.element));
      if (item?.type !== 'diff') {
        return;
      }

      // Everything below runs instead of the viewer's own handler.
      event.stopPropagation();
      const host = item.element;
      if (expandingHosts.has(host)) {
        return;
      }

      const containerTop = container.getBoundingClientRect().top;
      const separatorRect = target.separator.getBoundingClientRect();
      const plan = planExpandContext({
        all: target.all,
        chunked: target.chunked,
        direction: target.direction,
        hiddenLines: target.hiddenLines,
        lineHeight,
        separator: {
          bottom: separatorRect.bottom - containerTop,
          top: separatorRect.top - containerTop,
        },
        step: getExpandContextStep(container.clientHeight - headerHeight, lineHeight),
        view: { bottom: container.clientHeight, top: headerHeight },
      });

      const startScrollTop = viewer.getScrollTop();
      const startScrollHeight = viewer.getScrollHeight();
      const needsFileLoad = item.item.fileDiff?.isPartial === true;
      const scrollToPlannedTop = () => {
        // `position` targets are resolved below the sticky file header.
        handle.scrollTo({
          behavior: 'instant',
          position: startScrollTop + plan.scrollDelta + headerHeight,
          type: 'position',
        });
      };

      if (plan.fromStart > 0) {
        item.instance.expandHunk(target.hunkIndex, 'up', plan.fromStart);
      }
      if (plan.fromEnd > 0) {
        item.instance.expandHunk(target.hunkIndex, 'down', plan.fromEnd);
      }

      host.setAttribute(expandingAttribute, '');
      expandingHosts.add(host);
      if (!needsFileLoad) {
        scrollToPlannedTop();
      }

      // The lines appear once the layout grows, which for a patch-only diff
      // waits for the file contents. Scroll then, unless the reader scrolled
      // away in the meantime.
      let frame = 0;
      let waitedFrames = 0;
      const stopWaiting = () => {
        cancelAnimationFrame(frame);
        cancelWaiting.delete(stopWaiting);
        expandingHosts.delete(host);
        host.removeAttribute(expandingAttribute);
      };
      const wait = () => {
        const revealed = viewer.getScrollHeight() !== startScrollHeight;
        if (revealed && needsFileLoad) {
          scrollToPlannedTop();
        }
        const scrolledAway = needsFileLoad && viewer.getScrollTop() !== startScrollTop;
        if (revealed || scrolledAway || ++waitedFrames >= settleFrameLimit) {
          stopWaiting();
          return;
        }
        frame = requestAnimationFrame(wait);
      };
      cancelWaiting.add(stopWaiting);
      frame = requestAnimationFrame(wait);
    };

    container.addEventListener('click', handleClick, true);
    return () => {
      container.removeEventListener('click', handleClick, true);
      for (const stopWaiting of cancelWaiting) {
        stopWaiting();
      }
    };
  }, [codeViewRef, container, headerHeight, lineHeight]);
}
