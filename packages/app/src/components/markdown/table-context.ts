import { createContext } from "react";

/**
 * CSS custom property published by wide reading surfaces (chat stream, Markdown file preview)
 * with the maximum symmetric width available for wide Markdown tables.
 */
export const MARKDOWN_TABLE_BREAKOUT_WIDTH_VAR = "--paseo-markdown-breakout-width";

/** True inside surfaces whose reading column is centered with blank margins around it. */
export const MarkdownTableBreakoutContext = createContext(false);

/** True inside a rendered Markdown table so inline links do not collapse column min-content. */
export const MarkdownInTableContext = createContext(false);
