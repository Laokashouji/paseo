import type { PluginIcon } from "@getpaseo/plugin/client";
import type { InstalledPlugin } from "../types";

/** One composer status line item, coalesced across every host that contributes it. */
export interface PluginComposerStatusItemGroup {
  /** `plugin:<pluginId>:<itemId>`: the persisted key in StatusLine order and visibility settings. */
  key: string;
  pluginId: string;
  itemId: string;
  title: string;
  icon: PluginIcon;
  defaultLine: 1 | 2;
}

export function composerStatusItemKey(pluginId: string, itemId: string): string {
  return `plugin:${pluginId}:${itemId}`;
}

/** Distinct items in install order, for StatusLine settings and ordering. */
export function groupPluginComposerStatusItems(
  plugins: readonly InstalledPlugin[],
): PluginComposerStatusItemGroup[] {
  const groups = new Map<string, PluginComposerStatusItemGroup>();
  for (const plugin of plugins) {
    for (const item of plugin.composerStatusItems) {
      const key = composerStatusItemKey(plugin.id, item.id);
      if (groups.has(key)) continue;
      groups.set(key, {
        key,
        pluginId: plugin.id,
        itemId: item.id,
        title: plugin.i18n.resolve(item.title, plugin.locale),
        icon: item.icon,
        defaultLine: item.defaultLine === 2 ? 2 : 1,
      });
    }
  }
  return [...groups.values()];
}
