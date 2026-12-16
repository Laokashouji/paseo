import {
  useAgent,
  useSubscription,
  useWorkspaceLayout,
  type PluginTimelineItemProps,
  type PluginTimelineTransformerContribution,
} from "@getpaseo/plugin/client";
import { Icon, Shortcut } from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { z } from "zod";
import {
  SWARM_PANEL_ID,
  SWARM_TIMELINE_KIND,
  watchSwarmStateSubscription,
  type SwarmCardData,
  type SwarmSnapshot,
} from "../shared/contracts.js";

export const SWARM_OPEN_ACTION_ID = "swarm.open";

let swarmShortcutRegistered = false;

export function setSwarmShortcutRegistered(registered: boolean): void {
  swarmShortcutRegistered = registered;
}

const toolSwarmMetaSchema = z.object({
  action: z.string(),
  title: z.string().optional(),
});

type ToolCallTransformer = PluginTimelineTransformerContribution<"tool_call">["transform"];

export const transformAntigravitySwarmToolCall: ToolCallTransformer = ({ item }) => {
  if (item.name !== "swarm") return;
  const metadata = item.metadata;
  if (!metadata || typeof metadata !== "object") return;
  const parsed = toolSwarmMetaSchema.safeParse(Reflect.get(metadata, "antigravitySwarm"));
  // Only render an inline board launcher card once when the swarm names/initializes itself.
  if (!parsed.success || parsed.data.action !== "title") return;
  return {
    items: [
      {
        type: "plugin" as const,
        kind: SWARM_TIMELINE_KIND,
        version: 1,
        data: {
          action: parsed.data.action,
          title: parsed.data.title?.trim() || null,
        },
      },
    ],
  };
};

export function AntigravitySwarmCard({
  agentId,
  item,
  theme,
}: PluginTimelineItemProps<SwarmCardData>) {
  const styles = useStyles(theme);
  const workspaceId = useAgent(agentId, (agent) => agent.workspaceId);
  const [snapshot, setSnapshot] = useState<SwarmSnapshot | null>(null);

  useSubscription(watchSwarmStateSubscription, { agentId }, (event) => {
    setSnapshot(event);
  });

  const title = snapshot?.title ?? item.data.title ?? "Swarm";
  const statusSummary = useMemo(() => formatSwarmCardStatus(snapshot), [snapshot]);

  return (
    <View style={styles.card}>
      <View style={styles.main}>
        <View style={styles.titleRow}>
          <Icon name="Network" size={14} color={theme.colors.foregroundMuted} />
          <Text style={styles.title} numberOfLines={1}>
            {title}
          </Text>
          {statusSummary ? (
            <View style={styles.statusRow}>
              <View style={statusSummary.active ? styles.dotActive : styles.dotIdle} />
              <Text style={styles.statusText}>{statusSummary.label}</Text>
            </View>
          ) : null}
        </View>
        {snapshot?.plan?.goalLine ? (
          <Text style={styles.subtitle} numberOfLines={1}>
            {snapshot.plan.goalLine}
          </Text>
        ) : null}
      </View>
      {workspaceId ? (
        <OpenSwarmBoardButton workspaceId={workspaceId} agentId={agentId} styles={styles} />
      ) : null}
    </View>
  );
}

function formatSwarmCardStatus(
  snapshot: SwarmSnapshot | null,
): { active: boolean; label: string } | null {
  if (!snapshot?.active) return null;
  const alive = snapshot.members.filter((m) => m.state !== "killed");
  const workers = alive.filter((m) => !m.isSupportRole);
  const pool = workers.length > 0 ? workers : alive;
  const working = pool.filter((m) => m.state === "working").length;
  if (working > 0) {
    return {
      active: true,
      label: `${working}/${pool.length} 运行中 · ${snapshot.totalPosts} 条消息`,
    };
  }
  return {
    active: false,
    label: `${pool.length} 成员 · ${snapshot.totalPosts} 条消息`,
  };
}

function OpenSwarmBoardButton({
  workspaceId,
  agentId,
  styles,
}: {
  workspaceId: string;
  agentId: string;
  styles: ReturnType<typeof useStyles>;
}) {
  const layout = useWorkspaceLayout(workspaceId);
  const handleOpen = useCallback(() => {
    layout.open({
      panelId: SWARM_PANEL_ID,
      params: { agentId },
    });
  }, [agentId, layout]);

  return (
    <Pressable onPress={handleOpen} style={styles.openBtn}>
      <Text style={styles.openBtnText}>打开看板</Text>
      {swarmShortcutRegistered && typeof Shortcut === "function" ? (
        <Shortcut action={SWARM_OPEN_ACTION_ID} />
      ) : null}
    </Pressable>
  );
}

function useStyles(theme: PluginTimelineItemProps["theme"]) {
  return useMemo(
    () =>
      StyleSheet.create({
        card: {
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 12,
          backgroundColor: theme.colors.surface1,
          borderWidth: 1,
          borderColor: theme.colors.border,
          borderRadius: 10,
          paddingHorizontal: 12,
          paddingVertical: 10,
          marginVertical: 4,
        },
        main: { flex: 1, minWidth: 0, gap: 3 },
        titleRow: {
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          flexWrap: "wrap",
        },
        title: { color: theme.colors.foreground, fontSize: 13, fontWeight: "600", flexShrink: 1 },
        statusRow: { flexDirection: "row", alignItems: "center", gap: 5 },
        dotActive: {
          width: 6,
          height: 6,
          borderRadius: 999,
          backgroundColor: theme.colors.statusSuccess,
        },
        dotIdle: {
          width: 6,
          height: 6,
          borderRadius: 999,
          backgroundColor: theme.colors.foregroundMuted,
        },
        statusText: { color: theme.colors.foregroundMuted, fontSize: 12 },
        subtitle: { color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 17 },
        openBtn: {
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          borderWidth: 1,
          borderColor: theme.colors.border,
          borderRadius: 6,
          paddingHorizontal: 10,
          paddingVertical: 5,
        },
        openBtnText: { color: theme.colors.foreground, fontSize: 12, fontWeight: "500" },
      }),
    [theme],
  );
}
