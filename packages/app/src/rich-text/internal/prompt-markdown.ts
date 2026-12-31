import type { ReactElement } from "react";
import type { PromptLanguage } from "./grammar";

export interface PreparedPromptMarkdown {
  markdown: string;
  pills: ReadonlyMap<string, ReactElement>;
}

/** Native sent prompts display file mentions and commands as written. */
export function preparePromptMarkdown(
  _source: string,
  _language: PromptLanguage,
  _id: string,
): PreparedPromptMarkdown | null {
  return null;
}
