import { fromMarkdown } from "mdast-util-from-markdown";
import type { Nodes } from "mdast";
import type { ReactElement } from "react";
import { withUnistyles } from "react-native-unistyles";
import { readPromptTokens, type PromptLanguage } from "./grammar";
import { PillView, pillAppearance, type PillAppearance } from "./pill.web";
import { present, type Pill } from "./presentation";

function ReadOnlyPill({ pill, appearance }: { pill: Pill; appearance: PillAppearance }) {
  return <PillView pill={pill} surface="text" appearance={appearance} />;
}
const ThemedPill = withUnistyles(ReadOnlyPill);

/** Replace tokens in prose only. Code, destinations, HTML and existing link labels are literal. */
export function preparePromptMarkdown(source: string, language: PromptLanguage, id: string) {
  const tokens = readPromptTokens(language, source, "sent");
  if (!tokens.length) return null;
  const pills = new Map<string, ReactElement>();
  const parts: string[] = [];
  let cursor = 0;
  let next = 0;
  let prefix = `https://prompt.invalid/${encodeURIComponent(id)}/`;
  while (source.includes(prefix)) prefix += "_";
  function visit(node: Nodes): void {
    if (node.type === "link" || node.type === "linkReference") return;
    if ("children" in node) {
      node.children.forEach(visit);
      return;
    }
    if (node.type !== "text" || !node.position) return;
    const start = node.position.start.offset!;
    const end = node.position.end.offset!;
    while (next < tokens.length && tokens[next]!.start < end) {
      const token = tokens[next++]!;
      if (token.start < start || token.end > end) continue;
      const raw = source.slice(token.start, token.end);
      const url = prefix + token.start;
      const pill = present(token, raw);
      pills.set(url, <ThemedPill pill={pill} uniProps={pillAppearance} />);
      parts.push(source.slice(cursor, token.start), `[pill](${url})`);
      cursor = token.end;
    }
  }
  visit(fromMarkdown(source));
  if (!pills.size) return null;
  parts.push(source.slice(cursor));
  return { markdown: parts.join(""), pills };
}
