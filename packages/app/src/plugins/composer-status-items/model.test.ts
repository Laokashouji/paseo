import { describe, expect, it } from "vitest";
import type { InstalledPlugin } from "../types";
import { composerStatusItemKey, groupPluginComposerStatusItems } from "./model";

function fakePlugin(
  serverId: string,
  pluginId: string,
  items: readonly { id: string; defaultLine?: 1 | 2 }[],
): InstalledPlugin {
  return {
    id: pluginId,
    serverId,
    locale: "en",
    i18n: {
      resolve: (text: string) => text,
    },
    workspaceRowBadgeItems: [],
    composerStatusItems: items.map(({ id, defaultLine }) => ({
      id,
      title: `${pluginId}:${id}`,
      icon: "Blocks",
      defaultLine,
      Component: () => null,
    })),
  } as unknown as InstalledPlugin;
}

describe("groupPluginComposerStatusItems", () => {
  it("coalesces identical plugin items installed on multiple hosts and preserves defaultLine", () => {
    const groups = groupPluginComposerStatusItems([
      fakePlugin("host-1", "meego", [{ id: "ticket" }, { id: "lane", defaultLine: 2 }]),
      fakePlugin("host-2", "meego", [{ id: "ticket" }]),
    ]);
    expect(groups).toEqual([
      {
        key: composerStatusItemKey("meego", "ticket"),
        pluginId: "meego",
        itemId: "ticket",
        title: "meego:ticket",
        icon: "Blocks",
        defaultLine: 1,
      },
      {
        key: composerStatusItemKey("meego", "lane"),
        pluginId: "meego",
        itemId: "lane",
        title: "meego:lane",
        icon: "Blocks",
        defaultLine: 2,
      },
    ]);
  });
});
