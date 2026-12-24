import { Parser } from "htmlparser2";
import { fromMarkdown, type Options } from "mdast-util-from-markdown";
import { gfmTableFromMarkdown } from "mdast-util-gfm-table";
import { gfmTable } from "micromark-extension-gfm-table";
import { decodeString } from "micromark-util-decode-string";
import type { Nodes, Root } from "mdast";
import { isOffsetInRanges, scanMarkdownMath, type MathRange } from "./math";

/** Line break marker emitted inside GFM table cells so md4c keeps the row intact. */
export const TABLE_CELL_LINE_BREAK = "\u2028";
export const CELL_LINE_BREAK = ` ${TABLE_CELL_LINE_BREAK} `;
const GFM_TABLE_OPTIONS = {
  extensions: [gfmTable()],
  mdastExtensions: [gfmTableFromMarkdown()],
};
const GFM_TABLE_NO_HTML_OPTIONS = {
  extensions: [gfmTable(), { disable: { null: ["htmlFlow", "htmlText"] } }],
  mdastExtensions: [gfmTableFromMarkdown()],
};

interface TextRange {
  start: number;
  end: number;
}

interface TableCellRange extends TextRange {
  contentStart: number;
  contentEnd: number;
}

const ATTRIBUTE = String.raw`\s+[A-Za-z_:][\w.:-]*(?:\s*=\s*(?:[^\s"'=<>\x60]+|'[^']*'|"[^"]*"))?`;
const TAG = String.raw`<(?:[A-Za-z][A-Za-z0-9-]*(?:${ATTRIBUTE})*\s*\/?|\/[A-Za-z][A-Za-z0-9-]*\s*)>`;
const HTML = new RegExp(
  String.raw`(?<!\\)(?:<!--[\s\S]*?-->|<code\b[^>]*>[\s\S]*?<\/code\s*>|<summary\b[^>]*>[\s\S]*?<\/summary\s*>|${TAG})`,
  "gi",
);
// Every rewrite below is a match of `HTML`, so a source without one of these openers is unchanged.
const MAY_CONTAIN_HTML = /<(?:!--|\/?[A-Za-z])/;
/** A named, decimal or hexadecimal character reference, as regex source. */
export const CHARACTER_REFERENCE = String.raw`&(?:#(?:[xX][\da-fA-F]+|\d+)|[a-zA-Z][a-zA-Z\d]+);`;
const CHARACTER_REFERENCES = new RegExp(CHARACTER_REFERENCE, "g");
const BLOCK_TAGS = new Set([
  "div",
  "p",
  "table",
  "tr",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "section",
  "article",
  "ul",
  "ol",
  "li",
  "blockquote",
  "pre",
]);
const EMPHASIS: Readonly<Record<string, string>> = { b: "**", strong: "**", i: "*", em: "*" };

export type ParseMarkdown = (source: string, options?: Options) => Root;

/** Convert comment HTML to Markdown while preserving the original spelling of code. */
export function normalizeMarkdownHtml(source: string, parse: ParseMarkdown = fromMarkdown): string {
  if (!MAY_CONTAIN_HTML.test(source)) return source;
  const htmlRanges: TextRange[] = [];
  function findHtml(node: Nodes) {
    if (node.type === "html" && node.position) {
      htmlRanges.push({ start: node.position.start.offset!, end: node.position.end.offset! });
    } else if ("children" in node) node.children.forEach(findHtml);
  }
  findHtml(parse(source, GFM_TABLE_OPTIONS));
  if (htmlRanges.length === 0) return source;
  const codeRanges: TextRange[] = [];
  const tree = parse(source, GFM_TABLE_NO_HTML_OPTIONS);
  function protectCode(node: Nodes) {
    if (node.type === "code" || node.type === "inlineCode") {
      const range = nodeRange(node);
      if (range) codeRanges.push(range);
    } else if ("children" in node) node.children.forEach(protectCode);
  }
  protectCode(tree);
  const mathRanges = scanMarkdownMath(source);
  const protectedRanges = mergeRanges(codeRanges, mathRanges);
  const cells = collectTableCells(tree, source);
  // A wrapper sharing the header line can hide the table until HTML normalization.
  // Keep offsets stable so conversion still reads the original cell and code spelling.
  const masked = source.includes("|") ? maskTableWrappers(source, protectedRanges, cells) : source;
  const tableCellRanges =
    masked === source ? cells : collectTableCells(parse(masked, GFM_TABLE_NO_HTML_OPTIONS), source);
  const links: (string | undefined)[] = [];
  let previousTag: { name: string; end: number } | null = null;
  const convert = (raw: string, offset: number): string => {
    if (isOffsetInRanges(offset, protectedRanges)) return raw;
    if (raw.startsWith("<!--")) return "";
    const cell = findRange(tableCellRanges, offset);
    const summary = /^<summary\b[^>]*>([\s\S]*?)<\/summary\s*>$/i.exec(raw);
    if (summary) return markdownSummary(summary[1], source, raw, offset, cell, parse);
    const code = /^<code\b[^>]*>([\s\S]*?)<\/code\s*>$/i.exec(raw);
    if (code) return markdownCode(code[1], cell !== null);
    const closing = raw.startsWith("</");
    const name = /^<\/?([\w-]+)/.exec(raw)?.[1].toLowerCase() ?? "";
    const startsAfterBoundary = isAfterBlockBoundary(source, previousTag, offset, cell);
    previousTag = { name, end: offset + raw.length };
    if (EMPHASIS[name]) return EMPHASIS[name];
    const boundary = layoutBoundary(name, source, raw, offset, closing, startsAfterBoundary, cell);
    if (boundary !== null) return boundary;
    if (name === "a") return markdownAnchor(raw, closing, links);
    if (name === "img" && !closing) return markdownImage(raw, cell !== null);
    return "";
  };
  let result = "";
  let cursor = 0;
  for (const range of htmlRanges) {
    if (range.start < cursor) continue;
    result += source.slice(cursor, range.start);
    const cell = findRange(tableCellRanges, range.start);
    const sliceEnd = cell ? cell.contentEnd : source.length;
    // Inline HTML code has separate opening/closing AST nodes. Convert the pair
    // together so its contents keep backslashes and get a safe backtick delimiter.
    const paired = /^<(code|summary)\b[^>]*>[\s\S]*?<\/\1\s*>/i.exec(
      source.slice(range.start, sliceEnd),
    );
    const end = paired ? Math.max(range.end, range.start + paired[0].length) : range.end;
    result += source
      .slice(range.start, end)
      .replace(HTML, (raw, offset) => convert(raw, range.start + offset));
    cursor = end;
  }
  return result + source.slice(cursor);
}

function nodeRange(node: Nodes): TextRange | null {
  const start = node.position?.start.offset;
  const end = node.position?.end.offset;
  return start !== undefined && end !== undefined ? { start, end } : null;
}

function collectTableCells(tree: Nodes, source: string): TableCellRange[] {
  const ranges: TableCellRange[] = [];
  function visit(node: Nodes) {
    if (node.type === "table") {
      const columns = node.children[0]?.children.length ?? 0;
      for (const row of node.children) {
        if (isStandaloneWrapper(row, source)) break;
        for (const [index, cell] of row.children.entries()) {
          const range = tableCellRange(cell);
          if (!range) continue;
          // A wrapper after the final pipe can look like an extra GFM cell.
          if (
            index >= columns &&
            isClosingWrapper(source.slice(range.contentStart, range.contentEnd))
          ) {
            break;
          }
          ranges.push(range);
        }
      }
    } else if ("children" in node) node.children.forEach(visit);
  }
  visit(tree);
  return ranges;
}

function isClosingWrapper(text: string): boolean {
  return /^(?:\s*<\/(?:summary|details|div|p|section|article|blockquote|pre|table|tr|h[1-6]|ul|ol|li)\s*>)+\s*$/i.test(
    text,
  );
}

function isStandaloneWrapper(node: Nodes, source: string): boolean {
  if (node.type !== "tableRow") return false;
  const range = nodeRange(node);
  if (!range) return false;
  const rowText = source.slice(range.start, range.end);
  return (
    !rowText.includes("|") &&
    (/^\s*<details\b[^>]*>\s*$/i.test(rowText) || isClosingWrapper(rowText))
  );
}

function tableCellRange(node: Nodes): TableCellRange | null {
  if (node.type !== "tableCell") return null;
  const range = nodeRange(node);
  const contentStart = node.children[0]?.position?.start.offset;
  const contentEnd = node.children.at(-1)?.position?.end.offset;
  if (!range || contentStart === undefined || contentEnd === undefined) return null;
  return { ...range, contentStart, contentEnd };
}

function isAfterBlockBoundary(
  source: string,
  previousTag: { name: string; end: number } | null,
  offset: number,
  cell: TableCellRange | null,
): boolean {
  // Each gap is inspected once, rather than searching the complete prefix
  // for a preceding tag on every table row or nested block.
  const scopeStart = cell ? cell.contentStart : 0;
  const sameScopePrev = previousTag && previousTag.end >= scopeStart ? previousTag : null;
  if (sameScopePrev) {
    return (
      BLOCK_TAGS.has(sameScopePrev.name) && /^\s*$/.test(source.slice(sameScopePrev.end, offset))
    );
  }
  return /^\s*$/.test(source.slice(scopeStart, offset));
}

function markdownSummary(
  inner: string,
  source: string,
  raw: string,
  offset: number,
  cell: TableCellRange | null,
  parse: ParseMarkdown,
): string {
  const title = normalizeMarkdownHtml(inner, parse).trim();
  // A summary is one bold paragraph, even when its HTML title uses headings
  // or several block wrappers. Slice AST blocks so inline code stays literal.
  const inline = parse(title)
    .children.map(({ position }) => title.slice(position!.start.offset!, position!.end.offset!))
    .join(" ");
  if (!cell) return `**${inline}**\n\n`;
  const singleLine = inline.replace(/\s*(?:\r\n?|\n)\s*/g, CELL_LINE_BREAK);
  const trailing = blockBoundary(
    source,
    raw,
    offset,
    true,
    false,
    cell.contentEnd,
    CELL_LINE_BREAK,
    true,
  );
  return `**${singleLine}**${trailing}`;
}

function markdownCode(inner: string, inTableCell: boolean): string {
  const decoded = inner.replace(CHARACTER_REFERENCES, (entity) => decodeString(entity));
  return inlineCode(inTableCell ? decoded.replace(/\r\n?|\n/g, " ") : decoded);
}

function markdownImage(raw: string, inTableCell: boolean): string {
  const { src, alt = "" } = attributes(raw);
  const safeAlt = inTableCell ? alt.replace(/\r\n?|\n/g, " ") : alt;
  return src ? `![${safeAlt.replace(/[[\]\\]/g, "\\$&")}](<${markdownUrl(src)}>)` : safeAlt;
}

function findRange<T extends TextRange>(ranges: readonly T[], offset: number): T | null {
  let low = 0;
  let high = ranges.length - 1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    const range = ranges[mid]!;
    if (offset < range.start) high = mid - 1;
    else if (offset >= range.end) low = mid + 1;
    else return range;
  }
  return null;
}

function attributes(tag: string): Record<string, string> {
  let result: Record<string, string> = {};
  const parser = new Parser({
    onopentag: (_name, value) => {
      result = value;
    },
  });
  parser.end(tag);
  return result;
}

function markdownUrl(url: string): string {
  return url.replace(/[<>\r\n]/g, (character) => encodeURIComponent(character));
}

function inlineCode(content: string): string {
  const runs = content.match(/`+/g) ?? [];
  const marker = "`".repeat(Math.max(0, ...runs.map((run) => run.length)) + 1);
  const padding = content.startsWith("`") || content.endsWith("`") ? " " : "";
  return `${marker}${padding}${content}${padding}${marker}`;
}

function markdownAnchor(raw: string, closing: boolean, links: (string | undefined)[]): string {
  if (closing) {
    const href = links.pop();
    return href === undefined ? "" : `](<${markdownUrl(href)}>)`;
  }
  const { href } = attributes(raw);
  links.push(href);
  return href === undefined ? "" : "[";
}

function blockBoundary(
  source: string,
  raw: string,
  offset: number,
  closing: boolean,
  startsAfterBoundary: boolean,
  scopeEnd: number,
  separator: string,
  inTableCell: boolean,
): string {
  if (closing) {
    const following = source.slice(offset + raw.length, scopeEnd);
    if (/^\s*$/.test(following) || following.startsWith("\n\n")) return "";
    const nextClosingTag = /^\s*<\/([\w-]+)/.exec(following);
    if (nextClosingTag) {
      const nextName = nextClosingTag[1].toLowerCase();
      if (BLOCK_TAGS.has(nextName) || (inTableCell && nextName === "details")) return "";
    }
  } else if (startsAfterBoundary) {
    return "";
  }
  return separator;
}

function layoutBoundary(
  name: string,
  source: string,
  raw: string,
  offset: number,
  closing: boolean,
  startsAfterBoundary: boolean,
  cell: TableCellRange | null,
): string | null {
  const scopeStart = cell ? cell.contentStart : 0;
  const scopeEnd = cell ? cell.contentEnd : source.length;
  const blockSeparator = cell ? CELL_LINE_BREAK : "\n\n";
  if (name === "br") {
    if (closing) return "";
    return cell ? CELL_LINE_BREAK : "  \n";
  }
  if (name === "summary") {
    if (!closing) return "**";
    if (!cell) return "**\n\n";
    const trailing = blockBoundary(
      source,
      raw,
      offset,
      true,
      false,
      scopeEnd,
      CELL_LINE_BREAK,
      true,
    );
    return `**${trailing}`;
  }
  if (name === "details") {
    if (closing) {
      return offset + raw.length >= scopeEnd ? "" : blockSeparator;
    }
    return offset <= scopeStart ? "" : blockSeparator;
  }
  if (BLOCK_TAGS.has(name)) {
    return blockBoundary(
      source,
      raw,
      offset,
      closing,
      startsAfterBoundary,
      scopeEnd,
      blockSeparator,
      cell !== null,
    );
  }
  if ((name === "td" || name === "th") && closing)
    return /^<t[dh]\b/i.test(source.slice(offset + raw.length, scopeEnd)) ? " " : "";
  return null;
}

function hasNonWhitespaceAfterNewline(value: string): boolean {
  const lastNewline = value.lastIndexOf("\n");
  return /[^\s]/.test(lastNewline === -1 ? value : value.slice(lastNewline + 1));
}

function isTableWrapperTag(raw: string, inCode: boolean): boolean {
  if (inCode) return false;
  if (raw.startsWith("<!--")) return true;
  const name = /^<\/?([A-Za-z][A-Za-z0-9-]*)/.exec(raw)?.[1].toLowerCase();
  return name === "summary" || name === "details" || (name !== undefined && BLOCK_TAGS.has(name));
}

function createRangeCursor(ranges: readonly TextRange[]): (offset: number) => boolean {
  let index = 0;
  return (offset) => {
    while (index < ranges.length && ranges[index].end <= offset) index++;
    return index < ranges.length && offset >= ranges[index].start;
  };
}

function maskTableWrappers(
  source: string,
  codeRanges: readonly TextRange[],
  cells: readonly TableCellRange[],
): string {
  let cursor = 0;
  const isCodeAt = createRangeCursor(codeRanges);
  const isCellAt = createRangeCursor(cells);
  let lineHasPrefixText = false;
  // Advance line/code state monotonically in a single forward pass so large single-line HTML tables stay O(n)
  // while nested leading wrappers (e.g. `<details><summary>Results</summary><div>| A | B |`) follow
  // line breaks introduced by earlier masked tags.
  return source.replace(HTML, (raw, offset: number) => {
    for (let index = cursor; index < offset; index++) {
      const code = source.charCodeAt(index);
      if (code === 10) lineHasPrefixText = false;
      else if (code !== 32 && code !== 9 && code !== 13) lineHasPrefixText = true;
    }
    cursor = offset + raw.length;
    const inCode = isCodeAt(offset);
    const inCell = isCellAt(offset);
    if (!isTableWrapperTag(raw, inCode) || inCell) {
      if (inCode || /^<code\b/i.test(raw)) {
        if (hasNonWhitespaceAfterNewline(raw)) lineHasPrefixText = true;
        else if (raw.includes("\n")) lineHasPrefixText = false;
      } else if (raw.includes("\n")) {
        lineHasPrefixText = false;
      }
      return raw;
    }
    const blanked = raw.replace(/[^\n]/g, " ");
    if (!lineHasPrefixText && blanked.length > 0 && !blanked.endsWith("\n")) {
      return `${blanked.slice(0, -1)}\n`;
    }
    if (blanked.includes("\n")) lineHasPrefixText = false;
    return blanked;
  });
}

function mergeRanges(a: readonly MathRange[], b: readonly MathRange[]): MathRange[] {
  if (a.length === 0 && b.length === 0) return [];
  const sorted = [...a, ...b].sort((left, right) => left.start - right.start);
  const merged: MathRange[] = [{ ...sorted[0] }];
  for (let i = 1; i < sorted.length; i++) {
    const current = sorted[i];
    const last = merged[merged.length - 1];
    if (current.start <= last.end) {
      if (current.end > last.end) last.end = current.end;
    } else {
      merged.push({ ...current });
    }
  }
  return merged;
}
