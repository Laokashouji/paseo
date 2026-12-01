import type { AgentProvider, AgentUsage } from "@getpaseo/protocol/agent-types";
import { z } from "zod";
import type { PluginComposerStatusItemGroup } from "@/plugins/composer-status-items";

/**
 * Built-in StatusLine segments in their default order.
 *
 * Default configuration (Plan A variant):
 * - Line 1 / left: cwd (pwd), branch, diff, pr (+ plugin items)
 * - Line 2 / right: context, quota, cache
 * - Disabled by default (configurable in Chat settings): host, model, cost, elapsed
 */
export const BUILTIN_COMPOSER_STATUS_ITEM_IDS = [
  "cwd",
  "branch",
  "diff",
  "pr",
  "host",
  "model",
  "context",
  "quota",
  "cache",
  "cost",
  "elapsed",
] as const;

export type BuiltinComposerStatusItemId = (typeof BUILTIN_COMPOSER_STATUS_ITEM_IDS)[number];
export type ComposerStatusLineRow = 1 | 2;
export type ComposerStatusLineLines = 1 | 2;

export interface ComposerStatusLineItemPreference {
  key: string;
  visible: boolean;
  line: ComposerStatusLineRow;
}

export interface ComposerStatusLinePreferences {
  enabled: boolean;
  /** 1 = single line (group 1 on left, group 2 on right); 2 = two lines (group 1 top, group 2 bottom). */
  lines: ComposerStatusLineLines;
  /** Hide the redundant ContextWindowMeter ring in the composer toolbar when context is shown here. */
  hideToolbarContextRing: boolean;
  /** Hide the redundant WorkspaceDiffStatPill above the composer when diff is shown here. */
  hideTrackDiffPill: boolean;
  /** Ordered item preferences (built-in IDs + `plugin:<pluginId>:<itemId>`). Empty = defaults. */
  items: ComposerStatusLineItemPreference[];
}

interface BuiltinItemDefault {
  visible: boolean;
  line: ComposerStatusLineRow;
}

const DEFAULT_BUILTIN_ITEMS: Record<BuiltinComposerStatusItemId, BuiltinItemDefault> = {
  cwd: { visible: true, line: 1 },
  branch: { visible: true, line: 1 },
  diff: { visible: true, line: 1 },
  pr: { visible: true, line: 1 },
  host: { visible: false, line: 1 },
  model: { visible: false, line: 2 },
  context: { visible: true, line: 2 },
  quota: { visible: true, line: 2 },
  cache: { visible: true, line: 2 },
  cost: { visible: false, line: 2 },
  elapsed: { visible: false, line: 2 },
};

export const DEFAULT_COMPOSER_STATUS_LINE_PREFERENCES: ComposerStatusLinePreferences = {
  enabled: true,
  lines: 1,
  hideToolbarContextRing: true,
  hideTrackDiffPill: true,
  items: [],
};

const ComposerStatusLineRowSchema = z
  .union([z.literal(1), z.literal(2)])
  .catch(1) as z.ZodType<ComposerStatusLineRow>;

const ComposerStatusLineItemPreferenceSchema = z.object({
  key: z.string(),
  visible: z.boolean(),
  line: ComposerStatusLineRowSchema,
});

export const ComposerStatusLinePreferencesSchema: z.ZodType<ComposerStatusLinePreferences> = z
  .object({
    enabled: z.boolean().catch(DEFAULT_COMPOSER_STATUS_LINE_PREFERENCES.enabled),
    lines: z
      .union([z.literal(1), z.literal(2)])
      .catch(DEFAULT_COMPOSER_STATUS_LINE_PREFERENCES.lines),
    hideToolbarContextRing: z
      .boolean()
      .catch(DEFAULT_COMPOSER_STATUS_LINE_PREFERENCES.hideToolbarContextRing),
    hideTrackDiffPill: z
      .boolean()
      .catch(DEFAULT_COMPOSER_STATUS_LINE_PREFERENCES.hideTrackDiffPill),
    items: z
      .array(ComposerStatusLineItemPreferenceSchema)
      .catch(DEFAULT_COMPOSER_STATUS_LINE_PREFERENCES.items),
  })
  .catch(DEFAULT_COMPOSER_STATUS_LINE_PREFERENCES);

export interface BuiltinComposerStatusLineItem {
  kind: "builtin";
  key: BuiltinComposerStatusItemId;
  id: BuiltinComposerStatusItemId;
  visible: boolean;
  line: ComposerStatusLineRow;
}

export interface PluginComposerStatusLineItem {
  kind: "plugin";
  key: string;
  group: PluginComposerStatusItemGroup;
  visible: boolean;
  line: ComposerStatusLineRow;
}

export type ResolvedComposerStatusLineItem =
  | BuiltinComposerStatusLineItem
  | PluginComposerStatusLineItem;

function isBuiltinComposerStatusItemId(key: string): key is BuiltinComposerStatusItemId {
  return (BUILTIN_COMPOSER_STATUS_ITEM_IDS as readonly string[]).includes(key);
}

/**
 * Merges saved item order/visibility/line with built-in items and currently installed plugin items.
 * Unsaved built-in items fall back to their defaults; newly installed plugin items default to visible
 * on their declared `defaultLine` (1 by default).
 */
export function resolveComposerStatusLineItems(input: {
  pluginGroups: readonly PluginComposerStatusItemGroup[];
  preferences: readonly ComposerStatusLineItemPreference[];
}): ResolvedComposerStatusLineItem[] {
  const groupsByKey = new Map(input.pluginGroups.map((group) => [group.key, group] as const));
  const items: ResolvedComposerStatusLineItem[] = [];
  const placed = new Set<string>();

  for (const preference of input.preferences) {
    if (placed.has(preference.key)) continue;
    const group = groupsByKey.get(preference.key);
    if (group) {
      placed.add(preference.key);
      items.push({
        kind: "plugin",
        key: preference.key,
        group,
        visible: preference.visible,
        line: preference.line,
      });
    } else if (isBuiltinComposerStatusItemId(preference.key)) {
      placed.add(preference.key);
      items.push({
        kind: "builtin",
        key: preference.key,
        id: preference.key,
        visible: preference.visible,
        line: preference.line,
      });
    }
  }

  for (const id of BUILTIN_COMPOSER_STATUS_ITEM_IDS) {
    if (placed.has(id)) continue;
    const defaults = DEFAULT_BUILTIN_ITEMS[id];
    items.push({
      kind: "builtin",
      key: id,
      id,
      visible: defaults.visible,
      line: defaults.line,
    });
  }

  // Insert newly discovered plugin items right after the last line-1 built-in item when no custom
  // order was saved yet, or append cleanly at the end of their default line group.
  const newPlugins: PluginComposerStatusLineItem[] = [];
  for (const [key, group] of groupsByKey) {
    if (placed.has(key)) continue;
    newPlugins.push({
      kind: "plugin",
      key,
      group,
      visible: true,
      line: group.defaultLine,
    });
  }
  if (newPlugins.length > 0) {
    const firstLine2Index = items.findIndex((item) => item.line === 2);
    const line1Plugins = newPlugins.filter((item) => item.line === 1);
    const line2Plugins = newPlugins.filter((item) => item.line === 2);
    if (line1Plugins.length > 0) {
      if (firstLine2Index === -1) {
        items.push(...line1Plugins);
      } else {
        items.splice(firstLine2Index, 0, ...line1Plugins);
      }
    }
    if (line2Plugins.length > 0) {
      items.push(...line2Plugins);
    }
  }

  return items;
}

/**
 * Splits visible items into group 1 (left cluster in 1-line mode / top row in 2-line mode)
 * and group 2 (right cluster in 1-line mode / bottom row in 2-line mode), preserving order.
 */
export function partitionStatusLineItems(items: readonly ResolvedComposerStatusLineItem[]): {
  line1: ResolvedComposerStatusLineItem[];
  line2: ResolvedComposerStatusLineItem[];
} {
  const line1: ResolvedComposerStatusLineItem[] = [];
  const line2: ResolvedComposerStatusLineItem[] = [];
  for (const item of items) {
    if (!item.visible) continue;
    if (item.line === 1) line1.push(item);
    else line2.push(item);
  }
  return { line1, line2 };
}

/**
 * Persists resolved items while retaining preferences for currently offline/unloaded plugin keys.
 */
function toPreferences(
  items: readonly ResolvedComposerStatusLineItem[],
  previous: readonly ComposerStatusLineItemPreference[],
): ComposerStatusLineItemPreference[] {
  const remaining = items.map(({ key, visible, line }) => ({ key, visible, line }));
  const availableKeys = new Set(remaining.map((entry) => entry.key));
  const nextPreferences: ComposerStatusLineItemPreference[] = [];
  const seenPrevious = new Set<string>();

  for (const entry of previous) {
    if (seenPrevious.has(entry.key)) continue;
    seenPrevious.add(entry.key);
    if (availableKeys.has(entry.key)) {
      const next = remaining.shift();
      if (next) nextPreferences.push(next);
      continue;
    }
    nextPreferences.push({ key: entry.key, visible: entry.visible, line: entry.line });
  }

  nextPreferences.push(...remaining);
  return nextPreferences;
}

export function setComposerStatusLineItemVisible(input: {
  items: readonly ResolvedComposerStatusLineItem[];
  key: string;
  visible: boolean;
  previous: readonly ComposerStatusLineItemPreference[];
}): ComposerStatusLineItemPreference[] {
  const next = input.items.map((item) =>
    item.key === input.key ? { ...item, visible: input.visible } : item,
  );
  return toPreferences(next, input.previous);
}

export function setComposerStatusLineItemLine(input: {
  items: readonly ResolvedComposerStatusLineItem[];
  key: string;
  line: ComposerStatusLineRow;
  previous: readonly ComposerStatusLineItemPreference[];
}): ComposerStatusLineItemPreference[] {
  const next = input.items.map((item) =>
    item.key === input.key ? { ...item, line: input.line } : item,
  );
  return toPreferences(next, input.previous);
}

export function moveComposerStatusLineItem(input: {
  items: readonly ResolvedComposerStatusLineItem[];
  key: string;
  direction: "up" | "down";
  previous: readonly ComposerStatusLineItemPreference[];
}): ComposerStatusLineItemPreference[] {
  const from = input.items.findIndex((item) => item.key === input.key);
  const to = input.direction === "up" ? from - 1 : from + 1;
  if (from === -1 || to < 0 || to >= input.items.length) {
    return toPreferences(input.items, input.previous);
  }
  const next = [...input.items];
  const [moved] = next.splice(from, 1);
  if (moved) next.splice(to, 0, moved);
  return toPreferences(next, input.previous);
}

export function isBuiltinStatusLineItemVisible(
  preferences: ComposerStatusLinePreferences,
  id: BuiltinComposerStatusItemId,
): boolean {
  const saved = preferences.items.find((entry) => entry.key === id);
  return saved ? saved.visible : DEFAULT_BUILTIN_ITEMS[id].visible;
}

export function shouldHideToolbarContextRing(preferences: ComposerStatusLinePreferences): boolean {
  return (
    preferences.enabled &&
    preferences.hideToolbarContextRing &&
    isBuiltinStatusLineItemVisible(preferences, "context")
  );
}

export function shouldHideTrackDiffPill(preferences: ComposerStatusLinePreferences): boolean {
  return (
    preferences.enabled &&
    preferences.hideTrackDiffPill &&
    isBuiltinStatusLineItemVisible(preferences, "diff")
  );
}

/**
 * Formats a working directory path into a concise pwd label (`~/...` for common home roots).
 */
export function formatStatusLineCwd(cwd: string | null | undefined): string | null {
  if (!cwd) return null;
  const trimmed = cwd.trim();
  if (!trimmed) return null;

  const normalized = trimmed.replaceAll("\\", "/").replace(/\/+$/, "") || "/";
  const shortened = normalized
    .replace(/^\/(?:data\d+\/)?home\/[^/]+(?=\/|$)/, "~")
    .replace(/^\/Users\/[^/]+(?=\/|$)/, "~")
    .replace(/^[A-Za-z]:\/Users\/[^/]+(?=\/|$)/, "~");

  const parts = shortened.split("/").filter(Boolean);
  if (parts.length <= 3) return shortened;
  if (shortened.startsWith("~/")) {
    return `~/…/${parts.slice(-2).join("/")}`;
  }
  return `…/${parts.slice(-2).join("/")}`;
}

export interface CacheHitDetails {
  /** Cache hit rate (0..100), rounded to 1 decimal place. */
  percent: number;
  /** Formatted percentage string without trailing `%` (e.g. `98.9`, `0`, `100`). */
  percentText: string;
  cachedTokens: number;
  totalInputTokens: number;
}

function formatCacheHitPercentText(percent: number): string {
  if (percent <= 0) return "0";
  if (percent >= 100) return "100";
  return percent.toFixed(1);
}

/**
 * Computes prompt cache hit details across providers.
 * Codex/OpenAI reports `inputTokens` inclusive of `cachedInputTokens`; Claude, Antigravity (ACP),
 * OpenCode, Pi, and OMP report uncached `inputTokens` separately from `cachedInputTokens`.
 */
export function computeCacheHitDetails(
  usage: AgentUsage | null | undefined,
  provider?: AgentProvider | string | null,
): CacheHitDetails | null {
  if (!usage) return null;
  const cached = usage.cachedInputTokens;
  if (typeof cached !== "number" || !Number.isFinite(cached) || cached < 0) {
    return null;
  }
  const input =
    typeof usage.inputTokens === "number" &&
    Number.isFinite(usage.inputTokens) &&
    usage.inputTokens >= 0
      ? usage.inputTokens
      : 0;

  const normalizedProvider = typeof provider === "string" ? provider.trim().toLowerCase() : "";
  const isInclusiveProvider =
    normalizedProvider === "codex" || normalizedProvider.startsWith("codex-");
  const isAdditive = !isInclusiveProvider || cached > input;
  const totalInput = isAdditive ? input + cached : input;
  if (totalInput <= 0) return null;

  const clamped = Math.max(0, Math.min(100, (cached / totalInput) * 100));
  const percent = Math.round(clamped * 10) / 10;
  return {
    percent,
    percentText: formatCacheHitPercentText(percent),
    cachedTokens: cached,
    totalInputTokens: totalInput,
  };
}

/**
 * Computes prompt cache hit percentage (0..100, 1 decimal place) across providers.
 */
export function computeCacheHitPercent(
  usage: AgentUsage | null | undefined,
  provider?: AgentProvider | string | null,
): number | null {
  return computeCacheHitDetails(usage, provider)?.percent ?? null;
}

export function formatSessionCostUsd(costUsd: number | null | undefined): string | null {
  if (typeof costUsd !== "number" || !Number.isFinite(costUsd) || costUsd <= 0) {
    return null;
  }
  if (costUsd < 0.01) {
    return `$${costUsd.toFixed(4)}`;
  }
  return `$${costUsd.toFixed(2)}`;
}

export function formatElapsedSeconds(totalSeconds: number | null | undefined): string | null {
  if (typeof totalSeconds !== "number" || !Number.isFinite(totalSeconds) || totalSeconds <= 0) {
    return null;
  }
  const rounded = Math.floor(totalSeconds);
  const hours = Math.floor(rounded / 3600);
  const minutes = Math.floor((rounded % 3600) / 60);
  const seconds = rounded % 60;
  if (hours > 0) {
    return `${hours}h${String(minutes).padStart(2, "0")}m`;
  }
  if (minutes > 0) {
    return `${minutes}m${String(seconds).padStart(2, "0")}s`;
  }
  return `${seconds}s`;
}
