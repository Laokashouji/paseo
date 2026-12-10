import { useContext, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { TableRendererProps } from "react-native-enriched-markdown";
import {
  MARKDOWN_TABLE_BREAKOUT_WIDTH_VAR,
  MarkdownInTableContext,
  MarkdownTableBreakoutContext,
} from "./table-context";

const TABLE_STYLE_ID = "paseo-markdown-table-style";
const TABLE_CLASS = "paseo-md-table";
const TABLE_RULES = [
  `.${TABLE_CLASS} th, .${TABLE_CLASS} td { box-sizing: border-box; overflow-wrap: break-word; }`,
  `.${TABLE_CLASS} td { vertical-align: top; }`,
].join("\n");

const DEFAULT_FONT_SIZE_PX = 14;
const DEFAULT_CELL_CHROME_PX = 32;
const SHORT_HEADER_MAX_EM = 10;
const SHORT_BODY_MAX_EM = 9;
const MAX_COLUMN_MIN_WIDTH_PX = 220;
const BREAKOUT_MIN_COLUMNS = 3;
const BREAKOUT_PX_PER_COLUMN = 320;
const NESTED_CONTAINER_SELECTOR = "blockquote, li, .enrm-admonition";

const NARROW_CHARS = new Set([" ", ".", ",", ":", ";", "|", "!", "i", "l", "I", "1", "'", "`"]);

function ensureTableStyle(): void {
  if (typeof document === "undefined") return;
  if (document.getElementById(TABLE_STYLE_ID)) return;
  const style = document.createElement("style");
  style.id = TABLE_STYLE_ID;
  style.textContent = TABLE_RULES;
  document.head.appendChild(style);
}

function isWideCodePoint(cp: number): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x115f) ||
    (cp >= 0x2e80 && cp <= 0xa4cf) ||
    (cp >= 0xac00 && cp <= 0xd7a3) ||
    (cp >= 0xf900 && cp <= 0xfaff) ||
    (cp >= 0xfe10 && cp <= 0xfe6f) ||
    (cp >= 0xff00 && cp <= 0xff60) ||
    (cp >= 0xffe0 && cp <= 0xffe6) ||
    (cp >= 0x1f300 && cp <= 0x1faff) ||
    (cp >= 0x20000 && cp <= 0x3ffff)
  );
}

export function estimateLineDisplayEm(text: string, monospace = false): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  let width = 0;
  for (const ch of trimmed) {
    const cp = ch.codePointAt(0) ?? 0;
    if (isWideCodePoint(cp)) {
      width += 1;
    } else if (monospace) {
      width += 0.62;
    } else if (NARROW_CHARS.has(ch)) {
      width += 0.38;
    } else if (cp >= 65 && cp <= 90) {
      width += 0.68;
    } else {
      width += 0.56;
    }
  }
  return width;
}

function collectCellLineWidths(node: Node, lines: number[], inCode: boolean): void {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.nodeValue ?? "";
    if (!text) return;
    const parts = text.split("\n");
    for (let i = 0; i < parts.length; i += 1) {
      if (i > 0) lines.push(0);
      lines[lines.length - 1] =
        (lines[lines.length - 1] ?? 0) + estimateLineDisplayEm(parts[i] ?? "", inCode);
    }
    return;
  }
  if (!(node instanceof Element)) return;
  if (node.tagName === "BR") {
    lines.push(0);
    return;
  }
  const childInCode = inCode || node.tagName === "CODE";
  for (let child = node.firstChild; child; child = child.nextSibling) {
    collectCellLineWidths(child, lines, childInCode);
  }
}

function measureCellMaxLineEm(cell: HTMLTableCellElement): number {
  const lines = [0];
  collectCellLineWidths(cell, lines, false);
  let maxEm = 0;
  for (const lineEm of lines) {
    if (lineEm > maxEm) maxEm = lineEm;
  }
  return maxEm;
}

export interface TableColumnRule {
  minWidthPx: number;
  headerNoWrap: boolean;
}

export function computeTableColumnRule({
  headerEm,
  maxBodyEm,
  colCount,
  fontSize,
  horizontalChromePx = DEFAULT_CELL_CHROME_PX,
}: {
  headerEm: number;
  maxBodyEm: number;
  colCount: number;
  fontSize: number;
  horizontalChromePx?: number;
}): TableColumnRule {
  if (colCount <= 1) {
    return { minWidthPx: 0, headerNoWrap: false };
  }

  const headerNoWrap = headerEm > 0 && headerEm <= SHORT_HEADER_MAX_EM;
  let headerMinPx = 0;
  if (headerNoWrap) {
    headerMinPx = Math.ceil(headerEm * fontSize + horizontalChromePx);
  } else if (headerEm > 0) {
    headerMinPx = Math.round(
      Math.min(
        180,
        Math.max(fontSize * 6 + horizontalChromePx, headerEm * fontSize * 0.5 + horizontalChromePx),
      ),
    );
  }

  let bodyMinPx = 0;
  if (maxBodyEm > 0 && maxBodyEm <= SHORT_BODY_MAX_EM) {
    bodyMinPx = Math.ceil(maxBodyEm * fontSize + horizontalChromePx);
  } else if (maxBodyEm > SHORT_BODY_MAX_EM) {
    const proseEm = colCount >= 3 ? 12 : 8;
    bodyMinPx = Math.round(proseEm * fontSize);
  }

  const floorPx = Math.round(fontSize * 2.5 + horizontalChromePx);
  const rawMinPx = Math.max(headerMinPx, bodyMinPx, floorPx);
  const minWidthPx = Math.min(rawMinPx, Math.max(headerMinPx, MAX_COLUMN_MIN_WIDTH_PX));
  return { minWidthPx, headerNoWrap };
}

function readTableFontSize(style: CSSProperties | undefined): number {
  const value = style?.fontSize;
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return value;
  if (typeof value === "string") {
    const parsed = Number.parseFloat(value);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return DEFAULT_FONT_SIZE_PX;
}

function readHorizontalChromePx(cell: HTMLTableCellElement | undefined): number {
  if (!cell) return DEFAULT_CELL_CHROME_PX;
  const padding = cell.style.padding;
  if (padding) {
    const parts = padding.trim().split(/\s+/);
    const horizontalToken = parts.length >= 2 ? parts[1] : parts[0];
    const parsed = horizontalToken ? Number.parseFloat(horizontalToken) : Number.NaN;
    if (Number.isFinite(parsed) && parsed >= 0) {
      return Math.ceil(parsed * 2 + 8);
    }
  }
  return DEFAULT_CELL_CHROME_PX;
}

/**
 * Web table renderer that protects column readability (preventing CJK short columns and
 * recognized file links from collapsing into vertical slivers) and lets wide multi-column
 * tables expand into blank side margins when hosted in a centered reading surface.
 */
export function WebTable({ wrapperProps, tableProps, children }: TableRendererProps) {
  const allowBreakout = useContext(MarkdownTableBreakoutContext);
  const wrapperRef = useRef<HTMLDivElement | null>(null);
  const tableRef = useRef<HTMLTableElement | null>(null);
  const [breakoutMaxPx, setBreakoutMaxPx] = useState<number | null>(null);

  useLayoutEffect(() => {
    ensureTableStyle();
    const table = tableRef.current;
    const wrapper = wrapperRef.current;
    if (!table || !wrapper) return;

    const headerCells = Array.from(
      table.querySelectorAll<HTMLTableCellElement>("thead tr:first-child > th"),
    );
    const bodyRows = Array.from(table.querySelectorAll<HTMLTableRowElement>("tbody > tr"));
    const colCount = Math.max(headerCells.length, ...bodyRows.map((row) => row.children.length));
    const fontSize = readTableFontSize(tableProps.style);
    const targetCells =
      headerCells.length > 0
        ? headerCells
        : Array.from(bodyRows[0]?.querySelectorAll<HTMLTableCellElement>("td, th") ?? []);
    const horizontalChromePx = readHorizontalChromePx(targetCells[0]);

    for (let col = 0; col < colCount; col += 1) {
      const targetCell = targetCells[col];
      if (!targetCell) continue;
      const headerCell = headerCells[col];
      const headerEm = headerCell ? measureCellMaxLineEm(headerCell) : 0;
      let maxBodyEm = 0;
      for (const row of bodyRows) {
        const cell = row.children[col];
        if (cell instanceof HTMLTableCellElement) {
          const cellEm = measureCellMaxLineEm(cell);
          if (cellEm > maxBodyEm) maxBodyEm = cellEm;
        }
      }
      const rule = computeTableColumnRule({
        headerEm,
        maxBodyEm,
        colCount,
        fontSize,
        horizontalChromePx,
      });
      targetCell.style.minWidth = rule.minWidthPx > 0 ? `${rule.minWidthPx}px` : "";
      if (headerCell) {
        headerCell.style.whiteSpace = rule.headerNoWrap ? "nowrap" : "";
      }
    }

    const canBreakout =
      allowBreakout &&
      colCount >= BREAKOUT_MIN_COLUMNS &&
      wrapper.closest(NESTED_CONTAINER_SELECTOR) === null;
    const nextBreakoutMaxPx = canBreakout ? colCount * BREAKOUT_PX_PER_COLUMN : null;
    setBreakoutMaxPx((current) => (current === nextBreakoutMaxPx ? current : nextBreakoutMaxPx));
  }, [allowBreakout, children, tableProps.style]);

  const wrapperStyle = useMemo<CSSProperties>(() => {
    const base: CSSProperties = {
      ...wrapperProps.style,
      boxSizing: "border-box",
    };
    if (breakoutMaxPx !== null) {
      return {
        ...base,
        alignSelf: "center",
        width: "max-content",
        minWidth: "100%",
        maxWidth: `max(100%, min(var(${MARKDOWN_TABLE_BREAKOUT_WIDTH_VAR}, 100%), ${breakoutMaxPx}px))`,
      };
    }
    return {
      ...base,
      width: "100%",
      maxWidth: "100%",
    };
  }, [breakoutMaxPx, wrapperProps.style]);

  const tableClassName = tableProps.className
    ? `${tableProps.className} ${TABLE_CLASS}`
    : TABLE_CLASS;

  return (
    <MarkdownInTableContext.Provider value={true}>
      <div
        {...wrapperProps}
        ref={wrapperRef}
        style={wrapperStyle}
        data-paseo-table-breakout={breakoutMaxPx !== null ? "true" : undefined}
      >
        <table {...tableProps} ref={tableRef} className={tableClassName}>
          {children}
        </table>
      </div>
    </MarkdownInTableContext.Provider>
  );
}
