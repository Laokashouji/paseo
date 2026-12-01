import { describe, expect, it } from "vitest";
import type { PluginComposerStatusItemGroup } from "@/plugins/composer-status-items";
import {
  computeCacheHitDetails,
  computeCacheHitPercent,
  DEFAULT_COMPOSER_STATUS_LINE_PREFERENCES,
  formatElapsedSeconds,
  formatSessionCostUsd,
  formatStatusLineCwd,
  moveComposerStatusLineItem,
  partitionStatusLineItems,
  resolveComposerStatusLineItems,
  setComposerStatusLineItemLine,
  setComposerStatusLineItemVisible,
  shouldHideToolbarContextRing,
  shouldHideTrackDiffPill,
} from "./model";

const PLUGIN_GROUP: PluginComposerStatusItemGroup = {
  key: "plugin:meego:ticket",
  pluginId: "meego",
  itemId: "ticket",
  title: "Meego Ticket",
  icon: "Blocks",
  defaultLine: 1,
};

describe("composer statusline model", () => {
  it("resolves default visible items matching Plan A with pwd first, cache last, and without host/cost/elapsed", () => {
    const resolved = resolveComposerStatusLineItems({
      pluginGroups: [],
      preferences: DEFAULT_COMPOSER_STATUS_LINE_PREFERENCES.items,
    });
    const { line1, line2 } = partitionStatusLineItems(resolved);
    expect(line1.map((item) => item.key)).toEqual(["cwd", "branch", "diff", "pr"]);
    expect(line2.map((item) => item.key)).toEqual(["context", "quota", "cache"]);
  });

  it("inserts plugin status items on their default line and supports reordering, toggling, and line changes", () => {
    const initial = resolveComposerStatusLineItems({
      pluginGroups: [PLUGIN_GROUP],
      preferences: [],
    });
    const { line1 } = partitionStatusLineItems(initial);
    expect(line1.map((item) => item.key)).toEqual([
      "cwd",
      "branch",
      "diff",
      "pr",
      "plugin:meego:ticket",
    ]);

    const moved = moveComposerStatusLineItem({
      items: initial,
      key: "branch",
      direction: "up",
      previous: [],
    });
    const afterMove = resolveComposerStatusLineItems({
      pluginGroups: [PLUGIN_GROUP],
      preferences: moved,
    });
    expect(
      partitionStatusLineItems(afterMove)
        .line1.slice(0, 2)
        .map((i) => i.key),
    ).toEqual(["branch", "cwd"]);

    const changedLine = setComposerStatusLineItemLine({
      items: afterMove,
      key: "plugin:meego:ticket",
      line: 2,
      previous: moved,
    });
    const afterLine = resolveComposerStatusLineItems({
      pluginGroups: [PLUGIN_GROUP],
      preferences: changedLine,
    });
    expect(partitionStatusLineItems(afterLine).line2.map((i) => i.key)).toContain(
      "plugin:meego:ticket",
    );

    const hidden = setComposerStatusLineItemVisible({
      items: afterLine,
      key: "cwd",
      visible: false,
      previous: changedLine,
    });
    const afterHide = resolveComposerStatusLineItems({
      pluginGroups: [PLUGIN_GROUP],
      preferences: hidden,
    });
    expect(partitionStatusLineItems(afterHide).line1.map((i) => i.key)).not.toContain("cwd");
  });

  it("preserves offline plugin item preferences across edits", () => {
    const previous = [
      { key: "cwd", visible: true, line: 1 as const },
      { key: "plugin:offline:badge", visible: false, line: 2 as const },
    ];
    const resolved = resolveComposerStatusLineItems({ pluginGroups: [], preferences: previous });
    const updated = setComposerStatusLineItemVisible({
      items: resolved,
      key: "host",
      visible: true,
      previous,
    });
    expect(updated).toContainEqual({ key: "plugin:offline:badge", visible: false, line: 2 });
  });

  it("evaluates deduplication helpers based on enabled state and item visibility", () => {
    expect(shouldHideToolbarContextRing(DEFAULT_COMPOSER_STATUS_LINE_PREFERENCES)).toBe(true);
    expect(shouldHideTrackDiffPill(DEFAULT_COMPOSER_STATUS_LINE_PREFERENCES)).toBe(true);
    expect(
      shouldHideToolbarContextRing({
        ...DEFAULT_COMPOSER_STATUS_LINE_PREFERENCES,
        enabled: false,
      }),
    ).toBe(false);
    expect(
      shouldHideTrackDiffPill({
        ...DEFAULT_COMPOSER_STATUS_LINE_PREFERENCES,
        items: [{ key: "diff", visible: false, line: 1 }],
      }),
    ).toBe(false);
  });

  it("formats cwd paths cleanly", () => {
    expect(formatStatusLineCwd("/data00/home/hushaoqing/CodeFiled/paseo-fork")).toBe(
      "~/CodeFiled/paseo-fork",
    );
    expect(formatStatusLineCwd("/Users/bytedance/CodeFiled/kmp/playlet-creator-kmp")).toBe(
      "~/…/kmp/playlet-creator-kmp",
    );
    expect(formatStatusLineCwd("/home/dev/app")).toBe("~/app");
    expect(formatStatusLineCwd("")).toBeNull();
  });

  it("computes cache hit details with 1-decimal precision across additive and inclusive providers", () => {
    expect(
      computeCacheHitDetails({ inputTokens: 200, cachedInputTokens: 18_000 }, "claude"),
    ).toEqual({
      percent: 98.9,
      percentText: "98.9",
      cachedTokens: 18_000,
      totalInputTokens: 18_200,
    });
    expect(
      computeCacheHitDetails({ inputTokens: 3_896, cachedInputTokens: 353_751 }, "antigravity"),
    ).toEqual({
      percent: 98.9,
      percentText: "98.9",
      cachedTokens: 353_751,
      totalInputTokens: 357_647,
    });
    // Additive providers (including Antigravity/ACP) report uncached input separately even when cached <= input.
    expect(
      computeCacheHitDetails({ inputTokens: 8_000, cachedInputTokens: 2_000 }, "antigravity"),
    ).toEqual({
      percent: 20,
      percentText: "20.0",
      cachedTokens: 2_000,
      totalInputTokens: 10_000,
    });
    // Codex/OpenAI reports inputTokens inclusive of cachedInputTokens.
    expect(
      computeCacheHitDetails({ inputTokens: 10_000, cachedInputTokens: 8_200 }, "codex"),
    ).toEqual({
      percent: 82,
      percentText: "82.0",
      cachedTokens: 8_200,
      totalInputTokens: 10_000,
    });
    expect(
      computeCacheHitDetails({ inputTokens: 10_000, cachedInputTokens: 8_200 }, "codex-sub2api"),
    ).toEqual({
      percent: 82,
      percentText: "82.0",
      cachedTokens: 8_200,
      totalInputTokens: 10_000,
    });
    expect(computeCacheHitDetails({ inputTokens: 5_000, cachedInputTokens: 0 }, "claude")).toEqual({
      percent: 0,
      percentText: "0",
      cachedTokens: 0,
      totalInputTokens: 5_000,
    });
    expect(
      computeCacheHitDetails({ inputTokens: 0, cachedInputTokens: 5_000 }, "antigravity"),
    ).toEqual({
      percent: 100,
      percentText: "100",
      cachedTokens: 5_000,
      totalInputTokens: 5_000,
    });
    expect(computeCacheHitPercent({ inputTokens: 200, cachedInputTokens: 18_000 }, "claude")).toBe(
      98.9,
    );
    expect(computeCacheHitPercent({ inputTokens: 5_000 }, "claude")).toBeNull();
  });

  it("formats session cost and elapsed seconds", () => {
    expect(formatSessionCostUsd(0.84)).toBe("$0.84");
    expect(formatSessionCostUsd(0.0042)).toBe("$0.0042");
    expect(formatSessionCostUsd(0)).toBeNull();
    expect(formatElapsedSeconds(42)).toBe("42s");
    expect(formatElapsedSeconds(78)).toBe("1m18s");
    expect(formatElapsedSeconds(3665)).toBe("1h01m");
    expect(formatElapsedSeconds(0)).toBeNull();
  });
});
