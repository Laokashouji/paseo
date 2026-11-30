import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginComposerStatusItemProps } from "@getpaseo/plugin/client";
import { useMemo } from "react";
import { withUnistyles } from "react-native-unistyles";
import { useInstalledPlugins } from "../registry";
import { pluginThemeMapping, renderNothing, usePluginItemHost } from "../item-host";
import { PluginEnvironmentProvider } from "../popover";
import { SurfaceErrorBoundary } from "../surface-error-boundary";
import type { InstalledPlugin, PluginComposerStatusItemContribution } from "../types";
import { ComposerStatusItemTitleContext } from "./kit";
import { composerStatusItemKey } from "./model";

export { ComposerStatusItem } from "./kit";
export {
  composerStatusItemKey,
  groupPluginComposerStatusItems,
  type PluginComposerStatusItemGroup,
} from "./model";

export interface ComposerStatusItemTarget {
  key: string;
  plugin: InstalledPlugin;
  item: PluginComposerStatusItemContribution;
}

/** All composer status items installed on this agent's host, indexed by persisted key. */
export function usePluginComposerStatusItemsByKey(
  serverId: string | null,
): ReadonlyMap<string, ComposerStatusItemTarget> {
  const installed = useInstalledPlugins();
  return useMemo(() => {
    const map = new Map<string, ComposerStatusItemTarget>();
    if (!serverId) return map;
    for (const plugin of installed) {
      if (plugin.serverId !== serverId) continue;
      for (const item of plugin.composerStatusItems) {
        const key = composerStatusItemKey(plugin.id, item.id);
        if (map.has(key)) continue;
        map.set(key, { key, plugin, item });
      }
    }
    return map;
  }, [installed, serverId]);
}

/** Renders one plugin-contributed status segment at its ordered position in the StatusLine. */
export function PluginComposerStatusItemHost({
  target,
  workspaceId,
  agentId,
  cwd,
}: {
  target: ComposerStatusItemTarget;
  workspaceId: string;
  agentId: string;
  cwd: string;
}) {
  return (
    <ThemedComposerStatusItemHost
      target={target}
      workspaceId={workspaceId}
      agentId={agentId}
      cwd={cwd}
      uniProps={pluginThemeMapping}
    />
  );
}

function ComposerStatusItemHost({
  target: { plugin, item },
  workspaceId,
  agentId,
  cwd,
  theme,
}: {
  target: ComposerStatusItemTarget;
  workspaceId: string;
  agentId: string;
  cwd: string;
  theme: PluginTheme;
}) {
  const { environment, props: hostProps } = usePluginItemHost(plugin, theme);
  const props = useMemo<PluginComposerStatusItemProps>(
    () => ({ ...hostProps, workspaceId, agentId, cwd }),
    [hostProps, workspaceId, agentId, cwd],
  );
  const title = plugin.i18n.resolve(item.title, plugin.locale);
  const Item = item.Component;
  return (
    <SurfaceErrorBoundary installation={plugin} Surface={Item} renderError={renderNothing}>
      <PluginEnvironmentProvider environment={environment}>
        <ComposerStatusItemTitleContext.Provider value={title}>
          <Item {...props} />
        </ComposerStatusItemTitleContext.Provider>
      </PluginEnvironmentProvider>
    </SurfaceErrorBoundary>
  );
}

const ThemedComposerStatusItemHost = withUnistyles(ComposerStatusItemHost);
