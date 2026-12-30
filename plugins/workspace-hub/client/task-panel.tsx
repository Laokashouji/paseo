import type { PluginTheme } from "@getpaseo/plugin";
import {
  useComposers,
  useRpc,
  useWorkspaceLayout,
  type PluginWorkspacePanelProps,
} from "@getpaseo/plugin/client";
import { Icon, Loading, Modal, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useState, type ReactElement } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  addConstraintRpc,
  advanceTaskRpc,
  createHubRpc,
  createTaskRpc,
  joinHubRpc,
  leaveHubRpc,
  openOrCreateCoordinatorRpc,
  refreshSummaryRpc,
  removeConstraintRpc,
  setHubEnabledRpc,
} from "../shared/rpc.js";
import {
  type HubListItem,
  type HubSnapshot,
  type HubTaskItem,
  type LinkedAgentInfo,
  type PinnedConstraint,
  type TaskStatus,
} from "../shared/schema.js";
import { publishHubSnapshot, useHubSnapshot } from "./hub-store.js";
import { TaskDetailPane } from "./task-detail.js";
import { CreateTaskModal, WorkspaceSettingsModal } from "./task-modals.js";
import {
  codeColumnMinWidth,
  formatRelativeTime,
  openAgentInMainPane,
  pickDefaultFilterTab,
  resolveCoordinatorWorkspaceId,
  selectFocusedAgentId,
  setLatestNavigation,
  statusColor,
  statusIconName,
  SUMMARY_STALE_MESSAGE,
  summaryRefreshMessage,
  truncateText,
  withAlpha,
} from "./theme.js";

type PanelFilterTab = TaskStatus;

function createThemedStyles(theme: PluginTheme, codeMinWidth: number) {
  const border = theme.colors.border;
  const borderSoft = withAlpha(border, 0.48);
  const fg = theme.colors.foreground;
  const muted = theme.colors.foregroundMuted;
  const accent = theme.colors.accent;
  const warning = theme.colors.statusWarning;
  const danger = theme.colors.statusDanger;
  const inProgressBlue = statusColor(theme, "in_progress");

  return StyleSheet.create({
    root: { flex: 1, backgroundColor: theme.colors.surface0 },
    disabledCard: {
      borderWidth: 1,
      borderRadius: 10,
      padding: 16,
      gap: 12,
      backgroundColor: theme.colors.surface1,
      borderColor: border,
    },
    disabledIconBox: {
      width: 32,
      height: 32,
      borderRadius: 8,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: withAlpha(accent, 0.14),
    },
    disabledTitle: { fontSize: 14.5, fontWeight: "600", color: fg },
    disabledSub: { fontSize: 12, color: muted },
    disabledDesc: { fontSize: 12.5, lineHeight: 18, color: muted },
    savedNotice: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      borderRadius: 8,
      paddingHorizontal: 10,
      paddingVertical: 8,
      backgroundColor: withAlpha(accent, 0.1),
    },
    savedNoticeText: { flex: 1, fontSize: 12, lineHeight: 17, color: fg },
    fieldLabel: { fontSize: 11.5, fontWeight: "500", color: muted },
    input: {
      borderWidth: 1,
      borderRadius: 6,
      paddingHorizontal: 10,
      paddingVertical: 7,
      fontSize: 13,
      color: fg,
      borderColor: border,
      backgroundColor: theme.colors.surface0,
    },
    primaryBtn: {
      paddingHorizontal: 14,
      paddingVertical: 8,
      borderRadius: 7,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: accent,
    },
    primaryBtnDisabled: {
      paddingHorizontal: 14,
      paddingVertical: 8,
      borderRadius: 7,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: accent,
      opacity: 0.5,
    },
    primaryBtnText: { fontSize: 13, fontWeight: "500", color: theme.colors.accentForeground },
    headerTitle: { flex: 1, fontSize: 15, fontWeight: "600", color: fg },
    ghostIconBtn: {
      width: 28,
      height: 28,
      borderRadius: 6,
      alignItems: "center",
      justifyContent: "center",
    },
    branchText: { fontSize: 11.5, fontFamily: "monospace", color: muted },
    summaryText: { fontSize: 12, color: muted },
    summaryWarning: { fontSize: 12, color: warning },
    summaryDanger: { fontSize: 12, color: danger },
    summaryDot: { fontSize: 12, color: muted },
    goalText: { fontSize: 12.5, lineHeight: 18, color: muted },
    inlineLinkText: { fontSize: 11.5, color: muted },
    card: {
      borderWidth: 1,
      borderRadius: 10,
      overflow: "hidden",
      borderColor: border,
      backgroundColor: theme.colors.surface1,
    },
    coordCard: {
      borderWidth: 1,
      borderRadius: 10,
      paddingHorizontal: 12,
      paddingVertical: 9,
      flexDirection: "row",
      alignItems: "center",
      gap: 9,
      borderColor: border,
      backgroundColor: theme.colors.surface1,
    },
    coordCardActive: {
      borderWidth: 1,
      borderRadius: 10,
      paddingHorizontal: 12,
      paddingVertical: 9,
      flexDirection: "row",
      alignItems: "center",
      gap: 9,
      borderColor: withAlpha(inProgressBlue, 0.5),
      backgroundColor: withAlpha(inProgressBlue, 0.08),
    },
    coordTitle: { fontSize: 13, fontWeight: "500", color: fg },
    coordSummary: { fontSize: 11.5, lineHeight: 16, color: muted },
    cardHeader: {
      paddingHorizontal: 12,
      paddingVertical: 9,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 8,
    },
    cardHeaderTitleMuted: { fontSize: 12.5, fontWeight: "600", color: muted },
    countPillNeutral: {
      paddingHorizontal: 6,
      paddingVertical: 1,
      borderRadius: 10,
      backgroundColor: theme.colors.surface2,
    },
    countPillNeutralText: { fontSize: 11, fontFamily: "monospace", color: muted },
    filterChipIdle: {
      paddingHorizontal: 8,
      paddingVertical: 4,
      borderRadius: 6,
    },
    filterChipActive: {
      paddingHorizontal: 8,
      paddingVertical: 4,
      borderRadius: 6,
      backgroundColor: theme.colors.surface2,
    },
    filterTextIdle: { fontSize: 11.5, color: muted },
    filterTextActive: { fontSize: 11.5, fontWeight: "500", color: fg },
    taskRowRoot: {
      paddingLeft: 12,
      paddingRight: 10,
      paddingVertical: 9,
      borderTopWidth: 1,
      borderTopColor: borderSoft,
      flexDirection: "row",
      alignItems: "flex-start",
      gap: 8,
    },
    taskRowRootActive: {
      paddingLeft: 9,
      paddingRight: 10,
      paddingVertical: 9,
      borderTopWidth: 1,
      borderTopColor: borderSoft,
      borderLeftWidth: 3,
      borderLeftColor: inProgressBlue,
      backgroundColor: withAlpha(inProgressBlue, 0.08),
      flexDirection: "row",
      alignItems: "flex-start",
      gap: 8,
    },
    taskRowSub: {
      paddingLeft: 28,
      paddingRight: 10,
      paddingVertical: 8,
      borderTopWidth: 1,
      borderTopColor: borderSoft,
      flexDirection: "row",
      alignItems: "flex-start",
      gap: 7,
    },
    taskRowSubActive: {
      paddingLeft: 25,
      paddingRight: 10,
      paddingVertical: 8,
      borderTopWidth: 1,
      borderTopColor: borderSoft,
      borderLeftWidth: 3,
      borderLeftColor: inProgressBlue,
      backgroundColor: withAlpha(inProgressBlue, 0.08),
      flexDirection: "row",
      alignItems: "flex-start",
      gap: 7,
    },
    rowCode: {
      minWidth: codeMinWidth,
      fontSize: 11.5,
      fontFamily: "monospace",
      color: muted,
      marginTop: 1,
    },
    rowTitle: { flex: 1, fontSize: 13, lineHeight: 18, color: fg },
    rowTitleActive: { flex: 1, fontSize: 13, lineHeight: 18, fontWeight: "500", color: fg },
    rowTitleDone: { flex: 1, fontSize: 13, lineHeight: 18, color: muted },
    rowNoteWarning: { fontSize: 11.5, lineHeight: 16, color: warning },
    rowNoteDanger: { fontSize: 11.5, lineHeight: 16, color: danger },
    rowNoteMuted: { fontSize: 11.5, lineHeight: 16, color: muted },
    activeTag: { fontSize: 11, fontWeight: "500", color: inProgressBlue },
    dangerTag: { fontSize: 11, color: danger },
    branchMetaText: { fontSize: 11, fontFamily: "monospace", color: muted },
    liveDotBlue: { width: 6, height: 6, borderRadius: 3, backgroundColor: inProgressBlue },
    liveDotMuted: { width: 6, height: 6, borderRadius: 3, backgroundColor: muted },
    advanceBtn: {
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 5,
      backgroundColor: withAlpha(inProgressBlue, 0.16),
    },
    advanceBtnText: { fontSize: 11.5, fontWeight: "500", color: inProgressBlue },
    emptyCardBody: {
      paddingHorizontal: 14,
      paddingVertical: 20,
      borderTopWidth: 1,
      borderTopColor: borderSoft,
      alignItems: "center",
      gap: 10,
    },
    emptyDesc: { fontSize: 12.5, lineHeight: 18, textAlign: "center", color: muted },
    constraintChip: {
      flexDirection: "row",
      alignItems: "center",
      gap: 5,
      borderRadius: 6,
      paddingHorizontal: 8,
      paddingVertical: 4,
      backgroundColor: theme.colors.surface1,
      borderWidth: 1,
      borderColor: borderSoft,
    },
    constraintText: { fontSize: 11.5, color: fg },
    constraintInput: {
      flex: 1,
      borderWidth: 1,
      borderRadius: 6,
      paddingHorizontal: 9,
      paddingVertical: 6,
      fontSize: 12.5,
      color: fg,
      borderColor: border,
      backgroundColor: theme.colors.surface1,
    },
    miniPrimary: {
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: 6,
      backgroundColor: accent,
    },
    miniPrimaryText: { fontSize: 12, fontWeight: "500", color: theme.colors.accentForeground },
    miniGhost: {
      paddingHorizontal: 8,
      paddingVertical: 5,
      borderRadius: 6,
    },
    miniGhostText: { fontSize: 12, color: muted },
    overlapCard: {
      flexDirection: "row",
      alignItems: "flex-start",
      gap: 8,
      borderWidth: 1,
      borderRadius: 10,
      paddingHorizontal: 12,
      paddingVertical: 9,
      borderColor: withAlpha(warning, 0.38),
      backgroundColor: withAlpha(warning, 0.07),
    },
    overlapText: { flex: 1, fontSize: 12, lineHeight: 17, color: fg },
    unassignedRow: {
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderTopWidth: 1,
      borderTopColor: borderSoft,
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
    },
    agentCaption: { fontSize: 11, color: muted },
    promoteBtn: {
      paddingHorizontal: 8,
      paddingVertical: 4,
      borderRadius: 6,
      backgroundColor: theme.colors.surface2,
    },
    promoteBtnText: { fontSize: 11.5, fontWeight: "500", color: fg },
    switcherRow: {
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderTopWidth: 1,
      borderTopColor: borderSoft,
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
    },
    switcherRowActive: {
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderTopWidth: 1,
      borderTopColor: borderSoft,
      backgroundColor: withAlpha(inProgressBlue, 0.08),
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
    },
    switcherRowTitle: { fontSize: 12.5, fontWeight: "500", color: fg },
    switcherRowSub: { fontSize: 11, color: muted },
    switcherCreateRow: {
      paddingHorizontal: 10,
      paddingVertical: 8,
      borderTopWidth: 1,
      borderTopColor: borderSoft,
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
    },
    switcherFooterRow: {
      paddingHorizontal: 12,
      paddingVertical: 8,
      borderTopWidth: 1,
      borderTopColor: borderSoft,
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
    },
    dangerLinkText: { fontSize: 12, fontWeight: "500", color: danger },
    joinBannerCard: {
      borderWidth: 1,
      borderRadius: 10,
      paddingHorizontal: 12,
      paddingVertical: 9,
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      borderColor: withAlpha(inProgressBlue, 0.4),
      backgroundColor: withAlpha(inProgressBlue, 0.08),
    },
    joinBannerText: { flex: 1, fontSize: 12, lineHeight: 17, color: fg },
  });
}

type PanelThemed = ReturnType<typeof createThemedStyles>;

function orderTasksWithSubtasks(
  tasks: readonly HubTaskItem[],
): Array<{ task: HubTaskItem; isIndentedSubtask: boolean }> {
  const byId = new Set(tasks.map((t) => t.id));
  const childrenByParent = new Map<string, HubTaskItem[]>();
  const roots: HubTaskItem[] = [];

  for (const task of tasks) {
    if (task.parentTaskId && byId.has(task.parentTaskId)) {
      const list = childrenByParent.get(task.parentTaskId) ?? [];
      list.push(task);
      childrenByParent.set(task.parentTaskId, list);
    } else {
      roots.push(task);
    }
  }

  const ordered: Array<{ task: HubTaskItem; isIndentedSubtask: boolean }> = [];
  for (const root of roots) {
    ordered.push({ task: root, isIndentedSubtask: false });
    const subs = childrenByParent.get(root.id);
    if (subs) {
      for (const sub of subs) {
        ordered.push({ task: sub, isIndentedSubtask: true });
      }
    }
  }
  return ordered;
}

function filterPanelTasks(
  tasks: readonly HubTaskItem[],
  tab: PanelFilterTab,
): Array<{ task: HubTaskItem; isIndentedSubtask: boolean }> {
  const filtered = tasks.filter((t) => t.status === tab);
  return orderTasksWithSubtasks(filtered);
}

function JoinableHubRow({
  item,
  canJoin,
  busy,
  themed,
  onJoin,
  onView,
}: {
  item: HubListItem;
  canJoin: boolean;
  busy: boolean;
  themed: PanelThemed;
  onJoin: (hub: HubListItem) => void;
  onView: (hubId: string) => void;
}): ReactElement {
  const handleJoin = useCallback(() => onJoin(item), [item, onJoin]);
  const handleView = useCallback(() => onView(item.hubId), [item.hubId, onView]);
  return (
    <View style={themed.switcherRow}>
      <Pressable accessibilityRole="button" onPress={handleView} style={styles.flexCol2}>
        <Text numberOfLines={1} style={themed.switcherRowTitle}>
          {item.title}
        </Text>
        <Text numberOfLines={1} style={themed.switcherRowSub}>
          {item.summary.compactLabel || "暂无任务"}
        </Text>
      </Pressable>
      {canJoin ? (
        <Pressable
          accessibilityRole="button"
          disabled={busy}
          onPress={handleJoin}
          style={themed.advanceBtn}
        >
          <Text style={themed.advanceBtnText}>加入</Text>
        </Pressable>
      ) : (
        <Pressable accessibilityRole="button" onPress={handleView} style={themed.promoteBtn}>
          <Text style={themed.promoteBtnText}>查看</Text>
        </Pressable>
      )}
    </View>
  );
}

function UpgradeToHubCard({
  snapshot,
  workspaceId,
  focusedAgentId,
  theme,
  themed,
  onSelectHub,
}: {
  snapshot: HubSnapshot;
  workspaceId: string;
  focusedAgentId: string | null;
  theme: PluginTheme;
  themed: PanelThemed;
  onSelectHub: (hubId: string | null) => void;
}): ReactElement {
  const toast = useToast();
  const setHubEnabled = useRpc(setHubEnabledRpc);
  const createHub = useRpc(createHubRpc);
  const joinHub = useRpc(joinHubRpc);
  const [expanded, setExpanded] = useState(false);
  const [hubTitle, setHubTitle] = useState("");
  const [busy, setBusy] = useState(false);

  const hasWorkspaceHub = snapshot.availableHubs.some((h) => h.homeWorkspaceId === workspaceId);

  const handleToggle = useCallback(() => setExpanded((v) => !v), []);

  const handleUpgrade = useCallback(() => {
    if (busy) return;
    const run = async () => {
      setBusy(true);
      try {
        const trimmed = hubTitle.trim();
        const next = hasWorkspaceHub
          ? await createHub({
              title: trimmed || "多对话工作项",
              homeWorkspaceId: workspaceId,
              initialAgentId: focusedAgentId ?? undefined,
            })
          : await setHubEnabled({
              workspaceId,
              enabled: true,
              ...(trimmed ? { title: trimmed } : {}),
              initialAgentId: focusedAgentId ?? undefined,
            });
        publishHubSnapshot(next, {
          workspaceId,
          agentId: focusedAgentId ?? undefined,
          hubId: next.hubId || undefined,
        });
        setHubTitle("");
        setExpanded(false);
        onSelectHub(next.hubId || null);
        toast.show(`已升级为工作项「${next.title}」`, { variant: "success" });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    };
    void run();
  }, [
    busy,
    createHub,
    focusedAgentId,
    hasWorkspaceHub,
    hubTitle,
    onSelectHub,
    setHubEnabled,
    toast,
    workspaceId,
  ]);

  const handleJoin = useCallback(
    (hub: HubListItem) => {
      if (!focusedAgentId || busy) return;
      const run = async () => {
        setBusy(true);
        try {
          const next = await joinHub({
            hubId: hub.hubId,
            agentId: focusedAgentId,
            workspaceId,
          });
          publishHubSnapshot(next, {
            workspaceId,
            agentId: focusedAgentId,
            hubId: hub.hubId,
          });
          setExpanded(false);
          onSelectHub(hub.hubId);
          toast.show(`已加入工作项「${hub.title}」`, { variant: "success" });
        } catch (err) {
          toast.error(err instanceof Error ? err.message : String(err));
        } finally {
          setBusy(false);
        }
      };
      void run();
    },
    [busy, focusedAgentId, joinHub, onSelectHub, toast, workspaceId],
  );

  return (
    <View style={themed.card}>
      <Pressable accessibilityRole="button" onPress={handleToggle} style={themed.cardHeader}>
        <View style={styles.cardHeaderLeft}>
          <Icon name="Compass" size={14} color={theme.colors.foregroundMuted} />
          <Text style={themed.cardHeaderTitleMuted}>多对话协同（可选）</Text>
        </View>
        <Icon
          name={expanded ? "ChevronUp" : "ChevronDown"}
          size={14}
          color={theme.colors.foregroundMuted}
        />
      </Pressable>

      {expanded ? (
        <View style={styles.upgradeBody}>
          <Text style={themed.disabledDesc}>
            需要多对话拆派、主对话统筹或跨区共享约束时可升级为工作项，当前待办会自动带入。
          </Text>
          <View style={themed.switcherCreateRow}>
            <TextInput
              value={hubTitle}
              onChangeText={setHubTitle}
              onSubmitEditing={handleUpgrade}
              placeholder={
                hasWorkspaceHub ? "新工作项名称…" : "工作项名称（可选，留空沿用工作区名）"
              }
              placeholderTextColor={theme.colors.foregroundMuted}
              style={themed.constraintInput}
            />
            <Pressable
              accessibilityRole="button"
              disabled={busy}
              onPress={handleUpgrade}
              style={themed.miniPrimary}
            >
              <Text style={themed.miniPrimaryText}>{busy ? "开启中…" : "升级"}</Text>
            </Pressable>
          </View>
          {snapshot.availableHubs.length > 0 ? (
            <View style={styles.upgradeJoinList}>
              <Text style={themed.fieldLabel}>或加入已有工作项</Text>
              {snapshot.availableHubs.map((hub) => (
                <JoinableHubRow
                  key={hub.hubId}
                  item={hub}
                  canJoin={Boolean(focusedAgentId)}
                  busy={busy}
                  themed={themed}
                  onJoin={handleJoin}
                  onView={onSelectHub}
                />
              ))}
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function DisabledHubView({
  snapshot,
  workspaceId,
  focusedAgentId,
  theme,
  themed,
  onSelectHub,
}: {
  snapshot: HubSnapshot;
  workspaceId: string;
  focusedAgentId: string | null;
  theme: PluginTheme;
  themed: PanelThemed;
  onSelectHub: (hubId: string | null) => void;
}): ReactElement {
  const toast = useToast();
  const setHubEnabled = useRpc(setHubEnabledRpc);
  const joinHub = useRpc(joinHubRpc);
  const [title, setTitle] = useState(snapshot.title);
  const [goal, setGoal] = useState(snapshot.goal);
  const [prefix, setPrefix] = useState(snapshot.prefix || "T");
  const [busy, setBusy] = useState(false);

  const handleEnable = useCallback(() => {
    const run = async () => {
      setBusy(true);
      try {
        const next = await setHubEnabled({
          workspaceId,
          enabled: true,
          title: title.trim() || undefined,
          goal: goal.trim() || undefined,
          prefix: prefix.trim() || undefined,
          initialAgentId: focusedAgentId ?? undefined,
        });
        publishHubSnapshot(next, {
          workspaceId,
          agentId: focusedAgentId ?? undefined,
        });
        onSelectHub(next.hubId || null);
        toast.show("已开启工作项", { variant: "success" });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    };
    void run();
  }, [focusedAgentId, goal, onSelectHub, prefix, setHubEnabled, title, toast, workspaceId]);

  const handleJoinExisting = useCallback(
    (hub: HubListItem) => {
      if (!focusedAgentId || busy) return;
      const run = async () => {
        setBusy(true);
        try {
          const next = await joinHub({
            hubId: hub.hubId,
            agentId: focusedAgentId,
            workspaceId,
          });
          publishHubSnapshot(next, { workspaceId, agentId: focusedAgentId });
          onSelectHub(hub.hubId);
          toast.show(`已加入工作项「${hub.title}」`, { variant: "success" });
        } catch (err) {
          toast.error(err instanceof Error ? err.message : String(err));
        } finally {
          setBusy(false);
        }
      };
      void run();
    },
    [busy, focusedAgentId, joinHub, onSelectHub, toast, workspaceId],
  );

  let enableLabel = "新建并开启工作项";
  if (busy) enableLabel = "正在开启…";
  else if (snapshot.hasSavedState) enableLabel = "恢复工作项";

  return (
    <ScrollView style={themed.root} contentContainerStyle={styles.scrollContent}>
      <View style={styles.columnWrap}>
        <View style={themed.disabledCard}>
          <View style={styles.disabledHeader}>
            <View style={themed.disabledIconBox}>
              <Icon name="ListTodo" size={16} color={theme.colors.accent} />
            </View>
            <View style={styles.flexCol2}>
              <Text style={themed.disabledTitle}>任务协同</Text>
              <Text style={themed.disabledSub}>当前对话尚未归属工作项</Text>
            </View>
          </View>

          <Text style={themed.disabledDesc}>
            工作项独立于工作区存在：同一工作区内的不同对话可分属不同工作项，也可将跨区对话拉入同一工作项统筹。
          </Text>

          {snapshot.hasSavedState ? (
            <View style={themed.savedNotice}>
              <Icon name="History" size={14} color={theme.colors.accent} />
              <Text style={themed.savedNoticeText}>
                检测到此工作区已有历史任务与约束，开启后自动恢复。
              </Text>
            </View>
          ) : (
            <View style={styles.disabledFieldsCol}>
              <View style={styles.fieldCol}>
                <Text style={themed.fieldLabel}>工作项名称</Text>
                <TextInput
                  value={title}
                  onChangeText={setTitle}
                  placeholder="例如：客户端性能优化"
                  placeholderTextColor={theme.colors.foregroundMuted}
                  style={themed.input}
                />
              </View>
              <View style={styles.fieldCol}>
                <Text style={themed.fieldLabel}>概览（可选，留空自动生成）</Text>
                <TextInput
                  value={goal}
                  onChangeText={setGoal}
                  placeholder="留空将在识别到任务后自动生成简洁概览"
                  placeholderTextColor={theme.colors.foregroundMuted}
                  style={themed.input}
                />
              </View>
              <View style={styles.prefixRow}>
                <Text style={themed.fieldLabel}>编号前缀</Text>
                <TextInput
                  value={prefix}
                  onChangeText={setPrefix}
                  placeholder="T"
                  autoCapitalize="characters"
                  placeholderTextColor={theme.colors.foregroundMuted}
                  style={themed.input}
                />
              </View>
            </View>
          )}

          <Pressable
            accessibilityRole="button"
            disabled={busy}
            onPress={handleEnable}
            style={busy ? themed.primaryBtnDisabled : themed.primaryBtn}
          >
            <Text style={themed.primaryBtnText}>{enableLabel}</Text>
          </Pressable>
        </View>

        {snapshot.availableHubs.length > 0 ? (
          <View style={themed.card}>
            <View style={themed.cardHeader}>
              <View style={styles.cardHeaderLeft}>
                <Icon name="Link2" size={14} color={theme.colors.foregroundMuted} />
                <Text style={themed.cardHeaderTitleMuted}>或加入已有工作项</Text>
              </View>
              <View style={themed.countPillNeutral}>
                <Text style={themed.countPillNeutralText}>{snapshot.availableHubs.length}</Text>
              </View>
            </View>
            {snapshot.availableHubs.map((hub) => (
              <JoinableHubRow
                key={hub.hubId}
                item={hub}
                canJoin={Boolean(focusedAgentId)}
                busy={busy}
                themed={themed}
                onJoin={handleJoinExisting}
                onView={onSelectHub}
              />
            ))}
          </View>
        ) : null}
      </View>
    </ScrollView>
  );
}

function HubSwitcherItemRow({
  item,
  active,
  theme,
  themed,
  onSelect,
}: {
  item: HubListItem;
  active: boolean;
  theme: PluginTheme;
  themed: PanelThemed;
  onSelect: (hubId: string) => void;
}): ReactElement {
  const handlePress = useCallback(() => onSelect(item.hubId), [item.hubId, onSelect]);
  return (
    <Pressable
      accessibilityRole="button"
      onPress={handlePress}
      style={active ? themed.switcherRowActive : themed.switcherRow}
    >
      <View style={styles.flexCol2}>
        <Text numberOfLines={1} style={themed.switcherRowTitle}>
          {item.title}
        </Text>
        <Text numberOfLines={1} style={themed.switcherRowSub}>
          {item.summary.compactLabel || "暂无任务"}
        </Text>
      </View>
      {active ? <Icon name="Check" size={14} color={statusColor(theme, "in_progress")} /> : null}
    </Pressable>
  );
}

function HubSwitcherCard({
  snapshot,
  workspaceId,
  focusedAgentId,
  theme,
  themed,
  onSelectHub,
  onClose,
}: {
  snapshot: HubSnapshot;
  workspaceId: string;
  focusedAgentId: string | null;
  theme: PluginTheme;
  themed: PanelThemed;
  onSelectHub: (hubId: string | null) => void;
  onClose: () => void;
}): ReactElement {
  const toast = useToast();
  const createHub = useRpc(createHubRpc);
  const leaveHub = useRpc(leaveHubRpc);

  const [newTitle, setNewTitle] = useState("");
  const [busy, setBusy] = useState(false);

  const currentHubId = snapshot.hubId || snapshot.rootWorkspaceId;

  const handleSelect = useCallback(
    (hubId: string) => {
      onSelectHub(hubId);
      onClose();
    },
    [onClose, onSelectHub],
  );

  const handleCreate = useCallback(() => {
    const trimmed = newTitle.trim();
    if (!trimmed || busy) return;
    const run = async () => {
      setBusy(true);
      try {
        const next = await createHub({
          title: trimmed,
          homeWorkspaceId: workspaceId,
          initialAgentId: focusedAgentId ?? undefined,
        });
        publishHubSnapshot(next, {
          workspaceId,
          agentId: focusedAgentId ?? undefined,
          hubId: next.hubId || undefined,
        });
        setNewTitle("");
        onSelectHub(next.hubId || null);
        onClose();
        toast.show(`已新建工作项「${next.title}」`, { variant: "success" });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    };
    void run();
  }, [busy, createHub, focusedAgentId, newTitle, onClose, onSelectHub, toast, workspaceId]);

  const handleLeave = useCallback(() => {
    if (!focusedAgentId || busy) return;
    const run = async () => {
      setBusy(true);
      try {
        const next = await leaveHub({
          hubId: currentHubId,
          agentId: focusedAgentId,
          workspaceId,
        });
        publishHubSnapshot(next, { workspaceId, agentId: focusedAgentId });
        onSelectHub(null);
        onClose();
        toast.show("已将当前对话移出工作项", { variant: "info" });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    };
    void run();
  }, [busy, currentHubId, focusedAgentId, leaveHub, onClose, onSelectHub, toast, workspaceId]);

  return (
    <View style={themed.card}>
      <View style={themed.cardHeader}>
        <Text style={themed.cardHeaderTitleMuted}>切换工作项</Text>
        <Pressable accessibilityRole="button" onPress={onClose} hitSlop={6}>
          <Icon name="X" size={13} color={theme.colors.foregroundMuted} />
        </Pressable>
      </View>

      {snapshot.availableHubs.map((item) => (
        <HubSwitcherItemRow
          key={item.hubId}
          item={item}
          active={item.hubId === currentHubId}
          theme={theme}
          themed={themed}
          onSelect={handleSelect}
        />
      ))}

      <View style={themed.switcherCreateRow}>
        <TextInput
          value={newTitle}
          onChangeText={setNewTitle}
          onSubmitEditing={handleCreate}
          placeholder="新建独立工作项…"
          placeholderTextColor={theme.colors.foregroundMuted}
          style={themed.constraintInput}
        />
        <Pressable
          accessibilityRole="button"
          disabled={busy || !newTitle.trim()}
          onPress={handleCreate}
          style={themed.miniPrimary}
        >
          <Text style={themed.miniPrimaryText}>新建</Text>
        </Pressable>
      </View>

      {focusedAgentId && snapshot.currentAgentInHub ? (
        <View style={themed.switcherFooterRow}>
          <Text style={themed.switcherRowSub}>当前对话已归属此工作项</Text>
          <Pressable accessibilityRole="button" disabled={busy} onPress={handleLeave} hitSlop={4}>
            <Text style={themed.dangerLinkText}>移出此工作项</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

function JoinCurrentAgentBanner({
  snapshot,
  workspaceId,
  focusedAgentId,
  themed,
  onJoined,
}: {
  snapshot: HubSnapshot;
  workspaceId: string;
  focusedAgentId: string;
  themed: PanelThemed;
  onJoined: (hubId: string) => void;
}): ReactElement {
  const toast = useToast();
  const joinHub = useRpc(joinHubRpc);
  const [busy, setBusy] = useState(false);

  const handleJoin = useCallback(() => {
    if (busy) return;
    const hubId = snapshot.hubId || snapshot.rootWorkspaceId;
    const run = async () => {
      setBusy(true);
      try {
        const next = await joinHub({ hubId, agentId: focusedAgentId, workspaceId });
        publishHubSnapshot(next, { workspaceId, agentId: focusedAgentId, hubId });
        onJoined(hubId);
        toast.show(`当前对话已加入「${snapshot.title}」`, { variant: "success" });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    };
    void run();
  }, [
    busy,
    focusedAgentId,
    joinHub,
    onJoined,
    snapshot.hubId,
    snapshot.rootWorkspaceId,
    snapshot.title,
    toast,
    workspaceId,
  ]);

  return (
    <View style={themed.joinBannerCard}>
      <Text numberOfLines={2} style={themed.joinBannerText}>
        当前对话尚未加入「{snapshot.title}」
      </Text>
      <Pressable
        accessibilityRole="button"
        disabled={busy}
        onPress={handleJoin}
        style={themed.advanceBtn}
      >
        <Text style={themed.advanceBtnText}>{busy ? "加入中…" : "加入"}</Text>
      </Pressable>
    </View>
  );
}

function ConstraintChipItem({
  item,
  theme,
  themed,
  onRemove,
}: {
  item: PinnedConstraint;
  theme: PluginTheme;
  themed: PanelThemed;
  onRemove: (constraintId: string) => void;
}): ReactElement {
  const handleRemove = useCallback(() => onRemove(item.id), [item.id, onRemove]);
  return (
    <View style={themed.constraintChip}>
      <Icon name="Pin" size={11} color={theme.colors.foregroundMuted} />
      <Text style={themed.constraintText}>{item.text}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="移除约束"
        onPress={handleRemove}
        hitSlop={6}
      >
        <Icon name="X" size={11} color={theme.colors.foregroundMuted} />
      </Pressable>
    </View>
  );
}

function SummaryLine({
  snapshot,
  themed,
  onToggleConstraint,
}: {
  snapshot: HubSnapshot;
  themed: PanelThemed;
  onToggleConstraint: () => void;
}): ReactElement {
  const { inProgressCount, blockedCount, todoCount, watchingCount, doneCount } = snapshot.summary;
  const parts: ReactElement[] = [];

  if (inProgressCount > 0) {
    parts.push(
      <Text key="ip" style={themed.summaryText}>
        {inProgressCount} 进行中
      </Text>,
    );
  }
  if (todoCount > 0) {
    parts.push(
      <Text key="td" style={themed.summaryText}>
        {todoCount} 待推进
      </Text>,
    );
  }
  if (blockedCount > 0) {
    parts.push(
      <Text key="bl" style={themed.summaryDanger}>
        {blockedCount} 阻塞中
      </Text>,
    );
  }
  if (watchingCount > 0) {
    parts.push(
      <Text key="wt" style={themed.summaryText}>
        {watchingCount} 观察中
      </Text>,
    );
  }
  if (doneCount > 0) {
    parts.push(
      <Text key="dn" style={themed.summaryText}>
        {doneCount} 已完成
      </Text>,
    );
  }

  return (
    <View style={styles.summaryRow}>
      <View style={styles.summaryParts}>
        {parts.length === 0 ? (
          <Text style={themed.summaryText}>暂无任务</Text>
        ) : (
          parts.map((part, idx) => (
            <View key={part.key} style={styles.summaryPartItem}>
              {idx > 0 ? <Text style={themed.summaryDot}>·</Text> : null}
              {part}
            </View>
          ))
        )}
      </View>
      <Pressable accessibilityRole="button" onPress={onToggleConstraint} hitSlop={6}>
        <Text style={themed.inlineLinkText}>+ 约束</Text>
      </Pressable>
    </View>
  );
}

function ExplorerHeader({
  snapshot,
  theme,
  themed,
  refreshingSummary,
  switcherOpen,
  onToggleSwitcher,
  onOpenNewTask,
  onOpenSettings,
  onToggleConstraint,
  onRefreshSummary,
}: {
  snapshot: HubSnapshot;
  theme: PluginTheme;
  themed: PanelThemed;
  refreshingSummary: boolean;
  switcherOpen: boolean;
  onToggleSwitcher: () => void;
  onOpenNewTask: () => void;
  onOpenSettings: () => void;
  onToggleConstraint: () => void;
  onRefreshSummary: () => void;
}): ReactElement {
  const muted = theme.colors.foregroundMuted;
  const isGenerating = refreshingSummary || snapshot.summaryGenerating;
  return (
    <View style={styles.headerBlock}>
      <View style={styles.headerTopRow}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="切换工作项"
          onPress={onToggleSwitcher}
          style={styles.headerTitleBtn}
        >
          <Text numberOfLines={1} style={themed.headerTitle}>
            {snapshot.title}
          </Text>
          <Icon name={switcherOpen ? "ChevronUp" : "ChevronDown"} size={14} color={muted} />
        </Pressable>
        <View style={styles.headerActions}>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="刷新工作项概览"
            disabled={isGenerating}
            onPress={onRefreshSummary}
            hitSlop={4}
            style={themed.ghostIconBtn}
          >
            <Icon name="RefreshCw" size={13} color={muted} />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="新建任务"
            onPress={onOpenNewTask}
            hitSlop={4}
            style={themed.ghostIconBtn}
          >
            <Icon name="Plus" size={16} color={theme.colors.foreground} />
          </Pressable>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="工作项配置"
            onPress={onOpenSettings}
            hitSlop={4}
            style={themed.ghostIconBtn}
          >
            <Icon name="Settings" size={14} color={muted} />
          </Pressable>
        </View>
      </View>

      {snapshot.integrationBranch ? (
        <View style={styles.branchRow}>
          <Icon name="GitBranch" size={11} color={muted} />
          <Text numberOfLines={1} style={themed.branchText}>
            {truncateText(snapshot.integrationBranch, 36)}
          </Text>
        </View>
      ) : null}

      <SummaryLine snapshot={snapshot} themed={themed} onToggleConstraint={onToggleConstraint} />

      {snapshot.goal ? (
        <Pressable accessibilityRole="button" onPress={onOpenSettings}>
          <Text numberOfLines={5} style={themed.goalText}>
            {snapshot.goal}
          </Text>
        </Pressable>
      ) : null}
      {!snapshot.goal && (isGenerating || snapshot.summaryStale) ? (
        <Text style={themed.goalText}>
          {isGenerating ? "正在自动生成工作项概览…" : SUMMARY_STALE_MESSAGE}
        </Text>
      ) : null}
    </View>
  );
}

function CoordinatorRow({
  snapshot,
  isFocused,
  busyAction,
  theme,
  themed,
  onOpenCoordinator,
}: {
  snapshot: HubSnapshot;
  isFocused: boolean;
  busyAction: boolean;
  theme: PluginTheme;
  themed: PanelThemed;
  onOpenCoordinator: () => void;
}): ReactElement {
  const activeColor = statusColor(theme, "in_progress");
  const subtitle = snapshot.coordinatorAgentId
    ? "默认拆派耗时执行，保持全局统筹与验收"
    : "尚未开启主对话，点击立即创建";

  return (
    <Pressable
      accessibilityRole="button"
      disabled={busyAction}
      onPress={onOpenCoordinator}
      style={isFocused ? themed.coordCardActive : themed.coordCard}
    >
      <Icon
        name="Compass"
        size={15}
        color={isFocused ? activeColor : theme.colors.foregroundMuted}
      />
      <View style={styles.flexCol2}>
        <View style={styles.coordTitleRow}>
          <Text style={themed.coordTitle}>主对话</Text>
          {isFocused ? <Text style={themed.activeTag}>当前对话</Text> : null}
        </View>
        <Text numberOfLines={2} style={themed.coordSummary}>
          {subtitle}
        </Text>
      </View>
      {!isFocused ? (
        <Icon name="ArrowUpRight" size={14} color={theme.colors.foregroundMuted} />
      ) : null}
    </Pressable>
  );
}

function PanelFilterChip({
  value,
  label,
  active,
  themed,
  onSelect,
}: {
  value: PanelFilterTab;
  label: string;
  active: boolean;
  themed: PanelThemed;
  onSelect: (tab: PanelFilterTab) => void;
}): ReactElement {
  const handlePress = useCallback(() => onSelect(value), [onSelect, value]);
  return (
    <Pressable
      accessibilityRole="button"
      onPress={handlePress}
      style={active ? themed.filterChipActive : themed.filterChipIdle}
    >
      <Text style={active ? themed.filterTextActive : themed.filterTextIdle}>{label}</Text>
    </Pressable>
  );
}

function TaskRowNote({
  task,
  themed,
}: {
  task: HubTaskItem;
  themed: PanelThemed;
}): ReactElement | null {
  if (task.blockerNote) {
    let noteStyle = themed.rowNoteWarning;
    if (task.status === "blocked") noteStyle = themed.rowNoteDanger;
    else if (task.status === "watching") noteStyle = themed.rowNoteMuted;
    return (
      <Text numberOfLines={2} style={noteStyle}>
        {task.blockerNote}
      </Text>
    );
  }
  if (task.latestUpdate && (task.status === "in_progress" || task.status === "watching")) {
    return (
      <Text numberOfLines={1} style={themed.rowNoteMuted}>
        {task.latestUpdate}
      </Text>
    );
  }
  return null;
}

function collectTaskRowMeta(task: HubTaskItem, isFocused: boolean) {
  const branchText = task.branch && task.branch !== task.title ? truncateText(task.branch, 22) : "";
  const externalSource =
    task.agent?.isExternal && task.agent.workspaceTitle
      ? `跨区·${truncateText(task.agent.workspaceTitle, 16)}`
      : "";
  const idleSince =
    task.status === "todo" && task.agent && !task.hasRunningAgent
      ? formatRelativeTime(task.agent.updatedAt)
      : "";
  const blockedText = task.blockedByCodes.length > 0 ? `等 ${task.blockedByCodes.join(",")}` : "";
  const conflictText = task.conflictCount > 0 ? `冲突 ${task.conflictCount}` : "";
  const hasAny = Boolean(
    isFocused || idleSince || externalSource || blockedText || conflictText || branchText,
  );
  return { hasAny, branchText, externalSource, idleSince, blockedText, conflictText };
}

function TaskRowMeta({
  task,
  isFocused,
  themed,
}: {
  task: HubTaskItem;
  isFocused: boolean;
  themed: PanelThemed;
}): ReactElement | null {
  const meta = collectTaskRowMeta(task, isFocused);
  if (!meta.hasAny) return null;
  return (
    <View style={styles.rowMetaLine}>
      {isFocused ? <Text style={themed.activeTag}>当前对话</Text> : null}
      {meta.idleSince ? <Text style={themed.branchMetaText}>上次活跃 {meta.idleSince}</Text> : null}
      {meta.externalSource ? (
        <Text numberOfLines={1} style={themed.branchMetaText}>
          {meta.externalSource}
        </Text>
      ) : null}
      {meta.blockedText ? <Text style={themed.dangerTag}>{meta.blockedText}</Text> : null}
      {meta.conflictText ? <Text style={themed.dangerTag}>{meta.conflictText}</Text> : null}
      {meta.branchText ? (
        <Text numberOfLines={1} style={themed.branchMetaText}>
          {meta.branchText}
        </Text>
      ) : null}
    </View>
  );
}

function TaskRow({
  task,
  isIndentedSubtask,
  isFocused,
  canAdvance,
  busyAction,
  theme,
  themed,
  onActivateTask,
  onAdvanceTask,
  onOpenDetail,
}: {
  task: HubTaskItem;
  isIndentedSubtask: boolean;
  isFocused: boolean;
  canAdvance: boolean;
  busyAction: boolean;
  theme: PluginTheme;
  themed: PanelThemed;
  onActivateTask: (task: HubTaskItem, isFocused: boolean) => void;
  onAdvanceTask: (task: HubTaskItem) => void;
  onOpenDetail: (taskId: string) => void;
}): ReactElement {
  const handleActivate = useCallback(
    () => onActivateTask(task, isFocused),
    [isFocused, onActivateTask, task],
  );
  const handleAdvance = useCallback(() => onAdvanceTask(task), [onAdvanceTask, task]);
  const handleDetail = useCallback(() => onOpenDetail(task.id), [onOpenDetail, task.id]);

  let rowStyle = themed.taskRowRoot;
  if (isIndentedSubtask) {
    rowStyle = isFocused ? themed.taskRowSubActive : themed.taskRowSub;
  } else if (isFocused) {
    rowStyle = themed.taskRowRootActive;
  }

  let titleStyle = themed.rowTitle;
  if (task.status === "done") titleStyle = themed.rowTitleDone;
  else if (isFocused) titleStyle = themed.rowTitleActive;

  return (
    <View style={rowStyle}>
      {isIndentedSubtask ? (
        <View style={styles.subIndentIcon}>
          <Icon name="CornerDownRight" size={12} color={theme.colors.foregroundMuted} />
        </View>
      ) : null}

      <View style={styles.statusBtn}>
        <Icon
          name={statusIconName(task.status)}
          size={15}
          color={statusColor(theme, task.status)}
        />
      </View>

      <Pressable accessibilityRole="button" onPress={handleActivate} style={styles.rowBody}>
        <View style={styles.rowTitleLine}>
          <Text style={themed.rowCode}>{task.code}</Text>
          <Text numberOfLines={2} style={titleStyle}>
            {task.title}
          </Text>
        </View>

        <TaskRowNote task={task} themed={themed} />
        <TaskRowMeta task={task} isFocused={isFocused} themed={themed} />
      </Pressable>

      <View style={styles.rowTrailing}>
        {(task.status === "todo" || task.status === "watching") && canAdvance ? (
          <Pressable
            accessibilityRole="button"
            disabled={busyAction}
            onPress={handleAdvance}
            hitSlop={4}
            style={themed.advanceBtn}
          >
            <Text style={themed.advanceBtnText}>
              {task.status === "watching" ? "复查" : "推进"}
            </Text>
          </Pressable>
        ) : null}
        {task.status !== "todo" && task.status !== "watching" && task.hasRunningAgent ? (
          <View style={themed.liveDotBlue} />
        ) : null}
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`查看 ${task.code} 详情`}
          onPress={handleDetail}
          hitSlop={8}
          style={styles.detailChevronBtn}
        >
          <Icon name="ChevronRight" size={14} color={theme.colors.foregroundMuted} />
        </Pressable>
      </View>
    </View>
  );
}

function ConstraintsSection({
  constraints,
  addingConstraint,
  constraintDraft,
  theme,
  themed,
  onChangeDraft,
  onSubmit,
  onCancel,
  onRemove,
}: {
  constraints: readonly PinnedConstraint[];
  addingConstraint: boolean;
  constraintDraft: string;
  theme: PluginTheme;
  themed: PanelThemed;
  onChangeDraft: (text: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
  onRemove: (id: string) => void;
}): ReactElement | null {
  if (constraints.length === 0 && !addingConstraint) return null;
  return (
    <View style={styles.constraintsBlock}>
      {constraints.length > 0 ? (
        <View style={styles.constraintsRow}>
          {constraints.map((item) => (
            <ConstraintChipItem
              key={item.id}
              item={item}
              theme={theme}
              themed={themed}
              onRemove={onRemove}
            />
          ))}
        </View>
      ) : null}

      {addingConstraint ? (
        <View style={styles.constraintInputRow}>
          <TextInput
            value={constraintDraft}
            onChangeText={onChangeDraft}
            onSubmitEditing={onSubmit}
            placeholder="添加同步给所有对话的约束…"
            placeholderTextColor={theme.colors.foregroundMuted}
            autoFocus
            style={themed.constraintInput}
          />
          <Pressable accessibilityRole="button" onPress={onSubmit} style={themed.miniPrimary}>
            <Text style={themed.miniPrimaryText}>固定</Text>
          </Pressable>
          <Pressable accessibilityRole="button" onPress={onCancel} style={themed.miniGhost}>
            <Text style={themed.miniGhostText}>取消</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}

function UnassignedAgentRow({
  agent,
  isFocused,
  busy,
  themed,
  onPromote,
  onOpenAgent,
}: {
  agent: LinkedAgentInfo;
  isFocused: boolean;
  busy: boolean;
  themed: PanelThemed;
  onPromote: (agentId: string, title: string, status: string) => void;
  onOpenAgent: (agentId: string, workspaceId: string) => void;
}): ReactElement {
  const running = agent.status === "running" || agent.status === "initializing";
  const handleOpen = useCallback(
    () => onOpenAgent(agent.id, agent.workspaceId),
    [agent.id, agent.workspaceId, onOpenAgent],
  );
  const handlePromote = useCallback(
    () => onPromote(agent.id, agent.title, agent.status),
    [agent.id, agent.status, agent.title, onPromote],
  );

  return (
    <View style={themed.unassignedRow}>
      <View style={running ? themed.liveDotBlue : themed.liveDotMuted} />
      <Pressable accessibilityRole="button" onPress={handleOpen} style={styles.flexCol2}>
        <Text numberOfLines={1} style={isFocused ? themed.rowTitleActive : themed.rowTitle}>
          {agent.title}
        </Text>
        <Text numberOfLines={1} style={themed.agentCaption}>
          {agent.isExternal && agent.workspaceTitle ? `跨区 · ${agent.workspaceTitle} · ` : ""}
          {agent.parentAgentId ? "子对话 · " : ""}
          {agent.provider}
          {agent.branch ? ` · ${agent.branch}` : ""}
          {isFocused ? " · 当前" : ""}
        </Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        disabled={busy}
        onPress={handlePromote}
        style={themed.promoteBtn}
      >
        <Text style={themed.promoteBtnText}>转为任务</Text>
      </Pressable>
    </View>
  );
}

function UnassignedAgentsCard({
  agents,
  expanded,
  focusedAgentId,
  busyAction,
  theme,
  themed,
  onToggle,
  onPromote,
  onOpenAgent,
}: {
  agents: readonly LinkedAgentInfo[];
  expanded: boolean;
  focusedAgentId: string | null;
  busyAction: boolean;
  theme: PluginTheme;
  themed: PanelThemed;
  onToggle: () => void;
  onPromote: (agentId: string, title: string, status: string) => void;
  onOpenAgent: (agentId: string, workspaceId: string) => void;
}): ReactElement | null {
  if (agents.length === 0) return null;
  return (
    <View style={themed.card}>
      <Pressable accessibilityRole="button" onPress={onToggle} style={themed.cardHeader}>
        <View style={styles.cardHeaderLeft}>
          <Icon name="MessagesSquare" size={14} color={theme.colors.foregroundMuted} />
          <Text style={themed.cardHeaderTitleMuted}>未关联对话</Text>
          <View style={themed.countPillNeutral}>
            <Text style={themed.countPillNeutralText}>{agents.length}</Text>
          </View>
        </View>
        <Icon
          name={expanded ? "ChevronDown" : "ChevronRight"}
          size={13}
          color={theme.colors.foregroundMuted}
        />
      </Pressable>

      {expanded
        ? agents.map((agent) => (
            <UnassignedAgentRow
              key={agent.id}
              agent={agent}
              isFocused={agent.id === focusedAgentId}
              busy={busyAction}
              themed={themed}
              onPromote={onPromote}
              onOpenAgent={onOpenAgent}
            />
          ))
        : null}
    </View>
  );
}

function TasksListCard({
  snapshot,
  filterTab,
  filteredTasks,
  focusedAgentId,
  busyAction,
  theme,
  themed,
  onSelectFilter,
  onOpenNewTask,
  onActivateTask,
  onAdvanceTask,
  onOpenDetail,
}: {
  snapshot: HubSnapshot;
  filterTab: PanelFilterTab;
  filteredTasks: ReadonlyArray<{ task: HubTaskItem; isIndentedSubtask: boolean }>;
  focusedAgentId: string | null;
  busyAction: boolean;
  theme: PluginTheme;
  themed: PanelThemed;
  onSelectFilter: (tab: PanelFilterTab) => void;
  onOpenNewTask: () => void;
  onActivateTask: (task: HubTaskItem, isFocused: boolean) => void;
  onAdvanceTask: (task: HubTaskItem) => void;
  onOpenDetail: (taskId: string) => void;
}): ReactElement {
  const { inProgressCount, todoCount, blockedCount, watchingCount, doneCount } = snapshot.summary;
  const showWatchingTab = watchingCount > 0 || filterTab === "watching";

  return (
    <View style={themed.card}>
      <View style={styles.filterHeader}>
        <PanelFilterChip
          value="in_progress"
          label={inProgressCount > 0 ? `进行中 ${inProgressCount}` : "进行中"}
          active={filterTab === "in_progress"}
          themed={themed}
          onSelect={onSelectFilter}
        />
        <PanelFilterChip
          value="todo"
          label={todoCount > 0 ? `待推进 ${todoCount}` : "待推进"}
          active={filterTab === "todo"}
          themed={themed}
          onSelect={onSelectFilter}
        />
        <PanelFilterChip
          value="blocked"
          label={blockedCount > 0 ? `阻塞中 ${blockedCount}` : "阻塞中"}
          active={filterTab === "blocked"}
          themed={themed}
          onSelect={onSelectFilter}
        />
        {showWatchingTab ? (
          <PanelFilterChip
            value="watching"
            label={watchingCount > 0 ? `观察中 ${watchingCount}` : "观察中"}
            active={filterTab === "watching"}
            themed={themed}
            onSelect={onSelectFilter}
          />
        ) : null}
        <PanelFilterChip
          value="done"
          label={doneCount > 0 ? `已完成 ${doneCount}` : "已完成"}
          active={filterTab === "done"}
          themed={themed}
          onSelect={onSelectFilter}
        />
      </View>

      {filteredTasks.length === 0 ? (
        <View style={themed.emptyCardBody}>
          <Text style={themed.emptyDesc}>
            {snapshot.tasks.length === 0
              ? "还没有任务。新建任务，或在对话里让 AI 列出候选待办后勾选加入。"
              : "当前状态下暂无任务"}
          </Text>
          {snapshot.tasks.length === 0 ? (
            <Pressable accessibilityRole="button" onPress={onOpenNewTask} style={themed.primaryBtn}>
              <Text style={themed.primaryBtnText}>+ 新建任务</Text>
            </Pressable>
          ) : null}
        </View>
      ) : (
        filteredTasks.map(({ task, isIndentedSubtask }) => {
          const isFocused = Boolean(focusedAgentId && task.agent?.id === focusedAgentId);
          const canAdvance = Boolean(focusedAgentId && (!task.agent || isFocused));
          return (
            <TaskRow
              key={task.id}
              task={task}
              isIndentedSubtask={isIndentedSubtask}
              isFocused={isFocused}
              canAdvance={canAdvance}
              busyAction={busyAction}
              theme={theme}
              themed={themed}
              onActivateTask={onActivateTask}
              onAdvanceTask={onAdvanceTask}
              onOpenDetail={onOpenDetail}
            />
          );
        })
      )}
    </View>
  );
}

function AgentTodoPanelView({
  snapshot,
  workspaceId,
  focusedAgentId,
  filterTab,
  filteredTasks,
  quickTodoDraft,
  busyAction,
  selectedTask,
  detailModalIcon,
  createModalOpen,
  createParentId,
  theme,
  themed,
  onChangeQuickTodoDraft,
  onQuickAddTodo,
  onSelectFilter,
  onOpenNewTask,
  onActivateTask,
  onAdvanceTask,
  onSelectTask,
  onSelectHub,
  onDetailModalOpenChange,
  onDetailUpdated,
  onCloseDetail,
  onOpenAgentFromDetail,
  onOpenCreateSubtask,
  onAdvanceFromDetail,
  onCreateModalOpenChange,
  onTaskCreated,
}: {
  snapshot: HubSnapshot;
  workspaceId: string;
  focusedAgentId: string | null;
  filterTab: PanelFilterTab;
  filteredTasks: ReadonlyArray<{ task: HubTaskItem; isIndentedSubtask: boolean }>;
  quickTodoDraft: string;
  busyAction: boolean;
  selectedTask: HubTaskItem | null;
  detailModalIcon: ReactElement | null;
  createModalOpen: boolean;
  createParentId: string | null;
  theme: PluginTheme;
  themed: PanelThemed;
  onChangeQuickTodoDraft: (text: string) => void;
  onQuickAddTodo: () => void;
  onSelectFilter: (tab: PanelFilterTab) => void;
  onOpenNewTask: () => void;
  onActivateTask: (task: HubTaskItem, isFocused: boolean) => void;
  onAdvanceTask: (task: HubTaskItem) => void;
  onSelectTask: (taskId: string | null) => void;
  onSelectHub: (hubId: string | null) => void;
  onDetailModalOpenChange: (open: boolean) => void;
  onDetailUpdated: (next: HubSnapshot) => void;
  onCloseDetail: () => void;
  onOpenAgentFromDetail: (agentId: string, targetWorkspaceId: string) => void;
  onOpenCreateSubtask: (parentTaskId: string) => void;
  onAdvanceFromDetail: (task: HubTaskItem) => void;
  onCreateModalOpenChange: (open: boolean) => void;
  onTaskCreated: (result: {
    snapshot: HubSnapshot;
    taskId: string;
    agentId: string | null;
    workspaceId: string | null;
  }) => void;
}): ReactElement {
  const summaryLabel =
    snapshot.tasks.length > 0 && snapshot.summary.compactLabel !== "已开启"
      ? snapshot.summary.compactLabel
      : "暂无待办";

  return (
    <View style={themed.root}>
      <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
        <View style={styles.columnWrap}>
          <View style={styles.headerBlock}>
            <View style={styles.headerTopRow}>
              <Text numberOfLines={1} style={themed.headerTitle}>
                当前对话待办
              </Text>
            </View>
            <Text style={themed.summaryText}>{summaryLabel}</Text>
          </View>

          <View style={themed.card}>
            <View style={styles.quickTodoBar}>
              <TextInput
                value={quickTodoDraft}
                onChangeText={onChangeQuickTodoDraft}
                onSubmitEditing={onQuickAddTodo}
                placeholder="记一条待办，回车添加…"
                placeholderTextColor={theme.colors.foregroundMuted}
                style={themed.constraintInput}
              />
              <Pressable
                accessibilityRole="button"
                disabled={busyAction || !quickTodoDraft.trim()}
                onPress={onQuickAddTodo}
                style={
                  busyAction || !quickTodoDraft.trim()
                    ? themed.primaryBtnDisabled
                    : themed.miniPrimary
                }
              >
                <Text style={themed.miniPrimaryText}>添加</Text>
              </Pressable>
            </View>
          </View>

          {snapshot.tasks.length > 0 ? (
            <TasksListCard
              snapshot={snapshot}
              filterTab={filterTab}
              filteredTasks={filteredTasks}
              focusedAgentId={focusedAgentId}
              busyAction={busyAction}
              theme={theme}
              themed={themed}
              onSelectFilter={onSelectFilter}
              onOpenNewTask={onOpenNewTask}
              onActivateTask={onActivateTask}
              onAdvanceTask={onAdvanceTask}
              onOpenDetail={onSelectTask}
            />
          ) : null}

          <UpgradeToHubCard
            snapshot={snapshot}
            workspaceId={workspaceId}
            focusedAgentId={focusedAgentId}
            theme={theme}
            themed={themed}
            onSelectHub={onSelectHub}
          />
        </View>
      </ScrollView>

      <Modal
        open={Boolean(selectedTask)}
        onOpenChange={onDetailModalOpenChange}
        title={selectedTask ? `${selectedTask.code} · ${selectedTask.title}` : "待办详情"}
        icon={detailModalIcon}
      >
        <Modal.Content scrollable={false} style={styles.modalBody}>
          {selectedTask ? (
            <TaskDetailPane
              snapshot={snapshot}
              task={selectedTask}
              theme={theme}
              currentAgentId={focusedAgentId}
              hideHeader
              onUpdated={onDetailUpdated}
              onSelectTask={onSelectTask}
              onClose={onCloseDetail}
              onOpenAgent={onOpenAgentFromDetail}
              onCreateSubtask={onOpenCreateSubtask}
              onAdvanceInCurrent={onAdvanceFromDetail}
            />
          ) : null}
        </Modal.Content>
      </Modal>

      <CreateTaskModal
        open={createModalOpen}
        onOpenChange={onCreateModalOpenChange}
        snapshot={snapshot}
        defaultParentTaskId={createParentId}
        theme={theme}
        onCreated={onTaskCreated}
      />
    </View>
  );
}

const FOCUSED_COMPOSER_SELECTOR = { focused: true } as const;

export function TaskPanel({
  workspaceId,
  theme,
  navigation,
}: PluginWorkspacePanelProps): ReactElement {
  const toast = useToast();
  const workspaceLayout = useWorkspaceLayout(workspaceId);
  const focusedAgentId = useWorkspaceLayout(workspaceId, selectFocusedAgentId);
  const focusedComposers = useComposers(FOCUSED_COMPOSER_SELECTOR);

  const [selectedHubId, setSelectedHubId] = useState<string | null>(null);
  const [switcherOpen, setSwitcherOpen] = useState(false);

  useEffect(() => {
    setSelectedHubId(null);
    setSwitcherOpen(false);
  }, [focusedAgentId]);

  const snapshot = useHubSnapshot(
    workspaceId,
    true,
    focusedAgentId ?? undefined,
    selectedHubId ?? undefined,
  );

  const createTask = useRpc(createTaskRpc);
  const advanceTask = useRpc(advanceTaskRpc);
  const addConstraint = useRpc(addConstraintRpc);
  const removeConstraint = useRpc(removeConstraintRpc);
  const openCoordinator = useRpc(openOrCreateCoordinatorRpc);
  const refreshSummary = useRpc(refreshSummaryRpc);

  const [selectedFilterTab, setSelectedFilterTab] = useState<PanelFilterTab | null>(null);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [unassignedExpanded, setUnassignedExpanded] = useState(false);
  const [createModalOpen, setCreateModalOpen] = useState(false);
  const [createParentId, setCreateParentId] = useState<string | null>(null);
  const [settingsModalOpen, setSettingsModalOpen] = useState(false);
  const [addingConstraint, setAddingConstraint] = useState(false);
  const [constraintDraft, setConstraintDraft] = useState("");
  const [quickTodoDraft, setQuickTodoDraft] = useState("");
  const [busyAction, setBusyAction] = useState(false);
  const [refreshingSummary, setRefreshingSummary] = useState(false);

  const filterTab: PanelFilterTab =
    selectedFilterTab ?? (snapshot ? pickDefaultFilterTab(snapshot.summary) : "in_progress");

  const themed = useMemo(
    () => createThemedStyles(theme, codeColumnMinWidth(snapshot?.prefix ?? "T")),
    [snapshot?.prefix, theme],
  );

  useEffect(() => {
    setLatestNavigation(navigation);
  }, [navigation]);

  const selectedTask = useMemo(
    () =>
      selectedTaskId && snapshot
        ? (snapshot.tasks.find((task) => task.id === selectedTaskId) ?? null)
        : null,
    [selectedTaskId, snapshot],
  );

  const filteredTasks = useMemo(
    () => (snapshot ? filterPanelTasks(snapshot.tasks, filterTab) : []),
    [filterTab, snapshot],
  );

  const handleOpenAgent = useCallback(
    (agentId: string, targetWorkspaceId: string) => {
      const opened = openAgentInMainPane(
        workspaceLayout,
        workspaceId,
        agentId,
        targetWorkspaceId,
        navigation,
      );
      if (!opened) {
        toast.show("请从侧边栏切换到对应对话", { variant: "info" });
      }
    },
    [navigation, toast, workspaceId, workspaceLayout],
  );

  const handleActivateTask = useCallback(
    (task: HubTaskItem, isFocused: boolean) => {
      if (task.agent && !isFocused) {
        handleOpenAgent(task.agent.id, task.agent.workspaceId);
        return;
      }
      setSelectedTaskId(task.id);
    },
    [handleOpenAgent],
  );

  const handleAdvanceTask = useCallback(
    (task: HubTaskItem) => {
      if (!snapshot || !focusedAgentId || busyAction) return;
      const run = async () => {
        setBusyAction(true);
        try {
          const res = await advanceTask({
            workspaceId: snapshot.hubId || snapshot.rootWorkspaceId,
            taskId: task.id,
            agentId: focusedAgentId,
          });
          publishHubSnapshot(res.snapshot, { workspaceId, agentId: focusedAgentId });
          const composer = focusedComposers[0];
          if (composer) {
            composer.setPrompt(res.promptText);
            void composer.focus().catch(() => {});
          }
          toast.show(`已填入 ${task.code}，确认后回车即可开始推进`, { variant: "info" });
        } catch (err) {
          toast.error(err instanceof Error ? err.message : String(err));
        } finally {
          setBusyAction(false);
        }
      };
      void run();
    },
    [advanceTask, busyAction, focusedAgentId, focusedComposers, snapshot, toast, workspaceId],
  );

  const handleOpenAgentFromDetail = useCallback(
    (agentId: string, targetWorkspaceId: string) => {
      setSelectedTaskId(null);
      handleOpenAgent(agentId, targetWorkspaceId);
    },
    [handleOpenAgent],
  );

  const handleAdvanceFromDetail = useCallback(
    (task: HubTaskItem) => {
      setSelectedTaskId(null);
      handleAdvanceTask(task);
    },
    [handleAdvanceTask],
  );

  const handleOpenCoordinator = useCallback(() => {
    if (!snapshot || busyAction) return;
    if (snapshot.coordinatorAgentId) {
      handleOpenAgent(
        snapshot.coordinatorAgentId,
        resolveCoordinatorWorkspaceId(snapshot, workspaceId),
      );
      return;
    }
    const run = async () => {
      setBusyAction(true);
      try {
        const res = await openCoordinator({
          workspaceId: snapshot.hubId || snapshot.rootWorkspaceId,
        });
        publishHubSnapshot(res.snapshot);
        handleOpenAgent(res.agentId, resolveCoordinatorWorkspaceId(res.snapshot, workspaceId));
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setBusyAction(false);
      }
    };
    void run();
  }, [busyAction, handleOpenAgent, openCoordinator, snapshot, toast, workspaceId]);

  const handleAddConstraint = useCallback(() => {
    if (!snapshot) return;
    const trimmed = constraintDraft.trim();
    setConstraintDraft("");
    setAddingConstraint(false);
    if (!trimmed) return;
    const run = async () => {
      try {
        const next = await addConstraint({
          workspaceId: snapshot.rootWorkspaceId,
          text: trimmed,
        });
        publishHubSnapshot(next);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      }
    };
    void run();
  }, [addConstraint, constraintDraft, snapshot, toast]);

  const handleRemoveConstraint = useCallback(
    (constraintId: string) => {
      if (!snapshot) return;
      const run = async () => {
        try {
          const next = await removeConstraint({
            workspaceId: snapshot.rootWorkspaceId,
            constraintId,
          });
          publishHubSnapshot(next);
        } catch (err) {
          toast.error(err instanceof Error ? err.message : String(err));
        }
      };
      void run();
    },
    [removeConstraint, snapshot, toast],
  );

  const handlePromoteAgent = useCallback(
    (agentId: string, title: string, status: string) => {
      if (!snapshot || busyAction) return;
      const run = async () => {
        setBusyAction(true);
        try {
          const res = await createTask({
            workspaceId: snapshot.rootWorkspaceId,
            title,
            status: status === "running" ? "in_progress" : "todo",
            agentId,
          });
          publishHubSnapshot(res.snapshot);
          toast.show(`已创建任务 ${res.code}`, { variant: "success" });
        } catch (err) {
          toast.error(err instanceof Error ? err.message : String(err));
        } finally {
          setBusyAction(false);
        }
      };
      void run();
    },
    [busyAction, createTask, snapshot, toast],
  );

  const handleToggleSwitcher = useCallback(() => setSwitcherOpen((v) => !v), []);
  const handleCloseSwitcher = useCallback(() => setSwitcherOpen(false), []);
  const handleSettingsUpdated = useCallback(
    (next: HubSnapshot) => {
      if (!next.enabled) {
        setSelectedHubId(null);
      }
      publishHubSnapshot(next, {
        workspaceId,
        agentId: focusedAgentId ?? undefined,
        hubId: next.enabled ? next.hubId || undefined : undefined,
      });
    },
    [focusedAgentId, workspaceId],
  );
  const handleToggleConstraint = useCallback(() => setAddingConstraint((v) => !v), []);
  const handleCancelConstraint = useCallback(() => {
    setAddingConstraint(false);
    setConstraintDraft("");
  }, []);
  const handleOpenSettings = useCallback(() => setSettingsModalOpen(true), []);
  const handleOpenNewTask = useCallback(() => {
    setCreateParentId(null);
    setCreateModalOpen(true);
  }, []);
  const handleDetailUpdated = useCallback(
    (next: HubSnapshot) => {
      publishHubSnapshot(next, { workspaceId, agentId: focusedAgentId ?? undefined });
    },
    [focusedAgentId, workspaceId],
  );

  const handleCloseDetail = useCallback(() => setSelectedTaskId(null), []);
  const handleDetailModalOpenChange = useCallback((open: boolean) => {
    if (!open) setSelectedTaskId(null);
  }, []);
  const handleOpenCreateSubtask = useCallback((parentTaskId: string) => {
    setSelectedTaskId(null);
    setCreateParentId(parentTaskId);
    setCreateModalOpen(true);
  }, []);
  const handleQuickAddTodo = useCallback(() => {
    if (!snapshot || !focusedAgentId || busyAction) return;
    const trimmed = quickTodoDraft.trim();
    if (!trimmed) return;
    const run = async () => {
      setBusyAction(true);
      try {
        const res = await createTask({
          workspaceId: snapshot.hubId || workspaceId,
          title: trimmed,
          status: "todo",
          agentId: focusedAgentId,
        });
        publishHubSnapshot(res.snapshot, { workspaceId, agentId: focusedAgentId });
        setQuickTodoDraft("");
        setSelectedFilterTab("todo");
        toast.show(`已添加待办 ${res.code}`, { variant: "success" });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setBusyAction(false);
      }
    };
    void run();
  }, [busyAction, createTask, focusedAgentId, quickTodoDraft, snapshot, toast, workspaceId]);

  const handleTaskCreated = useCallback(
    (result: {
      snapshot: HubSnapshot;
      taskId: string;
      agentId: string | null;
      workspaceId: string | null;
    }) => {
      publishHubSnapshot(result.snapshot);
      if (result.agentId && result.workspaceId) {
        handleOpenAgent(result.agentId, result.workspaceId);
      }
    },
    [handleOpenAgent],
  );
  const handleToggleUnassigned = useCallback(() => setUnassignedExpanded((v) => !v), []);
  const handleRefreshSummary = useCallback(() => {
    if (!snapshot || refreshingSummary) return;
    const run = async () => {
      setRefreshingSummary(true);
      try {
        const next = await refreshSummary({
          workspaceId: snapshot.hubId || snapshot.rootWorkspaceId,
        });
        publishHubSnapshot(next);
        toast.show(summaryRefreshMessage(next), { variant: "info" });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setRefreshingSummary(false);
      }
    };
    void run();
  }, [refreshSummary, refreshingSummary, snapshot, toast]);

  const detailModalIcon = useMemo(
    () =>
      selectedTask ? (
        <Icon
          name={statusIconName(selectedTask.status)}
          size={15}
          color={statusColor(theme, selectedTask.status)}
        />
      ) : null,
    [selectedTask, theme],
  );

  if (!snapshot) {
    return <Loading />;
  }

  const isPersonalTodo = snapshot.mode === "todo";

  if (!snapshot.enabled && !isPersonalTodo) {
    return (
      <DisabledHubView
        snapshot={snapshot}
        workspaceId={workspaceId}
        focusedAgentId={focusedAgentId}
        theme={theme}
        themed={themed}
        onSelectHub={setSelectedHubId}
      />
    );
  }

  if (isPersonalTodo) {
    return (
      <AgentTodoPanelView
        snapshot={snapshot}
        workspaceId={workspaceId}
        focusedAgentId={focusedAgentId}
        filterTab={filterTab}
        filteredTasks={filteredTasks}
        quickTodoDraft={quickTodoDraft}
        busyAction={busyAction}
        selectedTask={selectedTask}
        detailModalIcon={detailModalIcon}
        createModalOpen={createModalOpen}
        createParentId={createParentId}
        theme={theme}
        themed={themed}
        onChangeQuickTodoDraft={setQuickTodoDraft}
        onQuickAddTodo={handleQuickAddTodo}
        onSelectFilter={setSelectedFilterTab}
        onOpenNewTask={handleOpenNewTask}
        onActivateTask={handleActivateTask}
        onAdvanceTask={handleAdvanceTask}
        onSelectTask={setSelectedTaskId}
        onSelectHub={setSelectedHubId}
        onDetailModalOpenChange={handleDetailModalOpenChange}
        onDetailUpdated={handleDetailUpdated}
        onCloseDetail={handleCloseDetail}
        onOpenAgentFromDetail={handleOpenAgentFromDetail}
        onOpenCreateSubtask={handleOpenCreateSubtask}
        onAdvanceFromDetail={handleAdvanceFromDetail}
        onCreateModalOpenChange={setCreateModalOpen}
        onTaskCreated={handleTaskCreated}
      />
    );
  }

  const isCoordinatorFocused = Boolean(
    focusedAgentId && snapshot.coordinatorAgentId === focusedAgentId,
  );

  return (
    <View style={themed.root}>
      <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
        <View style={styles.columnWrap}>
          <ExplorerHeader
            snapshot={snapshot}
            theme={theme}
            themed={themed}
            refreshingSummary={refreshingSummary}
            switcherOpen={switcherOpen}
            onToggleSwitcher={handleToggleSwitcher}
            onOpenNewTask={handleOpenNewTask}
            onOpenSettings={handleOpenSettings}
            onToggleConstraint={handleToggleConstraint}
            onRefreshSummary={handleRefreshSummary}
          />

          {switcherOpen ? (
            <HubSwitcherCard
              snapshot={snapshot}
              workspaceId={workspaceId}
              focusedAgentId={focusedAgentId}
              theme={theme}
              themed={themed}
              onSelectHub={setSelectedHubId}
              onClose={handleCloseSwitcher}
            />
          ) : null}

          {focusedAgentId && !snapshot.currentAgentInHub ? (
            <JoinCurrentAgentBanner
              snapshot={snapshot}
              workspaceId={workspaceId}
              focusedAgentId={focusedAgentId}
              themed={themed}
              onJoined={setSelectedHubId}
            />
          ) : null}

          <ConstraintsSection
            constraints={snapshot.pinnedConstraints}
            addingConstraint={addingConstraint}
            constraintDraft={constraintDraft}
            theme={theme}
            themed={themed}
            onChangeDraft={setConstraintDraft}
            onSubmit={handleAddConstraint}
            onCancel={handleCancelConstraint}
            onRemove={handleRemoveConstraint}
          />

          <CoordinatorRow
            snapshot={snapshot}
            isFocused={isCoordinatorFocused}
            busyAction={busyAction}
            theme={theme}
            themed={themed}
            onOpenCoordinator={handleOpenCoordinator}
          />

          {snapshot.overlaps.length > 0 ? (
            <View style={themed.overlapCard}>
              <Icon name="AlertTriangle" size={14} color={theme.colors.statusWarning} />
              <Text numberOfLines={3} style={themed.overlapText}>
                多个工作区同时修改了 {snapshot.overlaps.length} 个文件：
                {snapshot.overlaps
                  .slice(0, 3)
                  .map((o) => o.file)
                  .join("、")}
                {snapshot.overlaps.length > 3 ? " 等" : ""}
              </Text>
            </View>
          ) : null}

          <TasksListCard
            snapshot={snapshot}
            filterTab={filterTab}
            filteredTasks={filteredTasks}
            focusedAgentId={focusedAgentId}
            busyAction={busyAction}
            theme={theme}
            themed={themed}
            onSelectFilter={setSelectedFilterTab}
            onOpenNewTask={handleOpenNewTask}
            onActivateTask={handleActivateTask}
            onAdvanceTask={handleAdvanceTask}
            onOpenDetail={setSelectedTaskId}
          />

          <UnassignedAgentsCard
            agents={snapshot.unassignedAgents}
            expanded={unassignedExpanded}
            focusedAgentId={focusedAgentId}
            busyAction={busyAction}
            theme={theme}
            themed={themed}
            onToggle={handleToggleUnassigned}
            onPromote={handlePromoteAgent}
            onOpenAgent={handleOpenAgent}
          />
        </View>
      </ScrollView>

      <Modal
        open={Boolean(selectedTask)}
        onOpenChange={handleDetailModalOpenChange}
        title={selectedTask ? `${selectedTask.code} · ${selectedTask.title}` : "任务详情"}
        icon={detailModalIcon}
      >
        <Modal.Content scrollable={false} style={styles.modalBody}>
          {selectedTask ? (
            <TaskDetailPane
              snapshot={snapshot}
              task={selectedTask}
              theme={theme}
              currentAgentId={focusedAgentId}
              hideHeader
              onUpdated={publishHubSnapshot}
              onSelectTask={setSelectedTaskId}
              onClose={handleCloseDetail}
              onOpenAgent={handleOpenAgentFromDetail}
              onCreateSubtask={handleOpenCreateSubtask}
              onAdvanceInCurrent={handleAdvanceFromDetail}
            />
          ) : null}
        </Modal.Content>
      </Modal>

      <CreateTaskModal
        open={createModalOpen}
        onOpenChange={setCreateModalOpen}
        snapshot={snapshot}
        defaultParentTaskId={createParentId}
        theme={theme}
        onCreated={handleTaskCreated}
      />

      <WorkspaceSettingsModal
        open={settingsModalOpen}
        onOpenChange={setSettingsModalOpen}
        snapshot={snapshot}
        theme={theme}
        onUpdated={handleSettingsUpdated}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  scroll: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: 12,
    paddingTop: 12,
    paddingBottom: 28,
  },
  columnWrap: {
    width: "100%",
    maxWidth: 720,
    alignSelf: "center",
    gap: 10,
  },
  disabledHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
  },
  disabledFieldsCol: {
    gap: 10,
  },
  fieldCol: {
    gap: 5,
  },
  prefixRow: {
    width: 110,
    gap: 5,
  },
  flexCol2: {
    flex: 1,
    gap: 2,
  },
  quickTodoBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    padding: 10,
  },
  upgradeBody: {
    paddingHorizontal: 12,
    paddingBottom: 12,
    gap: 10,
  },
  upgradeJoinList: {
    gap: 4,
  },
  headerBlock: {
    gap: 5,
    paddingHorizontal: 2,
  },
  headerTopRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  headerTitleBtn: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
  },
  branchRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  summaryRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  summaryParts: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 5,
    flex: 1,
  },
  summaryPartItem: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
  },
  constraintsBlock: {
    gap: 6,
  },
  constraintsRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 6,
  },
  constraintInputRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  coordTitleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  cardHeaderLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: 7,
  },
  filterHeader: {
    flexDirection: "row",
    alignItems: "center",
    flexWrap: "wrap",
    gap: 4,
    paddingHorizontal: 10,
    paddingVertical: 8,
  },
  subIndentIcon: {
    marginTop: 3,
  },
  statusBtn: {
    marginTop: 2,
  },
  rowBody: {
    flex: 1,
    gap: 3,
  },
  rowTitleLine: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 6,
  },
  rowMetaLine: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
    marginTop: 1,
  },
  rowTrailing: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    marginTop: 2,
  },
  detailChevronBtn: {
    width: 22,
    height: 22,
    alignItems: "center",
    justifyContent: "center",
  },
  modalBody: {
    flex: 1,
    minHeight: 420,
  },
});
