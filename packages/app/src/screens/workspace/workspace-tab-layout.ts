import { COMPACT_CONTENT_WIDTH } from "@/constants/layout";

export function shouldUseCompactWorkspaceHeader(width: number): boolean {
  return width < COMPACT_CONTENT_WIDTH;
}

export type WorkspaceTabCloseButtonPolicy = "all" | "none";

export interface WorkspaceTabLayoutMetrics {
  rowHorizontalInset: number;
  actionsReservedWidth: number;
  rowPaddingHorizontal: number;
  tabGap: number;
  minTabWidth: number;
  maxTabWidth: number;
}

export interface WorkspaceTabLayoutInput {
  viewportWidth: number;
  tabCount: number;
  metrics: WorkspaceTabLayoutMetrics;
  /**
   * Compact layouts are touch-first. Tabs keep their natural width and the row scrolls as soon as
   * they overflow, so a label is never squeezed to make room; chips carry no inline close because a
   * narrow X beside the label is easy to hit by accident and the tab's long-press menu closes it.
   */
  compact: boolean;
}

export interface WorkspaceTabLayoutResult {
  closeButtonPolicy: WorkspaceTabCloseButtonPolicy;
  requiresHorizontalScrollFallback: boolean;
  /**
   * The widest any tab may draw. In a row that fits it is each tab's equal share, so the maximums
   * already sum to the space available and nothing has to shrink. React Native's Yoga resolves
   * `minWidth` during a shrink in one pass: with tabs of different widths it shrinks too little and
   * the row overflows into the pane actions.
   */
  maxTabWidth: number;
}

export function computeWorkspaceTabLayout(
  input: WorkspaceTabLayoutInput,
): WorkspaceTabLayoutResult {
  const closeButtonPolicy: WorkspaceTabCloseButtonPolicy = input.compact ? "none" : "all";
  const { maxTabWidth, minTabWidth } = input.metrics;
  if (input.tabCount === 0) {
    return {
      closeButtonPolicy,
      requiresHorizontalScrollFallback: false,
      maxTabWidth,
    };
  }

  // Compact layouts keep tabs at their natural width inside the horizontal scroll view so touch
  // labels are never squeezed.
  if (input.compact) {
    return {
      closeButtonPolicy,
      requiresHorizontalScrollFallback: true,
      maxTabWidth,
    };
  }

  const availableWidth = Math.max(
    0,
    input.viewportWidth - input.metrics.rowHorizontalInset * 2 - input.metrics.actionsReservedWidth,
  );
  // Every tab slot carries tabGap/2 horizontal margin on each side.
  const rowOverhead =
    input.metrics.rowPaddingHorizontal * 2 + input.tabCount * input.metrics.tabGap;
  const availableTabsWidth = Math.max(0, availableWidth - rowOverhead);
  const equalShare = Math.floor(availableTabsWidth / input.tabCount);

  // Pointer layouts cap chips at their equal share and switch to horizontal scrolling once the
  // share drops below the clickable minimum.
  if (equalShare < minTabWidth) {
    return { closeButtonPolicy, requiresHorizontalScrollFallback: true, maxTabWidth };
  }
  return {
    closeButtonPolicy,
    requiresHorizontalScrollFallback: false,
    maxTabWidth: Math.min(maxTabWidth, equalShare),
  };
}

export const BASE_TAB_FONT_SIZE = 14;

export interface MeasuredWorkspaceTabLayoutMetrics extends WorkspaceTabLayoutMetrics {
  maxTabWidth: number;
  /** Upper bound a long tab may expand to when the row has unused horizontal space. */
  expandedMaxTabWidth?: number;
  /** Maximum fraction of `availableTabsWidth` a single tab may occupy via expansion. */
  expandedMaxWidthRatio?: number;
  tabIconWidth: number;
  tabContentGap: number;
  tabHorizontalPadding: number;
  closeButtonWidth: number;
}

export interface MeasuredWorkspaceTabLayoutInput {
  viewportWidth: number;
  tabLabelWidths: number[];
  metrics: MeasuredWorkspaceTabLayoutMetrics;
  /**
   * Compact layouts are touch-first. Tabs keep their natural width and the row scrolls as soon as
   * they overflow, so a label is never squeezed to make room; chips carry no inline close because a
   * narrow X beside the label is easy to hit by accident and the tab's long-press menu closes it.
   */
  compact: boolean;
}

export interface WorkspaceTabLayoutItem {
  width: number;
  showLabel: boolean;
}

export interface MeasuredWorkspaceTabLayoutResult {
  items: WorkspaceTabLayoutItem[];
  closeButtonPolicy: WorkspaceTabCloseButtonPolicy;
  requiresHorizontalScrollFallback: boolean;
}

export function retainWorkspaceTabMeasuredWidth(
  currentWidth: number,
  measuredWidth: number,
): number {
  if (measuredWidth <= 0 || Math.abs(currentWidth - measuredWidth) <= 1) {
    return currentWidth;
  }
  return measuredWidth;
}

function clamp(value: number, min: number, max: number): number {
  if (value < min) {
    return min;
  }
  if (value > max) {
    return max;
  }
  return value;
}

export function scaleWorkspaceTabWidthCap(input: {
  baseWidth: number;
  chromeWidth: number;
  fontSize: number;
  baseFontSize?: number;
}): number {
  const baseFontSize = input.baseFontSize ?? BASE_TAB_FONT_SIZE;
  const scale =
    Number.isFinite(input.fontSize) && input.fontSize > 0 && baseFontSize > 0
      ? input.fontSize / baseFontSize
      : 1;
  // 仅按字号缩放文本区预算，图标与内边距保持固定像素
  const textBudget = Math.max(0, input.baseWidth - input.chromeWidth);
  return Math.round(input.chromeWidth + textBudget * scale);
}

function expandWorkspaceTabWidths(input: {
  baseWidths: number[];
  unclampedWidths: number[];
  availableTabsWidth: number;
  maxExpandedWidth: number;
}): number[] {
  const widths = input.baseWidths.map((width) => Math.round(width));
  const targets = input.unclampedWidths.map((width, index) =>
    Math.max(widths[index], Math.round(Math.min(width, input.maxExpandedWidth))),
  );
  const baseTotal = widths.reduce((total, width) => total + width, 0);
  let remaining = Math.max(0, Math.floor(input.availableTabsWidth) - baseTotal);

  // 注水分配剩余空间：优先让缺口较小的长标签完整显示，且总宽严格不超过可用宽度
  while (remaining > 0) {
    const needy: number[] = [];
    for (let index = 0; index < widths.length; index += 1) {
      if (widths[index] < targets[index]) {
        needy.push(index);
      }
    }
    if (needy.length === 0) {
      break;
    }
    if (remaining < needy.length) {
      needy.sort(
        (left, right) =>
          targets[right] - widths[right] - (targets[left] - widths[left]) || left - right,
      );
      for (let index = 0; index < remaining; index += 1) {
        widths[needy[index]] += 1;
      }
      break;
    }
    const share = Math.floor(remaining / needy.length);
    for (const index of needy) {
      const grant = Math.min(share, targets[index] - widths[index]);
      widths[index] += grant;
      remaining -= grant;
    }
  }

  return widths;
}

export function computeMeasuredWorkspaceTabLayout(
  input: MeasuredWorkspaceTabLayoutInput,
): MeasuredWorkspaceTabLayoutResult {
  const tabCount = input.tabLabelWidths.length;
  const closeButtonPolicy: WorkspaceTabCloseButtonPolicy = input.compact ? "none" : "all";
  if (tabCount === 0) {
    return {
      items: [],
      closeButtonPolicy,
      requiresHorizontalScrollFallback: false,
    };
  }

  const availableWidth = Math.max(
    0,
    input.viewportWidth - input.metrics.rowHorizontalInset * 2 - input.metrics.actionsReservedWidth,
  );
  const rowOverhead =
    input.metrics.rowPaddingHorizontal * 2 + Math.max(tabCount - 1, 0) * input.metrics.tabGap;
  const availableTabsWidth = Math.max(0, availableWidth - rowOverhead);
  const tabChromeWidth =
    input.metrics.tabIconWidth +
    input.metrics.tabContentGap +
    input.metrics.tabHorizontalPadding * 2 +
    input.metrics.closeButtonWidth;
  const unclampedWidths = input.tabLabelWidths.map((labelWidth) =>
    Math.max(input.metrics.minTabWidth, tabChromeWidth + labelWidth),
  );
  const baseMaxTabWidth = Math.max(input.metrics.minTabWidth, input.metrics.maxTabWidth);
  const naturalWidths = unclampedWidths.map((width) =>
    clamp(width, input.metrics.minTabWidth, baseMaxTabWidth),
  );
  const naturalTotalWidth = naturalWidths.reduce((total, width) => total + width, 0);
  const minimumTotalWidth = input.metrics.minTabWidth * tabCount;
  // A row that scrolls has no reason to truncate: the tabs keep their natural widths and the
  // viewport pans over them. Pointer layouts first shrink toward the clickable minimum and scroll
  // only once even that does not fit; compact layouts skip the shrink.
  const requiresHorizontalScrollFallback = input.compact
    ? naturalTotalWidth > availableTabsWidth
    : availableTabsWidth < minimumTotalWidth;

  const rawExpandedMaxWidth = Math.max(
    baseMaxTabWidth,
    input.metrics.expandedMaxTabWidth ?? baseMaxTabWidth,
  );
  const ratioCap =
    typeof input.metrics.expandedMaxWidthRatio === "number" &&
    Number.isFinite(input.metrics.expandedMaxWidthRatio) &&
    input.metrics.expandedMaxWidthRatio > 0
      ? Math.floor(availableTabsWidth * input.metrics.expandedMaxWidthRatio)
      : rawExpandedMaxWidth;
  const effectiveExpandedMaxWidth = clamp(ratioCap, baseMaxTabWidth, rawExpandedMaxWidth);

  let resolvedWidths = naturalWidths;
  if (
    !requiresHorizontalScrollFallback &&
    !input.compact &&
    naturalTotalWidth > availableTabsWidth
  ) {
    const widthToRemove = naturalTotalWidth - availableTabsWidth;
    const shrinkCapacity = naturalTotalWidth - minimumTotalWidth;
    const shrinkRatio = shrinkCapacity > 0 ? widthToRemove / shrinkCapacity : 0;
    resolvedWidths = naturalWidths.map(
      (width) => width - (width - input.metrics.minTabWidth) * shrinkRatio,
    );
  } else if (
    !requiresHorizontalScrollFallback &&
    availableTabsWidth > naturalTotalWidth &&
    effectiveExpandedMaxWidth > baseMaxTabWidth
  ) {
    resolvedWidths = expandWorkspaceTabWidths({
      baseWidths: naturalWidths,
      unclampedWidths,
      availableTabsWidth,
      maxExpandedWidth: effectiveExpandedMaxWidth,
    });
  }

  const roundedWidths = resolvedWidths.map((width) =>
    Math.round(clamp(width, input.metrics.minTabWidth, effectiveExpandedMaxWidth)),
  );

  return {
    items: roundedWidths.map((width) => ({
      width,
      showLabel: width > tabChromeWidth,
    })),
    closeButtonPolicy,
    requiresHorizontalScrollFallback,
  };
}

export function selectWorkspaceChrome<Compact, Full>(input: {
  width: number | null;
  compact: Compact;
  full: Full;
}): Compact | Full {
  const compact = input.width !== null && shouldUseCompactWorkspaceHeader(input.width);
  return compact ? input.compact : input.full;
}

// A count badge is only 16pt wide. Native popovers need a content width floor
// because their scrolling tab list does not contribute an intrinsic width.
export const workspaceTabSwitcherPopoverLayout = { desktopMinWidth: 320 } as const;
