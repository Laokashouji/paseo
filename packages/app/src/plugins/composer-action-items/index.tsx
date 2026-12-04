import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginComposerActionItemProps } from "@getpaseo/plugin/client";
import { memo, useMemo, type ReactElement } from "react";
import { withUnistyles } from "react-native-unistyles";
import { useSessionStore } from "@/stores/session-store";
import { pluginThemeMapping, renderNothing, usePluginItemHost } from "../item-host";
import { PluginEnvironmentProvider } from "../popover";
import { useInstalledPlugins } from "../registry";
import { SurfaceErrorBoundary } from "../surface-error-boundary";
import type { InstalledPlugin, PluginComposerActionItemContribution } from "../types";
import { ComposerActionItemTitleContext } from "./kit";

export { ComposerActionButton } from "./kit";

interface ComposerActionItemTarget {
  key: string;
  plugin: InstalledPlugin;
  item: PluginComposerActionItemContribution;
}

/** Renders all plugin-contributed icon action buttons on the right side of the chat composer. */
export const PluginComposerActionItems = memo(function PluginComposerActionItems({
  serverId,
  workspaceId,
  agentId,
}: {
  serverId: string;
  workspaceId?: string | null;
  agentId: string;
}): ReactElement | null {
  const installed = useInstalledPlugins();
  const targets = useMemo(() => {
    const list: ComposerActionItemTarget[] = [];
    for (const plugin of installed) {
      if (plugin.serverId !== serverId) continue;
      for (const item of plugin.composerActionItems) {
        list.push({ key: `${plugin.id}:${item.id}`, plugin, item });
      }
    }
    return list;
  }, [installed, serverId]);

  const resolvedWorkspaceId = useSessionStore((state) => {
    if (workspaceId) return workspaceId;
    const session = state.sessions[serverId];
    const agent = session?.agents.get(agentId) ?? session?.agentDetails.get(agentId);
    return agent?.workspaceId ?? null;
  });

  const archived = useSessionStore((state) => {
    const session = state.sessions[serverId];
    const agent = session?.agents.get(agentId) ?? session?.agentDetails.get(agentId);
    return Boolean(agent?.archivedAt);
  });

  if (targets.length === 0) return null;

  return (
    <>
      {targets.map((target) => (
        <ThemedComposerActionItemHost
          key={target.key}
          target={target}
          workspaceId={resolvedWorkspaceId}
          agentId={agentId}
          archived={archived}
          uniProps={pluginThemeMapping}
        />
      ))}
    </>
  );
});

function ComposerActionItemHost({
  target: { plugin, item },
  workspaceId,
  agentId,
  archived,
  theme,
}: {
  target: ComposerActionItemTarget;
  workspaceId: string | null;
  agentId: string;
  archived: boolean;
  theme: PluginTheme;
}) {
  const { environment, props: hostProps } = usePluginItemHost(plugin, theme);
  const props = useMemo<PluginComposerActionItemProps>(
    () => ({ ...hostProps, workspaceId, agentId, archived }),
    [agentId, archived, hostProps, workspaceId],
  );
  const title = plugin.i18n.resolve(item.title, plugin.locale);
  const Item = item.Component;
  return (
    <SurfaceErrorBoundary installation={plugin} Surface={Item} renderError={renderNothing}>
      <PluginEnvironmentProvider environment={environment}>
        <ComposerActionItemTitleContext.Provider value={title}>
          <Item {...props} />
        </ComposerActionItemTitleContext.Provider>
      </PluginEnvironmentProvider>
    </SurfaceErrorBoundary>
  );
}

const ThemedComposerActionItemHost = withUnistyles(ComposerActionItemHost);
