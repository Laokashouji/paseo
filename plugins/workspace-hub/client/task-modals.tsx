import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, Modal, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useState, type ReactElement } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  attachWorkspaceRpc,
  createTaskRpc,
  detachWorkspaceRpc,
  linkAgentRpc,
  listLinkableAgentsRpc,
  listLinkableWorkspacesRpc,
  setHubEnabledRpc,
  unlinkAgentRpc,
  updateBriefRpc,
} from "../shared/rpc.js";
import {
  TASK_STATUS_LABEL,
  type HubSnapshot,
  type HubTaskItem,
  type HubWorkspaceMember,
  type LinkableAgent,
  type LinkableWorkspace,
  type LinkedAgentInfo,
  type TaskStatus,
} from "../shared/schema.js";
import { statusColor, withAlpha } from "./theme.js";

const INITIAL_CREATE_STATUSES: readonly TaskStatus[] = [
  "todo",
  "in_progress",
  "needs_decision",
  "blocked",
];

function createThemedStyles(theme: PluginTheme) {
  const border = theme.colors.border;
  const fg = theme.colors.foreground;
  const muted = theme.colors.foregroundMuted;
  const accent = theme.colors.accent;
  const danger = theme.colors.statusDanger;

  const statusDots: Record<
    TaskStatus,
    { width: number; height: number; borderRadius: number; backgroundColor: string }
  > = {
    in_progress: {
      width: 7,
      height: 7,
      borderRadius: 4,
      backgroundColor: statusColor(theme, "in_progress"),
    },
    needs_decision: {
      width: 7,
      height: 7,
      borderRadius: 4,
      backgroundColor: statusColor(theme, "needs_decision"),
    },
    blocked: {
      width: 7,
      height: 7,
      borderRadius: 4,
      backgroundColor: statusColor(theme, "blocked"),
    },
    todo: { width: 7, height: 7, borderRadius: 4, backgroundColor: statusColor(theme, "todo") },
    done: { width: 7, height: 7, borderRadius: 4, backgroundColor: statusColor(theme, "done") },
  };

  const statusActiveChips: Record<TaskStatus, object> = {
    in_progress: {
      borderColor: statusColor(theme, "in_progress"),
      backgroundColor: withAlpha(statusColor(theme, "in_progress"), 0.14),
    },
    needs_decision: {
      borderColor: statusColor(theme, "needs_decision"),
      backgroundColor: withAlpha(statusColor(theme, "needs_decision"), 0.14),
    },
    blocked: {
      borderColor: statusColor(theme, "blocked"),
      backgroundColor: withAlpha(statusColor(theme, "blocked"), 0.14),
    },
    todo: {
      borderColor: statusColor(theme, "todo"),
      backgroundColor: withAlpha(statusColor(theme, "todo"), 0.14),
    },
    done: {
      borderColor: statusColor(theme, "done"),
      backgroundColor: withAlpha(statusColor(theme, "done"), 0.14),
    },
  };

  return {
    statusDots: StyleSheet.create(statusDots),
    statusActiveChips: StyleSheet.create({
      in_progress: { ...chipBase, ...statusActiveChips.in_progress },
      needs_decision: { ...chipBase, ...statusActiveChips.needs_decision },
      blocked: { ...chipBase, ...statusActiveChips.blocked },
      todo: { ...chipBase, ...statusActiveChips.todo },
      done: { ...chipBase, ...statusActiveChips.done },
    }),
    styles: StyleSheet.create({
      label: { fontSize: 12, fontWeight: "500", color: muted },
      input: {
        borderWidth: 1,
        borderRadius: 6,
        paddingHorizontal: 10,
        paddingVertical: 8,
        fontSize: 13,
        color: fg,
        borderColor: border,
        backgroundColor: theme.colors.surface0,
      },
      inputSpaced: {
        borderWidth: 1,
        borderRadius: 6,
        paddingHorizontal: 10,
        paddingVertical: 8,
        fontSize: 13,
        color: fg,
        borderColor: border,
        backgroundColor: theme.colors.surface0,
        marginTop: 6,
      },
      textarea: {
        borderWidth: 1,
        borderRadius: 6,
        paddingHorizontal: 10,
        paddingVertical: 8,
        fontSize: 13,
        minHeight: 72,
        color: fg,
        borderColor: border,
        backgroundColor: theme.colors.surface0,
      },
      chipIdle: {
        ...chipBase,
        borderColor: border,
        backgroundColor: theme.colors.surface1,
      },
      chipAccentActive: {
        ...chipBase,
        borderColor: accent,
        backgroundColor: withAlpha(accent, 0.14),
      },
      chipDangerActive: {
        ...chipBase,
        borderColor: danger,
        backgroundColor: withAlpha(danger, 0.14),
      },
      chipTextIdle: { fontSize: 12, fontWeight: "500", color: muted, maxWidth: 200 },
      chipTextActive: { fontSize: 12, fontWeight: "500", color: fg, maxWidth: 200 },
      launchBox: {
        borderWidth: 1,
        borderRadius: 8,
        padding: 12,
        gap: 10,
        borderColor: border,
        backgroundColor: theme.colors.surface1,
      },
      subLaunch: { borderTopWidth: 1, borderTopColor: border, paddingTop: 10, gap: 10 },
      checkboxIdle: {
        width: 18,
        height: 18,
        borderRadius: 4,
        borderWidth: 1.5,
        alignItems: "center",
        justifyContent: "center",
        marginTop: 1,
        borderColor: border,
        backgroundColor: "transparent",
      },
      checkboxChecked: {
        width: 18,
        height: 18,
        borderRadius: 4,
        borderWidth: 1.5,
        alignItems: "center",
        justifyContent: "center",
        marginTop: 1,
        borderColor: accent,
        backgroundColor: accent,
      },
      toggleTitle: { fontSize: 13, fontWeight: "500", color: fg },
      toggleHint: { fontSize: 12, lineHeight: 17, color: muted },
      sectionBox: { borderWidth: 1, borderRadius: 8, padding: 12, gap: 8, borderColor: border },
      dangerBox: {
        borderWidth: 1,
        borderRadius: 8,
        padding: 12,
        gap: 8,
        borderColor: withAlpha(danger, 0.35),
        backgroundColor: withAlpha(danger, 0.04),
      },
      sectionTitle: { fontSize: 13, fontWeight: "600", color: fg },
      memberRow: {
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingTop: 8,
        borderTopWidth: 1,
        borderTopColor: border,
      },
      miniBtnMuted: {
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: border,
      },
      miniBtnAccent: {
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: accent,
        backgroundColor: withAlpha(accent, 0.1),
      },
      miniBtnDangerOutline: {
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: danger,
      },
      miniBtnDangerSolid: {
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: danger,
        backgroundColor: danger,
      },
      miniBtnTextMuted: { fontSize: 12, fontWeight: "500", color: muted },
      miniBtnTextAccent: { fontSize: 12, fontWeight: "500", color: accent },
      miniBtnTextDanger: { fontSize: 12, fontWeight: "500", color: danger },
      miniBtnTextOnSolid: { fontSize: 12, fontWeight: "500", color: theme.colors.accentForeground },
      primaryBtn: {
        paddingHorizontal: 14,
        paddingVertical: 8,
        borderRadius: 6,
        backgroundColor: accent,
      },
      primaryBtnDisabled: {
        paddingHorizontal: 14,
        paddingVertical: 8,
        borderRadius: 6,
        backgroundColor: accent,
        opacity: 0.5,
      },
      secondaryBtn: {
        paddingHorizontal: 14,
        paddingVertical: 8,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: border,
        backgroundColor: theme.colors.surface1,
      },
      primaryBtnText: { fontSize: 13, fontWeight: "500", color: theme.colors.accentForeground },
      secondaryBtnText: { fontSize: 13, fontWeight: "500", color: fg },
    }),
  };
}

const chipBase = {
  flexDirection: "row" as const,
  alignItems: "center" as const,
  gap: 6,
  paddingHorizontal: 9,
  paddingVertical: 5,
  borderRadius: 6,
  borderWidth: 1,
};

type ThemedBundle = ReturnType<typeof createThemedStyles>;

function StatusOptionChip({
  status,
  active,
  themed,
  onSelect,
}: {
  status: TaskStatus;
  active: boolean;
  themed: ThemedBundle;
  onSelect: (status: TaskStatus) => void;
}): ReactElement {
  const handlePress = useCallback(() => onSelect(status), [onSelect, status]);
  return (
    <Pressable
      accessibilityRole="button"
      onPress={handlePress}
      style={active ? themed.statusActiveChips[status] : themed.styles.chipIdle}
    >
      <View style={themed.statusDots[status]} />
      <Text style={active ? themed.styles.chipTextActive : themed.styles.chipTextIdle}>
        {TASK_STATUS_LABEL[status]}
      </Text>
    </Pressable>
  );
}

function TaskChoiceChip({
  task,
  active,
  dangerTone,
  themed,
  onSelect,
}: {
  task: HubTaskItem;
  active: boolean;
  dangerTone?: boolean;
  themed: ThemedBundle;
  onSelect: (taskId: string) => void;
}): ReactElement {
  const handlePress = useCallback(() => onSelect(task.id), [onSelect, task.id]);
  let chipStyle = themed.styles.chipIdle;
  if (active) {
    chipStyle = dangerTone ? themed.styles.chipDangerActive : themed.styles.chipAccentActive;
  }
  return (
    <Pressable accessibilityRole="button" onPress={handlePress} style={chipStyle}>
      <Text
        numberOfLines={1}
        style={active ? themed.styles.chipTextActive : themed.styles.chipTextIdle}
      >
        {task.code} {task.title}
      </Text>
    </Pressable>
  );
}

function LinkedMemberRow({
  ws,
  busy,
  themed,
  onDetach,
}: {
  ws: HubWorkspaceMember;
  busy: boolean;
  themed: ThemedBundle;
  onDetach: (workspaceId: string) => void;
}): ReactElement {
  const handlePress = useCallback(() => onDetach(ws.id), [onDetach, ws.id]);
  return (
    <View style={themed.styles.memberRow}>
      <View style={styles.flexCol}>
        <Text numberOfLines={1} style={themed.styles.toggleTitle}>
          {ws.title}
        </Text>
        <Text numberOfLines={1} style={themed.styles.toggleHint}>
          {ws.branch ? `${ws.branch} · ` : ""}
          {ws.readinessLabel}
        </Text>
      </View>
      <Pressable
        accessibilityRole="button"
        disabled={busy}
        onPress={handlePress}
        style={themed.styles.miniBtnMuted}
      >
        <Text style={themed.styles.miniBtnTextMuted}>取消关联</Text>
      </Pressable>
    </View>
  );
}

function LinkableRow({
  ws,
  busy,
  themed,
  onAttach,
}: {
  ws: LinkableWorkspace;
  busy: boolean;
  themed: ThemedBundle;
  onAttach: (workspaceId: string) => void;
}): ReactElement {
  const handlePress = useCallback(() => onAttach(ws.id), [onAttach, ws.id]);
  return (
    <View style={themed.styles.memberRow}>
      <View style={styles.flexCol}>
        <Text numberOfLines={1} style={themed.styles.toggleTitle}>
          {ws.title}
        </Text>
        <Text numberOfLines={1} style={themed.styles.toggleHint}>
          {ws.branch ?? ws.cwd}
        </Text>
      </View>
      <Pressable
        accessibilityRole="button"
        disabled={busy}
        onPress={handlePress}
        style={themed.styles.miniBtnAccent}
      >
        <Text style={themed.styles.miniBtnTextAccent}>关联</Text>
      </Pressable>
    </View>
  );
}

function LinkedExternalAgentRow({
  agent,
  busy,
  themed,
  onUnlink,
}: {
  agent: LinkedAgentInfo;
  busy: boolean;
  themed: ThemedBundle;
  onUnlink: (agentId: string) => void;
}): ReactElement {
  const handlePress = useCallback(() => onUnlink(agent.id), [agent.id, onUnlink]);
  return (
    <View style={themed.styles.memberRow}>
      <View style={styles.flexCol}>
        <Text numberOfLines={1} style={themed.styles.toggleTitle}>
          {agent.title}
        </Text>
        <Text numberOfLines={1} style={themed.styles.toggleHint}>
          {agent.workspaceTitle ? `${agent.workspaceTitle} · ` : ""}
          {agent.provider}
        </Text>
      </View>
      <Pressable
        accessibilityRole="button"
        disabled={busy}
        onPress={handlePress}
        style={themed.styles.miniBtnMuted}
      >
        <Text style={themed.styles.miniBtnTextMuted}>移出</Text>
      </Pressable>
    </View>
  );
}

function LinkableAgentRow({
  agent,
  busy,
  themed,
  onLink,
}: {
  agent: LinkableAgent;
  busy: boolean;
  themed: ThemedBundle;
  onLink: (agentId: string) => void;
}): ReactElement {
  const handlePress = useCallback(() => onLink(agent.id), [agent.id, onLink]);
  return (
    <View style={themed.styles.memberRow}>
      <View style={styles.flexCol}>
        <Text numberOfLines={1} style={themed.styles.toggleTitle}>
          {agent.title}
        </Text>
        <Text numberOfLines={1} style={themed.styles.toggleHint}>
          {agent.workspaceTitle} · {agent.provider}
        </Text>
      </View>
      <Pressable
        accessibilityRole="button"
        disabled={busy}
        onPress={handlePress}
        style={themed.styles.miniBtnAccent}
      >
        <Text style={themed.styles.miniBtnTextAccent}>拉入</Text>
      </Pressable>
    </View>
  );
}

function LinkedAgentsSettingsSection({
  active,
  snapshot,
  busy,
  theme,
  themed,
  onUpdated,
}: {
  active: boolean;
  snapshot: HubSnapshot;
  busy: boolean;
  theme: PluginTheme;
  themed: ThemedBundle;
  onUpdated: (snapshot: HubSnapshot) => void;
}): ReactElement {
  const toast = useToast();
  const listLinkableAgents = useRpc(listLinkableAgentsRpc);
  const linkAgent = useRpc(linkAgentRpc);
  const unlinkAgent = useRpc(unlinkAgentRpc);

  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(false);
  const [candidates, setCandidates] = useState<LinkableAgent[]>([]);
  const [mutating, setMutating] = useState(false);

  const linkedExternals = useMemo(
    () => snapshot.activeAgents.filter((a) => a.isExternal),
    [snapshot.activeAgents],
  );

  useEffect(() => {
    if (!active) return;
    let mounted = true;
    setLoading(true);
    const timer = setTimeout(() => {
      const load = async () => {
        try {
          const res = await listLinkableAgents({
            rootWorkspaceId: snapshot.rootWorkspaceId,
            query: query.trim() || undefined,
          });
          if (mounted) setCandidates(res.agents);
        } catch {
          if (mounted) setCandidates([]);
        } finally {
          if (mounted) setLoading(false);
        }
      };
      void load();
    }, 120);
    return () => {
      mounted = false;
      clearTimeout(timer);
    };
  }, [active, listLinkableAgents, query, snapshot.rootWorkspaceId, linkedExternals.length]);

  const handleLink = useCallback(
    (agentId: string) => {
      const run = async () => {
        setMutating(true);
        try {
          const next = await linkAgent({ rootWorkspaceId: snapshot.rootWorkspaceId, agentId });
          onUpdated(next);
          setCandidates((prev) => prev.filter((item) => item.id !== agentId));
          toast.show("已拉入跨区对话，后续自动同步任务状态", { variant: "success" });
        } catch (err) {
          toast.error(err instanceof Error ? err.message : String(err));
        } finally {
          setMutating(false);
        }
      };
      void run();
    },
    [linkAgent, onUpdated, snapshot.rootWorkspaceId, toast],
  );

  const handleUnlink = useCallback(
    (agentId: string) => {
      const run = async () => {
        setMutating(true);
        try {
          const next = await unlinkAgent({ rootWorkspaceId: snapshot.rootWorkspaceId, agentId });
          onUpdated(next);
          toast.show("已移出跨区对话", { variant: "info" });
        } catch (err) {
          toast.error(err instanceof Error ? err.message : String(err));
        } finally {
          setMutating(false);
        }
      };
      void run();
    },
    [onUpdated, snapshot.rootWorkspaceId, toast, unlinkAgent],
  );

  const disabled = busy || mutating;
  let candidateList: ReactElement | null = null;
  if (loading) {
    candidateList = <Text style={themed.styles.toggleHint}>正在查找其他工作区活跃对话…</Text>;
  } else if (candidates.length > 0) {
    candidateList = (
      <View style={styles.linkableBlock}>
        {candidates.slice(0, 8).map((cand) => (
          <LinkableAgentRow
            key={cand.id}
            agent={cand}
            busy={disabled}
            themed={themed}
            onLink={handleLink}
          />
        ))}
      </View>
    );
  } else if (query.trim()) {
    candidateList = <Text style={themed.styles.toggleHint}>没有匹配的其他工作区对话</Text>;
  }

  return (
    <View style={themed.styles.sectionBox}>
      <Text style={themed.styles.sectionTitle}>跨区关联对话</Text>
      {linkedExternals.length === 0 ? (
        <Text style={themed.styles.toggleHint}>
          可从其他工作区单独拉入相关对话一起统筹，不会混入对方的其余对话。
        </Text>
      ) : (
        linkedExternals.map((agent) => (
          <LinkedExternalAgentRow
            key={agent.id}
            agent={agent}
            busy={disabled}
            themed={themed}
            onUnlink={handleUnlink}
          />
        ))
      )}
      <TextInput
        value={query}
        onChangeText={setQuery}
        placeholder="搜索其他工作区对话名、工作区或编号拉入…"
        placeholderTextColor={theme.colors.foregroundMuted}
        style={themed.styles.inputSpaced}
      />
      {candidateList}
    </View>
  );
}

interface CreateTaskModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  snapshot: HubSnapshot;
  theme: PluginTheme;
  defaultParentTaskId?: string | null;
  onCreated: (result: {
    snapshot: HubSnapshot;
    taskId: string;
    agentId: string | null;
    workspaceId: string | null;
  }) => void;
}

export function CreateTaskModal({
  open,
  onOpenChange,
  snapshot,
  theme,
  defaultParentTaskId = null,
  onCreated,
}: CreateTaskModalProps): ReactElement {
  const toast = useToast();
  const createTask = useRpc(createTaskRpc);
  const themed = useMemo(() => createThemedStyles(theme), [theme]);
  const modalIcon = useMemo(
    () => <Icon name="Plus" size={16} color={theme.colors.foreground} />,
    [theme.colors.foreground],
  );

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [status, setStatus] = useState<TaskStatus>("todo");
  const [parentTaskId, setParentTaskId] = useState<string | null>(defaultParentTaskId);
  const [blockedBy, setBlockedBy] = useState<string[]>([]);
  const [blockerNote, setBlockerNote] = useState("");
  const [spawnAgent, setSpawnAgent] = useState(false);
  const [isolateWorktree, setIsolateWorktree] = useState(false);
  const [branch, setBranch] = useState("");
  const [prompt, setPrompt] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    setTitle("");
    setDescription("");
    setStatus("todo");
    setParentTaskId(defaultParentTaskId);
    setBlockedBy([]);
    setBlockerNote("");
    setSpawnAgent(false);
    setIsolateWorktree(false);
    setBranch("");
    setPrompt("");
    setSubmitting(false);
  }, [open, defaultParentTaskId]);

  const topLevelTasks = useMemo(
    () => snapshot.tasks.filter((task) => !task.parentTaskId),
    [snapshot.tasks],
  );
  const dependencyCandidates = useMemo(
    () => snapshot.tasks.filter((task) => task.status !== "done"),
    [snapshot.tasks],
  );
  const isGitRepo = useMemo(
    () => snapshot.workspaces.some((ws) => ws.readiness !== "non_git"),
    [snapshot.workspaces],
  );

  const clearParent = useCallback(() => setParentTaskId(null), []);
  const toggleBlockedBy = useCallback((taskId: string) => {
    setBlockedBy((prev) =>
      prev.includes(taskId) ? prev.filter((id) => id !== taskId) : [...prev, taskId],
    );
  }, []);
  const toggleSpawnAgent = useCallback(() => setSpawnAgent((prev) => !prev), []);
  const toggleIsolateWorktree = useCallback(() => setIsolateWorktree((prev) => !prev), []);
  const handleCancel = useCallback(() => onOpenChange(false), [onOpenChange]);

  const handleSubmit = useCallback(() => {
    const trimmedTitle = title.trim();
    if (!trimmedTitle) {
      toast.error("请输入任务标题");
      return;
    }
    const run = async () => {
      setSubmitting(true);
      try {
        const effectiveStatus: TaskStatus =
          spawnAgent && status === "todo" ? "in_progress" : status;
        const result = await createTask({
          workspaceId: snapshot.rootWorkspaceId,
          title: trimmedTitle,
          description: description.trim() || undefined,
          status: effectiveStatus,
          parentTaskId,
          blockedBy: blockedBy.length > 0 ? blockedBy : undefined,
          blockerNote: blockerNote.trim() || undefined,
          spawnAgent,
          isolateWorktree: spawnAgent ? isolateWorktree : false,
          branch: spawnAgent && isolateWorktree && branch.trim() ? branch.trim() : undefined,
          prompt: spawnAgent && prompt.trim() ? prompt.trim() : undefined,
        });
        onOpenChange(false);
        onCreated({
          snapshot: result.snapshot,
          taskId: result.taskId,
          agentId: result.agentId,
          workspaceId: result.workspaceId,
        });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setSubmitting(false);
      }
    };
    void run();
  }, [
    blockedBy,
    blockerNote,
    branch,
    createTask,
    description,
    isolateWorktree,
    onCreated,
    onOpenChange,
    parentTaskId,
    prompt,
    snapshot.rootWorkspaceId,
    spawnAgent,
    status,
    title,
    toast,
  ]);

  const spawnCheckState = useMemo(() => ({ checked: spawnAgent }), [spawnAgent]);
  const isolateCheckState = useMemo(() => ({ checked: isolateWorktree }), [isolateWorktree]);
  const submitDisabled = submitting || !title.trim();
  let submitLabel = "创建任务";
  if (submitting) submitLabel = "创建中…";
  else if (spawnAgent) submitLabel = "创建并开启对话";

  return (
    <Modal open={open} onOpenChange={onOpenChange} title="新建任务" icon={modalIcon}>
      <Modal.Content>
        <View style={styles.field}>
          <Text style={themed.styles.label}>标题</Text>
          <TextInput
            value={title}
            onChangeText={setTitle}
            placeholder="例如：修复 iOS 列表滚动卡顿"
            placeholderTextColor={theme.colors.foregroundMuted}
            style={themed.styles.input}
          />
        </View>

        <View style={styles.field}>
          <Text style={themed.styles.label}>补充说明（可选）</Text>
          <TextInput
            value={description}
            onChangeText={setDescription}
            placeholder="范围、预期产出或关键约束"
            placeholderTextColor={theme.colors.foregroundMuted}
            multiline
            textAlignVertical="top"
            style={themed.styles.textarea}
          />
        </View>

        <View style={styles.field}>
          <Text style={themed.styles.label}>初始状态</Text>
          <View style={styles.chipRow}>
            {INITIAL_CREATE_STATUSES.map((item) => (
              <StatusOptionChip
                key={item}
                status={item}
                active={status === item}
                themed={themed}
                onSelect={setStatus}
              />
            ))}
          </View>
        </View>

        {topLevelTasks.length > 0 ? (
          <View style={styles.field}>
            <Text style={themed.styles.label}>父任务（可选，支持一层子任务）</Text>
            <View style={styles.chipRow}>
              <Pressable
                accessibilityRole="button"
                onPress={clearParent}
                style={
                  parentTaskId === null ? themed.styles.chipAccentActive : themed.styles.chipIdle
                }
              >
                <Text
                  style={
                    parentTaskId === null
                      ? themed.styles.chipTextActive
                      : themed.styles.chipTextIdle
                  }
                >
                  无（顶层任务）
                </Text>
              </Pressable>
              {topLevelTasks.map((task) => (
                <TaskChoiceChip
                  key={task.id}
                  task={task}
                  active={parentTaskId === task.id}
                  themed={themed}
                  onSelect={setParentTaskId}
                />
              ))}
            </View>
          </View>
        ) : null}

        {dependencyCandidates.length > 0 ? (
          <View style={styles.field}>
            <Text style={themed.styles.label}>依赖前置任务（可选）</Text>
            <View style={styles.chipRow}>
              {dependencyCandidates.map((task) => (
                <TaskChoiceChip
                  key={task.id}
                  task={task}
                  active={blockedBy.includes(task.id)}
                  dangerTone
                  themed={themed}
                  onSelect={toggleBlockedBy}
                />
              ))}
            </View>
            {blockedBy.length > 0 || status === "blocked" ? (
              <TextInput
                value={blockerNote}
                onChangeText={setBlockerNote}
                placeholder="阻塞说明（可选）"
                placeholderTextColor={theme.colors.foregroundMuted}
                style={themed.styles.inputSpaced}
              />
            ) : null}
          </View>
        ) : null}

        <View style={themed.styles.launchBox}>
          <Pressable
            accessibilityRole="checkbox"
            accessibilityState={spawnCheckState}
            onPress={toggleSpawnAgent}
            style={styles.toggleRow}
          >
            <View style={spawnAgent ? themed.styles.checkboxChecked : themed.styles.checkboxIdle}>
              {spawnAgent ? (
                <Icon name="Check" size={12} color={theme.colors.accentForeground} />
              ) : null}
            </View>
            <View style={styles.flexCol}>
              <Text style={themed.styles.toggleTitle}>创建后立即开启对话</Text>
              <Text style={themed.styles.toggleHint}>
                默认在当前工作空间新开一个关联对话，任务状态自动设为「进行中」。
              </Text>
            </View>
          </Pressable>

          {spawnAgent ? (
            <View style={themed.styles.subLaunch}>
              {isGitRepo ? (
                <Pressable
                  accessibilityRole="checkbox"
                  accessibilityState={isolateCheckState}
                  onPress={toggleIsolateWorktree}
                  style={styles.toggleRow}
                >
                  <View
                    style={
                      isolateWorktree ? themed.styles.checkboxChecked : themed.styles.checkboxIdle
                    }
                  >
                    {isolateWorktree ? (
                      <Icon name="Check" size={12} color={theme.colors.accentForeground} />
                    ) : null}
                  </View>
                  <View style={styles.flexCol}>
                    <Text style={themed.styles.toggleTitle}>使用独立 git worktree 隔离分支</Text>
                    <Text style={themed.styles.toggleHint}>
                      适合会大面积改代码且需要并行开发的任务；普通调研或小改保持关闭即可。
                    </Text>
                  </View>
                </Pressable>
              ) : null}

              {isGitRepo && isolateWorktree ? (
                <TextInput
                  value={branch}
                  onChangeText={setBranch}
                  placeholder="分支名（留空自动生成）"
                  placeholderTextColor={theme.colors.foregroundMuted}
                  style={themed.styles.input}
                />
              ) : null}

              <TextInput
                value={prompt}
                onChangeText={setPrompt}
                placeholder="首条发给 Agent 的指令（留空按任务标题与说明自动生成）"
                placeholderTextColor={theme.colors.foregroundMuted}
                multiline
                textAlignVertical="top"
                style={themed.styles.textarea}
              />
            </View>
          ) : null}
        </View>

        <View style={styles.footer}>
          <Pressable
            accessibilityRole="button"
            onPress={handleCancel}
            style={themed.styles.secondaryBtn}
          >
            <Text style={themed.styles.secondaryBtnText}>取消</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={submitDisabled}
            onPress={handleSubmit}
            style={submitDisabled ? themed.styles.primaryBtnDisabled : themed.styles.primaryBtn}
          >
            <Text style={themed.styles.primaryBtnText}>{submitLabel}</Text>
          </Pressable>
        </View>
      </Modal.Content>
    </Modal>
  );
}

interface WorkspaceSettingsBodyProps {
  active: boolean;
  snapshot: HubSnapshot;
  theme: PluginTheme;
  onUpdated: (snapshot: HubSnapshot) => void;
  onDone: () => void;
}

export function WorkspaceSettingsBody({
  active,
  snapshot,
  theme,
  onUpdated,
  onDone,
}: WorkspaceSettingsBodyProps): ReactElement {
  const toast = useToast();
  const updateBrief = useRpc(updateBriefRpc);
  const setHubEnabled = useRpc(setHubEnabledRpc);
  const listLinkable = useRpc(listLinkableWorkspacesRpc);
  const attachWorkspace = useRpc(attachWorkspaceRpc);
  const detachWorkspace = useRpc(detachWorkspaceRpc);
  const themed = useMemo(() => createThemedStyles(theme), [theme]);

  const [title, setTitle] = useState(snapshot.title);
  const [prefix, setPrefix] = useState(snapshot.prefix);
  const [goal, setGoal] = useState(snapshot.goal);
  const [integrationBranch, setIntegrationBranch] = useState(snapshot.integrationBranch ?? "");
  const [linkable, setLinkable] = useState<LinkableWorkspace[]>([]);
  const [loadingLinkable, setLoadingLinkable] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirmDisable, setConfirmDisable] = useState(false);

  useEffect(() => {
    if (!active) return;
    setTitle(snapshot.title);
    setPrefix(snapshot.prefix);
    setGoal(snapshot.goal);
    setIntegrationBranch(snapshot.integrationBranch ?? "");
    setConfirmDisable(false);
    let mounted = true;
    const load = async () => {
      setLoadingLinkable(true);
      try {
        const res = await listLinkable({ rootWorkspaceId: snapshot.rootWorkspaceId });
        if (mounted) setLinkable(res.workspaces);
      } catch {
        if (mounted) setLinkable([]);
      } finally {
        if (mounted) setLoadingLinkable(false);
      }
    };
    void load();
    return () => {
      mounted = false;
    };
  }, [
    active,
    snapshot.title,
    snapshot.prefix,
    snapshot.goal,
    snapshot.integrationBranch,
    snapshot.rootWorkspaceId,
    listLinkable,
  ]);

  const handleStartDisable = useCallback(() => setConfirmDisable(true), []);
  const handleCancelDisable = useCallback(() => setConfirmDisable(false), []);

  const handleSave = useCallback(() => {
    const run = async () => {
      setBusy(true);
      try {
        const next = await updateBrief({
          workspaceId: snapshot.rootWorkspaceId,
          title: title.trim() || undefined,
          prefix: prefix.trim() || undefined,
          goal: goal.trim(),
          integrationBranch: integrationBranch.trim() || null,
        });
        onUpdated(next);
        onDone();
        toast.show("已更新工作空间配置", { variant: "success" });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    };
    void run();
  }, [
    goal,
    integrationBranch,
    onDone,
    onUpdated,
    prefix,
    snapshot.rootWorkspaceId,
    title,
    toast,
    updateBrief,
  ]);

  const handleAttach = useCallback(
    (targetWorkspaceId: string) => {
      const run = async () => {
        setBusy(true);
        try {
          const next = await attachWorkspace({
            rootWorkspaceId: snapshot.rootWorkspaceId,
            targetWorkspaceId,
          });
          onUpdated(next);
          setLinkable((prev) => prev.filter((item) => item.id !== targetWorkspaceId));
          toast.show("已关联工作空间", { variant: "success" });
        } catch (err) {
          toast.error(err instanceof Error ? err.message : String(err));
        } finally {
          setBusy(false);
        }
      };
      void run();
    },
    [attachWorkspace, onUpdated, snapshot.rootWorkspaceId, toast],
  );

  const handleDetach = useCallback(
    (targetWorkspaceId: string) => {
      const run = async () => {
        setBusy(true);
        try {
          const next = await detachWorkspace({
            rootWorkspaceId: snapshot.rootWorkspaceId,
            targetWorkspaceId,
          });
          onUpdated(next);
          toast.show("已取消关联", { variant: "info" });
        } catch (err) {
          toast.error(err instanceof Error ? err.message : String(err));
        } finally {
          setBusy(false);
        }
      };
      void run();
    },
    [detachWorkspace, onUpdated, snapshot.rootWorkspaceId, toast],
  );

  const handleDisable = useCallback(() => {
    const run = async () => {
      setBusy(true);
      try {
        const next = await setHubEnabled({
          workspaceId: snapshot.rootWorkspaceId,
          enabled: false,
        });
        onUpdated(next);
        onDone();
        toast.show("已暂停任务协同，历史任务已保留", { variant: "info" });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    };
    void run();
  }, [onDone, onUpdated, setHubEnabled, snapshot.rootWorkspaceId, toast]);

  const linkedChildren = useMemo(
    () => snapshot.workspaces.filter((ws) => !ws.isRoot),
    [snapshot.workspaces],
  );
  const isGitRepo = useMemo(
    () => snapshot.workspaces.some((ws) => ws.readiness !== "non_git"),
    [snapshot.workspaces],
  );

  let linkableSection: ReactElement | null = null;
  if (loadingLinkable) {
    linkableSection = <Text style={themed.styles.toggleHint}>正在检查同项目工作空间…</Text>;
  } else if (linkable.length > 0) {
    linkableSection = (
      <View style={styles.linkableBlock}>
        <Text style={themed.styles.label}>可关联的同项目工作空间</Text>
        {linkable.map((ws) => (
          <LinkableRow key={ws.id} ws={ws} busy={busy} themed={themed} onAttach={handleAttach} />
        ))}
      </View>
    );
  }

  return (
    <View style={styles.settingsBody}>
      <View style={styles.rowTwo}>
        <View style={styles.fieldFlex}>
          <Text style={themed.styles.label}>名称</Text>
          <TextInput
            value={title}
            onChangeText={setTitle}
            placeholder="工作空间名称"
            placeholderTextColor={theme.colors.foregroundMuted}
            style={themed.styles.input}
          />
        </View>
        <View style={styles.fieldPrefix}>
          <Text style={themed.styles.label}>编号前缀</Text>
          <TextInput
            value={prefix}
            onChangeText={setPrefix}
            placeholder="T"
            autoCapitalize="characters"
            placeholderTextColor={theme.colors.foregroundMuted}
            style={themed.styles.input}
          />
        </View>
      </View>

      <View style={styles.field}>
        <Text style={themed.styles.label}>一句话目标</Text>
        <TextInput
          value={goal}
          onChangeText={setGoal}
          placeholder="当前主线要达成的目标（会同步给所有关联对话）"
          placeholderTextColor={theme.colors.foregroundMuted}
          style={themed.styles.input}
        />
      </View>

      {isGitRepo ? (
        <View style={styles.field}>
          <Text style={themed.styles.label}>主合入分支</Text>
          <TextInput
            value={integrationBranch}
            onChangeText={setIntegrationBranch}
            placeholder="例如：main 或 feat/my-feature"
            placeholderTextColor={theme.colors.foregroundMuted}
            style={themed.styles.input}
          />
        </View>
      ) : null}

      <LinkedAgentsSettingsSection
        active={active}
        snapshot={snapshot}
        busy={busy}
        theme={theme}
        themed={themed}
        onUpdated={onUpdated}
      />

      <View style={themed.styles.sectionBox}>
        <Text style={themed.styles.sectionTitle}>已关联子工作空间</Text>
        {linkedChildren.length === 0 ? (
          <Text style={themed.styles.toggleHint}>
            当前仅包含主工作空间。可关联同项目下的其他 worktree 一起统筹。
          </Text>
        ) : (
          linkedChildren.map((ws) => (
            <LinkedMemberRow
              key={ws.id}
              ws={ws}
              busy={busy}
              themed={themed}
              onDetach={handleDetach}
            />
          ))
        )}
        {linkableSection}
      </View>

      <View style={themed.styles.dangerBox}>
        <View style={styles.dangerRow}>
          <View style={styles.flexCol}>
            <Text style={themed.styles.toggleTitle}>暂停当前工作空间任务协同</Text>
            <Text style={themed.styles.toggleHint}>
              停止跨对话增量同步；已有任务和约束保存在本地，随时可重新开启恢复。
            </Text>
          </View>
          {confirmDisable ? (
            <View style={styles.inlineRow}>
              <Pressable
                accessibilityRole="button"
                onPress={handleCancelDisable}
                style={themed.styles.miniBtnMuted}
              >
                <Text style={themed.styles.miniBtnTextMuted}>取消</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                disabled={busy}
                onPress={handleDisable}
                style={themed.styles.miniBtnDangerSolid}
              >
                <Text style={themed.styles.miniBtnTextOnSolid}>确认暂停</Text>
              </Pressable>
            </View>
          ) : (
            <Pressable
              accessibilityRole="button"
              onPress={handleStartDisable}
              style={themed.styles.miniBtnDangerOutline}
            >
              <Text style={themed.styles.miniBtnTextDanger}>暂停</Text>
            </Pressable>
          )}
        </View>
      </View>

      <View style={styles.footer}>
        <Pressable accessibilityRole="button" onPress={onDone} style={themed.styles.secondaryBtn}>
          <Text style={themed.styles.secondaryBtnText}>取消</Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          disabled={busy}
          onPress={handleSave}
          style={busy ? themed.styles.primaryBtnDisabled : themed.styles.primaryBtn}
        >
          <Text style={themed.styles.primaryBtnText}>{busy ? "保存中…" : "保存"}</Text>
        </Pressable>
      </View>
    </View>
  );
}

interface WorkspaceSettingsModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  snapshot: HubSnapshot;
  theme: PluginTheme;
  onUpdated: (snapshot: HubSnapshot) => void;
}

export function WorkspaceSettingsModal({
  open,
  onOpenChange,
  snapshot,
  theme,
  onUpdated,
}: WorkspaceSettingsModalProps): ReactElement {
  const modalIcon = useMemo(
    () => <Icon name="SlidersHorizontal" size={16} color={theme.colors.foreground} />,
    [theme.colors.foreground],
  );
  const handleClose = useCallback(() => onOpenChange(false), [onOpenChange]);

  return (
    <Modal open={open} onOpenChange={onOpenChange} title="工作空间配置" icon={modalIcon}>
      <Modal.Content>
        <WorkspaceSettingsBody
          active={open}
          snapshot={snapshot}
          theme={theme}
          onUpdated={onUpdated}
          onDone={handleClose}
        />
      </Modal.Content>
    </Modal>
  );
}

const styles = StyleSheet.create({
  settingsBody: { gap: 14 },
  field: { gap: 6 },
  fieldFlex: { flex: 1, gap: 6 },
  fieldPrefix: { width: 96, gap: 6 },
  rowTwo: { flexDirection: "row", gap: 10 },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  toggleRow: { flexDirection: "row", alignItems: "flex-start", gap: 10 },
  flexCol: { flex: 1, gap: 2 },
  linkableBlock: { gap: 6, marginTop: 6 },
  dangerRow: { flexDirection: "row", alignItems: "center", gap: 10 },
  inlineRow: { flexDirection: "row", gap: 6 },
  footer: { flexDirection: "row", justifyContent: "flex-end", gap: 8, paddingTop: 4 },
});
