import { buildDesktopFrameStyle } from "@/components/ui/combobox-frame-style";
import { describe, expect, it } from "vitest";
import { resolveWorkspaceTabChipBackdrop } from "@/screens/workspace/workspace-tab-chip-backdrop";
import { darkPureBlackTheme, darkTheme, lightTheme } from "@/styles/theme";
import {
  workspaceTabSwitcherPopoverLayout,
  selectWorkspaceChrome,
  computeWorkspaceTabLayout,
  shouldUseCompactWorkspaceHeader,
  computeMeasuredWorkspaceTabLayout,
  scaleWorkspaceTabWidthCap,
  retainWorkspaceTabMeasuredWidth,
} from "@/screens/workspace/workspace-tab-layout";

const metrics = {
  rowHorizontalInset: 0,
  actionsReservedWidth: 120,
  rowPaddingHorizontal: 8,
  tabGap: 4,
  minTabWidth: 64,
  maxTabWidth: 160,
};

describe("computeWorkspaceTabLayout", () => {
  it.each([
    // Room for every tab at the maximum: 120 + 16 + 3*4 + 3*160 = 628.
    { case: "a roomy row", viewportWidth: 628, tabCount: 3, compact: false, expected: 160 },
    { case: "a tight row", viewportWidth: 500, tabCount: 4, compact: false, expected: 87 },
    { case: "a fractional share", viewportWidth: 502.5, tabCount: 4, compact: false, expected: 87 },
    { case: "the minimum boundary", viewportWidth: 408, tabCount: 4, compact: false, expected: 64 },
    { case: "a scrolling row", viewportWidth: 407, tabCount: 4, compact: false, expected: 160 },
    { case: "a compact row", viewportWidth: 500, tabCount: 4, compact: true, expected: 160 },
    { case: "an empty row", viewportWidth: 500, tabCount: 0, compact: false, expected: 160 },
  ])("caps each tab at $expected in $case", ({ viewportWidth, tabCount, compact, expected }) => {
    const result = computeWorkspaceTabLayout({ viewportWidth, tabCount, metrics, compact });

    expect(result.maxTabWidth).toBe(expected);
  });

  it("fits pointer tabs without horizontal scrolling when space is available", () => {
    const result = computeWorkspaceTabLayout({
      viewportWidth: 1200,
      tabCount: 3,
      metrics,
      compact: false,
    });

    expect(result.closeButtonPolicy).toBe("all");
    expect(result.requiresHorizontalScrollFallback).toBe(false);
  });

  it("fits tabs at the exact clickable minimum boundary", () => {
    // 120 (actions) + 16 (row padding) + 4*4 (tab gaps) + 4*64 (min widths) = 408
    const result = computeWorkspaceTabLayout({
      viewportWidth: 408,
      tabCount: 4,
      metrics,
      compact: false,
    });

    expect(result.closeButtonPolicy).toBe("all");
    expect(result.requiresHorizontalScrollFallback).toBe(false);
  });

  it("switches to horizontal scrolling once minimums no longer fit", () => {
    const result = computeWorkspaceTabLayout({
      viewportWidth: 407,
      tabCount: 4,
      metrics,
      compact: false,
    });

    expect(result.closeButtonPolicy).toBe("all");
    expect(result.requiresHorizontalScrollFallback).toBe(true);
  });

  it("uses horizontal scrolling and no inline close on compact layouts", () => {
    const result = computeWorkspaceTabLayout({
      viewportWidth: 600,
      tabCount: 3,
      metrics,
      compact: true,
    });

    expect(result.closeButtonPolicy).toBe("none");
    expect(result.requiresHorizontalScrollFallback).toBe(true);
  });

  it("does not scroll when there are no tabs", () => {
    const result = computeWorkspaceTabLayout({
      viewportWidth: 1200,
      tabCount: 0,
      metrics,
      compact: false,
    });

    expect(result.closeButtonPolicy).toBe("all");
    expect(result.requiresHorizontalScrollFallback).toBe(false);
  });
});

const measuredMetrics = {
  rowHorizontalInset: 0,
  actionsReservedWidth: 120,
  rowPaddingHorizontal: 8,
  tabGap: 4,
  minTabWidth: 64,
  maxTabWidth: 160,
  tabIconWidth: 14,
  tabContentGap: 4,
  tabHorizontalPadding: 8,
  closeButtonWidth: 0,
};

describe("computeMeasuredWorkspaceTabLayout", () => {
  it("keeps each tab at its natural content width when space is available", () => {
    const result = computeMeasuredWorkspaceTabLayout({
      viewportWidth: 1200,
      tabLabelWidths: [56, 70, 49],
      metrics: measuredMetrics,
      compact: false,
    });

    expect(result.closeButtonPolicy).toBe("all");
    expect(result.requiresHorizontalScrollFallback).toBe(false);
    expect(result.items).toHaveLength(3);
    expect(result.items.every((item) => item.showLabel)).toBe(true);
    expect(result.items.map((item) => item.width)).toEqual([90, 104, 83]);
  });

  it("lets short labels use their content width below the old 96px floor", () => {
    const result = computeMeasuredWorkspaceTabLayout({
      viewportWidth: 300,
      tabLabelWidths: [29, 52],
      metrics: { ...measuredMetrics, actionsReservedWidth: 36 },
      compact: false,
    });
    expect(result.items).toEqual([
      { width: 64, showLabel: true },
      { width: 86, showLabel: true },
    ]);
    expect(result.requiresHorizontalScrollFallback).toBe(false);
  });

  it("sizes a single tab between the minimum and maximum from its content", () => {
    const result = computeMeasuredWorkspaceTabLayout({
      viewportWidth: 1200,
      tabLabelWidths: [105],
      metrics: measuredMetrics,
      compact: false,
    });

    expect(result.requiresHorizontalScrollFallback).toBe(false);
    expect(result.items.map((item) => item.width)).toEqual([139]);
  });

  it("shrinks natural widths proportionally without crossing the clickable minimum", () => {
    const result = computeMeasuredWorkspaceTabLayout({
      viewportWidth: 460,
      tabLabelWidths: [168, 84, 56],
      metrics: measuredMetrics,
      compact: false,
    });

    expect(result.closeButtonPolicy).toBe("all");
    expect(result.requiresHorizontalScrollFallback).toBe(false);
    expect(result.items.map((item) => item.width)).toEqual([132, 102, 82]);
    expect(result.items.every((item) => item.showLabel)).toBe(true);
  });

  it("caps long tabs at the maximum width", () => {
    const result = computeMeasuredWorkspaceTabLayout({
      viewportWidth: 1004,
      tabLabelWidths: [280, 280, 280, 280],
      metrics: {
        ...measuredMetrics,
        actionsReservedWidth: 44,
        rowPaddingHorizontal: 0,
        tabGap: 0,
      },
      compact: false,
    });

    expect(result.closeButtonPolicy).toBe("all");
    expect(result.requiresHorizontalScrollFallback).toBe(false);
    expect(result.items.map((item) => item.width)).toEqual([160, 160, 160, 160]);
  });

  it("keeps every tab at the clickable minimum at the exact fit boundary", () => {
    const result = computeMeasuredWorkspaceTabLayout({
      viewportWidth: 404,
      tabLabelWidths: [98, 98, 98, 98],
      metrics: measuredMetrics,
      compact: false,
    });

    expect(result.closeButtonPolicy).toBe("all");
    expect(result.requiresHorizontalScrollFallback).toBe(false);
    expect(result.items.map((item) => item.width)).toEqual([64, 64, 64, 64]);
    expect(result.items.every((item) => item.showLabel)).toBe(true);
  });

  it("scrolls at natural widths rather than shrinking below the clickable minimum", () => {
    const result = computeMeasuredWorkspaceTabLayout({
      viewportWidth: 403,
      tabLabelWidths: [98, 98, 98, 98],
      metrics: measuredMetrics,
      compact: false,
    });

    expect(result.closeButtonPolicy).toBe("all");
    expect(result.requiresHorizontalScrollFallback).toBe(true);
    expect(result.items.map((item) => item.width)).toEqual([132, 132, 132, 132]);
    expect(result.items.every((item) => item.showLabel)).toBe(true);
  });

  it("keeps natural widths and no inline close on compact layouts while the tabs fit", () => {
    const result = computeMeasuredWorkspaceTabLayout({
      viewportWidth: 600,
      tabLabelWidths: [56, 70, 49],
      metrics: measuredMetrics,
      compact: true,
    });

    expect(result.closeButtonPolicy).toBe("none");
    expect(result.requiresHorizontalScrollFallback).toBe(false);
    expect(result.items.map((item) => item.width)).toEqual([90, 104, 83]);
  });

  it("scrolls compact layouts as soon as natural widths overflow instead of squeezing labels", () => {
    const result = computeMeasuredWorkspaceTabLayout({
      viewportWidth: 460,
      tabLabelWidths: [168, 84, 56],
      metrics: measuredMetrics,
      compact: true,
    });

    expect(result.requiresHorizontalScrollFallback).toBe(true);
    expect(result.items.map((item) => item.width)).toEqual([160, 118, 90]);
    expect(result.items.every((item) => item.showLabel)).toBe(true);
  });

  it("returns empty layout details when there are no tabs", () => {
    const result = computeMeasuredWorkspaceTabLayout({
      viewportWidth: 1200,
      tabLabelWidths: [],
      metrics: measuredMetrics,
      compact: false,
    });

    expect(result.closeButtonPolicy).toBe("all");
    expect(result.requiresHorizontalScrollFallback).toBe(false);
    expect(result.items).toEqual([]);
  });

  it("uses rendered label width rather than character count", () => {
    const result = computeMeasuredWorkspaceTabLayout({
      viewportWidth: 1200,
      tabLabelWidths: [68, 104],
      metrics: measuredMetrics,
      compact: false,
    });

    expect(result.items.map((item) => item.width)).toEqual([102, 138]);
  });

  it("expands a single long tab into unused space up to the expanded ceiling", () => {
    const adaptiveMetrics = {
      ...measuredMetrics,
      maxTabWidth: 240,
      expandedMaxTabWidth: 400,
      expandedMaxWidthRatio: 0.7,
    };

    const fitsCompletely = computeMeasuredWorkspaceTabLayout({
      viewportWidth: 1000,
      tabLabelWidths: [312],
      metrics: adaptiveMetrics,
      compact: false,
    });
    expect(fitsCompletely.requiresHorizontalScrollFallback).toBe(false);
    expect(fitsCompletely.items.map((item) => item.width)).toEqual([346]);

    const clampedAtExpandedMax = computeMeasuredWorkspaceTabLayout({
      viewportWidth: 1000,
      tabLabelWidths: [520],
      metrics: adaptiveMetrics,
      compact: false,
    });
    expect(clampedAtExpandedMax.items.map((item) => item.width)).toEqual([400]);
  });

  it("caps single-tab expansion by available-width ratio without dropping below base max", () => {
    const adaptiveMetrics = {
      ...measuredMetrics,
      actionsReservedWidth: 80,
      rowPaddingHorizontal: 6,
      maxTabWidth: 240,
      expandedMaxTabWidth: 400,
      expandedMaxWidthRatio: 0.7,
    };

    // availableTabsWidth = 592 - 80 - 12 = 500 -> floor(500 * 0.7) = 350
    const mediumPane = computeMeasuredWorkspaceTabLayout({
      viewportWidth: 592,
      tabLabelWidths: [480],
      metrics: adaptiveMetrics,
      compact: false,
    });
    expect(mediumPane.items.map((item) => item.width)).toEqual([350]);

    // availableTabsWidth = 392 - 80 - 12 = 300 -> floor(300 * 0.7) = 210, floored at base max 240
    const narrowPane = computeMeasuredWorkspaceTabLayout({
      viewportWidth: 392,
      tabLabelWidths: [480],
      metrics: adaptiveMetrics,
      compact: false,
    });
    expect(narrowPane.items.map((item) => item.width)).toEqual([240]);
  });

  it("water-fills leftover space across multiple long tabs without overflowing available width", () => {
    const adaptiveMetrics = {
      ...measuredMetrics,
      actionsReservedWidth: 80,
      rowPaddingHorizontal: 6,
      tabGap: 4,
      maxTabWidth: 240,
      expandedMaxTabWidth: 400,
      expandedMaxWidthRatio: 0.7,
    };

    // availableTabsWidth = 912 - 80 - 12 - 8 = 812
    // unclamped = [318, 262, 234], base = [240, 240, 234] (sum 714, remaining 98)
    // tab 1 finishes at 262 (+22), tab 0 receives the rest (+76 -> 316); sum = 812
    const waterFilled = computeMeasuredWorkspaceTabLayout({
      viewportWidth: 912,
      tabLabelWidths: [284, 228, 200],
      metrics: adaptiveMetrics,
      compact: false,
    });
    expect(waterFilled.requiresHorizontalScrollFallback).toBe(false);
    expect(waterFilled.items.map((item) => item.width)).toEqual([316, 262, 234]);
    expect(waterFilled.items.reduce((sum, item) => sum + item.width, 0)).toBe(812);

    // Remainder tie-breaking when remaining < needy count: availableTabsWidth = 800
    // base = [240, 240, 240] (sum 720, remaining 80 -> 26*3 + 2 extra pixels)
    const remainderSplit = computeMeasuredWorkspaceTabLayout({
      viewportWidth: 900,
      tabLabelWidths: [340, 300, 280],
      metrics: adaptiveMetrics,
      compact: false,
    });
    expect(remainderSplit.items.map((item) => item.width)).toEqual([267, 267, 266]);
    expect(remainderSplit.items.reduce((sum, item) => sum + item.width, 0)).toBe(800);
  });

  it("expands compact tabs only when they fit without scrolling and caps scrolling tabs at base max", () => {
    const adaptiveMetrics = {
      ...measuredMetrics,
      actionsReservedWidth: 40,
      rowPaddingHorizontal: 6,
      maxTabWidth: 240,
      expandedMaxTabWidth: 400,
      expandedMaxWidthRatio: 0.7,
    };

    // availableTabsWidth = 552 - 40 - 12 = 500 -> single tab fits and expands to 320
    const compactFits = computeMeasuredWorkspaceTabLayout({
      viewportWidth: 552,
      tabLabelWidths: [286],
      metrics: adaptiveMetrics,
      compact: true,
    });
    expect(compactFits.requiresHorizontalScrollFallback).toBe(false);
    expect(compactFits.items.map((item) => item.width)).toEqual([320]);

    // availableTabsWidth = 400 - 40 - 12 - 4 = 344 < base total (240 + 240 = 480) -> scrolls at base max
    const compactScrolls = computeMeasuredWorkspaceTabLayout({
      viewportWidth: 400,
      tabLabelWidths: [320, 320],
      metrics: adaptiveMetrics,
      compact: true,
    });
    expect(compactScrolls.requiresHorizontalScrollFallback).toBe(true);
    expect(compactScrolls.items.map((item) => item.width)).toEqual([240, 240]);
  });
});

describe("scaleWorkspaceTabWidthCap", () => {
  it("scales only the label text budget proportionally to the UI base font size", () => {
    expect(scaleWorkspaceTabWidthCap({ baseWidth: 240, chromeWidth: 34, fontSize: 14 })).toBe(240);
    expect(scaleWorkspaceTabWidthCap({ baseWidth: 240, chromeWidth: 34, fontSize: 16 })).toBe(269);
    expect(scaleWorkspaceTabWidthCap({ baseWidth: 400, chromeWidth: 34, fontSize: 16 })).toBe(452);
    expect(scaleWorkspaceTabWidthCap({ baseWidth: 240, chromeWidth: 34, fontSize: 12 })).toBe(211);
    expect(scaleWorkspaceTabWidthCap({ baseWidth: 240, chromeWidth: 34, fontSize: 0 })).toBe(240);
  });
});

describe("retainWorkspaceTabMeasuredWidth", () => {
  it("retains the last usable width while a retained panel is hidden", () => {
    expect(retainWorkspaceTabMeasuredWidth(720, 0)).toBe(720);
  });

  it("accepts the next usable layout width", () => {
    expect(retainWorkspaceTabMeasuredWidth(720, 640)).toBe(640);
  });
});

describe("resolveWorkspaceTabChipBackdrop", () => {
  const themes = { light: lightTheme, dark: darkTheme, pureBlack: darkPureBlackTheme };
  const rails = {
    sidebar: "surfaceSidebar",
    surface: "surface0",
  } as const;

  it("paints the active chip in a colour the rail does not already use, in every theme", () => {
    for (const [, theme] of Object.entries(themes)) {
      for (const [rail, resting] of Object.entries(rails) as Array<
        [keyof typeof rails, (typeof rails)[keyof typeof rails]]
      >) {
        const active = resolveWorkspaceTabChipBackdrop({
          rail,
          isActiveFocused: true,
          isFilled: true,
        });
        const filled = resolveWorkspaceTabChipBackdrop({
          rail,
          isActiveFocused: false,
          isFilled: true,
        });
        expect(theme.colors[active]).not.toBe(theme.colors[resting]);
        expect(theme.colors[filled]).not.toBe(theme.colors[resting]);
        expect(theme.colors[active]).not.toBe(theme.colors[filled]);
      }
    }
  });

  it("rests on the rail surface when the chip is neither active nor hovered", () => {
    expect(
      resolveWorkspaceTabChipBackdrop({ rail: "sidebar", isActiveFocused: false, isFilled: false }),
    ).toBe("surfaceSidebar");
    expect(
      resolveWorkspaceTabChipBackdrop({ rail: "surface", isActiveFocused: false, isFilled: false }),
    ).toBe("surface0");
  });
});

it.each([
  [349, true],
  [499, true],
  [500, false],
  [800, false],
])("workspace width %s selects compact=%s", (width, compact) => {
  expect(shouldUseCompactWorkspaceHeader(width)).toBe(compact);
});

describe("desktop pane chrome", () => {
  it("replaces the pane header and rail together at the pane width boundary", () => {
    const full = ["workspace header", "pane tab rail"];
    expect(selectWorkspaceChrome({ width: 440, compact: "pane dropdown", full })).toBe(
      "pane dropdown",
    );
    expect(selectWorkspaceChrome({ width: 500, compact: "pane dropdown", full })).toBe(full);
    expect(selectWorkspaceChrome({ width: null, compact: "pane dropdown", full })).toBe(full);
  });
});

it("gives the tab switcher a readable popover width independent of its 16pt count badge", () => {
  const frame = buildDesktopFrameStyle({
    desktopMinWidth: workspaceTabSwitcherPopoverLayout.desktopMinWidth,
    desktopLockWidth: false,
    referenceWidth: 16,
    desktopFixedHeight: undefined,
    desktopPositionStyle: {},
    shouldHideDesktopContent: false,
    availableHeight: 600,
  }) as Array<{ minWidth?: number }>;
  expect(frame[0].minWidth).toBeGreaterThanOrEqual(320);
});
