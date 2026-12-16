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
  createTaskRpc,
  openOrCreateCoordinatorRpc,
  updateTaskRpc,
} from "../shared/rpc.js";
import {
  TASK_STATUS_LABEL,
  TASK_STATUS_ORDER,
  type HubSnapshot,
  type HubSummaryBadge,
  type HubTaskItem,
} from "../shared/schema.js";
import { publishHubSnapshot, useHubBadge, useHubSnapshot } from "./hub-store.js";
import { TaskDetailPane } from "./task-detail.js";
import { WorkspaceSettingsBody } from "./task-modals.js";
import {
  codeColumnMinWidth,
  openAgentInMainPane,
  openExplorerTasks,
  statusColor,
  statusIconName,
  withAlpha,
} from "./theme.js";

type FilterTab = "active" | "todo" | "attention" | "done";

type PopoverRoute =
  | { kind: "list" }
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
      (task) => task.status !== "done" && task.status !== "todo" && task.agent?.id === agentId,
    ) ?? null
  );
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
  if (task.status === "todo" && !ownedByOther) {
    middleTrailing = (
      <Pressable
        accessibilityRole="button"
        disabled={busy}
        onPress={handleAdvance}
        hitSlop={4}
        style={themed.advanceBtn}
      >
        <Text style={themed.advanceBtnText}>推进</Text>
      </Pressable>
    );
  } else if (task.status === "todo" && ownedByOther) {
    middleTrailing = <Icon name="ArrowUpRight" size={13} color={theme.colors.foregroundMuted} />;
  } else if (isCurrentWorking) {
    middleTrailing = <Text style={themed.currentTag}>当前</Text>;
  } else if (task.hasRunningAgent) {
    middleTrailing = <View style={themed.liveDot} />;
  }

  let subline: ReactElement | null = null;
  if (task.blockerNote) {
    subline = (
      <Text numberOfLines={1} style={themed.taskNote}>
        {task.blockerNote}
      </Text>
    );
  } else if (ownedByOther && primaryOwner) {
    const ownerLabel =
      primaryOwner.isExternal && primaryOwner.workspaceTitle
        ? `跨区 · ${primaryOwner.workspaceTitle} · ${primaryOwner.title}`
        : `来自 · ${primaryOwner.title}`;
    subline = (
      <Text numberOfLines={1} style={themed.taskOwnerNote}>
        {ownerLabel}
      </Text>
    );
  }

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
  const sorted = [...tasks].sort(
    (a, b) => TASK_STATUS_ORDER.indexOf(a.status) - TASK_STATUS_ORDER.indexOf(b.status),
  );
  if (tab === "todo") return sorted.filter((t) => t.status === "todo");
  if (tab === "attention") {
    return sorted.filter((t) => t.status === "needs_decision" || t.status === "blocked");
  }
  if (tab === "done") return sorted.filter((t) => t.status === "done");
  return sorted.filter((t) => t.status !== "done");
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
  const { activeTotal, todoCount, needsDecisionCount, blockedCount, doneCount } = snapshot.summary;
  const attentionCount = needsDecisionCount + blockedCount;
  const quickAddDisabled = busy || !todoDraft.trim();

  return (
    <View style={themed.popoverBox}>
      <View style={themed.header}>
        <View style={styles.rowTextCol}>
          <Text numberOfLines={1} style={themed.title}>
            {snapshot.title}
          </Text>
          <Text numberOfLines={1} style={themed.mutedText}>
            {snapshot.summary.compactLabel || "暂无任务"}
          </Text>
        </View>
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
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="工作空间配置"
            onPress={onOpenSettings}
            hitSlop={4}
            style={themed.headerIconBtn}
          >
            <Icon name="Settings" size={14} color={theme.colors.foregroundMuted} />
          </Pressable>
        </View>
      </View>

      {snapshot.goal ? (
        <Pressable accessibilityRole="button" onPress={onOpenSettings}>
          <Text numberOfLines={4} style={themed.overviewText}>
            {snapshot.goal}
          </Text>
        </Pressable>
      ) : null}
      {!snapshot.goal && snapshot.summaryGenerating ? (
        <Text style={themed.overviewText}>正在自动生成工作区概览…</Text>
      ) : null}

      <CurrentAgentStrip
        currentWorkingTask={currentWorkingTask}
        isCoordinator={isCoordinator}
        busy={busy}
        theme={theme}
        themed={themed}
        onOpenCurrentDetail={onOpenCurrentDetail}
        onCompleteCurrentTask={onCompleteCurrentTask}
      />

      <View style={styles.filterRow}>
        <FilterChip
          value="active"
          label={activeTotal > 0 ? `活跃 ${activeTotal}` : "活跃"}
          active={filterTab === "active"}
          themed={themed}
          onSelect={onSelectFilter}
        />
        <FilterChip
          value="todo"
          label={todoCount > 0 ? `待办 ${todoCount}` : "待办"}
          active={filterTab === "todo"}
          themed={themed}
          onSelect={onSelectFilter}
        />
        <FilterChip
          value="attention"
          label={attentionCount > 0 ? `待拍板 ${attentionCount}` : "待拍板"}
          active={filterTab === "attention"}
          themed={themed}
          onSelect={onSelectFilter}
        />
        <FilterChip
          value="done"
          label={doneCount > 0 ? `已完成 ${doneCount}` : "已完成"}
          active={filterTab === "done"}
          themed={themed}
          onSelect={onSelectFilter}
        />
      </View>

      {filteredTasks.length === 0 ? (
        <Text style={themed.emptyListText}>当前筛选下暂无任务</Text>
      ) : (
        <ScrollView style={styles.taskList} contentContainerStyle={styles.taskListContent}>
          {filteredTasks.map((task) => (
            <PopoverTaskRow
              key={task.id}
              task={task}
              agentId={agentId}
              isCurrentWorking={task.id === currentWorkingTask?.id}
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

      {addingTodo ? (
        <View style={styles.quickAddRow}>
          <TextInput
            value={todoDraft}
            onChangeText={onChangeTodoDraft}
            onSubmitEditing={onSubmitQuickTodo}
            placeholder="输入待办事项，回车添加…"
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

      <View style={themed.footer}>
        <Pressable accessibilityRole="button" onPress={onToggleAddTodo} style={themed.footerGhost}>
          <Icon name="Plus" size={13} color={theme.colors.foregroundMuted} />
          <Text style={themed.footerGhostText}>{addingTodo ? "收起输入" : "新建待办"}</Text>
        </Pressable>
        {!isCoordinator ? (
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
        ) : null}
      </View>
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
  const [filterTab, setFilterTab] = useState<FilterTab>("active");
  const [addingTodo, setAddingTodo] = useState(false);
  const [todoDraft, setTodoDraft] = useState("");
  const [busy, setBusy] = useState(false);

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
          workspaceId: snapshot.rootWorkspaceId,
          taskId: currentWorkingTask.id,
          status: "done",
        });
        publishHubSnapshot(next);
        toast.show(`${currentWorkingTask.code} 已标记完成`, { variant: "success" });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    };
    void run();
  }, [busy, currentWorkingTask, snapshot, toast, updateTask]);

  const handleAdvanceTask = useCallback(
    (task: HubTaskItem) => {
      if (!snapshot || busy) return;
      const run = async () => {
        setBusy(true);
        try {
          const res = await advanceTask({
            workspaceId: snapshot.rootWorkspaceId,
            taskId: task.id,
            agentId,
          });
          publishHubSnapshot(res.snapshot);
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
    [advanceTask, agentId, busy, close, composers, snapshot, toast],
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
          workspaceId: snapshot.rootWorkspaceId,
          title: trimmed,
          status: "todo",
          agentId,
        });
        publishHubSnapshot(res.snapshot);
        setTodoDraft("");
        setAddingTodo(false);
        setFilterTab("todo");
        toast.show(`已添加待办 ${res.code}`, { variant: "success" });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    };
    void run();
  }, [agentId, busy, createTask, snapshot, toast, todoDraft]);

  const handleOpenCoordinator = useCallback(() => {
    if (!snapshot || busy) return;
    if (snapshot.coordinatorAgentId) {
      close();
      openAgentInMainPane(
        workspaceLayout,
        workspaceId,
        snapshot.coordinatorAgentId,
        snapshot.rootWorkspaceId,
      );
      return;
    }
    const run = async () => {
      setBusy(true);
      try {
        const res = await openCoordinator({ workspaceId: snapshot.rootWorkspaceId });
        publishHubSnapshot(res.snapshot);
        close();
        openAgentInMainPane(workspaceLayout, workspaceId, res.agentId, snapshot.rootWorkspaceId);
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

  if (route.kind === "settings") {
    return (
      <View style={subPageStyle}>
        <SubPageHeader
          title="工作空间配置"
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
      onSelectFilter={setFilterTab}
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

function resolvePillPresentation(
  snapshot: HubSnapshot | null,
  badge: HubSummaryBadge,
  agentId: string,
): { icon: string; label: string } {
  const currentTask = findCurrentWorkingTask(snapshot, agentId);
  const isCoordinator = snapshot?.coordinatorAgentId === agentId;
  const summary = snapshot?.summary ?? badge;

  if (currentTask) {
    if (currentTask.status === "blocked") {
      return { icon: "Ban", label: `${currentTask.code} · 阻塞` };
    }
    if (currentTask.status === "needs_decision") {
      return { icon: "HelpCircle", label: `${currentTask.code} · 待拍板` };
    }
    if (summary.needsDecisionCount > 0) {
      return {
        icon: "HelpCircle",
        label: `${currentTask.code} · ${summary.needsDecisionCount} 待拍板`,
      };
    }
    if (summary.blockedCount > 0) {
      return { icon: "Ban", label: `${currentTask.code} · ${summary.blockedCount} 阻塞` };
    }
    if (summary.todoCount > 0) {
      return {
        icon: statusIconName(currentTask.status),
        label: `${currentTask.code} · 余 ${summary.todoCount} 待办`,
      };
    }
    return {
      icon: statusIconName(currentTask.status),
      label: `${currentTask.code} · ${TASK_STATUS_LABEL[currentTask.status]}`,
    };
  }

  if (isCoordinator) {
    if (summary.needsDecisionCount > 0) {
      return { icon: "HelpCircle", label: `主对话 · ${summary.needsDecisionCount} 待拍板` };
    }
    if (summary.todoCount > 0) {
      return { icon: "Compass", label: `主对话 · ${summary.todoCount} 待办` };
    }
    if (summary.inProgressCount > 0) {
      return { icon: "Compass", label: `主对话 · ${summary.inProgressCount} 进行中` };
    }
    return { icon: "Compass", label: "主对话" };
  }

  if (summary.needsDecisionCount > 0) {
    return { icon: "HelpCircle", label: `任务 · ${summary.needsDecisionCount} 待拍板` };
  }
  if (summary.blockedCount > 0) {
    return { icon: "Ban", label: `任务 · ${summary.blockedCount} 阻塞` };
  }
  if (summary.todoCount > 0) {
    return { icon: "ListTodo", label: `待办 ${summary.todoCount}` };
  }
  if (summary.inProgressCount > 0) {
    return { icon: "ListTodo", label: `任务 · ${summary.inProgressCount} 进行中` };
  }
  return { icon: "ListTodo", label: "任务协同" };
}

function WarningPillIcon({ size, color }: PluginIconProps): ReactElement {
  return <Icon name="HelpCircle" size={size} color={color} />;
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

  if (!badge || !badge.enabled) {
    return null;
  }
  if (snapshot && !snapshot.enabled) {
    return null;
  }

  const { icon, label } = resolvePillPresentation(snapshot, badge, agentId);
  return (
    <ComposerPill
      icon={icon === "HelpCircle" ? WarningPillIcon : icon}
      label={label}
      title="查看、筛选与推进工作空间待办"
      onPress={handlePress}
    />
  );
}

const styles = StyleSheet.create({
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
