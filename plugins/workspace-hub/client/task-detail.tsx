import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc } from "@getpaseo/plugin/client";
import { Icon, ScrollView, TextInput, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useState, type ReactElement } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  assignTaskAgentRpc,
  commitWorkspaceRpc,
  deleteTaskRpc,
  forkTaskToNewAgentRpc,
  integrateBranchRpc,
  listLinkableAgentsRpc,
  spawnTaskAgentRpc,
  updateTaskRpc,
} from "../shared/rpc.js";
import {
  TASK_STATUS_LABEL,
  TASK_STATUS_ORDER,
  type HubSnapshot,
  type HubTaskItem,
  type HubWorkspaceMember,
  type LinkableAgent,
  type LinkedAgentInfo,
  type TaskStatus,
} from "../shared/schema.js";
import { formatRelativeTime, statusColor, statusIconName, withAlpha } from "./theme.js";

const statusChipBase = {
  flexDirection: "row" as const,
  alignItems: "center" as const,
  gap: 5,
  paddingHorizontal: 8,
  paddingVertical: 4,
  borderRadius: 6,
  borderWidth: 1,
};

function createThemedStyles(theme: PluginTheme) {
  const border = theme.colors.border;
  const fg = theme.colors.foreground;
  const muted = theme.colors.foregroundMuted;
  const accent = theme.colors.accent;
  const success = theme.colors.statusSuccess;
  const warning = theme.colors.statusWarning;
  const danger = theme.colors.statusDanger;
  const inProgressBlue = statusColor(theme, "in_progress");

  return {
    statusDots: StyleSheet.create({
      in_progress: {
        width: 7,
        height: 7,
        borderRadius: 4,
        backgroundColor: statusColor(theme, "in_progress"),
      },
      blocked: {
        width: 7,
        height: 7,
        borderRadius: 4,
        backgroundColor: statusColor(theme, "blocked"),
      },
      watching: {
        width: 7,
        height: 7,
        borderRadius: 4,
        backgroundColor: statusColor(theme, "watching"),
      },
      todo: { width: 7, height: 7, borderRadius: 4, backgroundColor: statusColor(theme, "todo") },
      done: { width: 7, height: 7, borderRadius: 4, backgroundColor: statusColor(theme, "done") },
    }),
    statusActive: StyleSheet.create({
      in_progress: {
        ...statusChipBase,
        borderColor: statusColor(theme, "in_progress"),
        backgroundColor: withAlpha(statusColor(theme, "in_progress"), 0.14),
      },
      blocked: {
        ...statusChipBase,
        borderColor: statusColor(theme, "blocked"),
        backgroundColor: withAlpha(statusColor(theme, "blocked"), 0.14),
      },
      watching: {
        ...statusChipBase,
        borderColor: statusColor(theme, "watching"),
        backgroundColor: withAlpha(statusColor(theme, "watching"), 0.14),
      },
      todo: {
        ...statusChipBase,
        borderColor: statusColor(theme, "todo"),
        backgroundColor: withAlpha(statusColor(theme, "todo"), 0.14),
      },
      done: {
        ...statusChipBase,
        borderColor: statusColor(theme, "done"),
        backgroundColor: withAlpha(statusColor(theme, "done"), 0.14),
      },
    }),
    styles: StyleSheet.create({
      container: { flex: 1, backgroundColor: theme.colors.surface0 },
      containerTransparent: { flex: 1, backgroundColor: "transparent" },
      header: {
        height: 44,
        paddingHorizontal: 14,
        borderBottomWidth: 1,
        borderBottomColor: border,
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
      },
      codeText: { fontSize: 12, fontWeight: "600", fontFamily: "monospace", color: muted },
      parentLink: {
        paddingHorizontal: 6,
        paddingVertical: 2,
        borderRadius: 4,
        backgroundColor: theme.colors.surface1,
      },
      parentLinkText: { fontSize: 11, fontFamily: "monospace", color: muted },
      titleText: { flex: 1, fontSize: 16, fontWeight: "600", lineHeight: 22, color: fg },
      titleInput: {
        borderWidth: 1,
        borderRadius: 6,
        paddingHorizontal: 10,
        paddingVertical: 7,
        fontSize: 15,
        fontWeight: "600",
        color: fg,
        borderColor: accent,
        backgroundColor: theme.colors.surface1,
      },
      sectionLabel: { fontSize: 11.5, fontWeight: "600", color: muted },
      linkText: { fontSize: 12, fontWeight: "500", color: accent },
      statusIdle: {
        ...statusChipBase,
        borderColor: border,
        backgroundColor: theme.colors.surface1,
      },
      statusPickerIdle: {
        ...statusChipBase,
        borderColor: border,
        backgroundColor: theme.colors.surface0,
      },
      statusPickerActive: {
        ...statusChipBase,
        borderColor: danger,
        backgroundColor: withAlpha(danger, 0.14),
      },
      depPillDone: {
        ...statusChipBase,
        gap: 6,
        borderColor: withAlpha(success, 0.4),
        backgroundColor: withAlpha(success, 0.1),
      },
      depPillPending: {
        ...statusChipBase,
        gap: 6,
        borderColor: withAlpha(danger, 0.4),
        backgroundColor: withAlpha(danger, 0.1),
      },
      dotDone: { width: 7, height: 7, borderRadius: 4, backgroundColor: success },
      dotDanger: { width: 7, height: 7, borderRadius: 4, backgroundColor: danger },
      dotAccent: { width: 7, height: 7, borderRadius: 4, backgroundColor: accent },
      dotMuted: { width: 7, height: 7, borderRadius: 4, backgroundColor: muted },
      chipTextActive: { fontSize: 12, fontWeight: "500", color: fg, maxWidth: 220 },
      chipTextIdle: { fontSize: 12, fontWeight: "500", color: muted, maxWidth: 220 },
      emptyHint: { fontSize: 12, color: muted },
      dangerHint: { fontSize: 12, color: danger, flex: 1 },
      pickerBox: {
        borderWidth: 1,
        borderRadius: 6,
        padding: 8,
        gap: 6,
        borderColor: border,
        backgroundColor: theme.colors.surface1,
      },
      smallInput: {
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
      branchBox: {
        borderWidth: 1,
        borderRadius: 6,
        padding: 10,
        gap: 8,
        borderColor: border,
        backgroundColor: theme.colors.surface1,
      },
      branchName: { flex: 1, fontSize: 12.5, fontFamily: "monospace", color: fg },
      readinessDanger: { fontSize: 11.5, fontWeight: "500", color: danger },
      readinessWarning: { fontSize: 11.5, fontWeight: "500", color: warning },
      readinessSuccess: { fontSize: 11.5, fontWeight: "500", color: success },
      listCard: { borderWidth: 1, borderRadius: 6, overflow: "hidden", borderColor: border },
      subtaskRowFirst: {
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingHorizontal: 10,
        paddingVertical: 8,
      },
      subtaskRowBordered: {
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingHorizontal: 10,
        paddingVertical: 8,
        borderTopWidth: 1,
        borderTopColor: border,
      },
      subCode: { fontSize: 11.5, fontFamily: "monospace", color: muted },
      subTitle: { flex: 1, fontSize: 13, fontWeight: "500", color: fg },
      agentRowFirst: {
        flexDirection: "row",
        alignItems: "center",
        paddingLeft: 10,
        paddingRight: 6,
        paddingVertical: 8,
        gap: 6,
      },
      agentMeta: { fontSize: 11, color: muted },
      descInput: {
        borderWidth: 1,
        borderRadius: 6,
        paddingHorizontal: 10,
        paddingVertical: 8,
        fontSize: 13,
        minHeight: 80,
        color: fg,
        borderColor: accent,
        backgroundColor: theme.colors.surface1,
      },
      descText: { fontSize: 13, lineHeight: 19, color: fg },
      updateItem: {
        borderLeftWidth: 2,
        borderLeftColor: border,
        backgroundColor: theme.colors.surface1,
        borderRadius: 4,
        paddingHorizontal: 10,
        paddingVertical: 7,
        gap: 3,
      },
      updateText: { fontSize: 12.5, lineHeight: 18, color: fg },
      updateMeta: { fontSize: 11, color: muted },
      miniBtn: {
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        paddingHorizontal: 9,
        paddingVertical: 5,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: border,
      },
      miniBtnSurface: {
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        paddingHorizontal: 9,
        paddingVertical: 5,
        borderRadius: 6,
        borderWidth: 1,
        borderColor: border,
        backgroundColor: theme.colors.surface1,
      },
      miniBtnAccentSoft: {
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        paddingHorizontal: 9,
        paddingVertical: 5,
        borderRadius: 6,
        backgroundColor: withAlpha(inProgressBlue, 0.16),
      },
      miniBtnTextBlue: { fontSize: 12, fontWeight: "500", color: inProgressBlue },
      transferRow: {
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingVertical: 5,
        paddingHorizontal: 4,
      },
      transferTag: {
        fontSize: 11,
        color: inProgressBlue,
      },
      miniPrimary: {
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderRadius: 6,
        backgroundColor: accent,
      },
      miniPrimaryDisabled: {
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderRadius: 6,
        backgroundColor: accent,
        opacity: 0.45,
      },
      miniDanger: {
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderRadius: 6,
        backgroundColor: danger,
      },
      miniBtnTextFg: { fontSize: 12, fontWeight: "500", color: fg },
      miniBtnTextMuted: { fontSize: 12, fontWeight: "500", color: muted },
      miniBtnTextOnAccent: {
        fontSize: 12,
        fontWeight: "500",
        color: theme.colors.accentForeground,
      },
      deleteSection: { borderTopWidth: 1, borderTopColor: border, paddingTop: 14 },
    }),
  };
}

type DetailThemed = ReturnType<typeof createThemedStyles>;

function StatusChip({
  status,
  active,
  disabled,
  themed,
  onSelect,
}: {
  status: TaskStatus;
  active: boolean;
  disabled: boolean;
  themed: DetailThemed;
  onSelect: (status: TaskStatus) => void;
}): ReactElement {
  const handlePress = useCallback(() => onSelect(status), [onSelect, status]);
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={handlePress}
      style={active ? themed.statusActive[status] : themed.styles.statusIdle}
    >
      <View style={themed.statusDots[status]} />
      <Text style={active ? themed.styles.chipTextActive : themed.styles.chipTextIdle}>
        {TASK_STATUS_LABEL[status]}
      </Text>
    </Pressable>
  );
}

function DependencyPill({
  dep,
  themed,
  onSelectTask,
}: {
  dep: HubTaskItem;
  themed: DetailThemed;
  onSelectTask: (taskId: string) => void;
}): ReactElement {
  const handlePress = useCallback(() => onSelectTask(dep.id), [dep.id, onSelectTask]);
  const done = dep.status === "done";
  return (
    <Pressable
      accessibilityRole="button"
      onPress={handlePress}
      style={done ? themed.styles.depPillDone : themed.styles.depPillPending}
    >
      <View style={done ? themed.styles.dotDone : themed.styles.dotDanger} />
      <Text numberOfLines={1} style={themed.styles.chipTextActive}>
        {dep.code} {dep.title}
      </Text>
    </Pressable>
  );
}

function DependencyToggleChip({
  cand,
  active,
  disabled,
  themed,
  onToggle,
}: {
  cand: HubTaskItem;
  active: boolean;
  disabled: boolean;
  themed: DetailThemed;
  onToggle: (taskId: string) => void;
}): ReactElement {
  const handlePress = useCallback(() => onToggle(cand.id), [cand.id, onToggle]);
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={handlePress}
      style={active ? themed.styles.statusPickerActive : themed.styles.statusPickerIdle}
    >
      <Text
        numberOfLines={1}
        style={active ? themed.styles.chipTextActive : themed.styles.chipTextIdle}
      >
        {cand.code} {cand.title}
      </Text>
    </Pressable>
  );
}

function SubtaskListItem({
  sub,
  first,
  theme,
  themed,
  onSelectTask,
}: {
  sub: HubTaskItem;
  first: boolean;
  theme: PluginTheme;
  themed: DetailThemed;
  onSelectTask: (taskId: string) => void;
}): ReactElement {
  const handlePress = useCallback(() => onSelectTask(sub.id), [onSelectTask, sub.id]);
  return (
    <Pressable
      accessibilityRole="button"
      onPress={handlePress}
      style={first ? themed.styles.subtaskRowFirst : themed.styles.subtaskRowBordered}
    >
      <Icon name={statusIconName(sub.status)} size={13} color={statusColor(theme, sub.status)} />
      <Text style={themed.styles.subCode}>{sub.code}</Text>
      <Text numberOfLines={1} style={themed.styles.subTitle}>
        {sub.title}
      </Text>
    </Pressable>
  );
}

function LinkedAgentRow({
  agent,
  disabled,
  theme,
  themed,
  onOpen,
  onUnassign,
}: {
  agent: LinkedAgentInfo;
  disabled: boolean;
  theme: PluginTheme;
  themed: DetailThemed;
  onOpen: (agentId: string, workspaceId: string) => void;
  onUnassign: () => void;
}): ReactElement {
  const running = agent.status === "running" || agent.status === "initializing";
  let dotStyle = themed.styles.dotMuted;
  if (running) dotStyle = themed.styles.dotAccent;
  else if (agent.status === "error") dotStyle = themed.styles.dotDanger;

  const handleOpen = useCallback(
    () => onOpen(agent.id, agent.workspaceId),
    [agent.id, agent.workspaceId, onOpen],
  );

  return (
    <View style={themed.styles.agentRowFirst}>
      <Pressable accessibilityRole="button" onPress={handleOpen} style={styles.agentMain}>
        <View style={dotStyle} />
        <View style={styles.agentTextCol}>
          <Text numberOfLines={1} style={themed.styles.subTitle}>
            {agent.title}
          </Text>
          <Text numberOfLines={1} style={themed.styles.agentMeta}>
            {agent.isExternal && agent.workspaceTitle ? `跨区 · ${agent.workspaceTitle} · ` : ""}
            {agent.provider}
            {agent.model ? ` · ${agent.model}` : ""}
            {running ? " · 运行中" : ""}
          </Text>
        </View>
        <Icon name="ArrowUpRight" size={14} color={theme.colors.foregroundMuted} />
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="解除归属"
        disabled={disabled}
        onPress={onUnassign}
        style={styles.iconBtn}
      >
        <Icon name="Unlink" size={13} color={theme.colors.foregroundMuted} />
      </Pressable>
    </View>
  );
}

function BranchSection({
  task,
  linkedWorkspace,
  integrationBranch,
  busy,
  theme,
  themed,
  onCommit,
  onIntegrate,
}: {
  task: HubTaskItem;
  linkedWorkspace: HubWorkspaceMember | null;
  integrationBranch: string | null;
  busy: boolean;
  theme: PluginTheme;
  themed: DetailThemed;
  onCommit: () => void;
  onIntegrate: () => void;
}): ReactElement | null {
  if (!task.branch && (!linkedWorkspace || linkedWorkspace.readiness === "non_git")) {
    return null;
  }
  let readinessStyle = themed.styles.readinessSuccess;
  if (task.conflictCount > 0) readinessStyle = themed.styles.readinessDanger;
  else if (task.dirtyCount > 0) readinessStyle = themed.styles.readinessWarning;

  return (
    <View style={styles.section}>
      <Text style={themed.styles.sectionLabel}>分支</Text>
      <View style={themed.styles.branchBox}>
        <View style={styles.branchTop}>
          <Icon name="GitBranch" size={13} color={theme.colors.foregroundMuted} />
          <Text numberOfLines={1} style={themed.styles.branchName}>
            {task.branch ?? linkedWorkspace?.branch ?? "未关联分支"}
          </Text>
          {task.readinessLabel ? <Text style={readinessStyle}>{task.readinessLabel}</Text> : null}
        </View>
        {linkedWorkspace && !linkedWorkspace.isRoot ? (
          <View style={styles.rowGap6}>
            {linkedWorkspace.dirtyFiles.length > 0 ? (
              <Pressable
                accessibilityRole="button"
                disabled={busy}
                onPress={onCommit}
                style={themed.styles.miniBtn}
              >
                <Text style={themed.styles.miniBtnTextFg}>
                  提交改动 ({linkedWorkspace.dirtyFiles.length})
                </Text>
              </Pressable>
            ) : null}
            {linkedWorkspace.readiness === "ready" ? (
              <Pressable
                accessibilityRole="button"
                disabled={busy}
                onPress={onIntegrate}
                style={themed.styles.miniPrimary}
              >
                <Text style={themed.styles.miniBtnTextOnAccent}>
                  合入 {integrationBranch ?? "主分支"}
                </Text>
              </Pressable>
            ) : null}
          </View>
        ) : null}
      </View>
    </View>
  );
}

function TaskDescriptionSection({
  description,
  editing,
  draft,
  muted,
  themed,
  onStartEdit,
  onChangeDraft,
  onSave,
  onCancel,
}: {
  description: string;
  editing: boolean;
  draft: string;
  muted: string;
  themed: DetailThemed;
  onStartEdit: () => void;
  onChangeDraft: (text: string) => void;
  onSave: () => void;
  onCancel: () => void;
}): ReactElement {
  let content: ReactElement;
  if (editing) {
    content = (
      <View style={styles.colGap8}>
        <TextInput
          value={draft}
          onChangeText={onChangeDraft}
          placeholder="补充背景、验收标准或约束…"
          placeholderTextColor={muted}
          multiline
          textAlignVertical="top"
          autoFocus
          style={themed.styles.descInput}
        />
        <View style={styles.rowGap6}>
          <Pressable accessibilityRole="button" onPress={onSave} style={themed.styles.miniPrimary}>
            <Text style={themed.styles.miniBtnTextOnAccent}>保存</Text>
          </Pressable>
          <Pressable accessibilityRole="button" onPress={onCancel} style={themed.styles.miniBtn}>
            <Text style={themed.styles.miniBtnTextMuted}>取消</Text>
          </Pressable>
        </View>
      </View>
    );
  } else if (description) {
    content = (
      <Pressable onPress={onStartEdit}>
        <Text style={themed.styles.descText}>{description}</Text>
      </Pressable>
    );
  } else {
    content = <Text style={themed.styles.emptyHint}>暂无描述</Text>;
  }

  return (
    <View style={styles.section}>
      <View style={styles.sectionHeader}>
        <Text style={themed.styles.sectionLabel}>描述</Text>
        {!editing ? (
          <Pressable accessibilityRole="button" onPress={onStartEdit}>
            <Text style={themed.styles.linkText}>{description ? "编辑" : "添加"}</Text>
          </Pressable>
        ) : null}
      </View>
      {content}
    </View>
  );
}

function TaskDependenciesSection({
  task,
  resolvedDeps,
  dependencyCandidates,
  showPicker,
  blockerDraft,
  busy,
  muted,
  themed,
  onTogglePicker,
  onSelectTask,
  onToggleDep,
  onChangeBlockerDraft,
  onSaveBlockerNote,
}: {
  task: HubTaskItem;
  resolvedDeps: readonly HubTaskItem[];
  dependencyCandidates: readonly HubTaskItem[];
  showPicker: boolean;
  blockerDraft: string;
  busy: boolean;
  muted: string;
  themed: DetailThemed;
  onTogglePicker: () => void;
  onSelectTask: (taskId: string) => void;
  onToggleDep: (depId: string) => void;
  onChangeBlockerDraft: (text: string) => void;
  onSaveBlockerNote: () => void;
}): ReactElement {
  let depsContent: ReactElement | null = null;
  if (resolvedDeps.length > 0) {
    depsContent = (
      <View style={styles.chipRow}>
        {resolvedDeps.map((dep) => (
          <DependencyPill key={dep.id} dep={dep} themed={themed} onSelectTask={onSelectTask} />
        ))}
      </View>
    );
  } else if (!showPicker) {
    depsContent = <Text style={themed.styles.emptyHint}>无前置依赖</Text>;
  }

  const showBlockerInput =
    task.status === "blocked" ||
    task.status === "watching" ||
    task.blockedBy.length > 0 ||
    Boolean(task.blockerNote);

  return (
    <View style={styles.section}>
      <View style={styles.sectionHeader}>
        <Text style={themed.styles.sectionLabel}>
          {task.status === "watching" && resolvedDeps.length === 0
            ? "观察条件与前置依赖"
            : "前置依赖"}
        </Text>
        {dependencyCandidates.length > 0 ? (
          <Pressable accessibilityRole="button" onPress={onTogglePicker}>
            <Text style={themed.styles.linkText}>{showPicker ? "收起" : "编辑"}</Text>
          </Pressable>
        ) : null}
      </View>
      {depsContent}
      {showPicker ? (
        <View style={themed.styles.pickerBox}>
          <View style={styles.chipRow}>
            {dependencyCandidates.map((cand) => (
              <DependencyToggleChip
                key={cand.id}
                cand={cand}
                active={task.blockedBy.includes(cand.id)}
                disabled={busy}
                themed={themed}
                onToggle={onToggleDep}
              />
            ))}
          </View>
        </View>
      ) : null}
      {showBlockerInput ? (
        <View style={styles.inlineInputRow}>
          <TextInput
            value={blockerDraft}
            onChangeText={onChangeBlockerDraft}
            onBlur={onSaveBlockerNote}
            onSubmitEditing={onSaveBlockerNote}
            placeholder={
              task.status === "watching"
                ? "填写观察条件或回查时机（如放量后验收、等对方回复）…"
                : "填写阻塞原因或待拍板问题…"
            }
            placeholderTextColor={muted}
            style={themed.styles.smallInput}
          />
        </View>
      ) : null}
    </View>
  );
}

function TaskOwnerSection({
  task,
  isGitRepo,
  busy,
  theme,
  themed,
  onOpenAgent,
  onUnassign,
  onSpawnLocal,
  onSpawnWorktree,
}: {
  task: HubTaskItem;
  isGitRepo: boolean;
  busy: boolean;
  theme: PluginTheme;
  themed: DetailThemed;
  onOpenAgent: (agentId: string, workspaceId: string) => void;
  onUnassign: () => void;
  onSpawnLocal: () => void;
  onSpawnWorktree: () => void;
}): ReactElement {
  return (
    <View style={styles.section}>
      <Text style={themed.styles.sectionLabel}>归属对话</Text>

      {task.agent ? (
        <View style={themed.styles.listCard}>
          <LinkedAgentRow
            agent={task.agent}
            disabled={busy}
            theme={theme}
            themed={themed}
            onOpen={onOpenAgent}
            onUnassign={onUnassign}
          />
        </View>
      ) : (
        <Text style={themed.styles.emptyHint}>暂未指定归属对话</Text>
      )}

      <View style={styles.spawnRow}>
        <Pressable
          accessibilityRole="button"
          disabled={busy}
          onPress={onSpawnLocal}
          style={themed.styles.miniBtnSurface}
        >
          <Icon name="MessageSquarePlus" size={13} color={theme.colors.foreground} />
          <Text style={themed.styles.miniBtnTextFg}>新开空白对话</Text>
        </Pressable>
        {isGitRepo ? (
          <Pressable
            accessibilityRole="button"
            disabled={busy}
            onPress={onSpawnWorktree}
            style={themed.styles.miniBtnSurface}
          >
            <Icon name="GitBranch" size={13} color={theme.colors.foregroundMuted} />
            <Text style={themed.styles.miniBtnTextMuted}>独立分支对话</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

function TransferCandidateRow({
  agent,
  isCurrent,
  disabled,
  theme,
  themed,
  onSelect,
}: {
  agent: LinkedAgentInfo;
  isCurrent: boolean;
  disabled: boolean;
  theme: PluginTheme;
  themed: DetailThemed;
  onSelect: (agent: { id: string; title: string }) => void;
}): ReactElement {
  const handlePress = useCallback(() => onSelect(agent), [agent, onSelect]);
  let roleTag: string | null = null;
  if (isCurrent) roleTag = "当前对话";
  else if (agent.isCoordinator) roleTag = "主对话";
  else if (agent.isExternal && agent.workspaceTitle) roleTag = agent.workspaceTitle;

  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={handlePress}
      style={themed.styles.transferRow}
    >
      <Icon name="MessageSquare" size={13} color={theme.colors.foregroundMuted} />
      <Text numberOfLines={1} style={themed.styles.subTitle}>
        {agent.title}
      </Text>
      {roleTag ? (
        <Text numberOfLines={1} style={themed.styles.transferTag}>
          {roleTag}
        </Text>
      ) : null}
    </Pressable>
  );
}

function ExternalTransferRow({
  agent,
  disabled,
  theme,
  themed,
  onSelect,
}: {
  agent: LinkableAgent;
  disabled: boolean;
  theme: PluginTheme;
  themed: DetailThemed;
  onSelect: (agent: { id: string; title: string }) => void;
}): ReactElement {
  const handlePress = useCallback(
    () => onSelect({ id: agent.id, title: agent.title }),
    [agent.id, agent.title, onSelect],
  );
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={handlePress}
      style={themed.styles.transferRow}
    >
      <Icon name="ArrowUpRight" size={13} color={theme.colors.foregroundMuted} />
      <View style={styles.agentTextCol}>
        <Text numberOfLines={1} style={themed.styles.subTitle}>
          {agent.title}
        </Text>
        <Text numberOfLines={1} style={themed.styles.agentMeta}>
          {agent.workspaceTitle} · {agent.provider}
        </Text>
      </View>
    </Pressable>
  );
}

function ExternalAgentPickerSection({
  rootWorkspaceId,
  disabled,
  theme,
  themed,
  onSelect,
}: {
  rootWorkspaceId: string;
  disabled: boolean;
  theme: PluginTheme;
  themed: DetailThemed;
  onSelect: (agent: { id: string; title: string }) => void;
}): ReactElement {
  const listLinkableAgents = useRpc(listLinkableAgentsRpc);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [candidates, setCandidates] = useState<LinkableAgent[]>([]);

  useEffect(() => {
    let active = true;
    setLoading(true);
    const timer = setTimeout(() => {
      const load = async () => {
        try {
          const res = await listLinkableAgents({
            rootWorkspaceId,
            query: query.trim() || undefined,
          });
          if (active) setCandidates(res.agents);
        } catch {
          if (active) setCandidates([]);
        } finally {
          if (active) setLoading(false);
        }
      };
      void load();
    }, 120);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [listLinkableAgents, query, rootWorkspaceId]);

  const visibleLimit = query.trim() ? 8 : 4;
  let listContent: ReactElement;
  if (loading) {
    listContent = <Text style={themed.styles.emptyHint}>正在读取最近活跃对话…</Text>;
  } else if (candidates.length === 0) {
    listContent = <Text style={themed.styles.emptyHint}>没有匹配的其他工作区活跃对话</Text>;
  } else {
    listContent = (
      <View style={styles.externalList}>
        {candidates.slice(0, visibleLimit).map((cand) => (
          <ExternalTransferRow
            key={cand.id}
            agent={cand}
            disabled={disabled}
            theme={theme}
            themed={themed}
            onSelect={onSelect}
          />
        ))}
      </View>
    );
  }

  return (
    <View style={styles.externalBlock}>
      <Text style={themed.styles.emptyHint}>
        {query.trim() ? "搜索结果：" : "最近活跃对话（输入关键词可搜全部）："}
      </Text>
      <TextInput
        value={query}
        onChangeText={setQuery}
        placeholder="搜标题、工作区名或对话编号…"
        placeholderTextColor={theme.colors.foregroundMuted}
        style={themed.styles.smallInput}
      />
      {listContent}
    </View>
  );
}

function TaskDispatchSection({
  task,
  rootWorkspaceId,
  currentAgentId,
  forkSourceAgentId,
  transferCandidates,
  showTransferPicker,
  canAdvanceInCurrent,
  busy,
  theme,
  themed,
  onAdvance,
  onFork,
  onToggleTransfer,
  onTransferTo,
}: {
  task: HubTaskItem;
  rootWorkspaceId: string;
  currentAgentId: string | null;
  forkSourceAgentId: string | null;
  transferCandidates: readonly LinkedAgentInfo[];
  showTransferPicker: boolean;
  canAdvanceInCurrent: boolean;
  busy: boolean;
  theme: PluginTheme;
  themed: DetailThemed;
  onAdvance: () => void;
  onFork: () => void;
  onToggleTransfer: () => void;
  onTransferTo: (agent: { id: string; title: string }) => void;
}): ReactElement | null {
  if (task.status === "done") return null;

  const forkLabel =
    forkSourceAgentId && currentAgentId && forkSourceAgentId !== currentAgentId
      ? "Fork 原对话处理"
      : "Fork 处理";
  const transferLabel = task.agent ? "转交 / 拉入" : "关联已有对话";

  return (
    <View style={styles.section}>
      <View style={styles.spawnRow}>
        {canAdvanceInCurrent ? (
          <Pressable
            accessibilityRole="button"
            disabled={busy}
            onPress={onAdvance}
            style={themed.styles.miniBtnAccentSoft}
          >
            <Icon name="Play" size={12} color={statusColor(theme, "in_progress")} />
            <Text style={themed.styles.miniBtnTextBlue}>
              {task.status === "watching" ? "当前对话复查" : "当前对话推进"}
            </Text>
          </Pressable>
        ) : null}
        {forkSourceAgentId ? (
          <Pressable
            accessibilityRole="button"
            disabled={busy}
            onPress={onFork}
            style={themed.styles.miniBtnSurface}
          >
            <Icon name="Split" size={13} color={theme.colors.foreground} />
            <Text style={themed.styles.miniBtnTextFg}>{forkLabel}</Text>
          </Pressable>
        ) : null}
        <Pressable
          accessibilityRole="button"
          disabled={busy}
          onPress={onToggleTransfer}
          style={themed.styles.miniBtnSurface}
        >
          <Icon name="ArrowRightLeft" size={13} color={theme.colors.foregroundMuted} />
          <Text style={themed.styles.miniBtnTextFg}>
            {showTransferPicker ? "收起选择" : transferLabel}
          </Text>
        </Pressable>
      </View>

      {showTransferPicker ? (
        <View style={themed.styles.pickerBox}>
          {transferCandidates.length > 0 ? (
            <>
              <Text style={themed.styles.emptyHint}>本任务组内对话：</Text>
              {transferCandidates.map((cand) => (
                <TransferCandidateRow
                  key={cand.id}
                  agent={cand}
                  isCurrent={cand.id === currentAgentId}
                  disabled={busy}
                  theme={theme}
                  themed={themed}
                  onSelect={onTransferTo}
                />
              ))}
            </>
          ) : null}
          <ExternalAgentPickerSection
            rootWorkspaceId={rootWorkspaceId}
            disabled={busy}
            theme={theme}
            themed={themed}
            onSelect={onTransferTo}
          />
        </View>
      ) : null}
    </View>
  );
}

function TaskUpdatesSection({
  updates,
  draft,
  disabled,
  muted,
  themed,
  onChangeDraft,
  onSubmit,
}: {
  updates: HubTaskItem["updates"];
  draft: string;
  disabled: boolean;
  muted: string;
  themed: DetailThemed;
  onChangeDraft: (text: string) => void;
  onSubmit: () => void;
}): ReactElement {
  return (
    <View style={styles.section}>
      <Text style={themed.styles.sectionLabel}>
        进展记录 {updates.length > 0 ? `(${updates.length})` : ""}
      </Text>
      <View style={styles.inlineInputRow}>
        <TextInput
          value={draft}
          onChangeText={onChangeDraft}
          onSubmitEditing={onSubmit}
          placeholder="记录一条最新进展或结论…"
          placeholderTextColor={muted}
          style={themed.styles.smallInput}
        />
        <Pressable
          accessibilityRole="button"
          disabled={disabled}
          onPress={onSubmit}
          style={disabled ? themed.styles.miniPrimaryDisabled : themed.styles.miniPrimary}
        >
          <Text style={themed.styles.miniBtnTextOnAccent}>记录</Text>
        </Pressable>
      </View>
      {updates.length > 0 ? (
        <View style={styles.updatesList}>
          {updates.map((entry) => (
            <View key={entry.id} style={themed.styles.updateItem}>
              <Text style={themed.styles.updateText}>{entry.text}</Text>
              <Text style={themed.styles.updateMeta}>
                {entry.author} · {formatRelativeTime(entry.createdAt)}
              </Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

function TaskDeleteSection({
  taskCode,
  confirmDelete,
  busy,
  muted,
  themed,
  onStart,
  onCancel,
  onConfirm,
}: {
  taskCode: string;
  confirmDelete: boolean;
  busy: boolean;
  muted: string;
  themed: DetailThemed;
  onStart: () => void;
  onCancel: () => void;
  onConfirm: () => void;
}): ReactElement {
  return (
    <View style={themed.styles.deleteSection}>
      {confirmDelete ? (
        <View style={styles.deleteConfirmRow}>
          <Text style={themed.styles.dangerHint}>
            确认删除任务 {taskCode}？（关联对话不会被删除）
          </Text>
          <Pressable accessibilityRole="button" onPress={onCancel} style={themed.styles.miniBtn}>
            <Text style={themed.styles.miniBtnTextMuted}>取消</Text>
          </Pressable>
          <Pressable
            accessibilityRole="button"
            disabled={busy}
            onPress={onConfirm}
            style={themed.styles.miniDanger}
          >
            <Text style={themed.styles.miniBtnTextOnAccent}>删除</Text>
          </Pressable>
        </View>
      ) : (
        <Pressable accessibilityRole="button" onPress={onStart} style={styles.deleteTrigger}>
          <Icon name="Trash2" size={13} color={muted} />
          <Text style={themed.styles.emptyHint}>删除任务</Text>
        </Pressable>
      )}
    </View>
  );
}

interface TaskDetailProps {
  task: HubTaskItem;
  snapshot: HubSnapshot;
  theme: PluginTheme;
  currentAgentId?: string | null;
  hideHeader?: boolean;
  transparentBackground?: boolean;
  onClose: () => void;
  onSelectTask: (taskId: string) => void;
  onOpenAgent: (agentId: string, workspaceId: string) => void;
  onUpdated: (snapshot: HubSnapshot) => void;
  onCreateSubtask: (parentTaskId: string) => void;
  onAdvanceInCurrent?: (task: HubTaskItem) => void;
}

function TaskTitleSection({
  title,
  editing,
  draft,
  muted,
  themed,
  onChangeDraft,
  onSave,
  onCancel,
  onStartEdit,
}: {
  title: string;
  editing: boolean;
  draft: string;
  muted: string;
  themed: DetailThemed;
  onChangeDraft: (text: string) => void;
  onSave: () => void;
  onCancel: () => void;
  onStartEdit: () => void;
}): ReactElement {
  if (editing) {
    return (
      <View style={styles.colGap8}>
        <TextInput
          value={draft}
          onChangeText={onChangeDraft}
          onSubmitEditing={onSave}
          autoFocus
          style={themed.styles.titleInput}
        />
        <View style={styles.rowGap6}>
          <Pressable accessibilityRole="button" onPress={onSave} style={themed.styles.miniPrimary}>
            <Text style={themed.styles.miniBtnTextOnAccent}>保存</Text>
          </Pressable>
          <Pressable accessibilityRole="button" onPress={onCancel} style={themed.styles.miniBtn}>
            <Text style={themed.styles.miniBtnTextMuted}>取消</Text>
          </Pressable>
        </View>
      </View>
    );
  }
  return (
    <View style={styles.titleRow}>
      <Text style={themed.styles.titleText}>{title}</Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="编辑标题"
        onPress={onStartEdit}
        style={styles.iconBtn}
      >
        <Icon name="Pencil" size={14} color={muted} />
      </Pressable>
    </View>
  );
}

function TaskSubtasksSection({
  subtasks,
  theme,
  themed,
  onAddSubtask,
  onSelectTask,
}: {
  subtasks: readonly HubTaskItem[];
  theme: PluginTheme;
  themed: DetailThemed;
  onAddSubtask: () => void;
  onSelectTask: (taskId: string) => void;
}): ReactElement {
  return (
    <View style={styles.section}>
      <View style={styles.sectionHeader}>
        <Text style={themed.styles.sectionLabel}>
          子任务 {subtasks.length > 0 ? `(${subtasks.length})` : ""}
        </Text>
        <Pressable accessibilityRole="button" onPress={onAddSubtask}>
          <Text style={themed.styles.linkText}>+ 添加子任务</Text>
        </Pressable>
      </View>
      {subtasks.length > 0 ? (
        <View style={themed.styles.listCard}>
          {subtasks.map((sub, idx) => (
            <SubtaskListItem
              key={sub.id}
              sub={sub}
              first={idx === 0}
              theme={theme}
              themed={themed}
              onSelectTask={onSelectTask}
            />
          ))}
        </View>
      ) : null}
    </View>
  );
}

function resolveForkSourceAgentId(
  isPersonalTodo: boolean,
  ownerAgentId: string | null,
  currentAgentId: string | null | undefined,
): string | null {
  if (isPersonalTodo) return null;
  return ownerAgentId ?? currentAgentId ?? null;
}

function buildTransferCandidates(
  isPersonalTodo: boolean,
  activeAgents: readonly LinkedAgentInfo[],
  ownerAgentId: string | null,
  currentAgentId: string | null | undefined,
): LinkedAgentInfo[] {
  if (isPersonalTodo) return [];
  const others = activeAgents.filter((a) => a.id !== ownerAgentId);
  return [...others].sort((a, b) => {
    if (a.id === currentAgentId) return -1;
    if (b.id === currentAgentId) return 1;
    if (a.isCoordinator !== b.isCoordinator) return a.isCoordinator ? -1 : 1;
    return b.updatedAt.localeCompare(a.updatedAt);
  });
}

export function TaskDetailPane({
  task,
  snapshot,
  theme,
  currentAgentId = null,
  hideHeader = false,
  transparentBackground = false,
  onClose,
  onSelectTask,
  onOpenAgent,
  onUpdated,
  onCreateSubtask,
  onAdvanceInCurrent,
}: TaskDetailProps): ReactElement {
  const toast = useToast();
  const updateTask = useRpc(updateTaskRpc);
  const deleteTask = useRpc(deleteTaskRpc);
  const assignTaskAgent = useRpc(assignTaskAgentRpc);
  const spawnAgent = useRpc(spawnTaskAgentRpc);
  const forkTask = useRpc(forkTaskToNewAgentRpc);
  const commitWorkspace = useRpc(commitWorkspaceRpc);
  const integrateBranch = useRpc(integrateBranchRpc);
  const themed = useMemo(() => createThemedStyles(theme), [theme]);

  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState(task.title);
  const [editingDesc, setEditingDesc] = useState(false);
  const [descDraft, setDescDraft] = useState(task.description);
  const [blockerDraft, setBlockerDraft] = useState(task.blockerNote);
  const [updateDraft, setUpdateDraft] = useState("");
  const [showBlockedByPicker, setShowBlockedByPicker] = useState(false);
  const [showTransferPicker, setShowTransferPicker] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setEditingTitle(false);
    setTitleDraft(task.title);
    setEditingDesc(false);
    setDescDraft(task.description);
    setBlockerDraft(task.blockerNote);
    setUpdateDraft("");
    setShowBlockedByPicker(false);
    setShowTransferPicker(false);
    setConfirmDelete(false);
  }, [task.id, task.title, task.description, task.blockerNote]);

  const subtasks = useMemo(
    () => snapshot.tasks.filter((item) => item.parentTaskId === task.id),
    [snapshot.tasks, task.id],
  );
  const parentTask = useMemo(
    () =>
      task.parentTaskId
        ? (snapshot.tasks.find((item) => item.id === task.parentTaskId) ?? null)
        : null,
    [snapshot.tasks, task.parentTaskId],
  );
  const dependencyCandidates = useMemo(
    () => snapshot.tasks.filter((item) => item.id !== task.id && item.parentTaskId !== task.id),
    [snapshot.tasks, task.id],
  );
  const resolvedDeps = useMemo(
    () =>
      task.blockedBy
        .map((depId) => snapshot.tasks.find((t) => t.id === depId))
        .filter((item): item is HubTaskItem => Boolean(item)),
    [snapshot.tasks, task.blockedBy],
  );
  const linkedWorkspace = useMemo(
    () =>
      task.workspaceId
        ? (snapshot.workspaces.find((ws) => ws.id === task.workspaceId) ?? null)
        : null,
    [snapshot.workspaces, task.workspaceId],
  );
  const isGitRepo = useMemo(
    () => snapshot.workspaces.some((ws) => ws.readiness !== "non_git"),
    [snapshot.workspaces],
  );
  const isPersonalTodo = snapshot.mode === "todo";
  const sortedUpdates = useMemo(() => task.updates.toReversed(), [task.updates]);
  const ownerAgentId = task.agent?.id ?? null;
  const forkSourceAgentId = resolveForkSourceAgentId(isPersonalTodo, ownerAgentId, currentAgentId);
  const canAdvanceInCurrent = Boolean(
    (task.status === "todo" || task.status === "watching") &&
    onAdvanceInCurrent &&
    currentAgentId &&
    (!ownerAgentId || ownerAgentId === currentAgentId),
  );
  const transferCandidates = useMemo(
    () =>
      buildTransferCandidates(isPersonalTodo, snapshot.activeAgents, ownerAgentId, currentAgentId),
    [currentAgentId, isPersonalTodo, ownerAgentId, snapshot.activeAgents],
  );

  const runMutation = useCallback(
    async (fn: () => Promise<HubSnapshot>, successMsg?: string) => {
      setBusy(true);
      try {
        const next = await fn();
        onUpdated(next);
        if (successMsg) toast.show(successMsg, { variant: "success" });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    },
    [onUpdated, toast],
  );

  const handleOpenParent = useCallback(() => {
    if (parentTask) onSelectTask(parentTask.id);
  }, [onSelectTask, parentTask]);
  const handleStartEditTitle = useCallback(() => setEditingTitle(true), []);
  const handleCancelEditTitle = useCallback(() => {
    setTitleDraft(task.title);
    setEditingTitle(false);
  }, [task.title]);
  const handleStartEditDesc = useCallback(() => setEditingDesc(true), []);
  const handleCancelEditDesc = useCallback(() => {
    setDescDraft(task.description);
    setEditingDesc(false);
  }, [task.description]);
  const handleToggleBlockedPicker = useCallback(() => setShowBlockedByPicker((v) => !v), []);
  const handleToggleTransferPicker = useCallback(() => setShowTransferPicker((v) => !v), []);
  const handleAddSubtask = useCallback(() => onCreateSubtask(task.id), [onCreateSubtask, task.id]);
  const handleAdvanceCurrent = useCallback(() => {
    if (onAdvanceInCurrent) onAdvanceInCurrent(task);
  }, [onAdvanceInCurrent, task]);
  const handleStartDelete = useCallback(() => setConfirmDelete(true), []);
  const handleCancelDelete = useCallback(() => setConfirmDelete(false), []);

  const handleStatusChange = useCallback(
    (status: TaskStatus) => {
      if (status === task.status || busy) return;
      void runMutation(() =>
        updateTask({ workspaceId: snapshot.rootWorkspaceId, taskId: task.id, status }),
      );
    },
    [busy, runMutation, snapshot.rootWorkspaceId, task.id, task.status, updateTask],
  );

  const handleSaveTitle = useCallback(() => {
    const trimmed = titleDraft.trim();
    setEditingTitle(false);
    if (!trimmed || trimmed === task.title) {
      setTitleDraft(task.title);
      return;
    }
    void runMutation(() =>
      updateTask({ workspaceId: snapshot.rootWorkspaceId, taskId: task.id, title: trimmed }),
    );
  }, [runMutation, snapshot.rootWorkspaceId, task.id, task.title, titleDraft, updateTask]);

  const handleSaveDesc = useCallback(() => {
    setEditingDesc(false);
    if (descDraft.trim() === task.description.trim()) return;
    void runMutation(() =>
      updateTask({
        workspaceId: snapshot.rootWorkspaceId,
        taskId: task.id,
        description: descDraft.trim(),
      }),
    );
  }, [descDraft, runMutation, snapshot.rootWorkspaceId, task.description, task.id, updateTask]);

  const handleSaveBlockerNote = useCallback(() => {
    if (blockerDraft.trim() === task.blockerNote.trim()) return;
    void runMutation(() =>
      updateTask({
        workspaceId: snapshot.rootWorkspaceId,
        taskId: task.id,
        blockerNote: blockerDraft.trim(),
      }),
    );
  }, [blockerDraft, runMutation, snapshot.rootWorkspaceId, task.blockerNote, task.id, updateTask]);

  const handleToggleDependency = useCallback(
    (depId: string) => {
      const nextBlockedBy = task.blockedBy.includes(depId)
        ? task.blockedBy.filter((id) => id !== depId)
        : [...task.blockedBy, depId];
      void runMutation(() =>
        updateTask({
          workspaceId: snapshot.rootWorkspaceId,
          taskId: task.id,
          blockedBy: nextBlockedBy,
        }),
      );
    },
    [runMutation, snapshot.rootWorkspaceId, task.blockedBy, task.id, updateTask],
  );

  const handleAddUpdate = useCallback(() => {
    const trimmed = updateDraft.trim();
    if (!trimmed || busy) return;
    setUpdateDraft("");
    void runMutation(() =>
      updateTask({
        workspaceId: snapshot.rootWorkspaceId,
        taskId: task.id,
        addUpdateText: trimmed,
      }),
    );
  }, [busy, runMutation, snapshot.rootWorkspaceId, task.id, updateDraft, updateTask]);

  const handleUnassignAgent = useCallback(() => {
    void runMutation(() =>
      assignTaskAgent({
        workspaceId: snapshot.rootWorkspaceId,
        taskId: task.id,
        agentId: null,
      }),
    );
  }, [assignTaskAgent, runMutation, snapshot.rootWorkspaceId, task.id]);

  const handleForkTask = useCallback(() => {
    if (!forkSourceAgentId || busy) return;
    const run = async () => {
      setBusy(true);
      try {
        const res = await forkTask({
          workspaceId: snapshot.rootWorkspaceId,
          taskId: task.id,
          sourceAgentId: forkSourceAgentId,
        });
        onUpdated(res.snapshot);
        toast.show(
          res.forkMode === "native"
            ? `已原生 Fork 新对话处理 ${task.code}`
            : `已携带上下文 Fork 新对话处理 ${task.code}`,
          { variant: "success" },
        );
        onOpenAgent(res.agentId, res.workspaceId);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    };
    void run();
  }, [
    busy,
    forkSourceAgentId,
    forkTask,
    onOpenAgent,
    onUpdated,
    snapshot.rootWorkspaceId,
    task.code,
    task.id,
    toast,
  ]);

  const handleTransferTo = useCallback(
    (target: { id: string; title: string }) => {
      if (busy) return;
      setShowTransferPicker(false);
      void runMutation(
        () =>
          assignTaskAgent({
            workspaceId: snapshot.rootWorkspaceId,
            taskId: task.id,
            agentId: target.id,
          }),
        target.id === currentAgentId
          ? `已将 ${task.code} 关联给当前对话`
          : `已将 ${task.code} 关联给「${target.title}」`,
      );
    },
    [
      assignTaskAgent,
      busy,
      currentAgentId,
      runMutation,
      snapshot.rootWorkspaceId,
      task.code,
      task.id,
    ],
  );

  const spawnWithIsolation = useCallback(
    (isolateWorktree: boolean) => {
      const run = async () => {
        setBusy(true);
        try {
          const res = await spawnAgent({
            workspaceId: snapshot.rootWorkspaceId,
            taskId: task.id,
            isolateWorktree,
          });
          onUpdated(res.snapshot);
          onOpenAgent(res.agentId, res.workspaceId);
        } catch (err) {
          toast.error(err instanceof Error ? err.message : String(err));
        } finally {
          setBusy(false);
        }
      };
      void run();
    },
    [onOpenAgent, onUpdated, snapshot.rootWorkspaceId, spawnAgent, task.id, toast],
  );

  const handleSpawnLocal = useCallback(() => spawnWithIsolation(false), [spawnWithIsolation]);
  const handleSpawnWorktree = useCallback(() => spawnWithIsolation(true), [spawnWithIsolation]);

  const handleCommit = useCallback(() => {
    if (!linkedWorkspace) return;
    const run = async () => {
      setBusy(true);
      try {
        const res = await commitWorkspace({
          rootWorkspaceId: snapshot.rootWorkspaceId,
          targetWorkspaceId: linkedWorkspace.id,
        });
        onUpdated(res.snapshot);
        toast.show(res.message, { variant: res.ok ? "success" : "warning" });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    };
    void run();
  }, [commitWorkspace, linkedWorkspace, onUpdated, snapshot.rootWorkspaceId, toast]);

  const handleIntegrate = useCallback(() => {
    if (!linkedWorkspace || linkedWorkspace.isRoot) return;
    const run = async () => {
      setBusy(true);
      try {
        const res = await integrateBranch({
          rootWorkspaceId: snapshot.rootWorkspaceId,
          sourceWorkspaceId: linkedWorkspace.id,
        });
        onUpdated(res.snapshot);
        toast.show(res.message, { variant: res.ok ? "success" : "error" });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    };
    void run();
  }, [integrateBranch, linkedWorkspace, onUpdated, snapshot.rootWorkspaceId, toast]);

  const handleConfirmDelete = useCallback(() => {
    const run = async () => {
      setBusy(true);
      try {
        const next = await deleteTask({ workspaceId: snapshot.rootWorkspaceId, taskId: task.id });
        onUpdated(next);
        onClose();
        toast.show(`已删除 ${task.code}`, { variant: "info" });
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(false);
      }
    };
    void run();
  }, [deleteTask, onClose, onUpdated, snapshot.rootWorkspaceId, task.code, task.id, toast]);

  const addUpdateDisabled = busy || !updateDraft.trim();
  const muted = theme.colors.foregroundMuted;

  return (
    <View
      style={transparentBackground ? themed.styles.containerTransparent : themed.styles.container}
    >
      {!hideHeader ? (
        <View style={themed.styles.header}>
          <View style={styles.headerLeft}>
            <Icon
              name={statusIconName(task.status)}
              size={15}
              color={statusColor(theme, task.status)}
            />
            <Text style={themed.styles.codeText}>{task.code}</Text>
            {parentTask ? (
              <Pressable
                accessibilityRole="button"
                onPress={handleOpenParent}
                style={themed.styles.parentLink}
              >
                <Text style={themed.styles.parentLinkText}>↑ {parentTask.code}</Text>
              </Pressable>
            ) : null}
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel="关闭详情"
            onPress={onClose}
            style={styles.iconBtn}
          >
            <Icon name="X" size={16} color={muted} />
          </Pressable>
        </View>
      ) : null}

      <ScrollView
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
        showsVerticalScrollIndicator={false}
      >
        <TaskTitleSection
          title={task.title}
          editing={editingTitle}
          draft={titleDraft}
          muted={muted}
          themed={themed}
          onChangeDraft={setTitleDraft}
          onSave={handleSaveTitle}
          onCancel={handleCancelEditTitle}
          onStartEdit={handleStartEditTitle}
        />

        <TaskDispatchSection
          task={task}
          rootWorkspaceId={snapshot.rootWorkspaceId}
          currentAgentId={currentAgentId}
          forkSourceAgentId={forkSourceAgentId}
          transferCandidates={transferCandidates}
          showTransferPicker={showTransferPicker}
          canAdvanceInCurrent={canAdvanceInCurrent}
          busy={busy}
          theme={theme}
          themed={themed}
          onAdvance={handleAdvanceCurrent}
          onFork={handleForkTask}
          onToggleTransfer={handleToggleTransferPicker}
          onTransferTo={handleTransferTo}
        />

        <View style={styles.section}>
          <Text style={themed.styles.sectionLabel}>状态</Text>
          <View style={styles.chipRow}>
            {TASK_STATUS_ORDER.map((status) => (
              <StatusChip
                key={status}
                status={status}
                active={task.status === status}
                disabled={busy}
                themed={themed}
                onSelect={handleStatusChange}
              />
            ))}
          </View>
        </View>

        <TaskDependenciesSection
          task={task}
          resolvedDeps={resolvedDeps}
          dependencyCandidates={dependencyCandidates}
          showPicker={showBlockedByPicker}
          blockerDraft={blockerDraft}
          busy={busy}
          muted={muted}
          themed={themed}
          onTogglePicker={handleToggleBlockedPicker}
          onSelectTask={onSelectTask}
          onToggleDep={handleToggleDependency}
          onChangeBlockerDraft={setBlockerDraft}
          onSaveBlockerNote={handleSaveBlockerNote}
        />

        {!isPersonalTodo ? (
          <BranchSection
            task={task}
            linkedWorkspace={linkedWorkspace}
            integrationBranch={snapshot.integrationBranch}
            busy={busy}
            theme={theme}
            themed={themed}
            onCommit={handleCommit}
            onIntegrate={handleIntegrate}
          />
        ) : null}

        {!task.parentTaskId ? (
          <TaskSubtasksSection
            subtasks={subtasks}
            theme={theme}
            themed={themed}
            onAddSubtask={handleAddSubtask}
            onSelectTask={onSelectTask}
          />
        ) : null}

        {!isPersonalTodo ? (
          <TaskOwnerSection
            task={task}
            isGitRepo={isGitRepo}
            busy={busy}
            theme={theme}
            themed={themed}
            onOpenAgent={onOpenAgent}
            onUnassign={handleUnassignAgent}
            onSpawnLocal={handleSpawnLocal}
            onSpawnWorktree={handleSpawnWorktree}
          />
        ) : null}

        <TaskDescriptionSection
          description={task.description}
          editing={editingDesc}
          draft={descDraft}
          muted={muted}
          themed={themed}
          onStartEdit={handleStartEditDesc}
          onChangeDraft={setDescDraft}
          onSave={handleSaveDesc}
          onCancel={handleCancelEditDesc}
        />

        <TaskUpdatesSection
          updates={sortedUpdates}
          draft={updateDraft}
          disabled={addUpdateDisabled}
          muted={muted}
          themed={themed}
          onChangeDraft={setUpdateDraft}
          onSubmit={handleAddUpdate}
        />

        <TaskDeleteSection
          taskCode={task.code}
          confirmDelete={confirmDelete}
          busy={busy}
          muted={muted}
          themed={themed}
          onStart={handleStartDelete}
          onCancel={handleCancelDelete}
          onConfirm={handleConfirmDelete}
        />
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  headerLeft: { flexDirection: "row", alignItems: "center", gap: 8 },
  iconBtn: { padding: 5, borderRadius: 4 },
  scroll: { flex: 1 },
  scrollContent: { padding: 16, gap: 18 },
  titleRow: { flexDirection: "row", alignItems: "flex-start", gap: 6 },
  section: { gap: 8 },
  sectionHeader: { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  chipRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  inlineInputRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  branchTop: { flexDirection: "row", alignItems: "center", gap: 6 },
  rowGap6: { flexDirection: "row", gap: 6 },
  colGap8: { gap: 8 },
  agentMain: { flex: 1, flexDirection: "row", alignItems: "center", gap: 8 },
  agentTextCol: { flex: 1, gap: 1 },
  externalBlock: { gap: 6, marginTop: 4 },
  externalList: { gap: 2 },
  spawnRow: { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  updatesList: { gap: 8, marginTop: 4 },
  deleteConfirmRow: { flexDirection: "row", alignItems: "center", gap: 8 },
  deleteTrigger: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    alignSelf: "flex-start",
    paddingVertical: 4,
  },
});
