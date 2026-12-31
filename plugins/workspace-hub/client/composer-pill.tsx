import type { PluginTheme } from "@getpaseo/plugin";
import {
  useComposers,
  useRpc,
  useWorkspaceLayout,
  type PluginComposerPillItemProps,
  type PluginComposerPillPopoverProps,
  type PluginIconProps,
} from "@getpaseo/plugin/client";
import { ComposerPill, Icon, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo, useState, type ReactElement } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  advanceTaskRpc,
  createHubRpc,
  createTaskRpc,
  joinHubRpc,
  leaveHubRpc,
  openOrCreateCoordinatorRpc,
  setHubEnabledRpc,
  updateTaskRpc,
} from "../shared/rpc.js";
import {
  TASK_STATUS_LABEL,
  type HubListItem,
  type HubSnapshot,
  type HubSummaryBadge,
  type HubTaskItem,
  type TaskStatus,
} from "../shared/schema.js";
import { publishHubSnapshot, useHubBadge, useHubSnapshot } from "./hub-store.js";
import { TaskDetailPane } from "./task-detail.js";
import { WorkspaceSettingsBody } from "./task-modals.js";
import {
  codeColumnMinWidth,
  formatRelativeTime,
  openAgentInMainPane,
  openExplorerTasks,
  pickDefaultFilterTab,
  resolveCoordinatorWorkspaceId,
  statusColor,
  statusIconName,
  SUMMARY_STALE_MESSAGE,
  withAlpha,
} from "./theme.js";

type FilterTab = TaskStatus;

type PopoverRoute =
  | { kind: "list" }
  | { kind: "switcher" }
  | { kind: "upgrade_hub" }
  | { kind: "detail"; taskId: string }
  | { kind: "settings" }
  | { kind: "create_subtask"; parentTaskId: string };

function createThemedStyles(theme: PluginTheme, codeMinWidth: number) {
  const border = theme.colors.border;
  const borderSoft = withAlpha(border, 0.5);
  const fg = theme.colors.foreground;
  const muted = theme.colors.foregroundMuted;
  const accent = theme.colors.accent;
  const inProgressBlue = statusColor(theme, "in_progress");

  return StyleSheet.create({
    loadingBox: {
      minWidth: 260,
      paddingHorizontal: 14,
      paddingVertical: 14,
    },
    popoverBox: {
      minWidth: 320,
      maxWidth: 380,
      paddingHorizontal: 14,
      paddingVertical: 12,
      gap: 10,
    },
    subPageDesktop: {
      width: 390,
      height: 416,
      minHeight: 0,
    },
    subPageCompact: {
      flex: 1,
      minHeight: 360,
      maxHeight: 420,
    },
    subHeader: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      paddingHorizontal: 12,
      paddingVertical: 10,
      borderBottomWidth: 1,
      borderBottomColor: borderSoft,
    },
    backBtn: {
      flexDirection: "row",
      alignItems: "center",
      gap: 3,
      paddingVertical: 2,
      paddingRight: 4,
    },
    backText: {
      fontSize: 12,
      fontWeight: "500",
      color: muted,
    },
    subHeaderTitle: {
      flex: 1,
      fontSize: 13,
      fontWeight: "600",
      color: fg,
    },
    header: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 8,
      paddingBottom: 8,
      borderBottomWidth: 1,
      borderBottomColor: borderSoft,
    },
    title: {
      fontSize: 13.5,
      fontWeight: "600",
      color: fg,
    },
    mutedText: {
      fontSize: 12,
      color: muted,
    },
    overviewText: {
      fontSize: 12,
      lineHeight: 17,
      color: muted,
    },
    headerIconBtn: {
      width: 26,
      height: 26,
      borderRadius: 6,
      alignItems: "center",
      justifyContent: "center",
    },
    currentCard: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      paddingHorizontal: 10,
      paddingVertical: 8,
      borderRadius: 8,
      backgroundColor: theme.colors.surface2,
    },
    currentLabel: {
      fontSize: 11,
      color: muted,
    },
    currentTitle: {
      fontSize: 12.5,
      fontWeight: "500",
      color: fg,
    },
    quickActionBtn: {
      paddingHorizontal: 9,
      paddingVertical: 4,
      borderRadius: 6,
      backgroundColor: theme.colors.surface0,
      borderWidth: 1,
      borderColor: borderSoft,
    },
    quickActionText: {
      fontSize: 11.5,
      fontWeight: "500",
      color: fg,
    },
    filterChipIdle: {
      paddingHorizontal: 8,
      paddingVertical: 4,
      borderRadius: 6,
      backgroundColor: "transparent",
    },
    filterChipActive: {
      paddingHorizontal: 8,
      paddingVertical: 4,
      borderRadius: 6,
      backgroundColor: theme.colors.surface2,
    },
    filterTextIdle: {
      fontSize: 11.5,
      color: muted,
    },
    filterTextActive: {
      fontSize: 11.5,
      fontWeight: "500",
      color: fg,
    },
    taskRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: 7,
      paddingVertical: 6,
      paddingHorizontal: 6,
      borderRadius: 6,
    },
    taskRowActive: {
      flexDirection: "row",
      alignItems: "center",
      gap: 7,
      paddingVertical: 6,
      paddingHorizontal: 6,
      borderRadius: 6,
      backgroundColor: withAlpha(inProgressBlue, 0.12),
    },
    taskCode: {
      fontSize: 11,
      fontFamily: "monospace",
      minWidth: codeMinWidth,
      color: muted,
    },
    taskTitle: {
      fontSize: 12.5,
      color: fg,
    },
    taskTitleDone: {
      fontSize: 12.5,
      color: muted,
    },
    taskNote: {
      fontSize: 11,
      color: theme.colors.statusWarning,
    },
    taskOwnerNote: {
      fontSize: 11,
      color: muted,
    },
    liveDot: {
      width: 6,
      height: 6,
      borderRadius: 3,
      backgroundColor: inProgressBlue,
    },
    currentTag: {
      fontSize: 10.5,
      color: inProgressBlue,
    },
    advanceBtn: {
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 5,
      backgroundColor: withAlpha(inProgressBlue, 0.16),
    },
    advanceBtnText: {
      fontSize: 11.5,
      fontWeight: "500",
      color: inProgressBlue,
    },
    emptyListText: {
      fontSize: 12,
      color: muted,
      textAlign: "center",
      paddingVertical: 14,
    },
    inlineInput: {
      flex: 1,
      borderWidth: 1,
      borderRadius: 6,
      paddingHorizontal: 9,
      paddingVertical: 5,
      fontSize: 12.5,
      color: fg,
      borderColor: border,
      backgroundColor: theme.colors.surface0,
    },
    formInput: {
      borderWidth: 1,
      borderRadius: 6,
      paddingHorizontal: 10,
      paddingVertical: 7,
      fontSize: 13,
      color: fg,
      borderColor: border,
      backgroundColor: theme.colors.surface0,
    },
    fieldLabel: {
      fontSize: 12,
      fontWeight: "500",
      color: muted,
    },
    primaryMiniBtn: {
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: 6,
      backgroundColor: accent,
    },
    primaryMiniBtnDisabled: {
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: 6,
      backgroundColor: accent,
      opacity: 0.45,
    },
    primaryMiniBtnText: {
      fontSize: 12,
      fontWeight: "500",
      color: theme.colors.accentForeground,
    },
    secondaryMiniBtn: {
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: 6,
      borderWidth: 1,
      borderColor: border,
      backgroundColor: theme.colors.surface0,
    },
    secondaryMiniBtnText: {
      fontSize: 12,
      fontWeight: "500",
      color: fg,
    },
    footer: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      paddingTop: 9,
      borderTopWidth: 1,
      borderTopColor: borderSoft,
      gap: 8,
    },
    footerGhost: {
      flexDirection: "row",
      alignItems: "center",
      gap: 5,
      paddingVertical: 4,
      paddingHorizontal: 2,
    },
    footerGhostText: {
      fontSize: 12,
      fontWeight: "500",
      color: fg,
    },
    coordBtn: {
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: 6,
      backgroundColor: withAlpha(accent, 0.14),
    },
    coordBtnText: {
      fontSize: 12,
      fontWeight: "500",
      color: accent,
    },
    switcherRow: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      paddingHorizontal: 9,
      paddingVertical: 8,
      borderRadius: 7,
      borderWidth: 1,
      borderColor: borderSoft,
      backgroundColor: theme.colors.surface0,
    },
    switcherRowActive: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      paddingHorizontal: 9,
      paddingVertical: 8,
      borderRadius: 7,
      borderWidth: 1,
      borderColor: withAlpha(inProgressBlue, 0.5),
      backgroundColor: withAlpha(inProgressBlue, 0.1),
    },
    switcherTitle: {
      fontSize: 12.5,
      fontWeight: "500",
      color: fg,
    },
    switcherSub: {
      fontSize: 11,
      color: muted,
    },
    dangerGhostText: {
      fontSize: 12,
      fontWeight: "500",
      color: theme.colors.statusDanger,
    },
  });
}

type PopoverThemed = ReturnType<typeof createThemedStyles>;

function FilterChip({
  value,
  label,
  active,
  themed,
  onSelect,
}: {
  value: FilterTab;
  label: string;
  active: boolean;
  themed: PopoverThemed;
  onSelect: (tab: FilterTab) => void;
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

function findCurrentWorkingTask(snapshot: HubSnapshot | null, agentId: string): HubTaskItem | null {
  if (!snapshot) return null;
  return (
    snapshot.tasks.find(
      (task) =>
        task.status !== "done" &&
        task.status !== "todo" &&
        task.status !== "watching" &&
        task.agent?.id === agentId,
    ) ?? null
  );
}

function resolvePopoverTaskSubline(
  task: HubTaskItem,
  ownedByOther: boolean,
): { text: string; isBlocker: boolean } | null {
  if (task.blockerNote) {
    return { text: task.blockerNote, isBlocker: task.status === "blocked" };
  }
  if (task.status === "watching" && task.latestUpdate) {
    return { text: task.latestUpdate, isBlocker: false };
  }
  const owner = task.agent;
  if (!owner) return null;
  const idleTime =
    task.status === "todo" && !task.hasRunningAgent ? formatRelativeTime(owner.updatedAt) : "";
  if (ownedByOther) {
    const ownerLabel =
      owner.isExternal && owner.workspaceTitle
        ? `跨区 · ${owner.workspaceTitle} · ${owner.title}`
        : `来自 · ${owner.title}`;
    return { text: idleTime ? `${idleTime} · ${ownerLabel}` : ownerLabel, isBlocker: false };
  }
  return idleTime ? { text: `上次活跃 · ${idleTime}`, isBlocker: false } : null;
}

function PopoverTaskRow({
  task,
  agentId,
  isCurrentWorking,
  busy,
  theme,
  themed,
  onSelectTask,
  onAdvanceTask,
  onOpenDetail,
}: {
  task: HubTaskItem;
  agentId: string;
  isCurrentWorking: boolean;
  busy: boolean;
  theme: PluginTheme;
  themed: PopoverThemed;
  onSelectTask: (task: HubTaskItem) => void;
  onAdvanceTask: (task: HubTaskItem) => void;
  onOpenDetail: (taskId: string) => void;
}): ReactElement {
  const handleSelect = useCallback(() => onSelectTask(task), [onSelectTask, task]);
  const handleAdvance = useCallback(() => onAdvanceTask(task), [onAdvanceTask, task]);
  const handleDetail = useCallback(() => onOpenDetail(task.id), [onOpenDetail, task.id]);

  const primaryOwner = task.agent;
  const ownedByCurrent = primaryOwner?.id === agentId;
  const ownedByOther = Boolean(primaryOwner && !ownedByCurrent);

  let middleTrailing: ReactElement | null = null;
  if ((task.status === "todo" || task.status === "watching") && !ownedByOther) {
    middleTrailing = (
      <Pressable
        accessibilityRole="button"
        disabled={busy}
        onPress={handleAdvance}
        hitSlop={4}
        style={themed.advanceBtn}
      >
        <Text style={themed.advanceBtnText}>{task.status === "watching" ? "复查" : "推进"}</Text>
      </Pressable>
    );
  } else if ((task.status === "todo" || task.status === "watching") && ownedByOther) {
    middleTrailing = <Icon name="ArrowUpRight" size={13} color={theme.colors.foregroundMuted} />;
  } else if (isCurrentWorking) {
    middleTrailing = <Text style={themed.currentTag}>当前</Text>;
  } else if (task.hasRunningAgent) {
    middleTrailing = <View style={themed.liveDot} />;
  }

  const sublineInfo = resolvePopoverTaskSubline(task, ownedByOther);
  const subline = sublineInfo ? (
    <Text numberOfLines={1} style={sublineInfo.isBlocker ? themed.taskNote : themed.taskOwnerNote}>
      {sublineInfo.text}
    </Text>
  ) : null;

  return (
    <View style={isCurrentWorking ? themed.taskRowActive : themed.taskRow}>
      <Pressable accessibilityRole="button" onPress={handleSelect} style={styles.rowBody}>
        <Icon
          name={statusIconName(task.status)}
          size={14}
          color={statusColor(theme, task.status)}
        />
        <Text style={themed.taskCode}>{task.code}</Text>
        <View style={styles.rowTextCol}>
          <Text
            numberOfLines={1}
            style={task.status === "done" ? themed.taskTitleDone : themed.taskTitle}
          >
            {task.title}
          </Text>
          {subline}
        </View>
      </Pressable>

      {middleTrailing}

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`查看 ${task.code} 详情`}
        onPress={handleDetail}
        hitSlop={6}
        style={styles.chevronBtn}
      >
        <Icon name="ChevronRight" size={13} color={theme.colors.foregroundMuted} />
      </Pressable>
    </View>
  );
}

function CurrentAgentStrip({
  currentWorkingTask,
  isCoordinator,
  busy,
  theme,
  themed,
  onOpenCurrentDetail,
  onCompleteCurrentTask,
}: {
  currentWorkingTask: HubTaskItem | null;
  isCoordinator: boolean;
  busy: boolean;
  theme: PluginTheme;
  themed: PopoverThemed;
  onOpenCurrentDetail: () => void;
  onCompleteCurrentTask: () => void;
}): ReactElement | null {
  if (currentWorkingTask) {
    return (
      <View style={themed.currentCard}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`查看 ${currentWorkingTask.code} 详情`}
          onPress={onOpenCurrentDetail}
          style={styles.currentCardMain}
        >
          <Icon
            name={statusIconName(currentWorkingTask.status)}
            size={14}
            color={statusColor(theme, currentWorkingTask.status)}
          />
          <View style={styles.rowTextCol}>
            <Text style={themed.currentLabel}>当前对话 · {currentWorkingTask.code}</Text>
            <Text numberOfLines={1} style={themed.currentTitle}>
              {currentWorkingTask.title}
            </Text>
          </View>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          disabled={busy}
          onPress={onCompleteCurrentTask}
          style={themed.quickActionBtn}
        >
          <Text style={themed.quickActionText}>完成</Text>
        </Pressable>
      </View>
    );
  }
  if (isCoordinator) {
    return (
      <View style={themed.currentCard}>
        <Icon name="Compass" size={14} color={statusColor(theme, "in_progress")} />
        <View style={styles.rowTextCol}>
          <Text style={themed.currentTitle}>当前为主对话</Text>
          <Text style={themed.currentLabel}>默认拆派耗时执行，轻活直接处理</Text>
        </View>
      </View>
    );
  }
  return null;
}

function SubPageHeader({
  title,
  leadingIcon,
  theme,
  themed,
  onBack,
}: {
  title: string;
  leadingIcon?: ReactElement | null;
  theme: PluginTheme;
  themed: PopoverThemed;
  onBack: () => void;
}): ReactElement {
  return (
    <View style={themed.subHeader}>
      <Pressable accessibilityRole="button" onPress={onBack} hitSlop={6} style={themed.backBtn}>
        <Icon name="ChevronLeft" size={15} color={theme.colors.foregroundMuted} />
        <Text style={themed.backText}>返回</Text>
      </Pressable>
      {leadingIcon ?? null}
      <Text numberOfLines={1} style={themed.subHeaderTitle}>
        {title}
      </Text>
    </View>
  );
}

function InlineCreateSubtaskView({
  snapshot,
  parentTaskId,
  theme,
  themed,
  onBack,
  onCreated,
}: {
  snapshot: HubSnapshot;
  parentTaskId: string;
  theme: PluginTheme;
  themed: PopoverThemed;
  onBack: () => void;
  onCreated: (taskId: string) => void;
}): ReactElement {
  const toast = useToast();
  const createTask = useRpc(createTaskRpc);
  const [title, setTitle] = useState("");
  const [desc, setDesc] = useState("");
  const [busy, setBusy] = useState(false);

  const parent = snapshot.tasks.find((t) => t.id === parentTaskId) ?? null;

  const handleSubmit = useCallback(() => {
    const trimmed = title.trim();
    if (!trimmed || busy) return;
    const run = async () => {
      setBusy(true);
      try {
        const res = await createTask({
          workspaceId: snapshot.rootWorkspaceId,
          title: trimmed,
          description: desc.trim() || undefined,
          parentTaskId,
          status: "todo",
        });
        publishHubSnapshot(res.snapshot);
        toast.show(`已添加子任务 ${res.code}`, { variant: "success" });
        onCreated(res.taskId);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    };
    void run();
  }, [busy, createTask, desc, onCreated, parentTaskId, snapshot.rootWorkspaceId, title, toast]);

  return (
    <View style={themed.popoverBox}>
      <SubPageHeader
        title={parent ? `为 ${parent.code} 添加子任务` : "添加子任务"}
        theme={theme}
        themed={themed}
        onBack={onBack}
      />
      <View style={styles.subtaskForm}>
        <Text style={themed.fieldLabel}>子任务标题</Text>
        <TextInput
          value={title}
          onChangeText={setTitle}
          onSubmitEditing={handleSubmit}
          placeholder="例如：补齐边界单测"
          placeholderTextColor={theme.colors.foregroundMuted}
          autoFocus
          style={themed.formInput}
        />
        <Text style={themed.fieldLabel}>补充说明（可选）</Text>
        <TextInput
          value={desc}
          onChangeText={setDesc}
          placeholder="验收标准或前置上下文…"
          placeholderTextColor={theme.colors.foregroundMuted}
          style={themed.formInput}
        />
        <View style={styles.subtaskActions}>
          <Pressable accessibilityRole="button" onPress={onBack} style={themed.secondaryMiniBtn}>
            <Text style={themed.secondaryMiniBtnText}>取消</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={busy || !title.trim()}
            onPress={handleSubmit}
            style={busy || !title.trim() ? themed.primaryMiniBtnDisabled : themed.primaryMiniBtn}
          >
            <Text style={themed.primaryMiniBtnText}>{busy ? "创建中…" : "创建子任务"}</Text>
          </Pressable>
        </View>
      </View>
    </View>
  );
}

function filterTasksByTab(tasks: readonly HubTaskItem[], tab: FilterTab): HubTaskItem[] {
  return tasks.filter((t) => t.status === tab);
}

function SwitcherHubRow({
  item,
  active,
  busy,
  theme,
  themed,
  onSelect,
}: {
  item: HubListItem;
  active: boolean;
  busy: boolean;
  theme: PluginTheme;
  themed: PopoverThemed;
  onSelect: (hub: HubListItem) => void;
}): ReactElement {
  const handlePress = useCallback(() => onSelect(item), [item, onSelect]);
  return (
    <Pressable
      accessibilityRole="button"
      disabled={busy || active}
      onPress={handlePress}
      style={active ? themed.switcherRowActive : themed.switcherRow}
    >
      <View style={styles.rowTextCol}>
        <Text numberOfLines={1} style={themed.switcherTitle}>
          {item.title}
        </Text>
        <Text numberOfLines={1} style={themed.switcherSub}>
          {item.summary.compactLabel || "暂无任务"}
        </Text>
      </View>
      {active ? (
        <Icon name="Check" size={14} color={statusColor(theme, "in_progress")} />
      ) : (
        <Text style={themed.currentTag}>切换</Text>
      )}
    </Pressable>
  );
}

function InlineHubSwitcherView({
  snapshot,
  workspaceId,
  agentId,
  theme,
  themed,
  onBack,
  onSwitched,
  onLeft,
}: {
  snapshot: HubSnapshot;
  workspaceId: string;
  agentId: string;
  theme: PluginTheme;
  themed: PopoverThemed;
  onBack: () => void;
  onSwitched: () => void;
  onLeft: () => void;
}): ReactElement {
  const toast = useToast();
  const joinHub = useRpc(joinHubRpc);
  const createHub = useRpc(createHubRpc);
  const leaveHub = useRpc(leaveHubRpc);

  const [newTitle, setNewTitle] = useState("");
  const [busy, setBusy] = useState(false);

  const currentHubId = snapshot.hubId || snapshot.rootWorkspaceId;

  const handleJoin = useCallback(
    (hub: HubListItem) => {
      if (busy || hub.hubId === currentHubId) return;
      const run = async () => {
        setBusy(true);
        try {
          const next = await joinHub({ hubId: hub.hubId, agentId, workspaceId });
          publishHubSnapshot(next, { workspaceId, agentId });
          toast.show(`已切换到工作项「${hub.title}」`, { variant: "success" });
          onSwitched();
        } catch (err) {
          toast.error(err instanceof Error ? err.message : String(err));
        } finally {
          setBusy(false);
        }
      };
      void run();
    },
    [agentId, busy, currentHubId, joinHub, onSwitched, toast, workspaceId],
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
          initialAgentId: agentId,
        });
        publishHubSnapshot(next, { workspaceId, agentId });
        setNewTitle("");
        toast.show(`已新建并切入工作项「${next.title}」`, { variant: "success" });
        onSwitched();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    };
    void run();
  }, [agentId, busy, createHub, newTitle, onSwitched, toast, workspaceId]);

  const handleLeave = useCallback(() => {
    if (busy) return;
    const run = async () => {
      setBusy(true);
      try {
        const next = await leaveHub({ hubId: currentHubId, agentId, workspaceId });
        publishHubSnapshot(next, { workspaceId, agentId });
        toast.show("已将当前对话移出工作项", { variant: "info" });
        onLeft();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    };
    void run();
  }, [agentId, busy, currentHubId, leaveHub, onLeft, toast, workspaceId]);

  const createDisabled = busy || !newTitle.trim();

  return (
    <View style={themed.popoverBox}>
      <SubPageHeader title="切换工作项" theme={theme} themed={themed} onBack={onBack} />

      <ScrollView style={styles.switcherList} contentContainerStyle={styles.switcherListContent}>
        {snapshot.availableHubs.map((item) => (
          <SwitcherHubRow
            key={item.hubId}
            item={item}
            active={item.hubId === currentHubId}
            busy={busy}
            theme={theme}
            themed={themed}
            onSelect={handleJoin}
          />
        ))}
      </ScrollView>

      <View style={styles.quickAddRow}>
        <TextInput
          value={newTitle}
          onChangeText={setNewTitle}
          onSubmitEditing={handleCreate}
          placeholder="新建独立工作项名称…"
          placeholderTextColor={theme.colors.foregroundMuted}
          style={themed.inlineInput}
        />
        <Pressable
          accessibilityRole="button"
          disabled={createDisabled}
          onPress={handleCreate}
          style={createDisabled ? themed.primaryMiniBtnDisabled : themed.primaryMiniBtn}
        >
          <Text style={themed.primaryMiniBtnText}>新建</Text>
        </Pressable>
      </View>

      <View style={themed.footer}>
        <Pressable
          accessibilityRole="button"
          disabled={busy}
          onPress={handleLeave}
          style={themed.footerGhost}
        >
          <Icon name="LogOut" size={13} color={theme.colors.statusDanger} />
          <Text style={themed.dangerGhostText}>移出当前工作项</Text>
        </Pressable>
      </View>
    </View>
  );
}

function InlineUpgradeToHubView({
  snapshot,
  workspaceId,
  agentId,
  theme,
  themed,
  onBack,
  onUpgraded,
}: {
  snapshot: HubSnapshot;
  workspaceId: string;
  agentId: string;
  theme: PluginTheme;
  themed: PopoverThemed;
  onBack: () => void;
  onUpgraded: () => void;
}): ReactElement {
  const toast = useToast();
  const setHubEnabled = useRpc(setHubEnabledRpc);
  const createHub = useRpc(createHubRpc);
  const joinHub = useRpc(joinHubRpc);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);

  const hasWorkspaceHub = snapshot.availableHubs.some((h) => h.homeWorkspaceId === workspaceId);

  const handleUpgradeNew = useCallback(() => {
    if (busy) return;
    const run = async () => {
      setBusy(true);
      try {
        const trimmed = title.trim();
        const next = hasWorkspaceHub
          ? await createHub({
              title: trimmed || "多对话工作项",
              homeWorkspaceId: workspaceId,
              initialAgentId: agentId,
            })
          : await setHubEnabled({
              workspaceId,
              enabled: true,
              ...(trimmed ? { title: trimmed } : {}),
              initialAgentId: agentId,
            });
        publishHubSnapshot(next, { workspaceId, agentId, hubId: next.hubId || undefined });
        toast.show(`已升级为工作项「${next.title}」`, { variant: "success" });
        onUpgraded();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    };
    void run();
  }, [
    agentId,
    busy,
    createHub,
    hasWorkspaceHub,
    onUpgraded,
    setHubEnabled,
    title,
    toast,
    workspaceId,
  ]);

  const handleJoin = useCallback(
    (hub: HubListItem) => {
      if (busy) return;
      const run = async () => {
        setBusy(true);
        try {
          const next = await joinHub({ hubId: hub.hubId, agentId, workspaceId });
          publishHubSnapshot(next, { workspaceId, agentId, hubId: hub.hubId });
          toast.show(`已加入工作项「${hub.title}」`, { variant: "success" });
          onUpgraded();
        } catch (err) {
          toast.error(err instanceof Error ? err.message : String(err));
        } finally {
          setBusy(false);
        }
      };
      void run();
    },
    [agentId, busy, joinHub, onUpgraded, toast, workspaceId],
  );

  return (
    <View style={themed.popoverBox}>
      <SubPageHeader title="升级为多对话协同" theme={theme} themed={themed} onBack={onBack} />
      <Text style={themed.overviewText}>
        开启后支持主对话拆派、跨区拉入对话、共享约束与工作项概览；当前对话已有待办会自动带入。
      </Text>

      <View style={styles.quickAddRow}>
        <TextInput
          value={title}
          onChangeText={setTitle}
          onSubmitEditing={handleUpgradeNew}
          placeholder={
            hasWorkspaceHub ? "输入新工作项名称…" : "工作项名称（可选，留空沿用工作区名）"
          }
          placeholderTextColor={theme.colors.foregroundMuted}
          style={themed.inlineInput}
        />
        <Pressable
          accessibilityRole="button"
          disabled={busy}
          onPress={handleUpgradeNew}
          style={busy ? themed.primaryMiniBtnDisabled : themed.primaryMiniBtn}
        >
          <Text style={themed.primaryMiniBtnText}>{busy ? "开启中…" : "开启"}</Text>
        </Pressable>
      </View>

      {snapshot.availableHubs.length > 0 ? (
        <>
          <Text style={themed.fieldLabel}>或加入已有工作项</Text>
          <ScrollView
            style={styles.switcherList}
            contentContainerStyle={styles.switcherListContent}
          >
            {snapshot.availableHubs.map((hub) => (
              <SwitcherHubRow
                key={hub.hubId}
                item={hub}
                active={false}
                busy={busy}
                theme={theme}
                themed={themed}
                onSelect={handleJoin}
              />
            ))}
          </ScrollView>
        </>
      ) : null}
    </View>
  );
}

function PopoverListHeader({
  snapshot,
  isTodoMode,
  theme,
  themed,
  onOpenSwitcher,
  onOpenExplorer,
  onOpenSettings,
}: {
  snapshot: HubSnapshot;
  isTodoMode: boolean;
  theme: PluginTheme;
  themed: PopoverThemed;
  onOpenSwitcher: () => void;
  onOpenExplorer: () => void;
  onOpenSettings: () => void;
}): ReactElement {
  const todoSubtitle =
    snapshot.tasks.length > 0 && snapshot.summary.compactLabel !== "已开启"
      ? snapshot.summary.compactLabel
      : "暂无待办";

  return (
    <View style={themed.header}>
      {isTodoMode ? (
        <View style={styles.titlePickerCol}>
          <Text numberOfLines={1} style={themed.title}>
            当前对话待办
          </Text>
          <Text numberOfLines={1} style={themed.mutedText}>
            {todoSubtitle}
          </Text>
        </View>
      ) : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="切换工作项"
          onPress={onOpenSwitcher}
          style={styles.titlePickerCol}
        >
          <View style={styles.titlePickerRow}>
            <Text numberOfLines={1} style={themed.title}>
              {snapshot.title}
            </Text>
            <Icon name="ChevronDown" size={13} color={theme.colors.foregroundMuted} />
          </View>
          <Text numberOfLines={1} style={themed.mutedText}>
            {snapshot.summary.compactLabel || "暂无任务"}
          </Text>
        </Pressable>
      )}
      <View style={styles.headerActions}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="打开右侧任务栏"
          onPress={onOpenExplorer}
          hitSlop={4}
          style={themed.headerIconBtn}
        >
          <Icon name="PanelRight" size={14} color={theme.colors.foregroundMuted} />
        </Pressable>
        {!isTodoMode ? (
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="工作项配置"
            onPress={onOpenSettings}
            hitSlop={4}
            style={themed.headerIconBtn}
          >
            <Icon name="Settings" size={14} color={theme.colors.foregroundMuted} />
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

function PopoverListFooter({
  snapshot,
  isTodoMode,
  isCoordinator,
  addingTodo,
  busy,
  theme,
  themed,
  onToggleAddTodo,
  onOpenUpgradeHub,
  onOpenCoordinator,
}: {
  snapshot: HubSnapshot;
  isTodoMode: boolean;
  isCoordinator: boolean;
  addingTodo: boolean;
  busy: boolean;
  theme: PluginTheme;
  themed: PopoverThemed;
  onToggleAddTodo: () => void;
  onOpenUpgradeHub: () => void;
  onOpenCoordinator: () => void;
}): ReactElement {
  let addBtnLabel = isTodoMode ? "新建待办" : "新建任务";
  if (addingTodo) addBtnLabel = "收起输入";

  let rightSlot: ReactElement | null = null;
  if (isTodoMode) {
    rightSlot = (
      <Pressable
        accessibilityRole="button"
        disabled={busy}
        onPress={onOpenUpgradeHub}
        style={themed.footerGhost}
      >
        <Text style={themed.footerGhostText}>多对话协同…</Text>
      </Pressable>
    );
  } else if (!isCoordinator) {
    rightSlot = (
      <Pressable
        accessibilityRole="button"
        disabled={busy}
        onPress={onOpenCoordinator}
        style={themed.coordBtn}
      >
        <Text style={themed.coordBtnText}>
          {snapshot.coordinatorAgentId ? "主对话 →" : "开启主对话 →"}
        </Text>
      </Pressable>
    );
  }

  return (
    <View style={themed.footer}>
      {isTodoMode && snapshot.tasks.length === 0 ? (
        <Text style={themed.mutedText}>仅记录在当前对话，不开启多对话协同</Text>
      ) : (
        <Pressable accessibilityRole="button" onPress={onToggleAddTodo} style={themed.footerGhost}>
          <Icon name="Plus" size={13} color={theme.colors.foregroundMuted} />
          <Text style={themed.footerGhostText}>{addBtnLabel}</Text>
        </Pressable>
      )}
      {rightSlot}
    </View>
  );
}

function PopoverFilterTabs({
  summary,
  filterTab,
  themed,
  onSelectFilter,
}: {
  summary: HubSummaryBadge;
  filterTab: FilterTab;
  themed: PopoverThemed;
  onSelectFilter: (tab: FilterTab) => void;
}): ReactElement {
  const { inProgressCount, todoCount, blockedCount, watchingCount, doneCount } = summary;
  const showWatchingTab = watchingCount > 0 || filterTab === "watching";
  return (
    <View style={styles.filterRow}>
      <FilterChip
        value="in_progress"
        label={inProgressCount > 0 ? `进行中 ${inProgressCount}` : "进行中"}
        active={filterTab === "in_progress"}
        themed={themed}
        onSelect={onSelectFilter}
      />
      <FilterChip
        value="todo"
        label={todoCount > 0 ? `待推进 ${todoCount}` : "待推进"}
        active={filterTab === "todo"}
        themed={themed}
        onSelect={onSelectFilter}
      />
      <FilterChip
        value="blocked"
        label={blockedCount > 0 ? `阻塞中 ${blockedCount}` : "阻塞中"}
        active={filterTab === "blocked"}
        themed={themed}
        onSelect={onSelectFilter}
      />
      {showWatchingTab ? (
        <FilterChip
          value="watching"
          label={watchingCount > 0 ? `观察中 ${watchingCount}` : "观察中"}
          active={filterTab === "watching"}
          themed={themed}
          onSelect={onSelectFilter}
        />
      ) : null}
      <FilterChip
        value="done"
        label={doneCount > 0 ? `已完成 ${doneCount}` : "已完成"}
        active={filterTab === "done"}
        themed={themed}
        onSelect={onSelectFilter}
      />
    </View>
  );
}

function PopoverListView({
  snapshot,
  agentId,
  currentWorkingTask,
  isCoordinator,
  filterTab,
  filteredTasks,
  addingTodo,
  todoDraft,
  busy,
  theme,
  themed,
  onSelectFilter,
  onOpenSwitcher,
  onOpenUpgradeHub,
  onOpenExplorer,
  onOpenSettings,
  onOpenCurrentDetail,
  onCompleteCurrentTask,
  onSelectTask,
  onAdvanceTask,
  onOpenDetail,
  onChangeTodoDraft,
  onSubmitQuickTodo,
  onToggleAddTodo,
  onOpenCoordinator,
}: {
  snapshot: HubSnapshot;
  agentId: string;
  currentWorkingTask: HubTaskItem | null;
  isCoordinator: boolean;
  filterTab: FilterTab;
  filteredTasks: readonly HubTaskItem[];
  addingTodo: boolean;
  todoDraft: string;
  busy: boolean;
  theme: PluginTheme;
  themed: PopoverThemed;
  onSelectFilter: (tab: FilterTab) => void;
  onOpenSwitcher: () => void;
  onOpenUpgradeHub: () => void;
  onOpenExplorer: () => void;
  onOpenSettings: () => void;
  onOpenCurrentDetail: () => void;
  onCompleteCurrentTask: () => void;
  onSelectTask: (task: HubTaskItem) => void;
  onAdvanceTask: (task: HubTaskItem) => void;
  onOpenDetail: (taskId: string) => void;
  onChangeTodoDraft: (text: string) => void;
  onSubmitQuickTodo: () => void;
  onToggleAddTodo: () => void;
  onOpenCoordinator: () => void;
}): ReactElement {
  const isTodoMode = snapshot.mode === "todo";
  const showQuickAddInput = addingTodo || (isTodoMode && snapshot.tasks.length === 0);
  const quickAddDisabled = busy || !todoDraft.trim();

  return (
    <View style={themed.popoverBox}>
      <PopoverListHeader
        snapshot={snapshot}
        isTodoMode={isTodoMode}
        theme={theme}
        themed={themed}
        onOpenSwitcher={onOpenSwitcher}
        onOpenExplorer={onOpenExplorer}
        onOpenSettings={onOpenSettings}
      />

      {!isTodoMode && snapshot.goal ? (
        <Pressable accessibilityRole="button" onPress={onOpenSettings}>
          <Text numberOfLines={4} style={themed.overviewText}>
            {snapshot.goal}
          </Text>
        </Pressable>
      ) : null}
      {!isTodoMode && !snapshot.goal && (snapshot.summaryGenerating || snapshot.summaryStale) ? (
        <Text style={themed.overviewText}>
          {snapshot.summaryGenerating ? "正在自动生成工作项概览…" : SUMMARY_STALE_MESSAGE}
        </Text>
      ) : null}

      {!isTodoMode ? (
        <CurrentAgentStrip
          currentWorkingTask={currentWorkingTask}
          isCoordinator={isCoordinator}
          busy={busy}
          theme={theme}
          themed={themed}
          onOpenCurrentDetail={onOpenCurrentDetail}
          onCompleteCurrentTask={onCompleteCurrentTask}
        />
      ) : null}

      {!isTodoMode || snapshot.tasks.length > 0 ? (
        <>
          <PopoverFilterTabs
            summary={snapshot.summary}
            filterTab={filterTab}
            themed={themed}
            onSelectFilter={onSelectFilter}
          />

          {filteredTasks.length === 0 ? (
            <Text style={themed.emptyListText}>
              {isTodoMode ? "当前筛选下暂无待办" : "当前筛选下暂无任务"}
            </Text>
          ) : (
            <ScrollView style={styles.taskList} contentContainerStyle={styles.taskListContent}>
              {filteredTasks.map((task) => (
                <PopoverTaskRow
                  key={task.id}
                  task={task}
                  agentId={agentId}
                  isCurrentWorking={!isTodoMode && task.id === currentWorkingTask?.id}
                  busy={busy}
                  theme={theme}
                  themed={themed}
                  onSelectTask={onSelectTask}
                  onAdvanceTask={onAdvanceTask}
                  onOpenDetail={onOpenDetail}
                />
              ))}
            </ScrollView>
          )}
        </>
      ) : null}

      {showQuickAddInput ? (
        <View style={styles.quickAddRow}>
          <TextInput
            value={todoDraft}
            onChangeText={onChangeTodoDraft}
            onSubmitEditing={onSubmitQuickTodo}
            placeholder={isTodoMode ? "记一条待办，回车添加…" : "输入任务标题，回车添加…"}
            placeholderTextColor={theme.colors.foregroundMuted}
            autoFocus
            style={themed.inlineInput}
          />
          <Pressable
            accessibilityRole="button"
            disabled={quickAddDisabled}
            onPress={onSubmitQuickTodo}
            style={quickAddDisabled ? themed.primaryMiniBtnDisabled : themed.primaryMiniBtn}
          >
            <Text style={themed.primaryMiniBtnText}>添加</Text>
          </Pressable>
        </View>
      ) : null}

      <PopoverListFooter
        snapshot={snapshot}
        isTodoMode={isTodoMode}
        isCoordinator={isCoordinator}
        addingTodo={addingTodo}
        busy={busy}
        theme={theme}
        themed={themed}
        onToggleAddTodo={onToggleAddTodo}
        onOpenUpgradeHub={onOpenUpgradeHub}
        onOpenCoordinator={onOpenCoordinator}
      />
    </View>
  );
}

function HubComposerPopover({
  workspaceId,
  agentId,
  theme,
  layout,
  close,
}: PluginComposerPillPopoverProps): ReactElement {
  const toast = useToast();
  const workspaceLayout = useWorkspaceLayout(workspaceId);
  const composerSelector = useMemo(() => ({ agentId }), [agentId]);
  const composers = useComposers(composerSelector);
  const snapshot = useHubSnapshot(workspaceId, true, agentId);

  const updateTask = useRpc(updateTaskRpc);
  const createTask = useRpc(createTaskRpc);
  const advanceTask = useRpc(advanceTaskRpc);
  const openCoordinator = useRpc(openOrCreateCoordinatorRpc);

  const [route, setRoute] = useState<PopoverRoute>({ kind: "list" });
  const [selectedFilterTab, setSelectedFilterTab] = useState<FilterTab | null>(null);
  const [addingTodo, setAddingTodo] = useState(false);
  const [todoDraft, setTodoDraft] = useState("");
  const [busy, setBusy] = useState(false);

  const filterTab: FilterTab =
    selectedFilterTab ?? (snapshot ? pickDefaultFilterTab(snapshot.summary) : "in_progress");

  const themed = useMemo(
    () => createThemedStyles(theme, codeColumnMinWidth(snapshot?.prefix ?? "T")),
    [snapshot?.prefix, theme],
  );

  const currentWorkingTask = useMemo(
    () => findCurrentWorkingTask(snapshot, agentId),
    [agentId, snapshot],
  );
  const isCoordinator = snapshot?.coordinatorAgentId === agentId;

  const filteredTasks = useMemo(
    () => (snapshot ? filterTasksByTab(snapshot.tasks, filterTab) : []),
    [filterTab, snapshot],
  );

  const handleBackToList = useCallback(() => setRoute({ kind: "list" }), []);
  const handleOpenSwitcher = useCallback(() => setRoute({ kind: "switcher" }), []);
  const handleOpenUpgradeHub = useCallback(() => setRoute({ kind: "upgrade_hub" }), []);
  const handleOpenSettings = useCallback(() => setRoute({ kind: "settings" }), []);
  const handleOpenDetail = useCallback((taskId: string) => {
    setRoute({ kind: "detail", taskId });
  }, []);
  const handleOpenCurrentDetail = useCallback(() => {
    if (currentWorkingTask) setRoute({ kind: "detail", taskId: currentWorkingTask.id });
  }, [currentWorkingTask]);
  const handleOpenCreateSubtask = useCallback((parentTaskId: string) => {
    setRoute({ kind: "create_subtask", parentTaskId });
  }, []);
  const handleOpenAgentFromDetail = useCallback(
    (targetAgentId: string, targetWorkspaceId: string) => {
      close();
      openAgentInMainPane(workspaceLayout, workspaceId, targetAgentId, targetWorkspaceId);
    },
    [close, workspaceId, workspaceLayout],
  );

  const handleOpenExplorer = useCallback(() => {
    close();
    try {
      openExplorerTasks(workspaceLayout);
    } catch {
      // 忽略暂不可用的布局
    }
  }, [close, workspaceLayout]);

  const handleSelectTask = useCallback(
    (task: HubTaskItem) => {
      if (task.agent && task.agent.id !== agentId) {
        close();
        openAgentInMainPane(workspaceLayout, workspaceId, task.agent.id, task.agent.workspaceId);
        return;
      }
      setRoute({ kind: "detail", taskId: task.id });
    },
    [agentId, close, workspaceId, workspaceLayout],
  );

  const handleCompleteCurrentTask = useCallback(() => {
    if (!snapshot || !currentWorkingTask || busy) return;
    const run = async () => {
      setBusy(true);
      try {
        const next = await updateTask({
          workspaceId: snapshot.hubId || snapshot.rootWorkspaceId,
          taskId: currentWorkingTask.id,
          status: "done",
        });
        publishHubSnapshot(next, { workspaceId, agentId });
        toast.show(`${currentWorkingTask.code} 已标记完成`, { variant: "success" });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    };
    void run();
  }, [agentId, busy, currentWorkingTask, snapshot, toast, updateTask, workspaceId]);

  const handleAdvanceTask = useCallback(
    (task: HubTaskItem) => {
      if (!snapshot || busy) return;
      const run = async () => {
        setBusy(true);
        try {
          const res = await advanceTask({
            workspaceId: snapshot.hubId || snapshot.rootWorkspaceId,
            taskId: task.id,
            agentId,
          });
          publishHubSnapshot(res.snapshot, { workspaceId, agentId });
          close();
          const targetComposer = composers[0];
          if (targetComposer) {
            targetComposer.setPrompt(res.promptText);
            void targetComposer.focus().catch(() => {});
          }
          toast.show(`已填入 ${task.code}，确认后回车即可开始推进`, { variant: "info" });
        } catch (err) {
          toast.error(err instanceof Error ? err.message : String(err));
        } finally {
          setBusy(false);
        }
      };
      void run();
    },
    [advanceTask, agentId, busy, close, composers, snapshot, toast, workspaceId],
  );

  const handleSubmitQuickTodo = useCallback(() => {
    if (!snapshot || busy) return;
    const trimmed = todoDraft.trim();
    if (!trimmed) {
      setAddingTodo(false);
      return;
    }
    const run = async () => {
      setBusy(true);
      try {
        const res = await createTask({
          workspaceId: snapshot.hubId || workspaceId,
          title: trimmed,
          status: "todo",
          agentId,
        });
        publishHubSnapshot(res.snapshot, { workspaceId, agentId });
        setTodoDraft("");
        setAddingTodo(false);
        setSelectedFilterTab("todo");
        toast.show(snapshot.mode === "todo" ? `已添加待办 ${res.code}` : `已添加任务 ${res.code}`, {
          variant: "success",
        });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    };
    void run();
  }, [agentId, busy, createTask, snapshot, toast, todoDraft, workspaceId]);

  const handleOpenCoordinator = useCallback(() => {
    if (!snapshot || busy) return;
    if (snapshot.coordinatorAgentId) {
      close();
      openAgentInMainPane(
        workspaceLayout,
        workspaceId,
        snapshot.coordinatorAgentId,
        resolveCoordinatorWorkspaceId(snapshot, workspaceId),
      );
      return;
    }
    const run = async () => {
      setBusy(true);
      try {
        const res = await openCoordinator({
          workspaceId: snapshot.hubId || snapshot.rootWorkspaceId,
        });
        publishHubSnapshot(res.snapshot);
        close();
        openAgentInMainPane(
          workspaceLayout,
          workspaceId,
          res.agentId,
          resolveCoordinatorWorkspaceId(res.snapshot, workspaceId),
        );
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    };
    void run();
  }, [busy, close, openCoordinator, snapshot, toast, workspaceId, workspaceLayout]);

  const handleStartAddTodo = useCallback(() => setAddingTodo((v) => !v), []);

  const detailTask = useMemo(
    () =>
      route.kind === "detail" && snapshot
        ? (snapshot.tasks.find((t) => t.id === route.taskId) ?? null)
        : null,
    [route, snapshot],
  );

  const detailIcon = useMemo(
    () =>
      detailTask ? (
        <Icon
          name={statusIconName(detailTask.status)}
          size={14}
          color={statusColor(theme, detailTask.status)}
        />
      ) : null,
    [detailTask, theme],
  );

  const settingsIcon = useMemo(
    () => <Icon name="SlidersHorizontal" size={14} color={theme.colors.foregroundMuted} />,
    [theme.colors.foregroundMuted],
  );

  const handleSubtaskBack = useCallback(() => {
    if (route.kind === "create_subtask") {
      setRoute({ kind: "detail", taskId: route.parentTaskId });
    } else {
      setRoute({ kind: "list" });
    }
  }, [route]);

  if (!snapshot) {
    return (
      <View style={themed.loadingBox}>
        <Text style={themed.mutedText}>正在读取任务状态…</Text>
      </View>
    );
  }

  const subPageStyle = layout.compact ? themed.subPageCompact : themed.subPageDesktop;

  if (route.kind === "detail" && detailTask) {
    return (
      <View style={subPageStyle}>
        <SubPageHeader
          title={`${detailTask.code} · ${detailTask.title}`}
          leadingIcon={detailIcon}
          theme={theme}
          themed={themed}
          onBack={handleBackToList}
        />
        <View style={styles.subPageBody}>
          <TaskDetailPane
            snapshot={snapshot}
            task={detailTask}
            theme={theme}
            currentAgentId={agentId}
            hideHeader
            transparentBackground
            onUpdated={publishHubSnapshot}
            onSelectTask={handleOpenDetail}
            onClose={handleBackToList}
            onOpenAgent={handleOpenAgentFromDetail}
            onCreateSubtask={handleOpenCreateSubtask}
            onAdvanceInCurrent={handleAdvanceTask}
          />
        </View>
      </View>
    );
  }

  if (route.kind === "upgrade_hub") {
    return (
      <InlineUpgradeToHubView
        snapshot={snapshot}
        workspaceId={workspaceId}
        agentId={agentId}
        theme={theme}
        themed={themed}
        onBack={handleBackToList}
        onUpgraded={handleBackToList}
      />
    );
  }

  if (route.kind === "switcher") {
    return (
      <InlineHubSwitcherView
        snapshot={snapshot}
        workspaceId={workspaceId}
        agentId={agentId}
        theme={theme}
        themed={themed}
        onBack={handleBackToList}
        onSwitched={handleBackToList}
        onLeft={close}
      />
    );
  }

  if (route.kind === "settings") {
    return (
      <View style={subPageStyle}>
        <SubPageHeader
          title="工作项配置"
          leadingIcon={settingsIcon}
          theme={theme}
          themed={themed}
          onBack={handleBackToList}
        />
        <ScrollView style={styles.subPageBody} contentContainerStyle={styles.settingsScroll}>
          <WorkspaceSettingsBody
            active
            snapshot={snapshot}
            theme={theme}
            onUpdated={publishHubSnapshot}
            onDone={handleBackToList}
          />
        </ScrollView>
      </View>
    );
  }

  if (route.kind === "create_subtask") {
    return (
      <InlineCreateSubtaskView
        snapshot={snapshot}
        parentTaskId={route.parentTaskId}
        theme={theme}
        themed={themed}
        onBack={handleSubtaskBack}
        onCreated={handleOpenDetail}
      />
    );
  }

  return (
    <PopoverListView
      snapshot={snapshot}
      agentId={agentId}
      currentWorkingTask={currentWorkingTask}
      isCoordinator={isCoordinator}
      filterTab={filterTab}
      filteredTasks={filteredTasks}
      addingTodo={addingTodo}
      todoDraft={todoDraft}
      busy={busy}
      theme={theme}
      themed={themed}
      onSelectFilter={setSelectedFilterTab}
      onOpenSwitcher={handleOpenSwitcher}
      onOpenUpgradeHub={handleOpenUpgradeHub}
      onOpenExplorer={handleOpenExplorer}
      onOpenSettings={handleOpenSettings}
      onOpenCurrentDetail={handleOpenCurrentDetail}
      onCompleteCurrentTask={handleCompleteCurrentTask}
      onSelectTask={handleSelectTask}
      onAdvanceTask={handleAdvanceTask}
      onOpenDetail={handleOpenDetail}
      onChangeTodoDraft={setTodoDraft}
      onSubmitQuickTodo={handleSubmitQuickTodo}
      onToggleAddTodo={handleStartAddTodo}
      onOpenCoordinator={handleOpenCoordinator}
    />
  );
}

function resolveTodoPillPresentation(
  summary: HubSummaryBadge | null,
  enabled: boolean,
): { icon: string; label: string } {
  if (!summary || !enabled) {
    return { icon: "ListTodo", label: "待办" };
  }
  if (summary.blockedCount > 0) {
    return { icon: "Ban", label: `待办 · ${summary.blockedCount} 阻塞中` };
  }
  if (summary.inProgressCount > 0) {
    return { icon: "ListTodo", label: `待办 · ${summary.inProgressCount} 进行中` };
  }
  if (summary.todoCount > 0) {
    return { icon: "ListTodo", label: `待办 · ${summary.todoCount} 待推进` };
  }
  if (summary.watchingCount > 0) {
    return { icon: "Eye", label: `待办 · ${summary.watchingCount} 观察中` };
  }
  return { icon: "ListTodo", label: "待办" };
}

function resolveCoordinatorPillPresentation(summary: HubSummaryBadge): {
  icon: string;
  label: string;
} {
  if (summary.blockedCount > 0) {
    return { icon: "Ban", label: `主对话 · ${summary.blockedCount} 阻塞中` };
  }
  if (summary.inProgressCount > 0) {
    return { icon: "Compass", label: `主对话 · ${summary.inProgressCount} 进行中` };
  }
  if (summary.todoCount > 0) {
    return { icon: "Compass", label: `主对话 · ${summary.todoCount} 待推进` };
  }
  if (summary.watchingCount > 0) {
    return { icon: "Compass", label: `主对话 · ${summary.watchingCount} 观察中` };
  }
  return { icon: "Compass", label: "主对话" };
}

function resolveHubSummaryPillPresentation(summary: HubSummaryBadge): {
  icon: string;
  label: string;
} {
  if (summary.blockedCount > 0) {
    return { icon: "Ban", label: `任务 · ${summary.blockedCount} 阻塞中` };
  }
  if (summary.inProgressCount > 0) {
    return { icon: "ListTodo", label: `任务 · ${summary.inProgressCount} 进行中` };
  }
  if (summary.todoCount > 0) {
    return { icon: "ListTodo", label: `任务 · ${summary.todoCount} 待推进` };
  }
  if (summary.watchingCount > 0) {
    return { icon: "Eye", label: `任务 · ${summary.watchingCount} 观察中` };
  }
  return { icon: "ListTodo", label: "任务协同" };
}

function resolvePillPresentation(
  snapshot: HubSnapshot | null,
  badge: HubSummaryBadge | null,
  agentId: string,
): { icon: string; label: string } {
  const effectiveEnabled = Boolean(badge?.enabled || snapshot?.enabled);
  const mode = snapshot?.mode ?? badge?.mode ?? "todo";
  if (!effectiveEnabled || mode === "todo") {
    return resolveTodoPillPresentation(snapshot?.summary ?? badge, effectiveEnabled);
  }

  const currentTask = findCurrentWorkingTask(snapshot, agentId);
  const isCoordinator = snapshot?.coordinatorAgentId === agentId;
  const summary = snapshot?.summary ?? badge!;

  if (currentTask) {
    if (currentTask.status === "blocked") {
      return { icon: "Ban", label: `${currentTask.code} · 阻塞中` };
    }
    if (summary.blockedCount > 0) {
      return { icon: "Ban", label: `${currentTask.code} · ${summary.blockedCount} 阻塞中` };
    }
    if (summary.todoCount > 0) {
      return {
        icon: statusIconName(currentTask.status),
        label: `${currentTask.code} · ${summary.todoCount} 待推进`,
      };
    }
    return {
      icon: statusIconName(currentTask.status),
      label: `${currentTask.code} · ${TASK_STATUS_LABEL[currentTask.status]}`,
    };
  }

  if (isCoordinator) {
    return resolveCoordinatorPillPresentation(summary);
  }

  return resolveHubSummaryPillPresentation(summary);
}

function BlockedPillIcon({ size, color }: PluginIconProps): ReactElement {
  return <Icon name="Ban" size={size} color={color} />;
}

export function HubComposerPill({
  workspaceId,
  agentId,
  openPopover,
}: PluginComposerPillItemProps): ReactElement | null {
  const badge = useHubBadge(workspaceId, agentId);
  const snapshot = useHubSnapshot(workspaceId, Boolean(badge?.enabled), agentId);

  const handlePress = useCallback(() => {
    openPopover(HubComposerPopover);
  }, [openPopover]);

  const { icon, label } = resolvePillPresentation(snapshot, badge, agentId);
  const isTodoMode = !badge?.enabled || (snapshot?.mode ?? badge.mode) === "todo";
  return (
    <ComposerPill
      icon={icon === "Ban" ? BlockedPillIcon : icon}
      label={label}
      title={isTodoMode ? "查看、新建与推进当前对话待办" : "查看、筛选与推进工作空间任务"}
      onPress={handlePress}
    />
  );
}

const styles = StyleSheet.create({
  titlePickerCol: {
    flex: 1,
    gap: 1,
  },
  titlePickerRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
  },
  switcherList: {
    maxHeight: 200,
  },
  switcherListContent: {
    gap: 6,
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
  },
  currentCardMain: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  filterRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    flexWrap: "wrap",
  },
  taskList: {
    maxHeight: 240,
  },
  taskListContent: {
    gap: 2,
  },
  rowBody: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  rowTextCol: {
    flex: 1,
    gap: 1,
  },
  chevronBtn: {
    width: 20,
    height: 20,
    alignItems: "center",
    justifyContent: "center",
  },
  quickAddRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  subPageBody: {
    flex: 1,
    minHeight: 0,
  },
  settingsScroll: {
    padding: 14,
  },
  subtaskForm: {
    gap: 8,
  },
  subtaskActions: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: 8,
    paddingTop: 4,
  },
});
