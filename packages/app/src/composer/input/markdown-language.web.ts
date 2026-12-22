import { syntaxHighlighting, syntaxTree } from "@codemirror/language";
import type {
  ChangeDesc,
  EditorState,
  Extension,
  Range,
  SelectionRange,
  Text,
  TransactionSpec,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  ViewPlugin,
  type ViewUpdate,
  WidgetType,
} from "@codemirror/view";
import type { SyntaxNode, SyntaxNodeRef } from "@lezer/common";
import type { HighlightStyle } from "@getpaseo/highlight/themes";
import { createCodeMirrorHighlightStyle } from "@/file-panels/source/editor/highlight-style";
import { getLanguageForFile } from "@/file-panels/source/editor/language";
import { resolveWebLinkUnderlineColor } from "@/components/markdown/link-color";

export interface ComposerMarkdownTheme {
  colorScheme: "light" | "dark";
  foreground: string;
  foregroundMuted: string;
  foregroundExtraMuted: string;
  accent: string;
  accentBright: string;
  linkColor?: string;
  accentForeground: string;
  border: string;
  codeBackground: string;
  selection: string;
  cursor: string;
  uiFont: string;
  monoFont: string;
  contentFontSize: number;
  codeFontSize: number;
  syntax: Record<HighlightStyle, string>;
}

const HEADING_LINE_CLASSES: Record<string, string> = {
  ATXHeading1: "cm-md-h1",
  ATXHeading2: "cm-md-h2",
  ATXHeading3: "cm-md-h3",
  ATXHeading4: "cm-md-h4",
  ATXHeading5: "cm-md-h5",
  ATXHeading6: "cm-md-h6",
  SetextHeading1: "cm-md-h1",
  SetextHeading2: "cm-md-h2",
};

const MAX_LIST_DEPTH = 6;
const MAX_QUOTE_DEPTH = 4;

const MARK_DECORATION = Decoration.mark({ class: "cm-md-mark" });
const CODE_MARK_DECORATION = Decoration.mark({ class: "cm-md-code-mark" });
const CODE_INFO_DECORATION = Decoration.mark({ class: "cm-md-code-info" });
const CODE_LANG_BADGE_DECORATION = Decoration.mark({ class: "cm-md-code-lang-badge" });
const STRONG_DECORATION = Decoration.mark({ class: "cm-md-strong" });
const EMPHASIS_DECORATION = Decoration.mark({ class: "cm-md-em" });
const STRIKE_DECORATION = Decoration.mark({ class: "cm-md-strike" });
const INLINE_CODE_DECORATION = Decoration.mark({ class: "cm-md-inline-code" });
const LIST_MARK_DECORATION = Decoration.mark({ class: "cm-md-list-mark" });
const TASK_MARK_DECORATION = Decoration.mark({ class: "cm-md-task-mark" });
const LINK_DECORATION = Decoration.mark({ class: "cm-md-link" });
const LINK_LIVE_DECORATION = Decoration.mark({ class: "cm-md-link cm-md-link-live" });
const URL_DECORATION = Decoration.mark({ class: "cm-md-url" });
const HIDDEN_DECORATION = Decoration.replace({});
const ATOMIC_RANGE_DECORATION = Decoration.mark({});

const HR_LINE_DECORATION = Decoration.line({ class: "cm-md-hr-line" });
const TABLE_LINE_DECORATION = Decoration.line({ class: "cm-md-table-line" });
const TABLE_HEADER_LINE_DECORATION = Decoration.line({ class: "cm-md-table-header" });
const CODEBLOCK_LINE_DECORATION = Decoration.line({ class: "cm-md-codeblock-line" });
const CODEBLOCK_FIRST_DECORATION = Decoration.line({ class: "cm-md-codeblock-first" });
const CODEBLOCK_LAST_DECORATION = Decoration.line({ class: "cm-md-codeblock-last" });
const CODEBLOCK_FENCE_COLLAPSED_DECORATION = Decoration.line({
  class: "cm-md-codeblock-fence-collapsed",
});

const HEADING_DECORATIONS = Object.fromEntries(
  Object.entries(HEADING_LINE_CLASSES).map(([nodeName, className]) => [
    nodeName,
    Decoration.line({ class: className }),
  ]),
);

const CJK_PUNCT_BOUNDARY_RE = /[　-〿＀-￯“”‘’—…]/;
const CJK_FALLBACK_STRONG_RE = /\*\*([^*\n]+?)\*\*/g;
const LEADING_WHITESPACE_ONLY_RE = /^[ \t]*$/;
const BLOCKQUOTE_PREFIX_RE = /^([ \t]*(?:>[ \t]?)+)/;
const PENDING_PARAGRAPH_LIST_PREFIX_RE = /^([ \t]*)(1[.)]|[-*+])([ \t]+)$/;

const BULLET_GLYPHS = ["•", "◦", "▪"] as const;
const PAIRED_INLINE_STYLE: Record<string, Decoration> = {
  StrongEmphasis: STRONG_DECORATION,
  Emphasis: EMPHASIS_DECORATION,
  Strikethrough: STRIKE_DECORATION,
};

class BulletWidget extends WidgetType {
  readonly depth: number;

  constructor(depth: number) {
    super();
    this.depth = depth;
  }

  override eq(other: WidgetType): boolean {
    return other instanceof BulletWidget && other.depth === this.depth;
  }

  override toDOM(): HTMLElement {
    const span = document.createElement("span");
    const visualDepth = Math.min(this.depth, BULLET_GLYPHS.length - 1);
    span.className = `cm-md-bullet-widget cm-md-bullet-depth-${visualDepth}`;
    span.setAttribute("aria-hidden", "true");
    span.textContent = BULLET_GLYPHS[visualDepth];
    return span;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

const ORDERED_MARKER_PARTS_RE = /^(\d+)([.)])$/;
const ROMAN_NUMERALS: ReadonlyArray<readonly [number, string]> = [
  [1000, "m"],
  [900, "cm"],
  [500, "d"],
  [400, "cd"],
  [100, "c"],
  [90, "xc"],
  [50, "l"],
  [40, "xl"],
  [10, "x"],
  [9, "ix"],
  [5, "v"],
  [4, "iv"],
  [1, "i"],
];

function formatLowerAlpha(value: number): string {
  let remaining = value;
  let out = "";
  while (remaining > 0) {
    remaining -= 1;
    out = String.fromCharCode(97 + (remaining % 26)) + out;
    remaining = Math.floor(remaining / 26);
  }
  return out;
}

function formatLowerRoman(value: number): string {
  if (value <= 0 || value > 3999) return String(value);
  let remaining = value;
  let out = "";
  for (const [unit, symbol] of ROMAN_NUMERALS) {
    while (remaining >= unit) {
      out += symbol;
      remaining -= unit;
    }
  }
  return out;
}

/**
 * Formats an ordered list marker for Live Preview according to its ordered-list nesting depth
 * (`1. -> a. -> i.`, cycling every 3 levels) while keeping raw CommonMark digits untouched.
 */
export function formatOrderedListMarker(rawMarker: string, orderedDepth: number): string {
  if (orderedDepth <= 0) return rawMarker;
  const styleLevel = orderedDepth % 3;
  if (styleLevel === 0) return rawMarker;

  const match = ORDERED_MARKER_PARTS_RE.exec(rawMarker);
  if (!match) return rawMarker;
  const value = Number.parseInt(match[1], 10);
  if (value <= 0) return rawMarker;

  const delim = match[2];
  const formatted = styleLevel === 1 ? formatLowerAlpha(value) : formatLowerRoman(value);
  return `${formatted}${delim}`;
}

class OrderedListMarkerWidget extends WidgetType {
  readonly markerText: string;

  constructor(markerText: string) {
    super();
    this.markerText = markerText;
  }

  override eq(other: WidgetType): boolean {
    return other instanceof OrderedListMarkerWidget && other.markerText === this.markerText;
  }

  override toDOM(): HTMLElement {
    const span = document.createElement("span");
    span.className = "cm-md-ordered-widget";
    span.setAttribute("aria-hidden", "true");
    span.textContent = this.markerText;
    return span;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

class TaskCheckboxWidget extends WidgetType {
  readonly checked: boolean;
  readonly markerFrom: number;
  readonly markerTo: number;

  constructor(checked: boolean, markerFrom: number, markerTo: number) {
    super();
    this.checked = checked;
    this.markerFrom = markerFrom;
    this.markerTo = markerTo;
  }

  override eq(other: WidgetType): boolean {
    return (
      other instanceof TaskCheckboxWidget &&
      other.checked === this.checked &&
      other.markerFrom === this.markerFrom &&
      other.markerTo === this.markerTo
    );
  }

  override toDOM(
    view: Pick<MarkdownCommandView, "state" | "dispatch"> & { focus(): void },
  ): HTMLElement {
    const wrapper = document.createElement("span");
    wrapper.className = "cm-md-task-widget";

    const box = document.createElement("span");
    box.className = this.checked
      ? "cm-md-task-checkbox cm-md-task-checkbox-checked"
      : "cm-md-task-checkbox";
    box.setAttribute("role", "checkbox");
    box.setAttribute("aria-checked", this.checked ? "true" : "false");
    box.setAttribute("aria-label", this.checked ? "Completed task" : "Incomplete task");

    if (this.checked) {
      const svgNS = "http://www.w3.org/2000/svg";
      const svg = document.createElementNS(svgNS, "svg");
      svg.setAttribute("viewBox", "0 0 12 12");
      svg.setAttribute("width", "10");
      svg.setAttribute("height", "10");
      svg.setAttribute("aria-hidden", "true");
      const path = document.createElementNS(svgNS, "path");
      path.setAttribute("d", "M2.5 6.2L5 8.7L9.5 3.3");
      path.setAttribute("fill", "none");
      path.setAttribute("stroke", "currentColor");
      path.setAttribute("stroke-width", "1.8");
      path.setAttribute("stroke-linecap", "round");
      path.setAttribute("stroke-linejoin", "round");
      svg.appendChild(path);
      box.appendChild(svg);
    }

    wrapper.addEventListener("mousedown", (event) => {
      event.preventDefault();
      event.stopPropagation();
      if (view.state.readOnly) return;
      if (this.markerTo > view.state.doc.length) return;
      const current = view.state.doc.sliceString(this.markerFrom, this.markerTo);
      if (!/^\[[ xX]\]$/.test(current)) return;
      view.dispatch({
        changes: {
          from: this.markerFrom,
          to: this.markerTo,
          insert: this.checked ? "[ ]" : "[x]",
        },
        userEvent: "input",
      });
      view.focus();
    });

    wrapper.appendChild(box);
    return wrapper;
  }

  override ignoreEvent(event: Event): boolean {
    return event.type === "mousedown" || event.type === "click";
  }
}

class HorizontalRuleWidget extends WidgetType {
  override eq(other: WidgetType): boolean {
    return other instanceof HorizontalRuleWidget;
  }

  override toDOM(): HTMLElement {
    const wrapper = document.createElement("span");
    wrapper.className = "cm-md-hr-widget";
    wrapper.setAttribute("aria-hidden", "true");
    const bar = document.createElement("span");
    bar.className = "cm-md-hr-bar";
    wrapper.appendChild(bar);
    return wrapper;
  }

  override ignoreEvent(): boolean {
    return false;
  }
}

export function markdownWidgetElement(
  decoration: Decoration,
  host: MarkdownCommandView & { focus(): void },
): HTMLElement | undefined {
  const widget: unknown = decoration.spec.widget;
  if (widget instanceof TaskCheckboxWidget) return widget.toDOM(host);
  if (
    widget instanceof HorizontalRuleWidget ||
    widget instanceof OrderedListMarkerWidget ||
    widget instanceof BulletWidget
  )
    return widget.toDOM();
  return undefined;
}

const HORIZONTAL_RULE_WIDGET = new HorizontalRuleWidget();
const HORIZONTAL_RULE_REPLACE = Decoration.replace({ widget: HORIZONTAL_RULE_WIDGET });

interface ReplaceEntry {
  from: number;
  to: number;
  decoration: Decoration;
  atomic: boolean;
}

export interface MarkdownLivePreviewState {
  decorations: DecorationSet;
  atomicRanges: DecorationSet;
  inlineHiddenMarks: Array<{ from: number; to: number }>;
  appliedReplaces: Array<{ from: number; to: number }>;
  deferredForComposition: boolean;
}

function measureVisualIndent(whitespace: string): number {
  let width = 0;
  for (let i = 0; i < whitespace.length; i += 1) {
    width += whitespace[i] === "\t" ? 2 : 1;
  }
  return width;
}

/** Measures column width using CommonMark's 4-column tab stop rules. */
function measureCommonMarkIndent(whitespace: string, startColumn = 0): number {
  let col = startColumn;
  for (let i = 0; i < whitespace.length; i += 1) {
    if (whitespace[i] === "\t") {
      col += 4 - (col % 4);
    } else {
      col += 1;
    }
  }
  return col - startColumn;
}

function getBlockquotePrefixLength(lineText: string, isInsideBlockquote: boolean): number {
  if (!isInsideBlockquote) return 0;
  const match = BLOCKQUOTE_PREFIX_RE.exec(lineText);
  return match ? match[1].length : 0;
}

function parseListLeadingIndent(
  lineText: string,
  markOffset: number,
  isInsideBlockquote: boolean,
): {
  quotePrefixLen: number;
  indentText: string;
  canHideIndent: boolean;
} {
  const quotePrefixLen = Math.min(
    markOffset,
    getBlockquotePrefixLength(lineText, isInsideBlockquote),
  );
  const indentText = lineText.slice(quotePrefixLen, markOffset);
  return {
    quotePrefixLen,
    indentText,
    canHideIndent: LEADING_WHITESPACE_ONLY_RE.test(indentText),
  };
}

type MarkdownPreviewView = Pick<
  EditorView,
  "state" | "hasFocus" | "visibleRanges" | "composing" | "compositionStarted"
>;

export interface MarkdownCommandView {
  state: EditorState;
  composing: boolean;
  dispatch(edit: TransactionSpec): void;
}

function forEachBlockLine(
  view: MarkdownPreviewView,
  blockFrom: number,
  blockTo: number,
  visibleFrom: number,
  visibleTo: number,
  decorateLine: (
    lineFrom: number,
    lineTo: number,
    lineNumber: number,
    isFirst: boolean,
    isLast: boolean,
  ) => void,
): void {
  const doc = view.state.doc;
  const firstBlockLine = doc.lineAt(blockFrom);
  const clampedEnd = Math.max(blockFrom, blockTo > blockFrom ? blockTo - 1 : blockTo);
  const lastBlockLine = doc.lineAt(clampedEnd);

  const startPos = Math.max(firstBlockLine.from, visibleFrom);
  const endPos = Math.min(lastBlockLine.to, visibleTo);
  if (startPos > endPos) return;

  let line = doc.lineAt(startPos);
  while (true) {
    decorateLine(
      line.from,
      line.to,
      line.number,
      line.number === firstBlockLine.number,
      line.number === lastBlockLine.number,
    );
    if (line.to >= endPos || line.number >= doc.lines) break;
    line = doc.line(line.number + 1);
  }
}

function selectionTouchesRange(
  ranges: readonly SelectionRange[],
  from: number,
  to: number,
): boolean {
  for (const range of ranges) {
    if (range.from <= to && range.to >= from) return true;
  }
  return false;
}

function selectionStrictlyInside(
  ranges: readonly SelectionRange[],
  from: number,
  to: number,
): boolean {
  for (const range of ranges) {
    if (range.empty) {
      if (range.head > from && range.head < to) return true;
    } else if (range.from > from && range.to < to) {
      return true;
    }
  }
  return false;
}

function rangesOverlapAny(
  from: number,
  to: number,
  excluded: ReadonlyArray<readonly [number, number]>,
): boolean {
  for (const [exFrom, exTo] of excluded) {
    if (from < exTo && to > exFrom) return true;
  }
  return false;
}

interface LivePreviewContext {
  view: MarkdownPreviewView;
  doc: Text;
  selectionRanges: readonly SelectionRange[];
  isFocused: boolean;
  isComposing: boolean;
  markRanges: Range<Decoration>[];
  replaceEntries: ReplaceEntry[];
  inlineHiddenMarks: Array<{ from: number; to: number }>;
  excludedFromCjkBold: Array<[number, number]>;
  decoratedListLines: Set<number>;
  decoratedQuoteLines: Set<number>;
  decoratedHeadingLines: Set<number>;
  hasActiveLine: (lineFrom: number, lineTo: number) => boolean;
  shouldRevealBlockPrefix: (prefixFrom: number, prefixTo: number) => boolean;
  shouldRevealInlineNode: (from: number, to: number) => boolean;
  queueReplace: (
    from: number,
    to: number,
    decoration: Decoration,
    atomic: boolean,
    isInlineClosingMark?: boolean,
  ) => void;
}

function isHorizontalSpace(ch: string): boolean {
  return ch === " " || ch === "\t";
}

function decorateFencedCodeNode(
  ctx: LivePreviewContext,
  node: SyntaxNodeRef,
  visibleFrom: number,
  visibleTo: number,
): void {
  const { doc, markRanges } = ctx;
  ctx.excludedFromCjkBold.push([node.from, node.to]);
  const codeMarks = node.node.getChildren("CodeMark");
  const codeInfo = node.node.getChild("CodeInfo");
  const openMark = codeMarks[0];
  const closeMark = codeMarks.length >= 2 ? codeMarks[codeMarks.length - 1] : null;
  const openLineNumber = openMark ? doc.lineAt(openMark.from).number : -1;
  const closeLineNumber =
    closeMark && doc.lineAt(closeMark.from).number !== openLineNumber
      ? doc.lineAt(closeMark.from).number
      : -1;

  forEachBlockLine(
    ctx.view,
    node.from,
    node.to,
    visibleFrom,
    visibleTo,
    (lineFrom, lineTo, lineNumber, isFirst, isLast) => {
      markRanges.push(CODEBLOCK_LINE_DECORATION.range(lineFrom));
      if (isFirst) markRanges.push(CODEBLOCK_FIRST_DECORATION.range(lineFrom));
      if (isLast) markRanges.push(CODEBLOCK_LAST_DECORATION.range(lineFrom));

      if (lineNumber === openLineNumber && openMark) {
        decorateOpenFenceLine(ctx, openMark, codeInfo, openLineNumber, lineFrom, lineTo);
      } else if (lineNumber === closeLineNumber && closeMark) {
        decorateCloseFenceLine(ctx, closeMark, lineFrom, lineTo);
      }
    },
  );
}

function decorateOpenFenceLine(
  ctx: LivePreviewContext,
  openMark: SyntaxNode,
  codeInfo: SyntaxNode | null,
  openLineNumber: number,
  lineFrom: number,
  lineTo: number,
): void {
  const infoOnOpenLine =
    codeInfo && ctx.doc.lineAt(codeInfo.from).number === openLineNumber ? codeInfo : null;
  if (ctx.hasActiveLine(lineFrom, lineTo)) {
    ctx.markRanges.push(CODE_MARK_DECORATION.range(openMark.from, openMark.to));
    if (infoOnOpenLine) {
      ctx.markRanges.push(CODE_INFO_DECORATION.range(infoOnOpenLine.from, infoOnOpenLine.to));
    }
    return;
  }
  if (infoOnOpenLine) {
    ctx.queueReplace(openMark.from, openMark.to, HIDDEN_DECORATION, true);
    ctx.markRanges.push(CODE_LANG_BADGE_DECORATION.range(infoOnOpenLine.from, infoOnOpenLine.to));
  } else if (lineFrom < lineTo) {
    ctx.queueReplace(lineFrom, lineTo, HIDDEN_DECORATION, false);
    ctx.markRanges.push(CODEBLOCK_FENCE_COLLAPSED_DECORATION.range(lineFrom));
  }
}

function decorateCloseFenceLine(
  ctx: LivePreviewContext,
  closeMark: SyntaxNode,
  lineFrom: number,
  lineTo: number,
): void {
  if (!ctx.hasActiveLine(lineFrom, lineTo) && lineFrom < lineTo) {
    ctx.queueReplace(lineFrom, lineTo, HIDDEN_DECORATION, false);
    ctx.markRanges.push(CODEBLOCK_FENCE_COLLAPSED_DECORATION.range(lineFrom));
  } else {
    ctx.markRanges.push(CODE_MARK_DECORATION.range(closeMark.from, closeMark.to));
  }
}

function decoratePendingSetextBullet(ctx: LivePreviewContext, setextMark: SyntaxNode): boolean {
  const { doc, markRanges } = ctx;
  if (doc.sliceString(setextMark.from, setextMark.to) !== "-") return false;

  const markLine = doc.lineAt(setextMark.from);
  const trailingText = doc.sliceString(setextMark.to, markLine.to);
  const hasTrailingSpace = trailingText.length > 0 && isHorizontalSpace(trailingText[0]);
  if (hasTrailingSpace && LEADING_WHITESPACE_ONLY_RE.test(trailingText)) {
    // CommonMark parses `paragraph\n- ` as a Setext H2 underline until content follows.
    // Preview a lone `-` followed by horizontal space as an empty bullet item so the
    // preceding paragraph does not flash into H2 and IME input never duplicates the marker.
    const isInsideBlockquote = findAncestorNode(setextMark, "Blockquote") !== null;
    const { quotePrefixLen, indentText, canHideIndent } = parseListLeadingIndent(
      markLine.text,
      setextMark.from - markLine.from,
      isInsideBlockquote,
    );
    const parentListItem = findAncestorNode(setextMark, "ListItem");
    const depth = resolvePendingNestedListDepth(
      doc,
      parentListItem,
      indentText,
      isInsideBlockquote,
    );
    const replaceFrom = canHideIndent ? markLine.from + quotePrefixLen : setextMark.from;
    if (!ctx.decoratedListLines.has(markLine.number)) {
      decorateListPrefixLine(ctx, {
        lineFrom: markLine.from,
        lineNumber: markLine.number,
        markFrom: setextMark.from,
        markTo: setextMark.to,
        replaceFrom,
        prefixTo: setextMark.to + 1,
        depth,
        canSetListDepth: canHideIndent,
        isOrdered: false,
      });
    }
    return true;
  }

  if (!hasTrailingSpace && ctx.hasActiveLine(markLine.from, markLine.to)) {
    // Hold off turning the preceding paragraph into H2 while actively typing a lone `-`
    // (user may be about to press Space for a bullet list or a second `-` for Setext H2).
    markRanges.push(LIST_MARK_DECORATION.range(setextMark.from, setextMark.to));
    return true;
  }

  return false;
}

function decorateSetextHeadingNode(
  ctx: LivePreviewContext,
  node: SyntaxNodeRef,
  headingDecoration: Decoration,
  visibleFrom: number,
  visibleTo: number,
): void {
  const { markRanges, decoratedHeadingLines } = ctx;
  const setextMark = node.node.getChild("HeaderMark");
  if (
    node.name === "SetextHeading2" &&
    setextMark &&
    decoratePendingSetextBullet(ctx, setextMark)
  ) {
    return;
  }

  const blockEnd = Math.max(node.from, (setextMark?.from ?? node.to) - 1);
  forEachBlockLine(
    ctx.view,
    node.from,
    blockEnd,
    visibleFrom,
    visibleTo,
    (lineFrom, _lineTo, lineNumber) => {
      if (decoratedHeadingLines.has(lineNumber)) return;
      decoratedHeadingLines.add(lineNumber);
      markRanges.push(headingDecoration.range(lineFrom));
    },
  );
  if (setextMark && setextMark.from < setextMark.to) {
    markRanges.push(MARK_DECORATION.range(setextMark.from, setextMark.to));
  }
}

function decorateHeadingNode(
  ctx: LivePreviewContext,
  node: SyntaxNodeRef,
  headingDecoration: Decoration,
  visibleFrom: number,
  visibleTo: number,
): void {
  const { doc, markRanges, decoratedHeadingLines } = ctx;
  if (node.name.startsWith("Setext")) {
    decorateSetextHeadingNode(ctx, node, headingDecoration, visibleFrom, visibleTo);
    return;
  }

  const line = doc.lineAt(node.from);
  if (!decoratedHeadingLines.has(line.number)) {
    decoratedHeadingLines.add(line.number);
    markRanges.push(headingDecoration.range(line.from));
  }

  const headerMarks = node.node.getChildren("HeaderMark");
  const openMark = headerMarks[0];
  const closeMark = headerMarks.length >= 2 ? headerMarks[headerMarks.length - 1] : null;
  if (openMark) {
    const hasSpaceAfter =
      openMark.to < line.to && isHorizontalSpace(doc.sliceString(openMark.to, openMark.to + 1));
    const leadingText = line.text.slice(0, openMark.from - line.from);
    const prefixFrom = LEADING_WHITESPACE_ONLY_RE.test(leadingText) ? line.from : openMark.from;
    if (hasSpaceAfter && !ctx.shouldRevealBlockPrefix(prefixFrom, openMark.to + 1)) {
      ctx.queueReplace(prefixFrom, openMark.to + 1, HIDDEN_DECORATION, true);
    } else {
      markRanges.push(MARK_DECORATION.range(openMark.from, openMark.to));
    }
  }

  if (closeMark && closeMark.from < closeMark.to) {
    const beforeClose =
      closeMark.from > line.from ? doc.sliceString(closeMark.from - 1, closeMark.from) : "";
    const closeFrom = isHorizontalSpace(beforeClose) ? closeMark.from - 1 : closeMark.from;
    if (!ctx.shouldRevealBlockPrefix(closeFrom, closeMark.to)) {
      ctx.queueReplace(closeFrom, closeMark.to, HIDDEN_DECORATION, true);
    } else {
      markRanges.push(MARK_DECORATION.range(closeMark.from, closeMark.to));
    }
  }
}

function countListAncestors(node: SyntaxNode): number {
  let count = 0;
  let cursor = node.parent;
  while (cursor) {
    if (cursor.name === "BulletList" || cursor.name === "OrderedList") count += 1;
    cursor = cursor.parent;
  }
  return count;
}

function countOrderedListAncestors(node: SyntaxNode): number {
  let count = 0;
  let cursor = node.parent;
  while (cursor) {
    if (cursor.name === "OrderedList") count += 1;
    cursor = cursor.parent;
  }
  return count;
}

function resolvePendingOrderedListDepth(
  doc: Text,
  parentListItem: SyntaxNode | null,
  indentColumn: number,
  isInsideBlockquote: boolean,
): number {
  let cursor = parentListItem;
  while (cursor) {
    if (indentColumn >= getListItemContentColumn(doc, cursor, isInsideBlockquote)) {
      return countOrderedListAncestors(cursor);
    }
    cursor = findAncestorNode(cursor, "ListItem");
  }
  return 0;
}

function findAncestorNode(node: SyntaxNode, name: string): SyntaxNode | null {
  let cursor = node.parent;
  while (cursor) {
    if (cursor.name === name) return cursor;
    cursor = cursor.parent;
  }
  return null;
}

function findOutermostListNode(node: SyntaxNode): SyntaxNode | null {
  let outermost: SyntaxNode | null = null;
  let cursor = node.parent;
  while (cursor) {
    if (cursor.name === "BulletList" || cursor.name === "OrderedList") {
      outermost = cursor;
    }
    cursor = cursor.parent;
  }
  return outermost;
}

function getListItemContentColumn(
  doc: Text,
  listItem: SyntaxNode,
  isInsideBlockquote: boolean,
): number {
  const mark = listItem.getChild("ListMark");
  if (!mark) return 0;
  const line = doc.lineAt(mark.from);
  const { indentText } = parseListLeadingIndent(
    line.text,
    mark.from - line.from,
    isInsideBlockquote,
  );
  const indentCol = measureCommonMarkIndent(indentText);
  return indentCol + (mark.to - mark.from) + 1;
}

function resolveListItemDepth(
  doc: Text,
  listItemNode: SyntaxNode,
  indentText: string,
  canHideIndent: boolean,
  isInsideBlockquote: boolean,
): number {
  const ancestorDepth = Math.max(0, countListAncestors(listItemNode) - 1);
  if (ancestorDepth === 0) {
    const indentDepth = canHideIndent ? Math.floor(measureVisualIndent(indentText) / 2) : 0;
    return Math.min(MAX_LIST_DEPTH, indentDepth);
  }

  let rootBaseDepth = 0;
  const outermostList = findOutermostListNode(listItemNode);
  const rootItem = outermostList?.getChild("ListItem") ?? null;
  const rootMark = rootItem?.getChild("ListMark") ?? null;
  if (rootMark) {
    const rootLine = doc.lineAt(rootMark.from);
    const rootLeading = parseListLeadingIndent(
      rootLine.text,
      rootMark.from - rootLine.from,
      isInsideBlockquote,
    );
    if (rootLeading.canHideIndent) {
      rootBaseDepth = Math.floor(measureVisualIndent(rootLeading.indentText) / 2);
    }
  }
  return Math.min(MAX_LIST_DEPTH, rootBaseDepth + ancestorDepth);
}

function resolvePendingNestedListDepth(
  doc: Text,
  parentListItem: SyntaxNode | null,
  indentText: string,
  isInsideBlockquote: boolean,
): number {
  if (parentListItem) {
    const parentContentColumn = getListItemContentColumn(doc, parentListItem, isInsideBlockquote);
    const indentColumn = measureCommonMarkIndent(indentText);
    if (indentColumn >= parentContentColumn) {
      const parentMark = parentListItem.getChild("ListMark");
      const parentLine = parentMark ? doc.lineAt(parentMark.from) : null;
      const parentLeading =
        parentMark && parentLine
          ? parseListLeadingIndent(
              parentLine.text,
              parentMark.from - parentLine.from,
              isInsideBlockquote,
            )
          : { indentText: "", canHideIndent: true };
      const parentDepth = resolveListItemDepth(
        doc,
        parentListItem,
        parentLeading.indentText,
        parentLeading.canHideIndent,
        isInsideBlockquote,
      );
      return Math.min(MAX_LIST_DEPTH, parentDepth + 1);
    }
  }
  return Math.min(MAX_LIST_DEPTH, Math.floor(measureVisualIndent(indentText) / 2));
}

function decorateListPrefixLine(
  ctx: LivePreviewContext,
  options: {
    lineFrom: number;
    lineNumber: number;
    markFrom: number;
    markTo: number;
    replaceFrom: number;
    prefixTo: number;
    depth: number;
    canSetListDepth: boolean;
    isOrdered: boolean;
    orderedDepth?: number;
  },
): void {
  const {
    lineFrom,
    lineNumber,
    markFrom,
    markTo,
    replaceFrom,
    prefixTo,
    depth,
    canSetListDepth,
    isOrdered,
    orderedDepth = 0,
  } = options;
  ctx.decoratedListLines.add(lineNumber);

  if (isOrdered) {
    const rawMarkerText = ctx.doc.sliceString(markFrom, markTo);
    const markerText = formatOrderedListMarker(rawMarkerText, orderedDepth);
    const olWidth = `${Math.max(1.75, markerText.length * 0.62 + 0.55).toFixed(2)}em`;
    ctx.markRanges.push(
      Decoration.line({
        class: "cm-md-list-line cm-md-ordered-line",
        attributes: canSetListDepth
          ? { style: `--cm-list-depth: ${depth}; --cm-ol-width: ${olWidth};` }
          : { style: `--cm-ol-width: ${olWidth};` },
      }).range(lineFrom),
    );
    if (!ctx.shouldRevealBlockPrefix(replaceFrom, prefixTo)) {
      ctx.queueReplace(
        replaceFrom,
        prefixTo,
        Decoration.replace({ widget: new OrderedListMarkerWidget(markerText) }),
        true,
      );
    } else {
      ctx.markRanges.push(LIST_MARK_DECORATION.range(markFrom, markTo));
    }
    return;
  }

  ctx.markRanges.push(
    Decoration.line({
      class: "cm-md-list-line cm-md-bullet-line",
      attributes: canSetListDepth ? { style: `--cm-list-depth: ${depth};` } : undefined,
    }).range(lineFrom),
  );
  if (!ctx.shouldRevealBlockPrefix(replaceFrom, prefixTo)) {
    ctx.queueReplace(
      replaceFrom,
      prefixTo,
      Decoration.replace({ widget: new BulletWidget(depth) }),
      true,
    );
  } else {
    ctx.markRanges.push(LIST_MARK_DECORATION.range(markFrom, markTo));
  }
}

/**
 * CommonMark forbids empty list items from interrupting a preceding paragraph, so lines like
 * `paragraph\n1. ` or `paragraph\n* ` stay inside the Paragraph node until content is typed.
 * Preview those pending list prefixes immediately so formatting matches what CommonMark will
 * produce as soon as the user starts typing the item body.
 */
function decoratePendingParagraphListLines(
  ctx: LivePreviewContext,
  node: SyntaxNodeRef,
  visibleFrom: number,
  visibleTo: number,
): void {
  const firstLineNumber = ctx.doc.lineAt(node.from).number;
  const clampedEnd = Math.max(node.from, node.to > node.from ? node.to - 1 : node.to);
  if (firstLineNumber === ctx.doc.lineAt(clampedEnd).number) return;

  const isInsideBlockquote = findAncestorNode(node.node, "Blockquote") !== null;
  const parentListItem = findAncestorNode(node.node, "ListItem");
  const parentContentColumn = parentListItem
    ? getListItemContentColumn(ctx.doc, parentListItem, isInsideBlockquote)
    : 0;
  const maxIndent = parentContentColumn + 3;

  forEachBlockLine(
    ctx.view,
    node.from,
    node.to,
    visibleFrom,
    visibleTo,
    (lineFrom, lineTo, lineNumber, isFirst) => {
      if (isFirst || ctx.decoratedListLines.has(lineNumber)) return;
      const lineText = ctx.doc.sliceString(lineFrom, lineTo);
      const quotePrefixLen = getBlockquotePrefixLength(lineText, isInsideBlockquote);
      const rest = lineText.slice(quotePrefixLen);
      const match = PENDING_PARAGRAPH_LIST_PREFIX_RE.exec(rest);
      if (!match) return;

      const [, indentWhitespace, marker] = match;
      const indentColumn = measureCommonMarkIndent(indentWhitespace);
      if (indentColumn > maxIndent) return;

      const markFrom = lineFrom + quotePrefixLen + indentWhitespace.length;
      const markTo = markFrom + marker.length;
      const prefixTo = markTo + 1;
      const depth = resolvePendingNestedListDepth(
        ctx.doc,
        parentListItem,
        indentWhitespace,
        isInsideBlockquote,
      );
      const replaceFrom = lineFrom + quotePrefixLen;

      const isOrdered = marker[0] === "1";
      const orderedDepth = isOrdered
        ? resolvePendingOrderedListDepth(ctx.doc, parentListItem, indentColumn, isInsideBlockquote)
        : 0;

      decorateListPrefixLine(ctx, {
        lineFrom,
        lineNumber,
        markFrom,
        markTo,
        replaceFrom,
        prefixTo,
        depth,
        canSetListDepth: true,
        isOrdered,
        orderedDepth,
      });
    },
  );
}

function decorateTaskListItem(
  ctx: LivePreviewContext,
  listMark: SyntaxNode,
  taskMarker: SyntaxNode,
  lineFrom: number,
  lineTo: number,
  lineNumber: number,
  replaceFrom: number,
  depth: number,
  canSetListDepth: boolean,
): boolean {
  const hasSpaceAfterTask =
    taskMarker.to < lineTo &&
    isHorizontalSpace(ctx.doc.sliceString(taskMarker.to, taskMarker.to + 1));
  if (!hasSpaceAfterTask && ctx.hasActiveLine(lineFrom, lineTo)) return false;

  ctx.decoratedListLines.add(lineNumber);
  const prefixTo = hasSpaceAfterTask ? taskMarker.to + 1 : taskMarker.to;
  const markerText = ctx.doc.sliceString(taskMarker.from, taskMarker.to);
  const checked = markerText.length === 3 && (markerText[1] === "x" || markerText[1] === "X");
  const lineClass = checked
    ? "cm-md-list-line cm-md-task-line cm-md-task-checked"
    : "cm-md-list-line cm-md-task-line";
  ctx.markRanges.push(
    Decoration.line({
      class: lineClass,
      attributes: canSetListDepth ? { style: `--cm-list-depth: ${depth};` } : undefined,
    }).range(lineFrom),
  );
  if (!ctx.shouldRevealBlockPrefix(replaceFrom, prefixTo)) {
    ctx.queueReplace(
      replaceFrom,
      prefixTo,
      Decoration.replace({
        widget: new TaskCheckboxWidget(checked, taskMarker.from, taskMarker.to),
      }),
      true,
    );
  } else {
    ctx.markRanges.push(LIST_MARK_DECORATION.range(listMark.from, listMark.to));
    ctx.markRanges.push(TASK_MARK_DECORATION.range(taskMarker.from, taskMarker.to));
  }
  return true;
}

function decorateListItemNode(ctx: LivePreviewContext, node: SyntaxNodeRef): void {
  const listMark = node.node.getChild("ListMark");
  if (!listMark) return;
  const line = ctx.doc.lineAt(listMark.from);
  if (ctx.decoratedListLines.has(line.number)) return;

  const isInsideBlockquote = findAncestorNode(node.node, "Blockquote") !== null;
  const { quotePrefixLen, indentText, canHideIndent } = parseListLeadingIndent(
    line.text,
    listMark.from - line.from,
    isInsideBlockquote,
  );
  const depth = resolveListItemDepth(
    ctx.doc,
    node.node,
    indentText,
    canHideIndent,
    isInsideBlockquote,
  );
  const replaceFrom = canHideIndent ? line.from + quotePrefixLen : listMark.from;

  const taskMarker = node.node.getChild("Task")?.getChild("TaskMarker") ?? null;
  if (
    taskMarker &&
    ctx.doc.lineAt(taskMarker.from).number === line.number &&
    decorateTaskListItem(
      ctx,
      listMark,
      taskMarker,
      line.from,
      line.to,
      line.number,
      replaceFrom,
      depth,
      canHideIndent,
    )
  ) {
    return;
  }

  const hasSpaceAfterMark =
    listMark.to < line.to && isHorizontalSpace(ctx.doc.sliceString(listMark.to, listMark.to + 1));
  if (!hasSpaceAfterMark) {
    ctx.markRanges.push(LIST_MARK_DECORATION.range(listMark.from, listMark.to));
    return;
  }

  const isOrdered = node.node.parent?.name === "OrderedList";
  const orderedDepth = isOrdered ? Math.max(0, countOrderedListAncestors(node.node) - 1) : 0;

  decorateListPrefixLine(ctx, {
    lineFrom: line.from,
    lineNumber: line.number,
    markFrom: listMark.from,
    markTo: listMark.to,
    replaceFrom,
    prefixTo: listMark.to + 1,
    depth,
    canSetListDepth: canHideIndent,
    isOrdered,
    orderedDepth,
  });
}

function decorateBlockquoteNode(
  ctx: LivePreviewContext,
  node: SyntaxNodeRef,
  visibleFrom: number,
  visibleTo: number,
): void {
  forEachBlockLine(
    ctx.view,
    node.from,
    node.to,
    visibleFrom,
    visibleTo,
    (lineFrom, lineTo, lineNumber) => {
      if (ctx.decoratedQuoteLines.has(lineNumber)) return;
      const match = BLOCKQUOTE_PREFIX_RE.exec(ctx.doc.sliceString(lineFrom, lineTo));
      if (!match) return;
      const prefix = match[1];
      const endsWithSpace = isHorizontalSpace(prefix[prefix.length - 1] ?? "");
      if (!endsWithSpace && ctx.hasActiveLine(lineFrom, lineTo)) {
        // Keep bare `>` visible while typing until user presses Space or leaves the line.
        ctx.markRanges.push(MARK_DECORATION.range(lineFrom, lineFrom + prefix.length));
        return;
      }
      ctx.decoratedQuoteLines.add(lineNumber);
      const depth = Math.min(MAX_QUOTE_DEPTH, prefix.match(/>/g)?.length ?? 1);
      ctx.markRanges.push(
        Decoration.line({
          class: "cm-md-blockquote-line",
          attributes: { style: `--cm-quote-depth: ${depth};` },
        }).range(lineFrom),
      );
      const prefixTo = lineFrom + prefix.length;
      if (!ctx.shouldRevealBlockPrefix(lineFrom, prefixTo)) {
        ctx.queueReplace(lineFrom, prefixTo, HIDDEN_DECORATION, true);
      } else {
        ctx.markRanges.push(MARK_DECORATION.range(lineFrom, prefixTo));
      }
    },
  );
}

function decoratePairedInlineNode(
  ctx: LivePreviewContext,
  node: SyntaxNodeRef,
  styleDecoration: Decoration,
): void {
  ctx.excludedFromCjkBold.push([node.from, node.to]);
  const markChildName = node.name === "Strikethrough" ? "StrikethroughMark" : "EmphasisMark";
  const marks = node.node.getChildren(markChildName);
  const openMark = marks[0];
  const closeMark = marks.length >= 2 ? marks[marks.length - 1] : null;

  // Avoid flashing single-asterisk italic while the user is halfway through typing `**bold**`.
  const isMidDoubledEmphasis =
    node.name === "Emphasis" &&
    openMark !== undefined &&
    node.from > 0 &&
    ctx.doc.sliceString(node.from - 1, node.from) ===
      ctx.doc.sliceString(openMark.from, openMark.to) &&
    ctx.isFocused &&
    ctx.selectionRanges.some((range) => range.empty && range.head === node.to);

  const reveal = isMidDoubledEmphasis || ctx.shouldRevealInlineNode(node.from, node.to);
  if (!reveal && openMark && closeMark && openMark.to < closeMark.from) {
    ctx.markRanges.push(styleDecoration.range(openMark.to, closeMark.from));
    ctx.queueReplace(openMark.from, openMark.to, HIDDEN_DECORATION, true);
    ctx.queueReplace(closeMark.from, closeMark.to, HIDDEN_DECORATION, true, true);
  } else {
    ctx.markRanges.push(styleDecoration.range(node.from, node.to));
    if (openMark) ctx.markRanges.push(MARK_DECORATION.range(openMark.from, openMark.to));
    if (closeMark) ctx.markRanges.push(MARK_DECORATION.range(closeMark.from, closeMark.to));
  }
}

function decorateInlineCodeNode(ctx: LivePreviewContext, node: SyntaxNodeRef): void {
  ctx.excludedFromCjkBold.push([node.from, node.to]);
  const marks = node.node.getChildren("CodeMark");
  const openMark = marks[0];
  const closeMark = marks.length >= 2 ? marks[marks.length - 1] : null;
  if (
    !ctx.shouldRevealInlineNode(node.from, node.to) &&
    openMark &&
    closeMark &&
    openMark.to < closeMark.from
  ) {
    ctx.markRanges.push(INLINE_CODE_DECORATION.range(openMark.to, closeMark.from));
    ctx.queueReplace(openMark.from, openMark.to, HIDDEN_DECORATION, true);
    ctx.queueReplace(closeMark.from, closeMark.to, HIDDEN_DECORATION, true, true);
  } else {
    ctx.markRanges.push(INLINE_CODE_DECORATION.range(node.from, node.to));
    if (openMark) ctx.markRanges.push(CODE_MARK_DECORATION.range(openMark.from, openMark.to));
    if (closeMark) ctx.markRanges.push(CODE_MARK_DECORATION.range(closeMark.from, closeMark.to));
  }
}

function decorateLinkNode(ctx: LivePreviewContext, node: SyntaxNodeRef): void {
  ctx.excludedFromCjkBold.push([node.from, node.to]);
  const linkMarks = node.node.getChildren("LinkMark");
  const openBracket = linkMarks.find((mark) => ctx.doc.sliceString(mark.from, mark.to) === "[");
  const closeBracket = openBracket
    ? linkMarks.find(
        (mark) => mark.from > openBracket.to && ctx.doc.sliceString(mark.from, mark.to) === "]",
      )
    : undefined;
  const canHideLinkSyntax =
    !ctx.shouldRevealInlineNode(node.from, node.to) &&
    openBracket !== undefined &&
    closeBracket !== undefined &&
    closeBracket.from > openBracket.to &&
    closeBracket.to < node.to;

  if (canHideLinkSyntax) {
    ctx.markRanges.push(LINK_LIVE_DECORATION.range(openBracket.to, closeBracket.from));
    ctx.queueReplace(openBracket.from, openBracket.to, HIDDEN_DECORATION, true);
    ctx.queueReplace(closeBracket.from, node.to, HIDDEN_DECORATION, true, true);
    return;
  }

  ctx.markRanges.push(LINK_DECORATION.range(node.from, node.to));
  for (const mark of linkMarks) {
    ctx.markRanges.push(MARK_DECORATION.range(mark.from, mark.to));
  }
  const urlNode = node.node.getChild("URL");
  if (urlNode && urlNode.from < urlNode.to) {
    ctx.markRanges.push(URL_DECORATION.range(urlNode.from, urlNode.to));
  }
}

function decorateHorizontalRuleNode(ctx: LivePreviewContext, node: SyntaxNodeRef): void {
  ctx.excludedFromCjkBold.push([node.from, node.to]);
  const line = ctx.doc.lineAt(node.from);
  ctx.markRanges.push(HR_LINE_DECORATION.range(line.from));
  if (!ctx.hasActiveLine(line.from, line.to) && line.from < line.to) {
    ctx.queueReplace(line.from, line.to, HORIZONTAL_RULE_REPLACE, false);
  } else if (node.from < node.to) {
    ctx.markRanges.push(MARK_DECORATION.range(node.from, node.to));
  }
}

function decorateInlineSyntaxNode(ctx: LivePreviewContext, node: SyntaxNodeRef): void {
  if (node.from >= node.to) return;
  const name = node.name;
  const pairedInlineStyle = PAIRED_INLINE_STYLE[name];
  if (pairedInlineStyle) {
    decoratePairedInlineNode(ctx, node, pairedInlineStyle);
    return;
  }
  if (name === "InlineCode") {
    decorateInlineCodeNode(ctx, node);
    return;
  }
  if (name === "Link") {
    decorateLinkNode(ctx, node);
    return;
  }
  if (name === "Autolink") {
    ctx.excludedFromCjkBold.push([node.from, node.to]);
    ctx.markRanges.push(LINK_DECORATION.range(node.from, node.to));
    return;
  }
  if (name === "URL") {
    ctx.excludedFromCjkBold.push([node.from, node.to]);
    if (node.node.parent?.name !== "Link") {
      ctx.markRanges.push(URL_DECORATION.range(node.from, node.to));
    }
  }
}

function decorateSyntaxNode(
  ctx: LivePreviewContext,
  node: SyntaxNodeRef,
  visibleFrom: number,
  visibleTo: number,
): boolean | void {
  const name = node.name;
  if (name === "FencedCode") {
    decorateFencedCodeNode(ctx, node, visibleFrom, visibleTo);
    return false;
  }

  const headingDecoration = HEADING_DECORATIONS[name];
  if (headingDecoration) {
    decorateHeadingNode(ctx, node, headingDecoration, visibleFrom, visibleTo);
    return;
  }

  if (name === "ListItem") {
    decorateListItemNode(ctx, node);
    return;
  }

  if (name === "Blockquote") {
    decorateBlockquoteNode(ctx, node, visibleFrom, visibleTo);
    return;
  }

  if (name === "Paragraph") {
    decoratePendingParagraphListLines(ctx, node, visibleFrom, visibleTo);
    return;
  }

  if (name === "Table" || name === "TableHeader") {
    const tableDecoration =
      name === "TableHeader" ? TABLE_HEADER_LINE_DECORATION : TABLE_LINE_DECORATION;
    forEachBlockLine(ctx.view, node.from, node.to, visibleFrom, visibleTo, (lineFrom) => {
      ctx.markRanges.push(tableDecoration.range(lineFrom));
    });
    return;
  }

  if (name === "TableDelimiter") {
    if (node.from < node.to) ctx.markRanges.push(MARK_DECORATION.range(node.from, node.to));
    return;
  }

  if (name === "HorizontalRule") {
    decorateHorizontalRuleNode(ctx, node);
    return;
  }

  decorateInlineSyntaxNode(ctx, node);
}

function decorateCjkBoldFallbacks(
  ctx: LivePreviewContext,
  visibleFrom: number,
  visibleTo: number,
): void {
  const { doc, markRanges, excludedFromCjkBold } = ctx;
  const startLine = doc.lineAt(visibleFrom).number;
  const endLine = doc.lineAt(visibleTo).number;
  for (let lineNum = startLine; lineNum <= endLine; lineNum += 1) {
    const line = doc.line(lineNum);
    if (!line.text.includes("**")) continue;
    CJK_FALLBACK_STRONG_RE.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = CJK_FALLBACK_STRONG_RE.exec(line.text)) !== null) {
      const inner = match[1];
      if (!inner || /^\s|\s$/.test(inner)) continue;
      if (
        !CJK_PUNCT_BOUNDARY_RE.test(inner[0]) &&
        !CJK_PUNCT_BOUNDARY_RE.test(inner[inner.length - 1])
      ) {
        continue;
      }
      const matchStart = line.from + match.index;
      const matchEnd = matchStart + match[0].length;
      if (matchStart > line.from && doc.sliceString(matchStart - 1, matchStart) === "*") continue;
      if (matchEnd < line.to && doc.sliceString(matchEnd, matchEnd + 1) === "*") continue;
      if (rangesOverlapAny(matchStart, matchEnd, excludedFromCjkBold)) continue;

      excludedFromCjkBold.push([matchStart, matchEnd]);
      if (!ctx.shouldRevealInlineNode(matchStart, matchEnd)) {
        markRanges.push(STRONG_DECORATION.range(matchStart + 2, matchEnd - 2));
        ctx.queueReplace(matchStart, matchStart + 2, HIDDEN_DECORATION, true);
        ctx.queueReplace(matchEnd - 2, matchEnd, HIDDEN_DECORATION, true, true);
      } else {
        markRanges.push(STRONG_DECORATION.range(matchStart, matchEnd));
        markRanges.push(MARK_DECORATION.range(matchStart, matchStart + 2));
        markRanges.push(MARK_DECORATION.range(matchEnd - 2, matchEnd));
      }
    }
  }
}

function mapIntactRanges(
  ranges: ReadonlyArray<{ from: number; to: number }>,
  changes: ChangeDesc,
): Array<{ from: number; to: number }> {
  if (ranges.length === 0 || changes.empty) {
    return ranges.map((range) => ({ from: range.from, to: range.to }));
  }
  const mapped: Array<{ from: number; to: number }> = [];
  for (const range of ranges) {
    let corrupted = false;
    changes.iterChangedRanges((fromA, toA) => {
      if (corrupted) return;
      // Any edit overlapping the range or inserting strictly inside it invalidates the
      // pre-existing DOM widget; pure insertions right before/after the range keep it intact.
      if (
        (fromA < range.to && toA > range.from) ||
        (fromA === toA && fromA > range.from && fromA < range.to)
      ) {
        corrupted = true;
      }
    });
    if (corrupted) continue;
    const from = changes.mapPos(range.from, 1);
    const to = changes.mapPos(range.to, -1);
    if (from < to) {
      mapped.push({ from, to });
    }
  }
  return mapped;
}

export function buildMarkdownLivePreview(
  view: MarkdownPreviewView,
  preCompositionReplaces?: ReadonlyArray<{ from: number; to: number }>,
  tree = syntaxTree(view.state),
): MarkdownLivePreviewState {
  const { state } = view;
  const { doc, selection } = state;
  const isFocused = view.hasFocus;
  const isComposing = view.composing || view.compositionStarted;

  let deferredForComposition = false;
  const isNewReplaceOnComposingLine = (from: number, to: number): boolean => {
    if (!isComposing) return false;
    if (preCompositionReplaces?.some((range) => range.from === from && range.to === to)) {
      return false;
    }
    const line = doc.lineAt(from);
    if (!selectionTouchesRange(selection.ranges, line.from, line.to)) return false;
    deferredForComposition = true;
    return true;
  };

  const ctx: LivePreviewContext = {
    view,
    doc,
    selectionRanges: selection.ranges,
    isFocused,
    isComposing,
    markRanges: [],
    replaceEntries: [],
    inlineHiddenMarks: [],
    excludedFromCjkBold: [],
    decoratedListLines: new Set<number>(),
    decoratedQuoteLines: new Set<number>(),
    decoratedHeadingLines: new Set<number>(),
    hasActiveLine: (lineFrom, lineTo) =>
      isFocused && selectionTouchesRange(selection.ranges, lineFrom, lineTo),
    shouldRevealBlockPrefix: (prefixFrom, prefixTo) => {
      // Do not introduce a brand-new replace decoration on an actively composing line:
      // CodeMirror preserves the composing DOM TextNode verbatim, which would render both
      // the new widget and the raw prefix text side by side (e.g. "1. 1. pinyin").
      if (isNewReplaceOnComposingLine(prefixFrom, prefixTo)) return true;
      return (
        isFocused &&
        selection.ranges.some(
          (range) => range.empty && range.head > prefixFrom && range.head < prefixTo,
        )
      );
    },
    shouldRevealInlineNode: (from, to) => {
      if (!isFocused) return false;
      if (isComposing && selectionTouchesRange(selection.ranges, from, to)) return true;
      return selectionStrictlyInside(selection.ranges, from, to);
    },
    queueReplace: (from, to, decoration, atomic, isInlineClosingMark = false) => {
      if (from >= to || from < 0 || to > doc.length) return;
      // ViewPlugin replace decorations cannot cross line breaks.
      if (doc.lineAt(from).number !== doc.lineAt(to).number) return;
      if (isNewReplaceOnComposingLine(from, to)) return;
      ctx.replaceEntries.push({ from, to, decoration, atomic });
      if (isInlineClosingMark) ctx.inlineHiddenMarks.push({ from, to });
    },
  };

  for (const { from, to } of view.visibleRanges) {
    tree.iterate({
      from,
      to,
      enter: (node) => decorateSyntaxNode(ctx, node, from, to),
    });
    decorateCjkBoldFallbacks(ctx, from, to);
  }

  // Ensure replace decorations are strictly non-overlapping so CodeMirror never throws.
  ctx.replaceEntries.sort((a, b) => a.from - b.from || b.to - a.to);
  const atomicRanges: Range<Decoration>[] = [];
  const appliedReplaces: Array<{ from: number; to: number }> = [];
  let lastReplaceTo = -1;
  for (const entry of ctx.replaceEntries) {
    if (entry.from < lastReplaceTo) continue;
    lastReplaceTo = entry.to;
    appliedReplaces.push({ from: entry.from, to: entry.to });
    ctx.markRanges.push(entry.decoration.range(entry.from, entry.to));
    if (entry.atomic) {
      atomicRanges.push(ATOMIC_RANGE_DECORATION.range(entry.from, entry.to));
    }
  }

  return {
    decorations: Decoration.set(ctx.markRanges, true),
    atomicRanges: Decoration.set(atomicRanges, true),
    inlineHiddenMarks: ctx.inlineHiddenMarks,
    appliedReplaces,
    deferredForComposition,
  };
}

export function buildMarkdownDecorations(view: EditorView): DecorationSet {
  return buildMarkdownLivePreview(view).decorations;
}

const composerMarkdownLivePreviewPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    atomicRanges: DecorationSet;
    inlineHiddenMarks: Array<{ from: number; to: number }>;
    private preCompositionReplaces: Array<{ from: number; to: number }>;
    private wasComposing: boolean;
    private deferredForComposition: boolean;
    private destroyed = false;

    constructor(view: EditorView) {
      this.wasComposing = view.composing || view.compositionStarted;
      const preview = buildMarkdownLivePreview(view);
      this.decorations = preview.decorations;
      this.atomicRanges = preview.atomicRanges;
      this.inlineHiddenMarks = preview.inlineHiddenMarks;
      this.preCompositionReplaces = preview.appliedReplaces;
      this.deferredForComposition = preview.deferredForComposition;
    }

    update(update: ViewUpdate) {
      const isComposing = update.view.composing || update.view.compositionStarted;
      const composingChanged = this.wasComposing !== isComposing;
      this.wasComposing = isComposing;

      if (isComposing && update.docChanged) {
        this.preCompositionReplaces = mapIntactRanges(this.preCompositionReplaces, update.changes);
      }

      if (
        update.docChanged ||
        update.selectionSet ||
        update.viewportChanged ||
        update.focusChanged ||
        composingChanged ||
        syntaxTree(update.startState) !== syntaxTree(update.state)
      ) {
        const preview = buildMarkdownLivePreview(
          update.view,
          isComposing ? this.preCompositionReplaces : undefined,
        );
        this.decorations = preview.decorations;
        this.atomicRanges = preview.atomicRanges;
        this.inlineHiddenMarks = preview.inlineHiddenMarks;
        this.deferredForComposition = preview.deferredForComposition;
        if (!isComposing) {
          this.preCompositionReplaces = preview.appliedReplaces;
        }
      }
    }

    schedulePostCompositionRefresh(view: EditorView) {
      if (!this.deferredForComposition) return;
      // Wait two microtasks so CodeMirror's own compositionend observer and its
      // pending-mutation flush run first; only dispatch a refresh if still deferred.
      queueMicrotask(() => {
        queueMicrotask(() => {
          if (
            this.destroyed ||
            !this.deferredForComposition ||
            view.composing ||
            view.compositionStarted
          ) {
            return;
          }
          view.dispatch({});
        });
      });
    }

    destroy() {
      this.destroyed = true;
    }
  },
  {
    decorations: (plugin) => plugin.decorations,
    eventObservers: {
      compositionend(_event, view) {
        this.schedulePostCompositionRefresh(view);
      },
    },
  },
);

export const composerMarkdownDecorations = [
  composerMarkdownLivePreviewPlugin,
  EditorView.atomicRanges.of(
    (view) => view.plugin(composerMarkdownLivePreviewPlugin)?.atomicRanges ?? Decoration.none,
  ),
];

export function createComposerMarkdownLanguageExtension() {
  return getLanguageForFile("composer.md")?.extension ?? [];
}

// CodeMirror 的 style-mod 对新创建的 StyleModule 只追加不回收，按主题值缓存以避免重复渲染泄漏 CSS 规则。
const composerMarkdownThemeCache = new Map<string, Extension>();

export function getComposerMarkdownThemeKey(theme: ComposerMarkdownTheme): string {
  const syntaxEntries = Object.keys(theme.syntax)
    .sort()
    .map((role) => `${role}:${theme.syntax[role as HighlightStyle]}`)
    .join(",");
  return [
    theme.colorScheme,
    theme.foreground,
    theme.foregroundMuted,
    theme.foregroundExtraMuted,
    theme.accent,
    theme.accentBright,
    theme.linkColor ?? theme.accentBright,
    theme.accentForeground,
    theme.border,
    theme.codeBackground,
    theme.selection,
    theme.cursor,
    theme.uiFont,
    theme.monoFont,
    String(theme.contentFontSize),
    String(theme.codeFontSize),
    syntaxEntries,
  ].join("\0");
}

export function createComposerMarkdownTheme(theme: ComposerMarkdownTheme): Extension {
  const key = getComposerMarkdownThemeKey(theme);
  const cached = composerMarkdownThemeCache.get(key);
  if (cached) {
    return cached;
  }
  const extension = [
    EditorView.theme(composerMarkdownThemeRules(theme), { dark: theme.colorScheme === "dark" }),
    syntaxHighlighting(composerMarkdownHighlightStyle(theme)),
  ];
  composerMarkdownThemeCache.set(key, extension);
  return extension;
}

export function composerMarkdownHighlightStyle(theme: ComposerMarkdownTheme) {
  const linkColor = theme.linkColor ?? theme.accentBright;
  return createCodeMirrorHighlightStyle({
    ...theme.syntax,
    heading: theme.foreground,
    link: linkColor,
    meta: theme.foregroundExtraMuted,
  });
}

export function composerMarkdownThemeRules(theme: ComposerMarkdownTheme) {
  const linkColor = theme.linkColor ?? theme.accentBright;
  return {
    "&": {
      width: "100%",
      backgroundColor: "transparent",
      color: theme.foreground,
      fontFamily: theme.uiFont,
      fontSize: `${theme.contentFontSize}px`,
      fontWeight: "400",
    },
    "&.cm-focused": {
      outline: "none",
    },
    ".cm-scroller": {
      overflowX: "hidden",
      overflowY: "auto",
      scrollbarGutter: "stable",
      fontFamily: theme.uiFont,
      lineHeight: "1.45",
    },
    ".cm-content": {
      padding: "0",
      minHeight: "100%",
      caretColor: theme.cursor,
    },
    ".cm-line": {
      padding: "0",
      overflowWrap: "anywhere",
      wordBreak: "break-word",
    },
    ".cm-placeholder": {
      color: theme.foregroundExtraMuted,
      pointerEvents: "none",
    },
    ".cm-cursor, .cm-dropCursor": {
      borderLeftColor: theme.cursor,
    },
    "&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground": {
      backgroundColor: theme.selection,
    },
    ".cm-selectionBackground, ::selection": {
      backgroundColor: theme.selection,
    },
    // Headings — clear visual hierarchy aligned with MarkdownRenderer
    ".cm-line.cm-md-h1": {
      fontSize: "1.45em",
      lineHeight: "1.3",
      fontWeight: "700",
      paddingTop: "2px",
      paddingBottom: "2px",
    },
    ".cm-line.cm-md-h2": {
      fontSize: "1.3em",
      lineHeight: "1.32",
      fontWeight: "700",
      paddingTop: "2px",
      paddingBottom: "1px",
    },
    ".cm-line.cm-md-h3": {
      fontSize: "1.18em",
      lineHeight: "1.35",
      fontWeight: "700",
      paddingTop: "1px",
    },
    ".cm-line.cm-md-h4": {
      fontSize: "1.08em",
      lineHeight: "1.38",
      fontWeight: "600",
    },
    ".cm-line.cm-md-h5": {
      fontSize: "1.02em",
      lineHeight: "1.4",
      fontWeight: "600",
    },
    ".cm-line.cm-md-h6": {
      fontSize: "1em",
      lineHeight: "1.4",
      fontWeight: "600",
      color: theme.foregroundMuted,
    },
    // Inline emphasis & links
    ".cm-md-strong": {
      fontWeight: "700",
    },
    ".cm-md-em": {
      fontStyle: "italic",
    },
    ".cm-md-strike": {
      textDecoration: "line-through",
      color: theme.foregroundMuted,
    },
    ".cm-md-inline-code": {
      fontFamily: theme.monoFont,
      fontSize: `${Math.max(11, theme.codeFontSize)}px`,
      backgroundColor: theme.codeBackground,
      borderRadius: "4px",
      padding: "1px 5px",
    },
    ".cm-md-link": {
      color: linkColor,
    },
    ".cm-md-link-live": {
      textDecoration: "underline",
      textDecorationColor: resolveWebLinkUnderlineColor(linkColor),
      textUnderlineOffset: "3px",
    },
    ".cm-md-url, .cm-md-url span": {
      color: theme.foregroundMuted,
      textDecoration: "underline",
      textDecorationStyle: "dotted",
      textUnderlineOffset: "2px",
    },
    // Live Preview lists with hanging indents
    ".cm-line.cm-md-list-line": {
      paddingLeft: "calc(1.5em + var(--cm-list-depth, 0) * 1.4em)",
      textIndent: "-1.5em",
    },
    ".cm-line.cm-md-ordered-line": {
      paddingLeft: "calc(var(--cm-ol-width, 1.75em) + var(--cm-list-depth, 0) * 1.4em)",
      textIndent: "calc(-1 * var(--cm-ol-width, 1.75em))",
    },
    ".cm-line.cm-md-task-line": {
      paddingLeft: "calc(1.75em + var(--cm-list-depth, 0) * 1.4em)",
      textIndent: "-1.75em",
    },
    ".cm-line.cm-md-task-checked": {
      color: theme.foregroundMuted,
      textDecoration: "line-through",
    },
    ".cm-md-bullet-widget": {
      display: "inline-block",
      width: "1.5em",
      textAlign: "center",
      textIndent: "0",
      color: theme.accentBright,
      fontWeight: "700",
      userSelect: "none",
      verticalAlign: "baseline",
    },
    ".cm-md-bullet-depth-1": {
      color: theme.foregroundMuted,
      fontWeight: "600",
    },
    ".cm-md-bullet-depth-2": {
      color: theme.foregroundMuted,
      fontSize: "0.82em",
    },
    ".cm-md-ordered-widget": {
      display: "inline-block",
      width: "var(--cm-ol-width, 1.75em)",
      paddingRight: "0.4em",
      boxSizing: "border-box",
      textAlign: "right",
      textIndent: "0",
      color: theme.foregroundMuted,
      fontVariantNumeric: "tabular-nums",
      fontWeight: "600",
      userSelect: "none",
    },
    ".cm-md-task-widget": {
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      width: "1.75em",
      textIndent: "0",
      verticalAlign: "middle",
      cursor: "pointer",
      userSelect: "none",
    },
    ".cm-md-task-checkbox": {
      display: "inline-flex",
      alignItems: "center",
      justifyContent: "center",
      width: "14px",
      height: "14px",
      borderRadius: "4px",
      border: `1.5px solid ${theme.foregroundMuted}`,
      backgroundColor: "transparent",
      color: theme.accentForeground,
      boxSizing: "border-box",
      transform: "translateY(-1px)",
      transition: "background-color 120ms ease, border-color 120ms ease",
    },
    ".cm-md-task-checkbox-checked": {
      backgroundColor: theme.accent,
      borderColor: theme.accent,
    },
    // Fallback raw list/task markers when revealed
    ".cm-md-list-mark, .cm-md-list-mark span": {
      color: theme.accentBright,
      fontWeight: "600",
    },
    ".cm-md-task-mark, .cm-md-task-mark span": {
      fontFamily: theme.monoFont,
      color: theme.accentBright,
      fontWeight: "600",
    },
    // Muted syntax delimiters (shown when cursor enters node to edit)
    ".cm-md-mark, .cm-md-mark span": {
      color: theme.foregroundExtraMuted,
      fontWeight: "400",
      fontStyle: "normal",
      textDecoration: "none",
    },
    ".cm-md-code-mark, .cm-md-code-mark span": {
      fontFamily: theme.monoFont,
      color: theme.foregroundExtraMuted,
      fontWeight: "400",
    },
    ".cm-md-code-info, .cm-md-code-info span": {
      fontFamily: theme.monoFont,
      color: theme.foregroundMuted,
      fontStyle: "italic",
    },
    ".cm-md-code-lang-badge, .cm-md-code-lang-badge span": {
      fontFamily: theme.monoFont,
      fontSize: `${Math.max(10, theme.codeFontSize - 2)}px`,
      color: theme.foregroundExtraMuted,
      textTransform: "uppercase",
      letterSpacing: "0.04em",
    },
    // Block-level surfaces
    ".cm-line.cm-md-codeblock-line": {
      backgroundColor: theme.codeBackground,
      fontFamily: theme.monoFont,
      fontSize: `${theme.codeFontSize}px`,
      lineHeight: `${Math.round(theme.codeFontSize * 1.55)}px`,
      paddingLeft: "10px",
      paddingRight: "10px",
      boxShadow: `0 0.5px 0 0 ${theme.codeBackground}`,
    },
    ".cm-line.cm-md-codeblock-first": {
      borderTopLeftRadius: "6px",
      borderTopRightRadius: "6px",
      paddingTop: "4px",
      marginTop: "3px",
    },
    ".cm-line.cm-md-codeblock-last": {
      borderBottomLeftRadius: "6px",
      borderBottomRightRadius: "6px",
      paddingBottom: "4px",
      marginBottom: "3px",
      boxShadow: "none",
    },
    ".cm-line.cm-md-codeblock-fence-collapsed": {
      lineHeight: "4px",
      minHeight: "4px",
      fontSize: "4px",
    },
    ".cm-line.cm-md-blockquote-line": {
      borderLeft: `3px solid ${theme.foregroundExtraMuted}`,
      paddingLeft: "calc(10px + (var(--cm-quote-depth, 1) - 1) * 10px)",
      color: theme.foregroundMuted,
    },
    ".cm-line.cm-md-blockquote-line.cm-md-list-line": {
      paddingLeft:
        "calc(10px + (var(--cm-quote-depth, 1) - 1) * 10px + 1.5em + var(--cm-list-depth, 0) * 1.4em)",
    },
    ".cm-line.cm-md-blockquote-line.cm-md-ordered-line": {
      paddingLeft:
        "calc(10px + (var(--cm-quote-depth, 1) - 1) * 10px + var(--cm-ol-width, 1.75em) + var(--cm-list-depth, 0) * 1.4em)",
    },
    ".cm-line.cm-md-blockquote-line.cm-md-task-line": {
      paddingLeft:
        "calc(10px + (var(--cm-quote-depth, 1) - 1) * 10px + 1.75em + var(--cm-list-depth, 0) * 1.4em)",
    },
    ".cm-line.cm-md-table-line": {
      fontFamily: theme.monoFont,
      fontSize: `${theme.codeFontSize}px`,
    },
    ".cm-line.cm-md-table-header": {
      fontWeight: "600",
    },
    ".cm-line.cm-md-hr-line": {
      color: theme.foregroundExtraMuted,
    },
    ".cm-md-hr-widget": {
      display: "inline-flex",
      alignItems: "center",
      width: "100%",
      height: "1em",
      verticalAlign: "middle",
      userSelect: "none",
    },
    ".cm-md-hr-bar": {
      display: "block",
      width: "100%",
      height: "1px",
      backgroundColor: theme.border,
    },
  };
}

export interface MarkdownLineEdit {
  /** Replace from `lineFrom + replaceFrom` to `lineFrom + replaceTo` with `insert`. */
  replaceFrom: number;
  replaceTo: number;
  insert: string;
}

export type MarkdownNewlineContinuation = MarkdownLineEdit;

export type MarkdownListItemKind = "bullet" | "ordered" | "task";

export interface MarkdownListAncestor {
  indent: string;
  indentColumn: number;
  contentColumn: number;
  kind: MarkdownListItemKind;
  bulletChar?: string;
  orderedNumber?: number;
  orderedDelim?: string;
}

export interface MarkdownListEditContext {
  /** Active enclosing list ancestors from outermost to innermost. */
  ancestors: readonly MarkdownListAncestor[];
  /** Preceding list items in the same list block from nearest to farthest. */
  precedingItems: readonly MarkdownListAncestor[];
}

interface ParsedMarkdownListLine {
  quotePrefix: string;
  indent: string;
  indentColumn: number;
  kind: MarkdownListItemKind;
  markerStart: number;
  prefixEnd: number;
  contentColumn: number;
  bulletChar?: string;
  bulletSpace?: string;
  orderedNumber?: number;
  orderedNumberText?: string;
  orderedDelim?: string;
  orderedSpace?: string;
  taskSpace?: string;
  body: string;
}

const TASK_LIST_LINE_RE = /^([ \t]*)([-*+])([ \t]+)\[[ xX]\]([ \t]+)(.*)$/;
const BULLET_LIST_LINE_RE = /^([ \t]*)([-*+])([ \t]+)(.*)$/;
const ORDERED_LIST_LINE_RE = /^([ \t]*)(\d+)([.)])([ \t]+)(.*)$/;
const BLOCKQUOTE_LINE_RE = /^([ \t]*(?:>[ \t]?)+)(.*)$/;
const HEADING_PREFIX_RE = /^([ \t]{0,3}#{1,6}[ \t]+)(.*)$/;
const LAST_BLOCKQUOTE_LEVEL_RE = /^([ \t]*(?:>[ \t]?)*)(>[ \t]+)$/;

function splitBlockquotePrefix(lineText: string): { quotePrefix: string; rest: string } {
  const match = BLOCKQUOTE_PREFIX_RE.exec(lineText);
  if (!match) return { quotePrefix: "", rest: lineText };
  return { quotePrefix: match[1], rest: lineText.slice(match[1].length) };
}

function parseMarkdownListLine(lineText: string): ParsedMarkdownListLine | null {
  const { quotePrefix, rest } = splitBlockquotePrefix(lineText);

  const taskMatch = TASK_LIST_LINE_RE.exec(rest);
  if (taskMatch) {
    const [, indent, bulletChar, bulletSpace, taskSpace, body] = taskMatch;
    const indentColumn = measureCommonMarkIndent(indent);
    const markerStart = quotePrefix.length + indent.length;
    const prefixEnd = lineText.length - body.length;
    return {
      quotePrefix,
      indent,
      indentColumn,
      kind: "task",
      markerStart,
      prefixEnd,
      // CommonMark measures nesting against the list marker (`- `), not `[ ] `.
      contentColumn: indentColumn + bulletChar.length + 1,
      bulletChar,
      bulletSpace,
      taskSpace,
      body,
    };
  }

  const bulletMatch = BULLET_LIST_LINE_RE.exec(rest);
  if (bulletMatch) {
    const [, indent, bulletChar, bulletSpace, body] = bulletMatch;
    const indentColumn = measureCommonMarkIndent(indent);
    const markerStart = quotePrefix.length + indent.length;
    const prefixEnd = lineText.length - body.length;
    const padWidth =
      body.length === 0 ? 1 : Math.min(4, Math.max(1, measureCommonMarkIndent(bulletSpace)));
    return {
      quotePrefix,
      indent,
      indentColumn,
      kind: "bullet",
      markerStart,
      prefixEnd,
      contentColumn: indentColumn + bulletChar.length + padWidth,
      bulletChar,
      bulletSpace,
      body,
    };
  }

  const orderedMatch = ORDERED_LIST_LINE_RE.exec(rest);
  if (orderedMatch) {
    const [, indent, numStr, orderedDelim, orderedSpace, body] = orderedMatch;
    const indentColumn = measureCommonMarkIndent(indent);
    const markerStart = quotePrefix.length + indent.length;
    const prefixEnd = lineText.length - body.length;
    const padWidth =
      body.length === 0 ? 1 : Math.min(4, Math.max(1, measureCommonMarkIndent(orderedSpace)));
    return {
      quotePrefix,
      indent,
      indentColumn,
      kind: "ordered",
      markerStart,
      prefixEnd,
      contentColumn: indentColumn + numStr.length + orderedDelim.length + padWidth,
      orderedNumber: Number.parseInt(numStr, 10),
      orderedNumberText: numStr,
      orderedDelim,
      orderedSpace,
      body,
    };
  }

  return null;
}

function toListAncestor(parsed: ParsedMarkdownListLine): MarkdownListAncestor {
  return {
    indent: parsed.indent,
    indentColumn: parsed.indentColumn,
    contentColumn: parsed.contentColumn,
    kind: parsed.kind,
    bulletChar: parsed.bulletChar,
    orderedNumber: parsed.orderedNumber,
    orderedDelim: parsed.orderedDelim,
  };
}

function countQuoteDepth(quotePrefix: string): number {
  return quotePrefix.match(/>/g)?.length ?? 0;
}

function collectMarkdownListContext(
  doc: Text,
  lineNumber: number,
  quotePrefix: string,
  isLineInsideFencedCode?: (lineFrom: number) => boolean,
): MarkdownListEditContext {
  const targetQuoteDepth = countQuoteDepth(quotePrefix);
  const ancestorsReversed: MarkdownListAncestor[] = [];
  const precedingItems: MarkdownListAncestor[] = [];

  for (let num = lineNumber - 1; num >= 1; num -= 1) {
    const prevLine = doc.line(num);
    const prevText = prevLine.text;
    const { quotePrefix: prevQuote, rest } = splitBlockquotePrefix(prevText);
    if (countQuoteDepth(prevQuote) !== targetQuoteDepth) break;
    if (rest.trim().length === 0) continue;

    if (isLineInsideFencedCode?.(prevLine.from)) {
      const restLeading = rest.match(/^[ \t]*/)?.[0] ?? "";
      if (measureCommonMarkIndent(restLeading) === 0) break;
      continue;
    }

    const parsed = parseMarkdownListLine(prevText);
    if (parsed) {
      const item = toListAncestor(parsed);
      precedingItems.push(item);
      if (
        ancestorsReversed.length === 0 ||
        item.indentColumn < ancestorsReversed[ancestorsReversed.length - 1].indentColumn
      ) {
        ancestorsReversed.push(item);
      }
      if (item.indentColumn === 0) break;
      continue;
    }

    // Indented continuation lines stay inside the enclosing list; a column-0 non-list line ends it.
    const restLeading = rest.match(/^[ \t]*/)?.[0] ?? "";
    if (measureCommonMarkIndent(restLeading) === 0) break;
  }

  return {
    ancestors: ancestorsReversed.toReversed(),
    precedingItems,
  };
}

function computeIndentStops(context: MarkdownListEditContext): number[] {
  const { ancestors } = context;
  if (ancestors.length === 0) {
    // Allow one 2-space indent on a standalone line without crossing CommonMark's 4-space code block threshold.
    return [0, 2];
  }
  const stops: number[] = [];
  if (ancestors[0].indentColumn > 0) {
    stops.push(0);
  }
  for (const ancestor of ancestors) {
    if (stops.length === 0 || ancestor.indentColumn > stops[stops.length - 1]) {
      stops.push(ancestor.indentColumn);
    }
  }
  if (ancestors.length < MAX_LIST_DEPTH) {
    const deepest = ancestors[ancestors.length - 1];
    if (deepest.contentColumn > stops[stops.length - 1]) {
      stops.push(deepest.contentColumn);
    }
  }
  return stops;
}

function findNextIndentStop(stops: readonly number[], currentIndent: number): number | null {
  for (const stop of stops) {
    if (stop > currentIndent) return stop;
  }
  return null;
}

function findPrevIndentStop(stops: readonly number[], currentIndent: number): number {
  let prev = 0;
  for (const stop of stops) {
    if (stop < currentIndent) prev = stop;
    else break;
  }
  return prev;
}

function findNearestPrecedingAtIndent(
  precedingItems: readonly MarkdownListAncestor[],
  targetIndent: number,
): MarkdownListAncestor | null {
  for (const item of precedingItems) {
    if (item.indentColumn < targetIndent) return null;
    if (item.indentColumn === targetIndent) return item;
  }
  return null;
}

function formatContinuationPrefix(item: MarkdownListAncestor, indentSpaces: string): string {
  if (item.kind === "task") {
    return `${indentSpaces}${item.bulletChar ?? "-"} [ ] `;
  }
  if (item.kind === "ordered") {
    const nextNumber = (item.orderedNumber ?? 0) + 1;
    return `${indentSpaces}${nextNumber}${item.orderedDelim ?? "."} `;
  }
  return `${indentSpaces}${item.bulletChar ?? "-"} `;
}

function formatOwnMarker(parsed: ParsedMarkdownListLine, orderedNumberOverride?: number): string {
  if (parsed.kind === "task") {
    return `${parsed.bulletChar ?? "-"}${parsed.bulletSpace ?? " "}[ ]${parsed.taskSpace ?? " "}`;
  }
  if (parsed.kind === "ordered") {
    const num = orderedNumberOverride ?? parsed.orderedNumber ?? 1;
    return `${num}${parsed.orderedDelim ?? "."}${parsed.orderedSpace ?? " "}`;
  }
  return `${parsed.bulletChar ?? "-"}${parsed.bulletSpace ?? " "}`;
}

function computeNextOrderedNumberAtIndent(
  context: MarkdownListEditContext,
  targetIndent: number,
): number {
  const sibling = findNearestPrecedingAtIndent(context.precedingItems, targetIndent);
  if (sibling?.kind === "ordered" && sibling.orderedNumber !== undefined) {
    return sibling.orderedNumber + 1;
  }
  return 1;
}

/**
 * Computes a Markdown list/blockquote continuation for a collapsed caret newline.
 * Outdents empty nested list items one level before exiting the list.
 * Returns null for ordinary lines so CodeMirror falls back to standard newline insertion.
 */
export function computeMarkdownNewlineContinuation(
  lineText: string,
  column: number,
  context?: MarkdownListEditContext,
): MarkdownNewlineContinuation | null {
  const beforeCaret = lineText.slice(0, column);
  const afterCaret = lineText.slice(column);

  const parsed = parseMarkdownListLine(beforeCaret);
  if (parsed) {
    if (parsed.body.length === 0 && afterCaret.length === 0) {
      if (parsed.indent.length > 0) {
        if (context) {
          const stops = computeIndentStops(context);
          const targetIndent = findPrevIndentStop(stops, parsed.indentColumn);
          const targetIndentStr = " ".repeat(targetIndent);
          const targetSibling = findNearestPrecedingAtIndent(context.precedingItems, targetIndent);
          const nextPrefix = targetSibling
            ? formatContinuationPrefix(targetSibling, targetIndentStr)
            : `${targetIndentStr}${formatOwnMarker(parsed)}`;
          return {
            replaceFrom: parsed.quotePrefix.length,
            replaceTo: column,
            insert: nextPrefix,
          };
        }
        const removeCount = parsed.indent.endsWith("\t") ? 1 : Math.min(2, parsed.indent.length);
        const reducedIndent = parsed.indent.slice(0, parsed.indent.length - removeCount);
        return {
          replaceFrom: parsed.quotePrefix.length,
          replaceTo: column,
          insert: `${reducedIndent}${formatOwnMarker(parsed)}`,
        };
      }
      return { replaceFrom: parsed.quotePrefix.length, replaceTo: column, insert: "" };
    }

    const quotePrefix =
      parsed.quotePrefix.length > 0 && !parsed.quotePrefix.endsWith(" ")
        ? `${parsed.quotePrefix} `
        : parsed.quotePrefix;
    if (parsed.kind === "task") {
      return {
        replaceFrom: column,
        replaceTo: column,
        insert: `\n${quotePrefix}${parsed.indent}${parsed.bulletChar}${parsed.bulletSpace}[ ]${parsed.taskSpace}`,
      };
    }
    if (parsed.kind === "ordered") {
      const nextNumber = (parsed.orderedNumber ?? 0) + 1;
      return {
        replaceFrom: column,
        replaceTo: column,
        insert: `\n${quotePrefix}${parsed.indent}${nextNumber}${parsed.orderedDelim}${parsed.orderedSpace}`,
      };
    }
    return {
      replaceFrom: column,
      replaceTo: column,
      insert: `\n${quotePrefix}${parsed.indent}${parsed.bulletChar}${parsed.bulletSpace}`,
    };
  }

  const quoteMatch = BLOCKQUOTE_LINE_RE.exec(beforeCaret);
  if (quoteMatch) {
    const [, prefix, body] = quoteMatch;
    if (body.trim().length === 0 && afterCaret.length === 0) {
      return { replaceFrom: 0, replaceTo: column, insert: "" };
    }
    const normalizedPrefix = prefix.endsWith(" ") ? prefix : `${prefix} `;
    return { replaceFrom: column, replaceTo: column, insert: `\n${normalizedPrefix}` };
  }

  return null;
}

/**
 * Computes a Backspace edit when the collapsed caret sits immediately after a Live Preview
 * block prefix (list marker, task checkbox, heading hash prefix, or blockquote marker).
 * Indented list items outdent one level first; top-level prefixes convert back to plain text.
 */
export function computeMarkdownBackspaceEdit(
  lineText: string,
  column: number,
  context?: MarkdownListEditContext,
): MarkdownLineEdit | null {
  if (column <= 0) return null;
  const beforeCaret = lineText.slice(0, column);

  const parsed = parseMarkdownListLine(beforeCaret);
  if (parsed && parsed.body.length === 0) {
    if (parsed.indent.length > 0) {
      if (context) {
        const stops = computeIndentStops(context);
        const targetIndent = findPrevIndentStop(stops, parsed.indentColumn);
        const targetIndentStr = " ".repeat(targetIndent);
        if (parsed.kind === "ordered") {
          const sibling = findNearestPrecedingAtIndent(context.precedingItems, targetIndent);
          const nextNum =
            sibling?.kind === "ordered" && sibling.orderedNumber !== undefined
              ? sibling.orderedNumber + 1
              : (parsed.orderedNumber ?? 1);
          return {
            replaceFrom: parsed.quotePrefix.length,
            replaceTo: column,
            insert: `${targetIndentStr}${nextNum}${parsed.orderedDelim}${parsed.orderedSpace}`,
          };
        }
        return {
          replaceFrom: parsed.quotePrefix.length,
          replaceTo: parsed.markerStart,
          insert: targetIndentStr,
        };
      }
      const removeCount = parsed.indent.endsWith("\t") ? 1 : Math.min(2, parsed.indent.length);
      return {
        replaceFrom: parsed.quotePrefix.length + parsed.indent.length - removeCount,
        replaceTo: parsed.quotePrefix.length + parsed.indent.length,
        insert: "",
      };
    }
    return { replaceFrom: parsed.quotePrefix.length, replaceTo: column, insert: "" };
  }

  const headingMatch = HEADING_PREFIX_RE.exec(beforeCaret);
  if (headingMatch && headingMatch[2].length === 0) {
    return { replaceFrom: 0, replaceTo: column, insert: "" };
  }

  const quoteMatch = LAST_BLOCKQUOTE_LEVEL_RE.exec(beforeCaret);
  if (quoteMatch) {
    const keepLen = quoteMatch[1].length;
    return { replaceFrom: keepLen, replaceTo: column, insert: "" };
  }

  return null;
}

/**
 * Indents a Markdown list item to the next valid CommonMark nesting level when pressing Tab.
 * Aligns under ordered parents (e.g. 3 spaces under `1. `) and renumbers nested ordered items
 * so the resulting Markdown parses identically in Live Preview and CommonMark renderers.
 */
export function computeMarkdownListIndentEdit(
  lineText: string,
  context?: MarkdownListEditContext,
): MarkdownLineEdit | null {
  const parsed = parseMarkdownListLine(lineText);
  if (!parsed) return null;

  if (!context) {
    if (measureVisualIndent(parsed.indent) >= MAX_LIST_DEPTH * 2) return null;
    return {
      replaceFrom: parsed.quotePrefix.length,
      replaceTo: parsed.quotePrefix.length,
      insert: "  ",
    };
  }

  const stops = computeIndentStops(context);
  const targetIndent = findNextIndentStop(stops, parsed.indentColumn);
  if (targetIndent === null) return null;

  const targetIndentStr = " ".repeat(targetIndent);
  if (parsed.kind === "ordered") {
    const nextNum = computeNextOrderedNumberAtIndent(context, targetIndent);
    return {
      replaceFrom: parsed.quotePrefix.length,
      replaceTo: parsed.prefixEnd,
      insert: `${targetIndentStr}${nextNum}${parsed.orderedDelim}${parsed.orderedSpace}`,
    };
  }

  return {
    replaceFrom: parsed.quotePrefix.length,
    replaceTo: parsed.markerStart,
    insert: targetIndentStr,
  };
}

export interface MarkdownDocumentChange {
  from: number;
  to: number;
  insert: string;
}

export interface FencedCodeContext {
  startLineNumber: number;
  enclosingListItemIndentColumn: number | null;
}

export interface OrderedListRenumberOptions {
  doc: Text;
  startLineNumber: number;
  quoteDepth: number;
  targetIndentColumn: number;
  delim: string;
  startNumber: number;
  prevOriginalNumber: number;
  initialSawBlankLine?: boolean;
  getFencedCodeContext?: (pos: number) => FencedCodeContext | null;
}

interface PendingChildIndentShift {
  oldContentColumn: number;
  newContentColumn: number;
  delta: number;
  needsShift: boolean;
  insertPositions: number[];
}

function flushChildIndentShift(
  shift: PendingChildIndentShift | null,
  changes: MarkdownDocumentChange[],
): void {
  if (!shift || !shift.needsShift || shift.delta <= 0) return;
  const spaces = " ".repeat(shift.delta);
  for (const pos of shift.insertPositions) {
    changes.push({ from: pos, to: pos, insert: spaces });
  }
}

function recordChildIndentLine(
  shift: PendingChildIndentShift | null,
  lineIndent: number,
  insertPos: number,
): void {
  if (!shift || lineIndent < shift.oldContentColumn) return;
  if (lineIndent < shift.newContentColumn) {
    shift.needsShift = true;
  }
  shift.insertPositions.push(insertPos);
}

interface OrderedSiblingMatch {
  orderedNumber: number;
  orderedNumberText: string;
  markerStart: number;
  contentColumn: number;
}

function isFenceInsideTargetList(options: {
  doc: Text;
  fenceContext: FencedCodeContext;
  quoteDepth: number;
  targetIndentColumn: number;
}): boolean {
  const { doc, fenceContext, quoteDepth, targetIndentColumn } = options;
  if (fenceContext.enclosingListItemIndentColumn === null) return false;
  if (fenceContext.enclosingListItemIndentColumn < targetIndentColumn) return false;
  const fenceLine = doc.line(fenceContext.startLineNumber);
  const { quotePrefix: fenceQuote } = splitBlockquotePrefix(fenceLine.text);
  return countQuoteDepth(fenceQuote) === quoteDepth;
}

function parseSiblingOrderedItem(lineText: string, delim: string): OrderedSiblingMatch | null {
  const parsed = parseMarkdownListLine(lineText);
  if (
    !parsed ||
    parsed.kind !== "ordered" ||
    parsed.orderedDelim !== delim ||
    parsed.orderedNumber === undefined ||
    parsed.orderedNumberText === undefined
  ) {
    return null;
  }
  return {
    orderedNumber: parsed.orderedNumber,
    orderedNumberText: parsed.orderedNumberText,
    markerStart: parsed.markerStart,
    contentColumn: parsed.contentColumn,
  };
}

function applyOrderedItemRenumber(options: {
  lineFrom: number;
  item: OrderedSiblingMatch;
  expectedNumber: number;
  changes: MarkdownDocumentChange[];
}): PendingChildIndentShift | null {
  const { lineFrom, item, expectedNumber, changes } = options;
  if (item.orderedNumber === expectedNumber) return null;

  const nextNumText = String(expectedNumber);
  const numFrom = lineFrom + item.markerStart;
  const numTo = numFrom + item.orderedNumberText.length;
  changes.push({ from: numFrom, to: numTo, insert: nextNumText });

  const widthDelta = nextNumText.length - item.orderedNumberText.length;
  if (widthDelta <= 0) return null;
  return {
    oldContentColumn: item.contentColumn,
    newContentColumn: item.contentColumn + widthDelta,
    delta: widthDelta,
    needsShift: false,
    insertPositions: [],
  };
}

/**
 * Collects minimal document edits to keep subsequent sibling ordered list items
 * sequentially numbered after inserting, removing, indenting, or outdenting an item.
 * When a renumbered item gains digits (e.g. `9.` -> `10.`), nested child lines whose
 * indent would fall below the new CommonMark content column are shifted right to stay nested.
 */
export function collectOrderedListRenumberChanges(
  options: OrderedListRenumberOptions,
): MarkdownDocumentChange[] {
  const { doc, startLineNumber, quoteDepth, targetIndentColumn, delim, getFencedCodeContext } =
    options;
  const changes: MarkdownDocumentChange[] = [];
  let nextNumber = options.startNumber;
  let prevOriginalNumber = options.prevOriginalNumber;
  let sawBlankLine = options.initialSawBlankLine ?? false;
  let activeShift: PendingChildIndentShift | null = null;

  for (let num = startLineNumber; num <= doc.lines; num += 1) {
    const line = doc.line(num);
    const { quotePrefix, rest } = splitBlockquotePrefix(line.text);
    if (countQuoteDepth(quotePrefix) !== quoteDepth) break;
    if (rest.trim().length === 0) {
      sawBlankLine = true;
      continue;
    }

    const leading = rest.match(/^[ \t]*/)?.[0] ?? "";
    const lineIndent = measureCommonMarkIndent(leading);
    const contentStartPos = line.from + quotePrefix.length + leading.length;
    const fenceContext = getFencedCodeContext?.(contentStartPos) ?? null;
    if (fenceContext !== null) {
      if (!isFenceInsideTargetList({ doc, fenceContext, quoteDepth, targetIndentColumn })) {
        break;
      }
      recordChildIndentLine(activeShift, lineIndent, contentStartPos);
      sawBlankLine = false;
      continue;
    }

    if (lineIndent < targetIndentColumn) break;
    if (lineIndent > targetIndentColumn) {
      recordChildIndentLine(activeShift, lineIndent, contentStartPos);
      sawBlankLine = false;
      continue;
    }

    flushChildIndentShift(activeShift, changes);
    activeShift = null;

    const item = parseSiblingOrderedItem(line.text, delim);
    if (!item) break;

    // Preserve an intentional new list starting at `1.` after a blank line unless `1` was
    // already the expected continuation of the preceding item (e.g. after `0.`).
    if (sawBlankLine && item.orderedNumber === 1 && prevOriginalNumber + 1 !== 1) {
      break;
    }

    const expectedNumber = nextNumber;
    nextNumber += 1;
    prevOriginalNumber = item.orderedNumber;
    sawBlankLine = false;
    activeShift = applyOrderedItemRenumber({
      lineFrom: line.from,
      item,
      expectedNumber,
      changes,
    });
  }

  flushChildIndentShift(activeShift, changes);
  return changes;
}

function findEnclosingFencedCodeContext(
  view: MarkdownCommandView,
  pos: number,
): FencedCodeContext | null {
  let node = syntaxTree(view.state).resolveInner(pos, 1);
  while (node) {
    if (node.name === "FencedCode") {
      const doc = view.state.doc;
      const startLineNumber = doc.lineAt(node.from).number;
      const listItem = findAncestorNode(node, "ListItem");
      let enclosingListItemIndentColumn: number | null = null;
      if (listItem) {
        const itemLine = doc.lineAt(listItem.from);
        const parsedItem = parseMarkdownListLine(itemLine.text);
        if (parsedItem) {
          enclosingListItemIndentColumn = parsedItem.indentColumn;
        }
      }
      return { startLineNumber, enclosingListItemIndentColumn };
    }
    if (!node.parent) break;
    node = node.parent;
  }
  return null;
}

export function isPositionInsideFencedCode(view: MarkdownCommandView, pos: number): boolean {
  let node = syntaxTree(view.state).resolveInner(pos, -1);
  while (node) {
    if (node.name === "FencedCode") return true;
    if (!node.parent) break;
    node = node.parent;
  }
  return false;
}

interface OrderedMarkerRef {
  number: number;
  delim: string;
}

function findMatchingPrecedingOrderedNumber(
  precedingItems: readonly MarkdownListAncestor[],
  targetIndent: number,
  delim: string,
): number | null {
  const sibling = findNearestPrecedingAtIndent(precedingItems, targetIndent);
  if (
    sibling?.kind === "ordered" &&
    sibling.orderedDelim === delim &&
    sibling.orderedNumber !== undefined
  ) {
    return sibling.orderedNumber;
  }
  return null;
}

function collectOutdentRenumberChanges(options: {
  view: MarkdownCommandView;
  nextLineNumber: number;
  quoteDepth: number;
  parsedBefore: ParsedMarkdownListLine;
  parsedAfter: ParsedMarkdownListLine;
  context: MarkdownListEditContext;
}): MarkdownDocumentChange[] {
  const { view, nextLineNumber, quoteDepth, parsedBefore, parsedAfter, context } = options;
  const doc = view.state.doc;
  if (nextLineNumber > doc.lines) return [];
  const getFencedCodeContext = (pos: number) => findEnclosingFencedCodeContext(view, pos);
  const changes: MarkdownDocumentChange[] = [];

  if (
    parsedBefore.kind === "ordered" &&
    parsedBefore.orderedDelim !== undefined &&
    parsedBefore.indentColumn > parsedAfter.indentColumn
  ) {
    // Remaining ordered items at the previous nested indent now start a fresh sublist under the outdented line.
    changes.push(
      ...collectOrderedListRenumberChanges({
        doc,
        startLineNumber: nextLineNumber,
        quoteDepth,
        targetIndentColumn: parsedBefore.indentColumn,
        delim: parsedBefore.orderedDelim,
        startNumber: 1,
        prevOriginalNumber: parsedBefore.orderedNumber ?? 0,
        getFencedCodeContext,
      }),
    );
  }

  if (
    parsedAfter.kind === "ordered" &&
    parsedAfter.orderedNumber !== undefined &&
    parsedAfter.orderedDelim !== undefined
  ) {
    const prevOrderedNumber = findMatchingPrecedingOrderedNumber(
      context.precedingItems,
      parsedAfter.indentColumn,
      parsedAfter.orderedDelim,
    );
    changes.push(
      ...collectOrderedListRenumberChanges({
        doc,
        startLineNumber: nextLineNumber,
        quoteDepth,
        targetIndentColumn: parsedAfter.indentColumn,
        delim: parsedAfter.orderedDelim,
        startNumber: parsedAfter.orderedNumber + 1,
        prevOriginalNumber: prevOrderedNumber ?? parsedAfter.orderedNumber,
        getFencedCodeContext,
      }),
    );
  }

  return changes;
}

function collectNewlineRenumberChanges(options: {
  view: MarkdownCommandView;
  line: ReturnType<Text["line"]>;
  column: number;
  continuation: MarkdownNewlineContinuation;
  context: MarkdownListEditContext;
}): MarkdownDocumentChange[] {
  const { view, line, column, continuation, context } = options;
  const doc = view.state.doc;
  const nextLineNumber = line.number + 1;
  if (nextLineNumber > doc.lines) return [];

  const parsedBefore = parseMarkdownListLine(line.text.slice(0, column));
  if (!parsedBefore) return [];

  const quoteDepth = countQuoteDepth(parsedBefore.quotePrefix);
  const getFencedCodeContext = (pos: number) => findEnclosingFencedCodeContext(view, pos);

  if (continuation.insert.startsWith("\n")) {
    if (
      parsedBefore.kind !== "ordered" ||
      parsedBefore.orderedNumber === undefined ||
      parsedBefore.orderedDelim === undefined
    ) {
      return [];
    }
    return collectOrderedListRenumberChanges({
      doc,
      startLineNumber: nextLineNumber,
      quoteDepth,
      targetIndentColumn: parsedBefore.indentColumn,
      delim: parsedBefore.orderedDelim,
      startNumber: parsedBefore.orderedNumber + 2,
      prevOriginalNumber: parsedBefore.orderedNumber,
      getFencedCodeContext,
    });
  }

  const newLineText =
    line.text.slice(0, continuation.replaceFrom) +
    continuation.insert +
    line.text.slice(continuation.replaceTo);
  const newParsed = parseMarkdownListLine(newLineText);
  if (!newParsed) {
    if (
      parsedBefore.kind !== "ordered" ||
      parsedBefore.orderedNumber === undefined ||
      parsedBefore.orderedDelim === undefined
    ) {
      return [];
    }
    const prevOrderedNumber = findMatchingPrecedingOrderedNumber(
      context.precedingItems,
      parsedBefore.indentColumn,
      parsedBefore.orderedDelim,
    );
    const startNumber =
      prevOrderedNumber !== null ? prevOrderedNumber + 1 : parsedBefore.orderedNumber;
    return collectOrderedListRenumberChanges({
      doc,
      startLineNumber: nextLineNumber,
      quoteDepth,
      targetIndentColumn: parsedBefore.indentColumn,
      delim: parsedBefore.orderedDelim,
      startNumber,
      prevOriginalNumber: parsedBefore.orderedNumber,
      initialSawBlankLine: true,
      getFencedCodeContext,
    });
  }

  return collectOutdentRenumberChanges({
    view,
    nextLineNumber,
    quoteDepth,
    parsedBefore,
    parsedAfter: newParsed,
    context,
  });
}

function findLazyContinuationOrderedNumber(options: {
  view: MarkdownCommandView;
  line: ReturnType<Text["line"]>;
  quoteDepth: number;
  targetIndentColumn: number;
  delim: string;
  context: MarkdownListEditContext;
}): number | null {
  const { view, line, quoteDepth, targetIndentColumn, delim, context } = options;
  if (line.number <= 1) return null;
  const prevLine = view.state.doc.line(line.number - 1);
  const { quotePrefix: prevQuote, rest: prevRest } = splitBlockquotePrefix(prevLine.text);
  if (countQuoteDepth(prevQuote) !== quoteDepth || prevRest.trim().length === 0) return null;

  const prevLeading = prevRest.match(/^[ \t]*/)?.[0] ?? "";
  const prevContentPos = prevLine.from + prevQuote.length + prevLeading.length;
  if (findEnclosingFencedCodeContext(view, prevContentPos) !== null) return null;

  return findMatchingPrecedingOrderedNumber(context.precedingItems, targetIndentColumn, delim);
}

function collectBackspaceRenumberChanges(options: {
  view: MarkdownCommandView;
  line: ReturnType<Text["line"]>;
  blockEdit: MarkdownLineEdit;
  context: MarkdownListEditContext;
}): MarkdownDocumentChange[] {
  const { view, line, blockEdit, context } = options;
  const doc = view.state.doc;
  const nextLineNumber = line.number + 1;
  if (nextLineNumber > doc.lines) return [];

  const parsedBefore = parseMarkdownListLine(line.text);
  if (!parsedBefore) return [];

  const quoteDepth = countQuoteDepth(parsedBefore.quotePrefix);
  const newLineText =
    line.text.slice(0, blockEdit.replaceFrom) +
    blockEdit.insert +
    line.text.slice(blockEdit.replaceTo);
  const newParsed = parseMarkdownListLine(newLineText);

  if (!newParsed) {
    if (
      parsedBefore.kind !== "ordered" ||
      parsedBefore.orderedNumber === undefined ||
      parsedBefore.orderedDelim === undefined
    ) {
      return [];
    }
    const getFencedCodeContext = (pos: number) => findEnclosingFencedCodeContext(view, pos);
    const { rest: newRest } = splitBlockquotePrefix(newLineText);
    if (newRest.trim().length === 0) {
      const prevOrderedNumber = findMatchingPrecedingOrderedNumber(
        context.precedingItems,
        parsedBefore.indentColumn,
        parsedBefore.orderedDelim,
      );
      const startNumber =
        prevOrderedNumber !== null ? prevOrderedNumber + 1 : parsedBefore.orderedNumber;
      return collectOrderedListRenumberChanges({
        doc,
        startLineNumber: nextLineNumber,
        quoteDepth,
        targetIndentColumn: parsedBefore.indentColumn,
        delim: parsedBefore.orderedDelim,
        startNumber,
        prevOriginalNumber: parsedBefore.orderedNumber,
        initialSawBlankLine: true,
        getFencedCodeContext,
      });
    }

    const lazyPrevNumber = findLazyContinuationOrderedNumber({
      view,
      line,
      quoteDepth,
      targetIndentColumn: parsedBefore.indentColumn,
      delim: parsedBefore.orderedDelim,
      context,
    });
    return collectOrderedListRenumberChanges({
      doc,
      startLineNumber: nextLineNumber,
      quoteDepth,
      targetIndentColumn: parsedBefore.indentColumn,
      delim: parsedBefore.orderedDelim,
      startNumber: lazyPrevNumber !== null ? lazyPrevNumber + 1 : 1,
      prevOriginalNumber: parsedBefore.orderedNumber,
      getFencedCodeContext,
    });
  }

  return collectOutdentRenumberChanges({
    view,
    nextLineNumber,
    quoteDepth,
    parsedBefore,
    parsedAfter: newParsed,
    context,
  });
}

export function insertMarkdownNewline(view: MarkdownCommandView): boolean {
  const { selection, doc } = view.state;
  if (selection.ranges.length !== 1 || !selection.main.empty) return false;
  const pos = selection.main.head;
  if (isPositionInsideFencedCode(view, pos)) return false;

  const line = doc.lineAt(pos);
  const column = pos - line.from;
  const { quotePrefix } = splitBlockquotePrefix(line.text);
  const context = collectMarkdownListContext(doc, line.number, quotePrefix, (lineFrom) =>
    isPositionInsideFencedCode(view, lineFrom),
  );
  const continuation = computeMarkdownNewlineContinuation(line.text, column, context);
  if (!continuation) return false;

  const from = line.from + continuation.replaceFrom;
  const to = line.from + continuation.replaceTo;
  const renumberChanges = collectNewlineRenumberChanges({
    view,
    line,
    column,
    continuation,
    context,
  });
  view.dispatch({
    changes: [{ from, to, insert: continuation.insert }, ...renumberChanges],
    selection: { anchor: from + continuation.insert.length },
    scrollIntoView: true,
    userEvent: "input",
  });
  return true;
}

export function handleMarkdownBackspace(view: EditorView): boolean {
  return applyMarkdownBackspace(
    view,
    view.plugin(composerMarkdownLivePreviewPlugin)?.inlineHiddenMarks ?? [],
  );
}

export function applyMarkdownBackspace(
  view: MarkdownCommandView,
  inlineHiddenMarks: readonly { from: number; to: number }[],
): boolean {
  if (view.composing || view.state.readOnly) return false;
  const { selection, doc } = view.state;
  if (selection.ranges.length !== 1 || !selection.main.empty) return false;
  const pos = selection.main.head;
  if (pos <= 0 || isPositionInsideFencedCode(view, pos)) return false;

  const line = doc.lineAt(pos);
  const { quotePrefix } = splitBlockquotePrefix(line.text);
  const context = collectMarkdownListContext(doc, line.number, quotePrefix, (lineFrom) =>
    isPositionInsideFencedCode(view, lineFrom),
  );
  const blockEdit = computeMarkdownBackspaceEdit(line.text, pos - line.from, context);
  if (blockEdit) {
    const from = line.from + blockEdit.replaceFrom;
    const to = line.from + blockEdit.replaceTo;
    const removed = to - from;
    const nextCursor = pos - removed + blockEdit.insert.length;
    const renumberChanges = collectBackspaceRenumberChanges({
      view,
      line,
      blockEdit,
      context,
    });
    view.dispatch({
      changes: [{ from, to, insert: blockEdit.insert }, ...renumberChanges],
      selection: { anchor: Math.max(line.from, nextCursor) },
      scrollIntoView: true,
      userEvent: "delete.backward",
    });
    return true;
  }

  // When backspacing immediately after a hidden multi-char inline closing delimiter
  // (e.g. `**bold**|` or `[docs](https://...)|`), delete only the final character so
  // atomicRanges does not wipe the entire closing URL/syntax at once.
  {
    for (const hidden of inlineHiddenMarks) {
      if (hidden.to === pos && hidden.to - hidden.from > 1) {
        view.dispatch({
          changes: { from: pos - 1, to: pos, insert: "" },
          selection: { anchor: pos - 1 },
          scrollIntoView: true,
          userEvent: "delete.backward",
        });
        return true;
      }
    }
  }

  return false;
}

function mapPositionAcrossListEdit(
  pos: number,
  lineFrom: number,
  oldPrefixLen: number,
  edit: MarkdownLineEdit,
): number {
  const oldPrefixEnd = lineFrom + oldPrefixLen;
  const delta = edit.insert.length - (edit.replaceTo - edit.replaceFrom);
  const newPrefixEnd = oldPrefixEnd + delta;
  if (pos <= lineFrom) return pos;
  if (pos >= oldPrefixEnd) return pos + delta;
  return newPrefixEnd;
}

function tryIndentEmptyLineAfterList(
  view: MarkdownCommandView,
  line: { from: number; to: number; number: number; text: string },
  pos: number,
): boolean {
  if (line.number <= 1) return false;
  const { quotePrefix, rest } = splitBlockquotePrefix(line.text);
  if (!LEADING_WHITESPACE_ONLY_RE.test(rest)) return false;

  // Only capture Tab on a blank line when the immediately preceding line is non-blank
  // and belongs to an enclosing list (e.g. right after clearing a continued list marker).
  const prevLineText = view.state.doc.line(line.number - 1).text;
  const { quotePrefix: prevQuote, rest: prevRest } = splitBlockquotePrefix(prevLineText);
  if (countQuoteDepth(prevQuote) !== countQuoteDepth(quotePrefix) || prevRest.trim().length === 0) {
    return false;
  }

  const context = collectMarkdownListContext(view.state.doc, line.number, quotePrefix, (lineFrom) =>
    isPositionInsideFencedCode(view, lineFrom),
  );
  if (context.ancestors.length === 0) return false;

  const stops = computeIndentStops(context);
  const currentIndent = measureCommonMarkIndent(rest);
  const targetIndent = findNextIndentStop(stops, currentIndent);
  if (targetIndent === null) return true;

  const from = line.from + quotePrefix.length;
  const insert = " ".repeat(targetIndent);
  view.dispatch({
    changes: { from, to: line.to, insert },
    selection: { anchor: Math.max(from + insert.length, pos + (insert.length - rest.length)) },
    scrollIntoView: true,
    userEvent: "input.indent",
  });
  return true;
}

function indentSingleListLine(
  view: MarkdownCommandView,
  line: ReturnType<Text["line"]>,
  range: SelectionRange,
): boolean {
  if (isPositionInsideFencedCode(view, line.from)) return false;
  const parsed = parseMarkdownListLine(line.text);
  if (!parsed) {
    return range.empty ? tryIndentEmptyLineAfterList(view, line, range.head) : false;
  }

  const context = collectMarkdownListContext(
    view.state.doc,
    line.number,
    parsed.quotePrefix,
    (lineFrom) => isPositionInsideFencedCode(view, lineFrom),
  );
  const edit = computeMarkdownListIndentEdit(line.text, context);
  // Already at the deepest valid nesting stop under the preceding list item: consume Tab
  // so focus stays in the composer instead of corrupting the list into a code block.
  if (!edit) return true;

  const nextAnchor = mapPositionAcrossListEdit(range.anchor, line.from, parsed.prefixEnd, edit);
  const nextHead = range.empty
    ? nextAnchor
    : mapPositionAcrossListEdit(range.head, line.from, parsed.prefixEnd, edit);
  const renumberChanges = collectSingleIndentRenumberChanges({
    view,
    line,
    parsedBefore: parsed,
    edit,
    context,
  });
  view.dispatch({
    changes: [
      {
        from: line.from + edit.replaceFrom,
        to: line.from + edit.replaceTo,
        insert: edit.insert,
      },
      ...renumberChanges,
    ],
    selection: { anchor: nextAnchor, head: nextHead },
    scrollIntoView: true,
    userEvent: "input.indent",
  });
  return true;
}

function collectSingleIndentRenumberChanges(options: {
  view: MarkdownCommandView;
  line: ReturnType<Text["line"]>;
  parsedBefore: ParsedMarkdownListLine;
  edit: MarkdownLineEdit;
  context: MarkdownListEditContext;
}): MarkdownDocumentChange[] {
  const { view, line, parsedBefore, edit, context } = options;
  const doc = view.state.doc;
  const nextLineNumber = line.number + 1;
  if (nextLineNumber > doc.lines) return [];

  const newLineText =
    line.text.slice(0, edit.replaceFrom) + edit.insert + line.text.slice(edit.replaceTo);
  const parsedAfter = parseMarkdownListLine(newLineText);
  if (!parsedAfter || parsedAfter.indentColumn <= parsedBefore.indentColumn) return [];

  const quoteDepth = countQuoteDepth(parsedBefore.quotePrefix);
  const getFencedCodeContext = (pos: number) => findEnclosingFencedCodeContext(view, pos);
  const changes: MarkdownDocumentChange[] = [];

  if (
    parsedAfter.kind === "ordered" &&
    parsedAfter.orderedNumber !== undefined &&
    parsedAfter.orderedDelim !== undefined
  ) {
    changes.push(
      ...collectOrderedListRenumberChanges({
        doc,
        startLineNumber: nextLineNumber,
        quoteDepth,
        targetIndentColumn: parsedAfter.indentColumn,
        delim: parsedAfter.orderedDelim,
        startNumber: parsedAfter.orderedNumber + 1,
        prevOriginalNumber: 0,
        getFencedCodeContext,
      }),
    );
  }

  if (
    parsedBefore.kind === "ordered" &&
    parsedBefore.orderedNumber !== undefined &&
    parsedBefore.orderedDelim !== undefined
  ) {
    const prevOrderedNumber = findMatchingPrecedingOrderedNumber(
      context.precedingItems,
      parsedBefore.indentColumn,
      parsedBefore.orderedDelim,
    );
    const startNumber =
      prevOrderedNumber !== null ? prevOrderedNumber + 1 : parsedBefore.orderedNumber;
    changes.push(
      ...collectOrderedListRenumberChanges({
        doc,
        startLineNumber: nextLineNumber,
        quoteDepth,
        targetIndentColumn: parsedBefore.indentColumn,
        delim: parsedBefore.orderedDelim,
        startNumber,
        prevOriginalNumber: parsedBefore.orderedNumber,
        getFencedCodeContext,
      }),
    );
  } else {
    const prevOldSibling = findNearestPrecedingAtIndent(
      context.precedingItems,
      parsedBefore.indentColumn,
    );
    if (
      prevOldSibling?.kind === "ordered" &&
      prevOldSibling.orderedDelim !== undefined &&
      prevOldSibling.orderedNumber !== undefined
    ) {
      changes.push(
        ...collectOrderedListRenumberChanges({
          doc,
          startLineNumber: nextLineNumber,
          quoteDepth,
          targetIndentColumn: parsedBefore.indentColumn,
          delim: prevOldSibling.orderedDelim,
          startNumber: prevOldSibling.orderedNumber + 1,
          prevOriginalNumber: prevOldSibling.orderedNumber,
          getFencedCodeContext,
        }),
      );
    }
  }

  return changes;
}

function collectSelectedListLines(
  view: MarkdownCommandView,
  firstLineNumber: number,
  lastLineNumber: number,
): {
  entries: Array<{ line: ReturnType<Text["line"]>; parsed: ParsedMarkdownListLine | null }>;
  anchor: { line: ReturnType<Text["line"]>; parsed: ParsedMarkdownListLine };
} | null {
  const entries: Array<{ line: ReturnType<Text["line"]>; parsed: ParsedMarkdownListLine | null }> =
    [];
  let anchor: { line: ReturnType<Text["line"]>; parsed: ParsedMarkdownListLine } | null = null;
  for (let num = firstLineNumber; num <= lastLineNumber; num += 1) {
    const line = view.state.doc.line(num);
    if (isPositionInsideFencedCode(view, line.from)) return null;
    const { rest } = splitBlockquotePrefix(line.text);
    if (rest.trim().length === 0) {
      entries.push({ line, parsed: null });
      continue;
    }
    const parsed = parseMarkdownListLine(line.text);
    if (!parsed) return null;
    if (!anchor) anchor = { line, parsed };
    entries.push({ line, parsed });
  }
  return anchor ? { entries, anchor } : null;
}

function indentMultiLineListSelection(
  view: MarkdownCommandView,
  firstLineNumber: number,
  lastLineNumber: number,
  range: SelectionRange,
): boolean {
  const selected = collectSelectedListLines(view, firstLineNumber, lastLineNumber);
  if (!selected) return false;

  const { entries, anchor } = selected;
  const anchorContext = collectMarkdownListContext(
    view.state.doc,
    anchor.line.number,
    anchor.parsed.quotePrefix,
    (lineFrom) => isPositionInsideFencedCode(view, lineFrom),
  );
  const anchorStops = computeIndentStops(anchorContext);
  const anchorTargetIndent = findNextIndentStop(anchorStops, anchor.parsed.indentColumn);
  if (anchorTargetIndent === null) return true;

  const anchorQuoteDepth = countQuoteDepth(anchor.parsed.quotePrefix);
  const indentDelta = anchorTargetIndent - anchor.parsed.indentColumn;
  const baseIndentColumn = anchor.parsed.indentColumn;
  const selectedChanges: MarkdownDocumentChange[] = [];
  let runningOrderedNumber = computeNextOrderedNumberAtIndent(anchorContext, anchorTargetIndent);
  let orderedSequenceActive = true;
  let firstRemovedBaseOrdered: OrderedMarkerRef | null = null;
  let lastRemovedBaseOrdered: OrderedMarkerRef | null = null;
  let lastAssignedTargetOrdered: OrderedMarkerRef | null = null;

  for (const entry of entries) {
    if (!entry.parsed) continue;
    const { line, parsed } = entry;
    if (countQuoteDepth(parsed.quotePrefix) !== anchorQuoteDepth) continue;

    const targetIndent = parsed.indentColumn + indentDelta;
    if (targetIndent > MAX_LIST_DEPTH * 4) continue;

    if (parsed.indentColumn === baseIndentColumn && parsed.kind === "ordered") {
      const nextNum = orderedSequenceActive ? runningOrderedNumber : 1;
      runningOrderedNumber = nextNum + 1;
      orderedSequenceActive = true;
      if (parsed.orderedNumber !== undefined && parsed.orderedDelim !== undefined) {
        if (!firstRemovedBaseOrdered) {
          firstRemovedBaseOrdered = { number: parsed.orderedNumber, delim: parsed.orderedDelim };
        }
        lastRemovedBaseOrdered = { number: parsed.orderedNumber, delim: parsed.orderedDelim };
        lastAssignedTargetOrdered = { number: nextNum, delim: parsed.orderedDelim };
      }
      selectedChanges.push({
        from: line.from + parsed.quotePrefix.length,
        to: line.from + parsed.prefixEnd,
        insert: `${" ".repeat(targetIndent)}${nextNum}${parsed.orderedDelim}${parsed.orderedSpace}`,
      });
      continue;
    }
    if (parsed.indentColumn === baseIndentColumn) {
      orderedSequenceActive = false;
      lastAssignedTargetOrdered = null;
    }

    selectedChanges.push({
      from: line.from + parsed.quotePrefix.length,
      to: line.from + parsed.markerStart,
      insert: " ".repeat(targetIndent),
    });
  }

  if (selectedChanges.length === 0) return true;
  const renumberChanges = collectMultiIndentRenumberChanges({
    view,
    nextLineNumber: lastLineNumber + 1,
    quoteDepth: anchorQuoteDepth,
    baseIndentColumn,
    targetIndentColumn: anchorTargetIndent,
    anchorContext,
    firstRemovedBaseOrdered,
    lastRemovedBaseOrdered,
    lastAssignedTargetOrdered,
  });
  // Map selection across only the selected-line edits so a selection ending at the start
  // of the next line does not expand into a renumbered marker on that line.
  const selectionTr = view.state.update({
    changes: selectedChanges,
    scrollIntoView: true,
    userEvent: "input.indent",
  });
  view.dispatch({
    changes: [...selectedChanges, ...renumberChanges],
    selection: {
      anchor: selectionTr.changes.mapPos(range.anchor, 1),
      head: selectionTr.changes.mapPos(range.head, 1),
    },
    scrollIntoView: true,
    userEvent: "input.indent",
  });
  return true;
}

function collectMultiIndentRenumberChanges(options: {
  view: MarkdownCommandView;
  nextLineNumber: number;
  quoteDepth: number;
  baseIndentColumn: number;
  targetIndentColumn: number;
  anchorContext: MarkdownListEditContext;
  firstRemovedBaseOrdered: OrderedMarkerRef | null;
  lastRemovedBaseOrdered: OrderedMarkerRef | null;
  lastAssignedTargetOrdered: OrderedMarkerRef | null;
}): MarkdownDocumentChange[] {
  const {
    view,
    nextLineNumber,
    quoteDepth,
    baseIndentColumn,
    targetIndentColumn,
    anchorContext,
    firstRemovedBaseOrdered,
    lastRemovedBaseOrdered,
    lastAssignedTargetOrdered,
  } = options;
  const doc = view.state.doc;
  if (nextLineNumber > doc.lines) return [];

  const getFencedCodeContext = (pos: number) => findEnclosingFencedCodeContext(view, pos);
  const changes: MarkdownDocumentChange[] = [];

  if (lastAssignedTargetOrdered) {
    changes.push(
      ...collectOrderedListRenumberChanges({
        doc,
        startLineNumber: nextLineNumber,
        quoteDepth,
        targetIndentColumn,
        delim: lastAssignedTargetOrdered.delim,
        startNumber: lastAssignedTargetOrdered.number + 1,
        prevOriginalNumber: 0,
        getFencedCodeContext,
      }),
    );
  }

  const prevOldSibling = findNearestPrecedingAtIndent(
    anchorContext.precedingItems,
    baseIndentColumn,
  );
  if (
    prevOldSibling?.kind === "ordered" &&
    prevOldSibling.orderedDelim !== undefined &&
    prevOldSibling.orderedNumber !== undefined
  ) {
    const delim = prevOldSibling.orderedDelim;
    const prevOriginalNumber =
      lastRemovedBaseOrdered?.delim === delim
        ? lastRemovedBaseOrdered.number
        : prevOldSibling.orderedNumber;
    changes.push(
      ...collectOrderedListRenumberChanges({
        doc,
        startLineNumber: nextLineNumber,
        quoteDepth,
        targetIndentColumn: baseIndentColumn,
        delim,
        startNumber: prevOldSibling.orderedNumber + 1,
        prevOriginalNumber,
        getFencedCodeContext,
      }),
    );
  } else if (lastRemovedBaseOrdered) {
    const delim = lastRemovedBaseOrdered.delim;
    const startNumber =
      firstRemovedBaseOrdered?.delim === delim ? firstRemovedBaseOrdered.number : 1;
    changes.push(
      ...collectOrderedListRenumberChanges({
        doc,
        startLineNumber: nextLineNumber,
        quoteDepth,
        targetIndentColumn: baseIndentColumn,
        delim,
        startNumber,
        prevOriginalNumber: lastRemovedBaseOrdered.number,
        getFencedCodeContext,
      }),
    );
  }

  return changes;
}

export function indentMarkdownListItem(view: MarkdownCommandView): boolean {
  if (view.composing || view.state.readOnly) return false;
  const { selection, doc } = view.state;
  if (selection.ranges.length !== 1) return false;
  const range = selection.main;

  if (range.empty) {
    return indentSingleListLine(view, doc.lineAt(range.head), range);
  }

  const firstLine = doc.lineAt(range.from);
  const endPos =
    range.to > range.from && doc.lineAt(range.to).from === range.to ? range.to - 1 : range.to;
  const lastLine = doc.lineAt(endPos);

  if (firstLine.number === lastLine.number) {
    return indentSingleListLine(view, firstLine, range);
  }

  return indentMultiLineListSelection(view, firstLine.number, lastLine.number, range);
}
