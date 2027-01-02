import type { PluginTheme } from "@getpaseo/plugin";
import type {
  PluginChatDockedItemContribution,
  PluginChatDockedItemProps,
} from "@getpaseo/plugin/client";
import { useMemo } from "react";
import { View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useChatColumnRailPadding } from "@/chat-rail";
import { pluginThemeMapping, usePluginItemHost } from "../item-host";
import { usePluginOpenScreen } from "../navigation";
import { PluginEnvironmentProvider } from "../popover";
import { useInstalledPlugins } from "../registry";
import { SurfaceErrorBoundary } from "../surface-error-boundary";
import type { InstalledPlugin } from "../types";

interface ChatDockedItemTarget {
  plugin: InstalledPlugin;
  item: PluginChatDockedItemContribution;
}

/**
 * Per-agent plugin surfaces docked directly above the chat composer, outside the scrolling
 * transcript. Host adds zero vertical padding so null-returning items occupy zero space.
 */
export function PluginChatDockedItems({
  serverId,
  agentId,
}: {
  serverId: string;
  agentId: string;
}) {
  const railPadding = useChatColumnRailPadding();
  const installed = useInstalledPlugins();
  const targets = useMemo<ChatDockedItemTarget[]>(
    () =>
      installed
        .filter((plugin) => plugin.serverId === serverId)
        .flatMap((plugin) => plugin.chatDockedItems.map((item) => ({ plugin, item }))),
    [installed, serverId],
  );
  if (targets.length === 0) return null;
  return (
    <View style={[styles.rail, railPadding]} testID="plugin-chat-docked-items">
      <View style={styles.container}>
        {targets.map(({ plugin, item }) => (
          <ThemedChatDockedItemHost
            key={`${plugin.id}/${item.id}:${agentId}`}
            plugin={plugin}
            item={item}
            agentId={agentId}
            uniProps={pluginThemeMapping}
          />
        ))}
      </View>
    </View>
  );
}

function ChatDockedItemHost({
  plugin,
  item,
  agentId,
  theme,
}: {
  plugin: InstalledPlugin;
  item: PluginChatDockedItemContribution;
  agentId: string;
  theme: PluginTheme;
}) {
  const { environment, props: hostProps } = usePluginItemHost(plugin, theme);
  const openScreen = usePluginOpenScreen(plugin);
  const props = useMemo<PluginChatDockedItemProps>(
    () => ({ ...hostProps, agentId, openScreen }),
    [agentId, hostProps, openScreen],
  );
  const Item = item.Component;
  return (
    <SurfaceErrorBoundary installation={plugin} resetKey={agentId} Surface={Item}>
      <PluginEnvironmentProvider environment={environment}>
        <Item {...props} />
      </PluginEnvironmentProvider>
    </SurfaceErrorBoundary>
  );
}

const ThemedChatDockedItemHost = withUnistyles(ChatDockedItemHost);

const styles = StyleSheet.create((theme) => ({
  rail: {
    width: "100%",
    alignItems: "center",
    paddingHorizontal: theme.spacing[4],
    flexShrink: 0,
    pointerEvents: "box-none",
  },
  container: {
    width: "100%",
    maxWidth: theme.contentMaxWidth,
    minWidth: 0,
    pointerEvents: "box-none",
  },
}));
