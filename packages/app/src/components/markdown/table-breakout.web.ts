import { useLayoutEffect, type RefObject } from "react";
import { MARKDOWN_TABLE_BREAKOUT_WIDTH_VAR } from "./table-context";

export {
  MARKDOWN_TABLE_BREAKOUT_WIDTH_VAR,
  MarkdownInTableContext,
  MarkdownTableBreakoutContext,
} from "./table-context";

function readAvailableBreakoutWidth(
  element: HTMLElement,
  horizontalInset: number,
  subtractPadding: boolean,
): number {
  let width = element.getBoundingClientRect().width;
  if (width <= 0) return 0;
  if (subtractPadding) {
    const computed = window.getComputedStyle(element);
    width -=
      (Number.parseFloat(computed.paddingLeft) || 0) +
      (Number.parseFloat(computed.paddingRight) || 0);
  }
  return Math.max(0, Math.floor(width - horizontalInset));
}

/**
 * Publishes `--paseo-markdown-breakout-width` on a wide container element as it resizes,
 * without triggering React re-renders in descendant Markdown rows.
 */
export function useMarkdownBreakoutWidthVar(
  ref: RefObject<unknown>,
  options?: { horizontalInset?: number; subtractPadding?: boolean },
): void {
  const horizontalInset = options?.horizontalInset ?? 0;
  const subtractPadding = options?.subtractPadding ?? false;

  useLayoutEffect(() => {
    const node = ref.current;
    if (!(node instanceof HTMLElement)) return;

    let lastPx = -1;
    const sync = () => {
      const nextPx = readAvailableBreakoutWidth(node, horizontalInset, subtractPadding);
      // Hidden retained tabs report 0px; keep the last valid width until visible again.
      if (nextPx <= 0 || nextPx === lastPx) return;
      lastPx = nextPx;
      node.style.setProperty(MARKDOWN_TABLE_BREAKOUT_WIDTH_VAR, `${nextPx}px`);
    };

    sync();
    if (typeof ResizeObserver === "undefined") {
      return () => {
        node.style.removeProperty(MARKDOWN_TABLE_BREAKOUT_WIDTH_VAR);
      };
    }

    const observer = new ResizeObserver(sync);
    observer.observe(node);
    return () => {
      observer.disconnect();
      node.style.removeProperty(MARKDOWN_TABLE_BREAKOUT_WIDTH_VAR);
    };
  }, [horizontalInset, ref, subtractPadding]);
}
