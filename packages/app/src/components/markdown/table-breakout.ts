import type { RefObject } from "react";

export {
  MARKDOWN_TABLE_BREAKOUT_WIDTH_VAR,
  MarkdownInTableContext,
  MarkdownTableBreakoutContext,
} from "./table-context";

export function useMarkdownBreakoutWidthVar(
  _ref: RefObject<unknown>,
  _options?: { horizontalInset?: number; subtractPadding?: boolean },
): void {
  // Native tables scroll inside their own horizontal scroll view; no CSS breakout variable.
}
