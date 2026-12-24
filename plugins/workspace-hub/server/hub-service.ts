import type { PluginHandlerContext, PluginSettings } from "@getpaseo/plugin/server";
import { randomUUID } from "node:crypto";

type PaseoApi = PluginHandlerContext["paseo"];
import {
  AGENT_META_LEGACY_ROLE_KEY,
  AGENT_META_ROLE_KEY,
  AGENT_META_TASK_ID_KEY,
  HUB_META_ENABLED_KEY,
  HUB_META_LEGACY_ENABLED_KEY,
  HUB_META_ROOT_KEY,
  PARENT_AGENT_ID_LABEL,
  TASK_STATUS_LABEL,
  TASK_STATUS_ORDER,
  type HubListItem,
  type HubMode,
  type HubSnapshot,
  type HubSummaryBadge,
  type HubTaskItem,
  type HubWorkspaceMember,
  type LinkableAgent,
  type LinkableWorkspace,
  type LinkedAgentInfo,
  type ProposedTaskItem,
  type StoredHubState,
  type StoredTask,
  type StoredTaskProposal,
  type SummaryModelOption,
  type TaskStatus,
} from "../shared/schema.js";
import {
  DEFAULT_HUB_SETTINGS,
  type WorkspaceHubSettings,
  type WorkspaceHubSettingsSchema,
} from "../shared/settings.js";
import {
  allocateTaskCode,
  buildWorkspacePromptReminder,
  findTaskByCodeOrId,
  normalizePrefix,
  shouldInjectReminderForState,
} from "./context-builder.js";
import {
  commitAllChanges,
  computeOverlappingFiles,
  inspectBranchAgainstTarget,
  inspectGitWorkspace,
  mergeBranchIntoTarget,
  resolveIntegrationReadiness,
} from "./git.js";
import {
  createEmptyStoredHub,
  getHubStatePath,
  isAgentTodoHubId,
  listAllStoredHubs,
  makeAgentTodoHubId,
  mutateStoredHub,
  readStoredHub,
  writeTasksMarkdown,
} from "./store.js";
import {
  computeSummaryFingerprint,
  generateWorkspaceSummary,
  listSummaryModelOptions,
} from "./summarizer.js";

type WorkspaceEntry = Awaited<ReturnType<PaseoApi["workspaces"]["list"]>>["entries"][number];
type AgentEntry = Awaited<ReturnType<PaseoApi["agents"]["list"]>>["entries"][number]["agent"];
type GitWorkspaceInfo = Awaited<ReturnType<typeof inspectGitWorkspace>>;
type BranchPreviewInfo = Awaited<ReturnType<typeof inspectBranchAgainstTarget>>;

export interface HubActivationEvent {
  hubId: string;
  rootWorkspaceId: string;
  affectedWorkspaceIds: string[];
  affectedAgentIds: string[];
  enabled: boolean;
}

interface HubIndexSnapshot {
  enabledHubs: StoredHubState[];
  byHubId: Map<string, StoredHubState>;
  byAgentId: Map<string, StoredHubState>;
  byHomeWorkspaceId: Map<string, StoredHubState[]>;
  todoByHubId: Map<string, StoredHubState>;
  todoByAgentId: Map<string, StoredHubState>;
  cachedAt: number;
}

type ChangeListener = (rootWorkspaceId: string) => void;
type ActivationListener = (event: HubActivationEvent) => void;

const GIT_CACHE_TTL_MS = 15_000;
const MAX_STORED_PROPOSALS = 40;
const AUTO_SUMMARY_DEBOUNCE_MS = 8_000;
const AUTO_SUMMARY_INITIAL_DELAY_MS = 1_500;
const AUTO_SUMMARY_COOLDOWN_MS = 90_000;
const RECENT_ACTIVE_WINDOW_MS = 24 * 60 * 60 * 1000;

function isAgentActiveRunning(status: string): boolean {
  return status === "running" || status === "initializing";
}

function inferAutoTaskStatus(agent: { status: string; updatedAt: string }): TaskStatus {
  if (isAgentActiveRunning(agent.status)) return "in_progress";
  const ts = Date.parse(agent.updatedAt);
  if (Number.isFinite(ts) && Date.now() - ts <= RECENT_ACTIVE_WINDOW_MS) {
    return "in_progress";
  }
  return "todo";
}

function isTransientSystemErrorText(text: string): boolean {
  const t = text.trim();
  if (!t) return false;
  return (
    /^\[System Error\]/i.test(t) ||
    /\bACP process\b.*(exited|terminated|closed|crash|restart|died|EOF|disconnect)/i.test(t) ||
    /^Provider process exited/i.test(t)
  );
}

function wsTitle(ws: WorkspaceEntry): string {
  return ws.title?.trim() || ws.projectDisplayName?.trim() || ws.id;
}

function isWsArchived(ws: WorkspaceEntry): boolean {
  const archivedAt = (ws as { archivedAt?: string | null }).archivedAt;
  return Boolean(archivedAt) || Boolean(ws.background);
}

function readStringMeta(meta: unknown, key: string): string | null {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return null;
  const val = (meta as Record<string, unknown>)[key];
  return typeof val === "string" && val.trim() ? val.trim() : null;
}

function readBooleanMeta(meta: unknown, key: string): boolean | null {
  if (!meta || typeof meta !== "object" || Array.isArray(meta)) return null;
  const val = (meta as Record<string, unknown>)[key];
  return typeof val === "boolean" ? val : null;
}

function readAgentRole(meta: unknown): string | null {
  return (
    readStringMeta(meta, AGENT_META_ROLE_KEY) ?? readStringMeta(meta, AGENT_META_LEGACY_ROLE_KEY)
  );
}

function readWorkspaceMetaEnabled(meta: unknown): boolean | null {
  return (
    readBooleanMeta(meta, HUB_META_ENABLED_KEY) ??
    readBooleanMeta(meta, HUB_META_LEGACY_ENABLED_KEY)
  );
}

function readParentAgentId(agent: { labels?: unknown }): string | null {
  return readStringMeta(agent.labels, PARENT_AGENT_ID_LABEL);
}

function findAgentByIdOrPrefix(
  agents: readonly AgentEntry[],
  rawRef: string,
): { agent: AgentEntry | null; ambiguous: boolean } {
  const needle = rawRef.trim();
  if (!needle) return { agent: null, ambiguous: false };
  const exact = agents.find((a) => a.id === needle);
  if (exact) return { agent: exact, ambiguous: false };
  if (needle.length < 4) return { agent: null, ambiguous: false };
  const lower = needle.toLowerCase();
  const matches = agents.filter((a) => a.id.toLowerCase().startsWith(lower));
  if (matches.length === 1) return { agent: matches[0]!, ambiguous: false };
  return { agent: null, ambiguous: matches.length > 1 };
}

function collectHubAgents(params: {
  allAgents: readonly AgentEntry[];
  stored: StoredHubState;
  byAgentId: ReadonlyMap<string, StoredHubState>;
  isDedicatedHome: boolean;
}): AgentEntry[] {
  const { allAgents, stored, byAgentId, isDedicatedHome } = params;
  const active = allAgents.filter((a) => !a.background);
  const dismissed = new Set(stored.dismissedAgentIds);
  const explicitIds = new Set<string>(stored.memberAgentIds);
  for (const t of stored.tasks) {
    if (t.agentId) explicitIds.add(t.agentId);
  }
  if (stored.coordinatorAgentId) explicitIds.add(stored.coordinatorAgentId);

  const included = new Map<string, AgentEntry>();
  for (const a of active) {
    if (explicitIds.has(a.id)) {
      included.set(a.id, a);
      continue;
    }
    if (
      isDedicatedHome &&
      stored.homeWorkspaceId &&
      a.workspaceId === stored.homeWorkspaceId &&
      !dismissed.has(a.id)
    ) {
      const otherOwner = byAgentId.get(a.id);
      if (!otherOwner || otherOwner.id === stored.id) {
        included.set(a.id, a);
      }
    }
  }

  // 通过原生 create_agent 派出的子对话自动继承父对话所属工作项（若未显式移到其他工作项）
  let grew = true;
  while (grew) {
    grew = false;
    for (const a of active) {
      if (included.has(a.id) || dismissed.has(a.id)) continue;
      const otherOwner = byAgentId.get(a.id);
      if (otherOwner && otherOwner.id !== stored.id) continue;
      const parentId = readParentAgentId(a);
      if (parentId && included.has(parentId)) {
        included.set(a.id, a);
        grew = true;
      }
    }
  }

  return Array.from(included.values());
}

function toResolvedHubRef(
  hub: StoredHubState,
  workspaceId: string | null,
): { rootId: string; title: string; isExternal: boolean; mode: HubMode } {
  const mode: HubMode = hub.mode === "todo" || isAgentTodoHubId(hub.id) ? "todo" : "hub";
  return {
    rootId: hub.id,
    title: mode === "todo" ? "当前对话待办" : hub.title?.trim() || hub.id,
    isExternal:
      mode === "hub" &&
      Boolean(hub.homeWorkspaceId && workspaceId && hub.homeWorkspaceId !== workspaceId),
    mode,
  };
}

function syncAutoTaskFromAgent(
  t: StoredTask,
  agentById: ReadonlyMap<string, AgentEntry>,
  curCountByAgent: ReadonlyMap<string, number>,
  now: string,
): { task: StoredTask; changed: boolean } {
  if (!t.agentId) return { task: t, changed: false };
  const ag = agentById.get(t.agentId);
  if (!ag) return { task: t, changed: false };
  let nextTitle = t.title;
  let nextStatus = t.status;
  const liveTitle = ag.title?.trim();
  if (!t.titleLocked && liveTitle && liveTitle !== t.title) {
    nextTitle = liveTitle;
  }
  if (!t.titleLocked && curCountByAgent.get(t.agentId) === 1) {
    if (t.status === "todo" && isAgentActiveRunning(ag.status)) {
      nextStatus = "in_progress";
    } else if (
      t.status === "in_progress" &&
      t.updates.length === 0 &&
      inferAutoTaskStatus(ag) === "todo"
    ) {
      nextStatus = "todo";
    }
  }
  if (nextTitle === t.title && nextStatus === t.status) return { task: t, changed: false };
  return { task: { ...t, title: nextTitle, status: nextStatus, updatedAt: now }, changed: true };
}

function buildMemberWorkspaceBadge(
  hub: StoredHubState,
  wsAgentIds: ReadonlySet<string>,
  extraTodoTasks: ReadonlyArray<{ status: TaskStatus }> = [],
): HubSummaryBadge {
  const title = hub.title?.trim() || hub.id;
  const localTasks = hub.tasks.filter((t) => t.agentId && wsAgentIds.has(t.agentId));
  const combinedTasks = extraTodoTasks.length > 0 ? [...localTasks, ...extraTodoTasks] : localTasks;
  const hasBlocked = combinedTasks.some((t) => t.status === "blocked");
  const hasInProgress = combinedTasks.some((t) => t.status === "in_progress");
  const shortTitle = truncateBadgeTitle(title, 16);
  const todoCounts = countTaskStatuses(extraTodoTasks);
  let todoSuffix = "";
  if (todoCounts.activeTotal > 0 || todoCounts.watchingCount > 0) {
    const todoLabel = formatBadgeCompactLabel(todoCounts);
    if (todoLabel && todoLabel !== "已开启") {
      todoSuffix = ` · ${todoLabel}`;
    }
  }
  const compactLabel = hasBlocked
    ? `归属 · ${shortTitle} · 阻塞中`
    : `归属 · ${shortTitle}${todoSuffix}`;
  let tone: HubSummaryBadge["tone"] = "muted";
  if (hasBlocked) tone = "danger";
  else if (hasInProgress) tone = "accent";
  return computeSummaryBadge({
    enabled: true,
    hubId: hub.id,
    hubTitle: title,
    badgeKind: "member",
    revision: hub.revision,
    tasks: combinedTasks,
    unassignedCount: 0,
    constraintCount: 0,
    compactLabelOverride: compactLabel,
    toneOverride: tone,
  });
}

function buildMultiHubWorkspaceBadge(
  workspaceId: string,
  referencedHubs: ReadonlyMap<string, StoredHubState>,
  wsAgentIds: ReadonlySet<string>,
  extraTodoTasks: ReadonlyArray<{ status: TaskStatus }> = [],
): HubSummaryBadge {
  const localTasks: Array<{ status: TaskStatus }> = [...extraTodoTasks];
  for (const hub of referencedHubs.values()) {
    for (const t of hub.tasks) {
      if (t.agentId && wsAgentIds.has(t.agentId)) {
        localTasks.push(t);
      } else if (!t.agentId && hub.homeWorkspaceId === workspaceId) {
        localTasks.push(t);
      }
    }
  }
  const base = computeSummaryBadge({
    enabled: true,
    hubId: "",
    hubTitle: "",
    badgeKind: "multi",
    revision: 1,
    tasks: localTasks,
    unassignedCount: 0,
    constraintCount: 0,
  });
  const suffix =
    base.compactLabel && base.compactLabel !== "已开启" ? ` · ${base.compactLabel}` : "";
  return {
    ...base,
    compactLabel: `${referencedHubs.size} 工作项${suffix}`,
  };
}

function buildSpawnedTaskPrompt(task: HubTaskItem, explicitPrompt?: string): string {
  if (explicitPrompt?.trim()) return explicitPrompt.trim();
  const lines = [
    `负责任务 [${task.code}] ${task.title}。`,
    task.description ? `任务说明：${task.description}` : "",
    task.blockedByCodes.length > 0 ? `前置依赖：${task.blockedByCodes.join(", ")}` : "",
    task.blockerNote ? `注意事项：${task.blockerNote}` : "",
    "完成后请调用 hub_update_task 同步任务状态与简短结论。",
  ].filter(Boolean);
  return lines.join("\n");
}

function buildAutoTrackedTaskForAgent(params: {
  cur: StoredHubState;
  nextTasks: readonly StoredTask[];
  nextTaskNumber: number;
  ag: AgentEntry;
  now: string;
}): { task: StoredTask; nextTaskNumber: number } {
  const { cur, nextTasks, nextTaskNumber, ag, now } = params;
  const parentAgentId = readParentAgentId(ag);
  // 主对话派出的子对话属于顶层任务，不随机挂到主对话名下的某条任务下
  const parentTask =
    parentAgentId && parentAgentId !== cur.coordinatorAgentId
      ? (nextTasks.find(
          (t) => t.agentId === parentAgentId && t.status !== "done" && t.status !== "watching",
        ) ?? null)
      : null;
  const resolvedParentId = parentTask ? (parentTask.parentTaskId ?? parentTask.id) : null;
  const allocated = allocateTaskCode(
    { ...cur, tasks: [...nextTasks], nextTaskNumber },
    resolvedParentId,
  );
  return {
    nextTaskNumber: allocated.nextTaskNumber,
    task: {
      id: `tsk_${randomUUID().slice(0, 8)}`,
      code: allocated.code,
      parentTaskId: resolvedParentId,
      title: ag.title?.trim() || "进行中的对话",
      titleLocked: false,
      description: "",
      status: inferAutoTaskStatus(ag),
      blockedBy: [],
      blockerNote: "",
      agentId: ag.id,
      workspaceId: ag.workspaceId && ag.workspaceId !== cur.homeWorkspaceId ? ag.workspaceId : null,
      branch: null,
      deliverables: [],
      updates: [],
      createdAt: now,
      updatedAt: now,
    },
  };
}

function buildSyncedAvailableHubs(params: {
  availableHubs: readonly HubListItem[];
  hubId: string;
  hubTitle: string;
  goal: string;
  homeWorkspaceId: string | null;
  summary: HubSummaryBadge;
  updatedAt: string;
}): HubListItem[] {
  const { availableHubs, hubId, hubTitle, goal, homeWorkspaceId, summary, updatedAt } = params;
  return availableHubs.map((item): HubListItem => {
    if (item.hubId !== hubId) return item;
    return {
      hubId: item.hubId,
      title: hubTitle,
      goal,
      homeWorkspaceId,
      summary,
      memberCount: item.memberCount,
      updatedAt,
    };
  });
}

function applyAutoCapturedTaskAdoption(params: {
  task: StoredTask;
  resolvedParentId: string | null;
  title: string;
  description?: string;
  status?: TaskStatus;
  initialStatus: TaskStatus;
  blockedBy?: string[];
  resolvedBlockers: readonly string[];
  blockerNote?: string;
  assignedWsId: string | null;
  branch?: string;
  now: string;
}): StoredTask {
  const {
    task: t,
    resolvedParentId,
    title,
    description,
    status,
    initialStatus,
    blockedBy,
    resolvedBlockers,
    blockerNote,
    assignedWsId,
    branch,
    now,
  } = params;
  return {
    ...t,
    parentTaskId: resolvedParentId,
    title,
    titleLocked: true,
    description: description?.trim() ?? t.description,
    status: status ?? (t.status === "todo" ? initialStatus : t.status),
    blockedBy: blockedBy !== undefined ? Array.from(new Set(resolvedBlockers)) : t.blockedBy,
    blockerNote: blockerNote !== undefined ? blockerNote.trim() : t.blockerNote,
    workspaceId: assignedWsId ?? t.workspaceId,
    branch: branch?.trim() || t.branch,
    updatedAt: now,
  };
}

function resolveSnapshotMetaFields(params: {
  stored: StoredHubState;
  hubId: string;
  workspaceId: string;
  homeWs: WorkspaceEntry | undefined;
  currentWs: WorkspaceEntry | undefined;
  workspaces: readonly HubWorkspaceMember[];
  coordinatorAgent: AgentEntry | null;
}) {
  const { stored, hubId, workspaceId, homeWs, currentWs, workspaces, coordinatorAgent } = params;
  return {
    anchorWsId: homeWs?.id ?? workspaces[0]?.id ?? workspaceId,
    hubTitle: stored.title?.trim() || (homeWs ? wsTitle(homeWs) : hubId),
    projectId: homeWs?.projectId ?? currentWs?.projectId ?? null,
    coordinatorTitle: coordinatorAgent?.title?.trim() ?? null,
    coordinatorStatus: coordinatorAgent?.status ?? null,
  };
}

function resolveAssignedAgentTarget(
  resolvedAgent: AgentEntry | null,
  rawAgentId: string | undefined,
  anchorWsId: string | null,
): { assignedAgentId: string | null; assignedWsId: string | null; agentWsId: string | null } {
  const assignedAgentId = resolvedAgent?.id ?? rawAgentId?.trim() ?? null;
  const agentWsId = resolvedAgent?.workspaceId ?? null;
  const assignedWsId = agentWsId && agentWsId !== anchorWsId ? agentWsId : null;
  return { assignedAgentId, assignedWsId, agentWsId };
}

function findAutoCapturedTask(params: {
  tasks: readonly StoredTask[];
  assignedAgentId: string | null;
  callerAgentId?: string;
  spawnAgent?: boolean;
  status?: TaskStatus;
  resolvedParentId: string | null;
}): StoredTask | null {
  const { tasks, assignedAgentId, callerAgentId, spawnAgent, status, resolvedParentId } = params;
  // 仅当其他对话（如主对话）为刚自动收拢的对话登记任务时才原地升级合并，
  // 避免误覆盖当前对话自己新建的待办，或吞并显式指定的子任务
  if (!assignedAgentId || spawnAgent || status === "todo") return null;
  if (!callerAgentId || callerAgentId === assignedAgentId) return null;
  return (
    tasks.find(
      (t) =>
        t.agentId === assignedAgentId &&
        !t.titleLocked &&
        t.updates.length === 0 &&
        t.status !== "done" &&
        t.status !== "watching" &&
        t.parentTaskId === resolvedParentId,
    ) ?? null
  );
}

function truncateBadgeTitle(text: string, maxLen: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxLen) return trimmed;
  return `${trimmed.slice(0, Math.max(1, maxLen - 1))}…`;
}

function normalizeBranchSlug(raw: string): string {
  return raw
    .trim()
    .toLowerCase()
    .replace(/^feat\/|^fix\/|^chore\//, "")
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 36);
}

function autoBranchName(title: string): string {
  const slug = normalizeBranchSlug(title);
  if (slug.length >= 3) return `feat/${slug}`;
  return `feat/task-${Date.now().toString(36).slice(-5)}`;
}

function countTaskStatuses(tasks: ReadonlyArray<{ status: TaskStatus }>) {
  const counts: Record<TaskStatus, number> = {
    in_progress: 0,
    blocked: 0,
    todo: 0,
    watching: 0,
    done: 0,
  };
  for (const t of tasks) {
    counts[t.status] += 1;
  }
  return {
    inProgressCount: counts.in_progress,
    blockedCount: counts.blocked,
    todoCount: counts.todo,
    watchingCount: counts.watching,
    doneCount: counts.done,
    activeTotal: counts.in_progress + counts.blocked + counts.todo,
  };
}

function formatBadgeCompactLabel(counts: ReturnType<typeof countTaskStatuses>): string {
  const parts: string[] = [];
  if (counts.inProgressCount > 0) parts.push(`${counts.inProgressCount} 进行中`);
  if (counts.blockedCount > 0) parts.push(`${counts.blockedCount} 阻塞中`);
  if (counts.todoCount > 0) parts.push(`${counts.todoCount} 待推进`);
  if (parts.length > 0) return parts.join(" · ");
  if (counts.watchingCount > 0) return `${counts.watchingCount} 观察中`;
  if (counts.doneCount > 0) return `${counts.doneCount} 已完成`;
  return "已开启";
}

function computeSummaryBadge(input: {
  enabled: boolean;
  mode?: HubMode;
  hubId?: string;
  hubTitle?: string;
  badgeKind?: HubSummaryBadge["badgeKind"];
  revision: number;
  tasks: ReadonlyArray<{ status: TaskStatus }>;
  unassignedCount: number;
  constraintCount: number;
  compactLabelOverride?: string;
  toneOverride?: HubSummaryBadge["tone"];
}): HubSummaryBadge {
  const mode: HubMode = input.mode ?? "hub";
  if (!input.enabled) {
    return {
      enabled: false,
      mode,
      hubId: input.hubId ?? "",
      hubTitle: input.hubTitle ?? "",
      badgeKind: input.badgeKind ?? "none",
      revision: input.revision,
      inProgressCount: 0,
      blockedCount: 0,
      todoCount: 0,
      watchingCount: 0,
      doneCount: 0,
      activeTotal: 0,
      unassignedCount: 0,
      constraintCount: 0,
      compactLabel: "",
      tone: "muted",
    };
  }

  const counts = countTaskStatuses(input.tasks);
  const tone = input.toneOverride ?? resolveBadgeTone(counts);

  return {
    enabled: true,
    mode,
    hubId: input.hubId ?? "",
    hubTitle: input.hubTitle ?? "",
    badgeKind: input.badgeKind ?? "home",
    revision: input.revision,
    ...counts,
    unassignedCount: input.unassignedCount,
    constraintCount: input.constraintCount,
    compactLabel: input.compactLabelOverride ?? formatBadgeCompactLabel(counts),
    tone,
  };
}

function resolveBadgeTone(counts: {
  blockedCount: number;
  inProgressCount: number;
  watchingCount: number;
  doneCount: number;
  activeTotal: number;
}): HubSummaryBadge["tone"] {
  if (counts.blockedCount > 0) return "danger";
  if (counts.inProgressCount > 0) return "accent";
  if (counts.doneCount > 0 && counts.activeTotal === 0 && counts.watchingCount === 0) {
    return "success";
  }
  return "muted";
}

function resolveInitialTaskStatus(
  explicit: TaskStatus | undefined,
  blockedCount: number,
  spawnAgent: boolean | undefined,
): TaskStatus {
  if (explicit) return explicit;
  if (blockedCount > 0) return "blocked";
  if (spawnAgent) return "in_progress";
  return "todo";
}

function resolveNextParentId(
  currentParentId: string | null,
  inputParentId: string | null | undefined,
  tasks: readonly StoredTask[],
  selfId: string,
): string | null {
  if (inputParentId === undefined) return currentParentId;
  if (inputParentId === null || !inputParentId.trim()) return null;
  const parent = findTaskByCodeOrId(tasks, inputParentId);
  if (!parent || parent.id === selfId) return null;
  return parent.parentTaskId ?? parent.id;
}

function resolveNextBranch(
  currentBranch: string | null,
  inputBranch: string | null | undefined,
): string | null {
  if (inputBranch === undefined) return currentBranch;
  const trimmed = inputBranch?.trim();
  return trimmed ? trimmed : null;
}

function sortTasksHierarchically(rawTasks: readonly HubTaskItem[]): HubTaskItem[] {
  const statusRank = new Map(TASK_STATUS_ORDER.map((s, idx) => [s, idx]));
  const childrenByParent = new Map<string, HubTaskItem[]>();
  const topLevel: HubTaskItem[] = [];
  for (const item of rawTasks) {
    if (item.parentTaskId) {
      const arr = childrenByParent.get(item.parentTaskId) ?? [];
      arr.push(item);
      childrenByParent.set(item.parentTaskId, arr);
    } else {
      topLevel.push(item);
    }
  }
  const sortList = (list: HubTaskItem[]) =>
    list.sort(
      (a, b) =>
        (statusRank.get(a.status) ?? 9) - (statusRank.get(b.status) ?? 9) ||
        a.code.localeCompare(b.code, undefined, { numeric: true }),
    );
  sortList(topLevel);
  const ordered: HubTaskItem[] = [];
  for (const parent of topLevel) {
    ordered.push(parent);
    const kids = childrenByParent.get(parent.id);
    if (kids) {
      sortList(kids);
      ordered.push(...kids);
    }
  }
  return ordered;
}

function hasSavedHubData(stored: StoredHubState | null): boolean {
  if (!stored) return false;
  return (
    stored.tasks.length > 0 || stored.goal.trim().length > 0 || stored.pinnedConstraints.length > 0
  );
}

function applySingleTaskPatch(
  t: StoredTask,
  allTasks: readonly StoredTask[],
  input: {
    title?: string;
    description?: string;
    status?: TaskStatus;
    parentTaskId?: string | null;
    blockedBy?: string[];
    blockerNote?: string;
    branch?: string | null;
    deliverables?: string[];
    addUpdateText?: string;
    updateAuthor?: string;
    updateSource?: "manual" | "agent";
  },
  now: string,
): StoredTask {
  const nextParentId = resolveNextParentId(t.parentTaskId, input.parentTaskId, allTasks, t.id);
  const nextBlockedBy =
    input.blockedBy === undefined
      ? t.blockedBy
      : Array.from(
          new Set(
            input.blockedBy
              .map((ref) => findTaskByCodeOrId(allTasks, ref)?.id)
              .filter((id): id is string => Boolean(id && id !== t.id)),
          ),
        );

  const nextUpdates = [...t.updates];
  if (input.addUpdateText?.trim()) {
    nextUpdates.push({
      id: randomUUID().slice(0, 8),
      author: input.updateAuthor?.trim() || "我",
      text: input.addUpdateText.trim(),
      createdAt: now,
      source: input.updateSource ?? "manual",
    });
  }

  const trimmedTitle = input.title?.trim();
  return {
    ...t,
    title: trimmedTitle || t.title,
    titleLocked: trimmedTitle ? true : t.titleLocked,
    description: input.description !== undefined ? input.description.trim() : t.description,
    status: input.status ?? t.status,
    parentTaskId: nextParentId,
    blockedBy: nextBlockedBy,
    blockerNote: input.blockerNote !== undefined ? input.blockerNote.trim() : t.blockerNote,
    branch: resolveNextBranch(t.branch, input.branch),
    deliverables: input.deliverables ?? t.deliverables,
    updates: nextUpdates.slice(-20),
    updatedAt: now,
  };
}

function removeTaskReference(tasks: readonly StoredTask[], targetId: string): StoredTask[] {
  const next: StoredTask[] = [];
  for (const t of tasks) {
    if (t.id === targetId) continue;
    next.push({
      ...t,
      parentTaskId: t.parentTaskId === targetId ? null : t.parentTaskId,
      blockedBy: t.blockedBy.filter((id) => id !== targetId),
    });
  }
  return next;
}

function extractTaskWorkspaceMetrics(
  task: StoredTask,
  ownerAgent: LinkedAgentInfo | null,
  wsById: Map<string, HubWorkspaceMember>,
) {
  const primaryWsId = task.workspaceId ?? ownerAgent?.workspaceId ?? null;
  const ws = primaryWsId ? wsById.get(primaryWsId) : undefined;
  const childWs = ws && !ws.isRoot ? ws : null;
  const branch = task.branch?.trim() || (childWs ? childWs.branch : null);
  return {
    workspaceId: primaryWsId,
    branch,
    aheadOfIntegration: childWs ? childWs.aheadOfIntegration : 0,
    conflictCount: childWs ? childWs.conflictFiles.length : 0,
    dirtyCount: ws ? ws.dirtyFiles.length : 0,
    readiness: ws ? ws.readiness : null,
    readinessLabel: ws ? ws.readinessLabel : null,
  };
}

function resolveCoordinatorAgent(
  storedCoordinatorId: string | null,
  hubAgents: readonly AgentEntry[],
): AgentEntry | null {
  if (storedCoordinatorId) {
    const matched = hubAgents.find((a) => a.id === storedCoordinatorId);
    if (matched) return matched;
  }
  return hubAgents.find((a) => readAgentRole(a.metadata) === "coordinator") ?? null;
}

function buildProviderConfigFromAgent(agent: AgentEntry): {
  provider: string;
  thinkingOptionId?: string;
  modeId?: string;
} {
  const providerSpec = agent.model ? `${agent.provider}/${agent.model}` : agent.provider;
  return {
    provider: providerSpec,
    ...(agent.thinkingOptionId ? { thinkingOptionId: agent.thinkingOptionId } : {}),
    ...(agent.currentModeId ? { modeId: agent.currentModeId } : {}),
  };
}

function buildForkTaskPrompt(task: {
  code: string;
  title: string;
  description: string;
  blockerNote: string;
}): string {
  const note = task.description.trim() || task.blockerNote.trim();
  const body = note
    ? `基于当前对话上下文处理 [${task.code}] ${task.title}（${note}）。`
    : `基于当前对话上下文处理 [${task.code}] ${task.title}。`;
  return `${body}完成后请调用 hub_update_task 同步状态与结论。`;
}

function toLinkedAgentInfo(
  agent: AgentEntry,
  rootWsId: string,
  coordinatorId: string | null,
  wsById: Map<string, HubWorkspaceMember>,
  allWsTitleById: Map<string, string>,
  memberIds: ReadonlySet<string>,
  lastInjectedByAgent: Record<string, number>,
): LinkedAgentInfo {
  const wsId = agent.workspaceId ?? rootWsId;
  const ws = agent.workspaceId ? wsById.get(agent.workspaceId) : undefined;
  const isExternal = Boolean(agent.workspaceId && !memberIds.has(agent.workspaceId));
  return {
    id: agent.id,
    title: agent.title?.trim() || agent.id.slice(0, 7),
    workspaceId: wsId,
    workspaceTitle: ws ? ws.title : (allWsTitleById.get(wsId) ?? null),
    isExternal,
    parentAgentId: readParentAgentId(agent),
    status: agent.status,
    provider: agent.provider,
    model: agent.model ?? null,
    branch: ws ? ws.branch : null,
    updatedAt: agent.updatedAt,
    isCoordinator: agent.id === coordinatorId,
    lastInjectedRevision: lastInjectedByAgent[agent.id] ?? 0,
  };
}

export class WorkspaceHubService {
  private readonly listeners = new Set<ChangeListener>();
  private readonly activationListeners = new Set<ActivationListener>();
  private readonly settingsHandle: PluginSettings<typeof WorkspaceHubSettingsSchema> | null;
  // 热路径缓存 workspaceId -> rootWorkspaceId，避免每次发消息反复拉全量 workspace 列表
  private readonly rootIdCache = new Map<
    string,
    { rootId: string; title: string; cachedAt: number }
  >();
  // 短缓存 Git 状态，避免切对话或弹胶囊时重复拉起大量 git 子进程
  private readonly gitWorkspaceCache = new Map<
    string,
    { info: GitWorkspaceInfo; cachedAt: number }
  >();
  private readonly branchPreviewCache = new Map<
    string,
    { preview: BranchPreviewInfo; cachedAt: number }
  >();
  private readonly inFlightSnapshots = new Map<string, Promise<HubSnapshot>>();
  private hubIndexCache: HubIndexSnapshot | null = null;
  private readonly forkingSourceAgents = new Set<string>();
  private readonly summaryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly summaryInFlight = new Set<string>();
  private readonly lastSummaryAt = new Map<string, number>();
  private readonly lastSummaryFingerprint = new Map<string, string>();
  private disposed = false;

  constructor(settingsHandle?: PluginSettings<typeof WorkspaceHubSettingsSchema>) {
    this.settingsHandle = settingsHandle ?? null;
  }

  dispose(): void {
    this.disposed = true;
    for (const timer of this.summaryTimers.values()) {
      clearTimeout(timer);
    }
    this.summaryTimers.clear();
  }

  scheduleAutoSummary(
    paseo: PaseoApi,
    rootWorkspaceId: string,
    options?: { delayMs?: number },
  ): void {
    if (this.disposed || isAgentTodoHubId(rootWorkspaceId)) return;
    const prev = this.summaryTimers.get(rootWorkspaceId);
    if (prev) clearTimeout(prev);
    const delayMs = options?.delayMs ?? AUTO_SUMMARY_DEBOUNCE_MS;
    const timer = setTimeout(() => {
      this.summaryTimers.delete(rootWorkspaceId);
      void this.runAutoSummary(paseo, rootWorkspaceId, { force: false });
    }, delayMs);
    this.summaryTimers.set(rootWorkspaceId, timer);
  }

  private async runAutoSummary(
    paseo: PaseoApi,
    rootWorkspaceId: string,
    options: { force: boolean },
  ): Promise<void> {
    if (this.disposed || this.summaryInFlight.has(rootWorkspaceId)) return;
    const settings = await this.readSettings();
    if (!options.force && !settings.autoSummaryEnabled) return;

    let snap: HubSnapshot;
    try {
      snap = await this.buildSnapshot(paseo, rootWorkspaceId, { readOnly: true });
    } catch {
      return;
    }
    if (!snap.enabled || snap.tasks.length === 0) return;

    const fingerprint = computeSummaryFingerprint(snap);
    const hasGoal = snap.goal.trim().length > 0;
    if (!options.force && hasGoal) {
      if (this.lastSummaryFingerprint.get(rootWorkspaceId) === fingerprint) return;
      const lastAt = this.lastSummaryAt.get(rootWorkspaceId) ?? 0;
      if (Date.now() - lastAt < AUTO_SUMMARY_COOLDOWN_MS) return;
    }

    this.summaryInFlight.add(rootWorkspaceId);
    this.notifyChanged(rootWorkspaceId);
    try {
      const generated = await generateWorkspaceSummary(paseo, snap, settings);
      if (generated && !this.disposed) {
        const now = new Date().toISOString();
        await mutateStoredHub(rootWorkspaceId, (cur) => {
          const wasEmpty = !cur.goal.trim();
          return {
            ...cur,
            revision: wasEmpty ? cur.revision + 1 : cur.revision,
            goal: generated,
            summaryUpdatedAt: now,
            summarySourceRevision: cur.revision,
          };
        });
        this.invalidateLinkCache();
        this.lastSummaryAt.set(rootWorkspaceId, Date.now());
        this.lastSummaryFingerprint.set(rootWorkspaceId, fingerprint);
      }
    } catch {
      // 概览生成失败静默降级，不影响主流程
    } finally {
      this.summaryInFlight.delete(rootWorkspaceId);
      this.notifyChanged(rootWorkspaceId);
    }
  }

  async refreshSummary(paseo: PaseoApi, workspaceId: string): Promise<HubSnapshot> {
    const rootId = await this.resolveRootWorkspaceId(paseo, workspaceId);
    const pending = this.summaryTimers.get(rootId);
    if (pending) {
      clearTimeout(pending);
      this.summaryTimers.delete(rootId);
    }
    await this.runAutoSummary(paseo, rootId, { force: true });
    return this.buildSnapshot(paseo, rootId);
  }

  async getSummaryModelOptions(paseo: PaseoApi): Promise<{
    metadataModelLabel: string;
    options: SummaryModelOption[];
  }> {
    return listSummaryModelOptions(paseo);
  }

  private invalidateLinkCache(): void {
    this.hubIndexCache = null;
  }

  private async getHubIndex(): Promise<HubIndexSnapshot> {
    if (this.hubIndexCache && Date.now() - this.hubIndexCache.cachedAt < 60_000) {
      return this.hubIndexCache;
    }
    const allHubs = await listAllStoredHubs();
    const activeEntries = allHubs
      .filter((h) => h.enabled)
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

    const enabledHubs: StoredHubState[] = [];
    const byHubId = new Map<string, StoredHubState>();
    const byAgentId = new Map<string, StoredHubState>();
    const byHomeWorkspaceId = new Map<string, StoredHubState[]>();
    const todoByHubId = new Map<string, StoredHubState>();
    const todoByAgentId = new Map<string, StoredHubState>();

    for (const hub of activeEntries) {
      if (hub.mode === "todo" || isAgentTodoHubId(hub.id)) {
        todoByHubId.set(hub.id, hub);
        const owner = hub.ownerAgentId ?? hub.memberAgentIds[0] ?? null;
        if (owner && !todoByAgentId.has(owner)) {
          todoByAgentId.set(owner, hub);
        }
        continue;
      }

      enabledHubs.push(hub);
      byHubId.set(hub.id, hub);
      if (hub.homeWorkspaceId) {
        const list = byHomeWorkspaceId.get(hub.homeWorkspaceId) ?? [];
        list.push(hub);
        byHomeWorkspaceId.set(hub.homeWorkspaceId, list);
      }
      const refs = new Set<string>(hub.memberAgentIds);
      for (const task of hub.tasks) {
        if (task.agentId) refs.add(task.agentId);
      }
      if (hub.coordinatorAgentId) refs.add(hub.coordinatorAgentId);
      for (const agentId of refs) {
        if (!byAgentId.has(agentId)) {
          byAgentId.set(agentId, hub);
        }
      }
    }

    this.hubIndexCache = {
      enabledHubs,
      byHubId,
      byAgentId,
      byHomeWorkspaceId,
      todoByHubId,
      todoByAgentId,
      cachedAt: Date.now(),
    };
    return this.hubIndexCache;
  }

  private isDedicatedSingleHubWorkspace(params: {
    workspaceId: string | null;
    hub: StoredHubState;
    index: HubIndexSnapshot;
    activeAgents?: readonly AgentEntry[];
  }): boolean {
    const { workspaceId, hub, index, activeAgents } = params;
    // 仅工作区专属默认工作项（id === workspaceId）支持自动收纳同区对话；
    // 经 createHub 新建的独立工作项（hub_*）始终只按显式成员与父子继承收敛，不误吸同区其他对话。
    if (!workspaceId || hub.id !== workspaceId || hub.homeWorkspaceId !== workspaceId) {
      return false;
    }
    const homeList = index.byHomeWorkspaceId.get(workspaceId) ?? [];
    if (homeList.length !== 1 || homeList[0]?.id !== hub.id) return false;
    if (!activeAgents) return true;
    for (const a of activeAgents) {
      if (a.background || a.workspaceId !== workspaceId) continue;
      const other = index.byAgentId.get(a.id);
      if (other && other.id !== hub.id) return false;
    }
    return true;
  }

  private toHubListItem(hub: StoredHubState): HubListItem {
    const title = hub.title?.trim() || hub.id;
    const summary = computeSummaryBadge({
      enabled: true,
      hubId: hub.id,
      hubTitle: title,
      badgeKind: "home",
      revision: hub.revision,
      tasks: hub.tasks,
      unassignedCount: 0,
      constraintCount: hub.pinnedConstraints.length,
    });
    const members = new Set<string>(hub.memberAgentIds);
    if (hub.coordinatorAgentId) members.add(hub.coordinatorAgentId);
    for (const t of hub.tasks) {
      if (t.agentId) members.add(t.agentId);
    }
    return {
      hubId: hub.id,
      title,
      goal: hub.goal.trim(),
      homeWorkspaceId: hub.homeWorkspaceId,
      summary,
      memberCount: members.size,
      updatedAt: hub.updatedAt,
    };
  }

  async listHubs(): Promise<HubListItem[]> {
    const index = await this.getHubIndex();
    return index.enabledHubs.map((h) => this.toHubListItem(h));
  }

  private invalidateGitCache(): void {
    this.gitWorkspaceCache.clear();
    this.branchPreviewCache.clear();
  }

  private async getCachedGitWorkspace(cwd: string): Promise<GitWorkspaceInfo> {
    const now = Date.now();
    const cached = this.gitWorkspaceCache.get(cwd);
    if (cached && now - cached.cachedAt < GIT_CACHE_TTL_MS) {
      return cached.info;
    }
    const info = await inspectGitWorkspace(cwd);
    this.gitWorkspaceCache.set(cwd, { info, cachedAt: Date.now() });
    return info;
  }

  private async getCachedBranchPreview(
    rootCwd: string,
    branch: string | null,
    targetBranch: string | null,
  ): Promise<BranchPreviewInfo> {
    const key = `${rootCwd}::${branch ?? ""}::${targetBranch ?? ""}`;
    const now = Date.now();
    const cached = this.branchPreviewCache.get(key);
    if (cached && now - cached.cachedAt < GIT_CACHE_TTL_MS) {
      return cached.preview;
    }
    const preview = await inspectBranchAgainstTarget(rootCwd, branch, targetBranch);
    this.branchPreviewCache.set(key, { preview, cachedAt: Date.now() });
    return preview;
  }

  private projectTaskItem(params: {
    task: StoredTask;
    agentById: Map<string, AgentEntry>;
    assignedAgentIds: Set<string>;
    taskById: Map<string, StoredTask>;
    wsById: Map<string, HubWorkspaceMember>;
    toLinkedAgent: (a: AgentEntry) => LinkedAgentInfo;
  }): HubTaskItem {
    const { task: t, agentById, assignedAgentIds, taskById, wsById, toLinkedAgent } = params;
    const rawOwner = t.agentId ? (agentById.get(t.agentId) ?? null) : null;
    const ownerAgent = rawOwner ? toLinkedAgent(rawOwner) : null;
    if (rawOwner) assignedAgentIds.add(rawOwner.id);

    const parent = t.parentTaskId ? taskById.get(t.parentTaskId) : undefined;
    const metrics = extractTaskWorkspaceMetrics(t, ownerAgent, wsById);
    const lastUpdate = t.updates.at(-1);

    return {
      id: t.id,
      code: t.code,
      parentTaskId: parent ? parent.id : null,
      parentCode: parent ? parent.code : null,
      title: t.title,
      description: t.description,
      status: t.status,
      statusLabel: TASK_STATUS_LABEL[t.status],
      blockedBy: t.blockedBy.filter((id) => taskById.has(id)),
      blockedByCodes: t.blockedBy
        .map((id) => taskById.get(id)?.code)
        .filter((c): c is string => Boolean(c)),
      blockerNote: t.blockerNote,
      agent: ownerAgent,
      ...metrics,
      deliverables: t.deliverables,
      latestUpdate: lastUpdate ? lastUpdate.text : "",
      updates: t.updates,
      hasRunningAgent: Boolean(
        ownerAgent && (ownerAgent.status === "running" || ownerAgent.status === "initializing"),
      ),
      createdAt: t.createdAt,
      updatedAt: t.updatedAt,
    };
  }

  private async collectWorkspaceMembersSnapshot(params: {
    rootWs: WorkspaceEntry | undefined;
    members: Array<{ ws: WorkspaceEntry; membership: "root" | "child" | "attached" }>;
    hubAgents: AgentEntry[];
    stored: StoredHubState;
  }): Promise<{ integrationBranch: string | null; workspaces: HubWorkspaceMember[] }> {
    const { rootWs, members, hubAgents, stored } = params;
    const anchorWs = rootWs ?? members[0]?.ws;
    if (!anchorWs) {
      return { integrationBranch: stored.integrationBranch?.trim() || null, workspaces: [] };
    }
    const gitByWsId = new Map<string, GitWorkspaceInfo>();
    await Promise.all(
      members.map(async (m) => {
        gitByWsId.set(m.ws.id, await this.getCachedGitWorkspace(m.ws.workspaceDirectory));
      }),
    );
    const rootGit = gitByWsId.get(anchorWs.id) ?? {
      isGitRepo: false,
      branch: null,
      lastCommit: null,
      dirtyFiles: [],
    };
    const integrationBranch = stored.integrationBranch?.trim() || rootGit.branch || null;

    const agentCountByWs = new Map<string, number>();
    for (const a of hubAgents) {
      if (!a.workspaceId) continue;
      agentCountByWs.set(a.workspaceId, (agentCountByWs.get(a.workspaceId) ?? 0) + 1);
    }

    const workspaces: HubWorkspaceMember[] = await Promise.all(
      members.map(async (m) => {
        const g = gitByWsId.get(m.ws.id)!;
        const preview =
          m.membership !== "root" && g.isGitRepo && anchorWs.projectId === m.ws.projectId
            ? await this.getCachedBranchPreview(
                anchorWs.workspaceDirectory,
                g.branch,
                integrationBranch,
              )
            : { ahead: 0, behind: 0, conflictFiles: [] as string[] };
        const { readiness, label } = resolveIntegrationReadiness({
          isRoot: m.membership === "root",
          isGitRepo: g.isGitRepo,
          dirtyCount: g.dirtyFiles.length,
          rootDirtyCount: rootGit.dirtyFiles.length,
          ahead: preview.ahead,
          conflictCount: preview.conflictFiles.length,
        });
        return {
          id: m.ws.id,
          title: wsTitle(m.ws),
          cwd: m.ws.workspaceDirectory,
          isRoot: m.membership === "root",
          membership: m.membership,
          branch: g.branch,
          lastCommit: g.lastCommit,
          dirtyFiles: g.dirtyFiles,
          aheadOfIntegration: preview.ahead,
          behindIntegration: preview.behind,
          conflictFiles: preview.conflictFiles,
          readiness,
          readinessLabel: label,
          activeAgentCount: agentCountByWs.get(m.ws.id) ?? 0,
        };
      }),
    );

    return { integrationBranch, workspaces };
  }

  onChange(listener: ChangeListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onActivation(listener: ActivationListener): () => void {
    this.activationListeners.add(listener);
    return () => this.activationListeners.delete(listener);
  }

  notifyActivation(event: HubActivationEvent): void {
    for (const listener of this.activationListeners) {
      try {
        listener(event);
      } catch {
        // 忽略单个订阅者异常
      }
    }
  }

  private async emitHubBadgeRefresh(
    hubId: string,
    extra?: {
      workspaceIds?: ReadonlyArray<string | null | undefined>;
      agentIds?: readonly string[];
    },
  ): Promise<void> {
    try {
      const stored = await readStoredHub(hubId);
      const wsIds = new Set<string>();
      if (stored?.homeWorkspaceId) wsIds.add(stored.homeWorkspaceId);
      if (stored) {
        for (const t of stored.tasks) {
          if (t.workspaceId) wsIds.add(t.workspaceId);
        }
      }
      for (const id of extra?.workspaceIds ?? []) {
        if (id) wsIds.add(id);
      }
      const agentIds = new Set<string>(extra?.agentIds ?? []);
      if (stored?.ownerAgentId) agentIds.add(stored.ownerAgentId);
      this.notifyActivation({
        hubId,
        rootWorkspaceId: stored?.homeWorkspaceId ?? hubId,
        affectedWorkspaceIds: Array.from(wsIds),
        affectedAgentIds: Array.from(agentIds),
        enabled: stored?.enabled ?? false,
      });
    } catch {
      // 忽略徽标刷新通知异常
    }
  }

  notifyChanged(rootWorkspaceId: string): void {
    this.invalidateLinkCache();
    for (const listener of this.listeners) {
      try {
        listener(rootWorkspaceId);
      } catch {
        // 忽略单个订阅者异常
      }
    }
  }

  notifyAllChanged(): void {
    this.notifyChanged("*");
  }

  invalidateRootCache(workspaceId?: string): void {
    if (workspaceId) this.rootIdCache.delete(workspaceId);
    else this.rootIdCache.clear();
  }

  async readSettings(): Promise<WorkspaceHubSettings> {
    if (!this.settingsHandle) return DEFAULT_HUB_SETTINGS;
    try {
      const state = await this.settingsHandle.read();
      if (state.status === "ready") return state.values;
    } catch {
      // 回落默认值
    }
    return DEFAULT_HUB_SETTINGS;
  }

  /**
   * 方案 B：工作项与工作区解耦。不再沿 parentWorkspaceId 强行归并子 worktree。
   * 传入 hubId 或 workspaceId 时，优先命中已存工作项，其次查找以此工作区为主工作区的工作项。
   */
  async resolveRootWorkspaceId(
    _paseo: PaseoApi,
    hubOrWorkspaceId: string,
    _allWorkspaces?: WorkspaceEntry[],
  ): Promise<string> {
    const direct = await readStoredHub(hubOrWorkspaceId);
    if (direct) return direct.id;
    const index = await this.getHubIndex();
    const byHome = index.byHomeWorkspaceId.get(hubOrWorkspaceId);
    if (byHome && byHome.length > 0) {
      return byHome[0]!.id;
    }
    return hubOrWorkspaceId;
  }

  private async resolveRootFast(
    paseo: PaseoApi,
    hubOrWorkspaceId: string,
  ): Promise<{ rootId: string; title: string }> {
    const cached = this.rootIdCache.get(hubOrWorkspaceId);
    if (cached && Date.now() - cached.cachedAt < 60_000) {
      return { rootId: cached.rootId, title: cached.title };
    }
    const rootId = await this.resolveRootWorkspaceId(paseo, hubOrWorkspaceId);
    const stored = await readStoredHub(rootId);
    const title = stored?.title?.trim() || rootId;
    this.rootIdCache.set(hubOrWorkspaceId, { rootId, title, cachedAt: Date.now() });
    return { rootId, title };
  }

  private computeEnabled(
    rootWs: WorkspaceEntry | undefined,
    stored: StoredHubState | null,
  ): boolean {
    if (stored !== null) return stored.enabled === true;
    return rootWs ? readWorkspaceMetaEnabled(rootWs.metadata) === true : false;
  }

  async isWorkspaceEnabled(paseo: PaseoApi, workspaceId: string | null): Promise<boolean> {
    if (!workspaceId) return false;
    try {
      const index = await this.getHubIndex();
      if (index.byHubId.has(workspaceId)) return true;
      const homeHubs = index.byHomeWorkspaceId.get(workspaceId);
      if (homeHubs && homeHubs.length > 0) return true;
      const direct = await readStoredHub(workspaceId);
      if (direct !== null) return direct.enabled === true;
      const { entries } = await paseo.workspaces.list();
      const rootWs = entries.find((w) => w.id === workspaceId);
      return this.computeEnabled(rootWs, null);
    } catch {
      return false;
    }
  }

  /**
   * 为指定对话解析其归属的已启用工作项或单对话轻量待办：
   * 1. 显式多对话工作项归属（memberAgentIds / tasks / coordinatorAgentId）最高优；
   * 2. 经 parentAgentId 继承父对话所属多对话工作项；
   * 3. 专一单工作项工作区自动沿用（若该工作区已混用多个工作项，则不自动吸入）；
   * 4. 若允许待办模式（默认 true），命中该对话自己的单对话待办账本（todo_<agentId>）。
   */
  async resolveHubRootForAgent(
    paseo: PaseoApi,
    input: { agentId: string; workspaceId: string | null; parentAgentId?: string | null },
    options?: { includeTodo?: boolean },
  ): Promise<{ rootId: string; title: string; isExternal: boolean; mode: HubMode } | null> {
    const index = await this.getHubIndex();

    const directHub = index.byAgentId.get(input.agentId);
    if (directHub) return toResolvedHubRef(directHub, input.workspaceId);

    if (input.parentAgentId) {
      const parentHub = await this.resolveParentAgentHub(
        paseo,
        input.parentAgentId,
        input.agentId,
        index,
      );
      if (parentHub) return toResolvedHubRef(parentHub, input.workspaceId);
    }

    if (options?.includeTodo !== false) {
      const todoBoard = index.todoByAgentId.get(input.agentId);
      if (todoBoard) return toResolvedHubRef(todoBoard, input.workspaceId);
    }

    if (input.workspaceId) {
      const dedicated = await this.resolveDedicatedWorkspaceHub(
        paseo,
        input.workspaceId,
        input.agentId,
        index,
      );
      if (dedicated) {
        return {
          rootId: dedicated.id,
          title: dedicated.title?.trim() || dedicated.id,
          isExternal: false,
          mode: "hub",
        };
      }
    }

    return null;
  }

  private async resolveParentAgentHub(
    paseo: PaseoApi,
    parentAgentId: string,
    childAgentId: string,
    index: HubIndexSnapshot,
  ): Promise<StoredHubState | null> {
    const parentHub = index.byAgentId.get(parentAgentId);
    if (parentHub && !parentHub.dismissedAgentIds.includes(childAgentId)) {
      return parentHub;
    }
    try {
      const { entries } = await paseo.agents.list({ scope: "active" });
      const parentAgent = entries.find((e) => e.agent.id === parentAgentId)?.agent;
      if (!parentAgent?.workspaceId) return null;
      return this.resolveDedicatedWorkspaceHub(
        paseo,
        parentAgent.workspaceId,
        parentAgent.id,
        index,
        entries.map((e) => e.agent),
      );
    } catch {
      return null;
    }
  }

  private async resolveDedicatedWorkspaceHub(
    paseo: PaseoApi,
    workspaceId: string,
    agentId: string,
    index: HubIndexSnapshot,
    knownActiveAgents?: readonly AgentEntry[],
  ): Promise<StoredHubState | null> {
    const homeHubs = index.byHomeWorkspaceId.get(workspaceId) ?? [];
    if (homeHubs.length !== 1) return null;
    const hub = homeHubs[0]!;
    if (hub.dismissedAgentIds.includes(agentId)) return null;
    let activeAgents = knownActiveAgents;
    if (!activeAgents) {
      try {
        const { entries } = await paseo.agents.list({ scope: "active" });
        activeAgents = entries.map((e) => e.agent);
      } catch {
        activeAgents = undefined;
      }
    }
    const dedicated = this.isDedicatedSingleHubWorkspace({
      workspaceId,
      hub,
      index,
      activeAgents,
    });
    return dedicated ? hub : null;
  }

  /**
   * 供 agent.open.before 钩子判断：当前会话是否归属某个已开启工作项，以及是否为主对话。
   */
  async resolveHubAccessForOpen(
    paseo: PaseoApi,
    input: {
      agentId: string;
      workspaceId: string | null;
      labels?: Readonly<Record<string, string>>;
      metadata?: Readonly<Record<string, unknown>>;
    },
  ): Promise<{ enabled: boolean; isCoordinator: boolean; rootId: string | null }> {
    const parentAgentId = readStringMeta(input.labels, PARENT_AGENT_ID_LABEL);
    const resolved = await this.resolveHubRootForAgent(paseo, {
      agentId: input.agentId,
      workspaceId: input.workspaceId,
      parentAgentId,
    });
    if (!resolved) return { enabled: false, isCoordinator: false, rootId: null };
    if (resolved.mode === "todo") {
      return { enabled: true, isCoordinator: false, rootId: resolved.rootId };
    }
    const stored = await readStoredHub(resolved.rootId);
    const isCoordinator =
      stored?.coordinatorAgentId === input.agentId ||
      readAgentRole(input.metadata) === "coordinator";
    return { enabled: true, isCoordinator, rootId: resolved.rootId };
  }

  /**
   * 返回需要收到状态刷新通知的所有已启用工作项或单对话待办账本。
   */
  async findHubRootsReferencingAgent(
    paseo: PaseoApi,
    input: { agentId: string; workspaceId: string | null },
  ): Promise<string[]> {
    const roots = new Set<string>();
    const index = await this.getHubIndex();
    const direct = index.byAgentId.get(input.agentId);
    if (direct) roots.add(direct.id);
    const todo = index.todoByAgentId.get(input.agentId);
    if (todo) roots.add(todo.id);
    if (input.workspaceId) {
      const dedicated = await this.resolveDedicatedWorkspaceHub(
        paseo,
        input.workspaceId,
        input.agentId,
        index,
      );
      if (dedicated) roots.add(dedicated.id);
    }
    return Array.from(roots);
  }

  private async maybeHealCoordinatorForPrompt(
    paseo: PaseoApi,
    rootId: string,
    stored: StoredHubState,
    agentId: string,
  ): Promise<StoredHubState> {
    if (stored.coordinatorAgentId) return stored;
    try {
      const { entries } = await paseo.agents.list({ scope: "active" });
      const self = entries.find((e) => e.agent.id === agentId)?.agent;
      if (!self || readAgentRole(self.metadata) !== "coordinator") return stored;
      const healed = await mutateStoredHub(rootId, (cur) => {
        if (cur.coordinatorAgentId) return cur;
        return {
          ...cur,
          revision: cur.revision + 1,
          coordinatorAgentId: agentId,
        };
      });
      this.invalidateLinkCache();
      this.notifyChanged(rootId);
      return healed;
    } catch {
      return stored;
    }
  }

  /**
   * 供 agent.prompt.before 钩子调用的热路径：
   * 仅在已开启协同且当前账本 revision 大于该对话上次见过的 revision 时，返回精简增量提醒文本。
   */
  async buildIncrementalPromptReminder(
    paseo: PaseoApi,
    input: { workspaceId: string | null; agentId: string },
  ): Promise<string | null> {
    const settings = await this.readSettings();
    if (!settings.promptInjectionEnabled) return null;

    const resolved = await this.resolveHubRootForAgent(paseo, {
      agentId: input.agentId,
      workspaceId: input.workspaceId,
    });
    if (!resolved) return null;

    const rawStored = await readStoredHub(resolved.rootId);
    if (!rawStored || !rawStored.enabled) return null;

    const stored =
      rawStored.mode === "todo"
        ? rawStored
        : await this.maybeHealCoordinatorForPrompt(
            paseo,
            resolved.rootId,
            rawStored,
            input.agentId,
          );
    if (!shouldInjectReminderForState(stored, input.agentId)) {
      return null;
    }

    const reminder = buildWorkspacePromptReminder({
      state: stored,
      agentId: input.agentId,
      workspaceTitle: resolved.title,
      isCoordinator: stored.mode === "hub" && stored.coordinatorAgentId === input.agentId,
      isExternalAgent: resolved.isExternal,
    });

    // 仅在真正触发增量注入时落盘已同步版本号，确保连续发送消息时不会重复注入
    const syncedRevision = stored.revision;
    try {
      await mutateStoredHub(resolved.rootId, (cur) => ({
        ...cur,
        lastInjectedRevisionByAgent: {
          ...cur.lastInjectedRevisionByAgent,
          [input.agentId]: Math.max(
            cur.lastInjectedRevisionByAgent[input.agentId] ?? 0,
            syncedRevision,
          ),
        },
      }));
      this.invalidateLinkCache();
    } catch {
      // 持久化失败不影响本次提醒返回
    }

    return reminder;
  }

  /**
   * 为普通对话初始化或复用独立的轻量待办账本（mode="todo"），不开启多对话工作项、不扫描同区其他对话。
   */
  async ensureAgentTodoHub(
    _paseo: PaseoApi,
    input: { agentId: string; workspaceId?: string | null },
  ): Promise<{ hubId: string; created: boolean }> {
    const hubId = makeAgentTodoHubId(input.agentId);
    const homeWsId =
      input.workspaceId?.trim() &&
      !input.workspaceId.startsWith("hub_") &&
      !isAgentTodoHubId(input.workspaceId)
        ? input.workspaceId.trim()
        : null;
    const existing = await readStoredHub(hubId);
    if (existing && existing.enabled && existing.mode === "todo") {
      if (!existing.homeWorkspaceId && homeWsId) {
        await mutateStoredHub(hubId, (cur) => ({
          ...cur,
          homeWorkspaceId: cur.homeWorkspaceId ?? homeWsId,
          ownerAgentId: cur.ownerAgentId ?? input.agentId,
        }));
        this.invalidateLinkCache();
      }
      return { hubId, created: false };
    }

    const now = new Date().toISOString();
    await mutateStoredHub(hubId, (cur) => ({
      ...createEmptyStoredHub(hubId, "当前对话待办", homeWsId ?? cur.homeWorkspaceId, {
        mode: "todo",
        ownerAgentId: input.agentId,
      }),
      enabled: true,
      revision: Math.max(1, cur.revision),
      tasks: existing?.mode === "todo" ? existing.tasks : [],
      proposals: existing?.mode === "todo" ? existing.proposals : [],
      nextTaskNumber: existing?.mode === "todo" ? existing.nextTaskNumber : 1,
      memberAgentIds: [input.agentId],
      updatedAt: now,
    }));
    this.invalidateLinkCache();
    return { hubId, created: true };
  }

  /**
   * 普通对话升级为多对话工作项或加入已有工作项时，把该对话尚未迁移的个人待办平滑带入目标工作项。
   */
  private async migrateAgentTodoToHub(agentId: string, targetHubId: string): Promise<number> {
    if (!agentId || isAgentTodoHubId(targetHubId)) return 0;
    const todoHubId = makeAgentTodoHubId(agentId);
    const todo = await readStoredHub(todoHubId);
    if (!todo || !todo.enabled) return 0;

    let migratedCount = 0;
    if (todo.tasks.length > 0 || todo.proposals.length > 0) {
      await mutateStoredHub(targetHubId, (cur) => {
        const existingTaskIds = new Set(cur.tasks.map((t) => t.id));
        const nextTasks = [...cur.tasks];
        let nextTaskNumber = cur.nextTaskNumber;
        const now = new Date().toISOString();

        // 先迁顶层任务再迁子任务，确保子任务能拿到重新编号后的父编码
        const ordered = [
          ...todo.tasks.filter((t) => !t.parentTaskId),
          ...todo.tasks.filter((t) => Boolean(t.parentTaskId)),
        ];
        const codeRemap = new Map<string, string>();
        for (const task of ordered) {
          if (existingTaskIds.has(task.id)) continue;
          const allocated = allocateTaskCode(
            { ...cur, tasks: nextTasks, nextTaskNumber },
            task.parentTaskId,
          );
          nextTaskNumber = allocated.nextTaskNumber;
          codeRemap.set(task.code, allocated.code);
          nextTasks.push({
            ...task,
            code: allocated.code,
            agentId: task.agentId ?? agentId,
            updatedAt: now,
          });
          existingTaskIds.add(task.id);
          migratedCount += 1;
        }

        const existingProposalIds = new Set(cur.proposals.map((p) => p.id));
        const nextProposals = [...cur.proposals];
        for (const proposal of todo.proposals) {
          if (existingProposalIds.has(proposal.id)) continue;
          const remappedCodes: Record<string, string> = {};
          for (const [itemId, oldCode] of Object.entries(proposal.createdTaskCodes)) {
            remappedCodes[itemId] = codeRemap.get(oldCode) ?? oldCode;
          }
          nextProposals.push({
            ...proposal,
            workspaceId: targetHubId,
            createdTaskCodes: remappedCodes,
          });
          existingProposalIds.add(proposal.id);
        }

        return {
          ...cur,
          revision:
            migratedCount > 0 || nextProposals.length > cur.proposals.length
              ? cur.revision + 1
              : cur.revision,
          tasks: nextTasks,
          proposals: nextProposals.slice(-MAX_STORED_PROPOSALS),
          nextTaskNumber,
        };
      });
    }

    await mutateStoredHub(todoHubId, (cur) => ({
      ...cur,
      enabled: false,
      tasks: [],
      proposals: [],
    }));
    this.invalidateLinkCache();
    this.notifyChanged(todoHubId);
    return migratedCount;
  }

  private async detachAgentFromOtherHubs(
    agentId: string,
    keepHubId: string | null,
    agentWorkspaceId: string | null,
  ): Promise<string[]> {
    const index = await this.getHubIndex();
    const touchedHubIds: string[] = [];
    for (const hub of index.enabledHubs) {
      if (hub.id === keepHubId) continue;
      const isMember =
        hub.memberAgentIds.includes(agentId) ||
        hub.coordinatorAgentId === agentId ||
        hub.tasks.some((t) => t.agentId === agentId);
      const isHomeWs = Boolean(agentWorkspaceId && hub.homeWorkspaceId === agentWorkspaceId);
      if (!isMember && !isHomeWs) continue;
      await mutateStoredHub(hub.id, (cur) => ({
        ...cur,
        revision: isMember ? cur.revision + 1 : cur.revision,
        memberAgentIds: cur.memberAgentIds.filter((id) => id !== agentId),
        coordinatorAgentId: cur.coordinatorAgentId === agentId ? null : cur.coordinatorAgentId,
        dismissedAgentIds: isHomeWs
          ? Array.from(new Set([...cur.dismissedAgentIds, agentId]))
          : cur.dismissedAgentIds,
      }));
      touchedHubIds.push(hub.id);
    }
    if (touchedHubIds.length > 0) this.invalidateLinkCache();
    return touchedHubIds;
  }

  async setHubEnabled(
    paseo: PaseoApi,
    input: {
      workspaceId: string;
      hubId?: string;
      enabled: boolean;
      title?: string;
      goal?: string;
      prefix?: string;
      integrationBranch?: string | null;
      initialAgentId?: string;
      coordinatorAgentId?: string;
    },
  ): Promise<HubSnapshot> {
    const { entries: allWorkspaces } = await paseo.workspaces.list();
    const targetHubId =
      input.hubId?.trim() || (await this.resolveRootWorkspaceId(paseo, input.workspaceId));
    const existing = await readStoredHub(targetHubId);
    const homeWsId =
      existing?.homeWorkspaceId ??
      (allWorkspaces.some((w) => w.id === input.workspaceId) ? input.workspaceId : null);
    const homeWs = homeWsId ? allWorkspaces.find((w) => w.id === homeWsId) : undefined;
    if (!existing && !homeWs) {
      throw new Error(`找不到工作空间（${input.workspaceId}）。`);
    }

    const addAgentIds = [input.initialAgentId, input.coordinatorAgentId].filter(
      (id): id is string => Boolean(id?.trim()),
    );
    if (input.enabled) {
      for (const agId of addAgentIds) {
        const touched = await this.detachAgentFromOtherHubs(agId, targetHubId, homeWsId);
        for (const oldId of touched) this.notifyChanged(oldId);
      }
    }

    await mutateStoredHub(
      targetHubId,
      (cur) => {
        const nextMembers = input.enabled
          ? Array.from(new Set([...cur.memberAgentIds, ...addAgentIds]))
          : cur.memberAgentIds;
        const nextDismissed = input.enabled
          ? cur.dismissedAgentIds.filter((id) => !addAgentIds.includes(id))
          : cur.dismissedAgentIds;
        return {
          ...cur,
          id: targetHubId,
          rootWorkspaceId: targetHubId,
          homeWorkspaceId: cur.homeWorkspaceId ?? homeWsId,
          enabled: input.enabled,
          title: input.title?.trim() || cur.title || (homeWs ? wsTitle(homeWs) : targetHubId),
          ...(input.prefix !== undefined ? { prefix: normalizePrefix(input.prefix) } : {}),
          ...(input.goal !== undefined
            ? {
                goal: input.goal.trim(),
                summaryUpdatedAt: new Date().toISOString(),
                summarySourceRevision: cur.revision + (input.enabled ? 1 : 0),
              }
            : {}),
          ...(input.integrationBranch !== undefined
            ? { integrationBranch: input.integrationBranch?.trim() || null }
            : {}),
          ...(input.enabled && input.coordinatorAgentId
            ? { coordinatorAgentId: input.coordinatorAgentId }
            : {}),
          memberAgentIds: nextMembers,
          dismissedAgentIds: nextDismissed,
        };
      },
      { bumpRevision: input.enabled },
    );
    this.invalidateRootCache();
    this.invalidateGitCache();
    this.invalidateLinkCache();

    if (input.enabled) {
      for (const agId of addAgentIds) {
        await this.migrateAgentTodoToHub(agId, targetHubId);
      }
    }

    if (homeWs && homeWs.id === targetHubId) {
      try {
        await paseo.workspaces.ref(homeWs.id).setMetadata({
          [HUB_META_ENABLED_KEY]: input.enabled ? true : null,
        });
      } catch {
        // 写 state.json 已足够生效
      }
    }

    const snapshot = await this.buildSnapshot(paseo, input.workspaceId, {
      hubId: targetHubId,
      agentId: input.initialAgentId ?? input.coordinatorAgentId,
    });
    const affectedWorkspaceIds = Array.from(
      new Set(
        [homeWsId, input.workspaceId, ...snapshot.workspaces.map((w) => w.id)].filter(
          (id): id is string => Boolean(id),
        ),
      ),
    );
    this.notifyChanged(targetHubId);
    this.notifyActivation({
      hubId: targetHubId,
      rootWorkspaceId: homeWsId ?? targetHubId,
      affectedWorkspaceIds,
      affectedAgentIds: Array.from(
        new Set([...snapshot.activeAgents.map((a) => a.id), ...addAgentIds]),
      ),
      enabled: input.enabled,
    });
    return snapshot;
  }

  async createHub(
    paseo: PaseoApi,
    input: {
      title: string;
      homeWorkspaceId?: string | null;
      goal?: string;
      prefix?: string;
      initialAgentId?: string;
      setAsCoordinator?: boolean;
    },
  ): Promise<HubSnapshot> {
    const trimmedTitle = input.title.trim();
    if (!trimmedTitle) {
      throw new Error("工作项名称不能为空。");
    }
    const hubId = `hub_${randomUUID().slice(0, 8)}`;
    const homeWsId = input.homeWorkspaceId?.trim() || null;
    const initialAgentId = input.initialAgentId?.trim() || undefined;
    const coordinatorAgentId = input.setAsCoordinator ? initialAgentId : undefined;

    if (initialAgentId) {
      let agWsId: string | null = homeWsId;
      try {
        const { entries } = await paseo.agents.list({ scope: "active" });
        agWsId = entries.find((e) => e.agent.id === initialAgentId)?.agent.workspaceId ?? homeWsId;
      } catch {
        // 回退使用 homeWsId
      }
      const touched = await this.detachAgentFromOtherHubs(initialAgentId, hubId, agWsId);
      for (const oldId of touched) this.notifyChanged(oldId);
    }

    const now = new Date().toISOString();
    await mutateStoredHub(hubId, () => ({
      ...createEmptyStoredHub(hubId, trimmedTitle, homeWsId),
      enabled: true,
      title: trimmedTitle,
      prefix: input.prefix ? normalizePrefix(input.prefix) : "T",
      goal: input.goal?.trim() ?? "",
      summaryUpdatedAt: input.goal?.trim() ? now : null,
      summarySourceRevision: input.goal?.trim() ? 1 : 0,
      coordinatorAgentId: coordinatorAgentId ?? null,
      memberAgentIds: initialAgentId ? [initialAgentId] : [],
      updatedAt: now,
    }));

    this.invalidateRootCache();
    this.invalidateGitCache();
    this.invalidateLinkCache();

    if (initialAgentId) {
      await this.migrateAgentTodoToHub(initialAgentId, hubId);
    }

    const viewWsId = homeWsId || hubId;
    const snapshot = await this.buildSnapshot(paseo, viewWsId, {
      hubId,
      agentId: initialAgentId,
    });
    const affectedWorkspaceIds = Array.from(
      new Set(
        [homeWsId, ...snapshot.workspaces.map((w) => w.id)].filter((id): id is string =>
          Boolean(id),
        ),
      ),
    );
    this.notifyChanged("*");
    this.notifyActivation({
      hubId,
      rootWorkspaceId: homeWsId ?? hubId,
      affectedWorkspaceIds,
      affectedAgentIds: Array.from(
        new Set([
          ...snapshot.activeAgents.map((a) => a.id),
          ...(initialAgentId ? [initialAgentId] : []),
        ]),
      ),
      enabled: true,
    });
    return snapshot;
  }

  async joinHub(
    paseo: PaseoApi,
    input: { hubId: string; agentId: string; workspaceId?: string },
  ): Promise<HubSnapshot> {
    const targetHub = await readStoredHub(input.hubId);
    if (!targetHub || !targetHub.enabled) {
      throw new Error(`找不到已开启的工作项（${input.hubId}）。`);
    }
    const { entries: agentRows } = await paseo.agents.list({ scope: "active" });
    const agent = agentRows.find((r) => r.agent.id === input.agentId)?.agent ?? null;
    const agentWsId = agent?.workspaceId ?? input.workspaceId ?? null;

    const touchedOld = await this.detachAgentFromOtherHubs(input.agentId, targetHub.id, agentWsId);
    await this.migrateAgentTodoToHub(input.agentId, targetHub.id);
    await mutateStoredHub(targetHub.id, (cur) => {
      const nextRev = cur.revision + 1;
      const nextTasks = [...cur.tasks];
      let nextTaskNumber = cur.nextTaskNumber;
      const hasTask = nextTasks.some((t) => t.agentId === input.agentId);
      if (!hasTask && cur.coordinatorAgentId !== input.agentId && agent) {
        const allocated = allocateTaskCode({ ...cur, tasks: nextTasks, nextTaskNumber }, null);
        nextTaskNumber = allocated.nextTaskNumber;
        const now = new Date().toISOString();
        nextTasks.push({
          id: `tsk_${randomUUID().slice(0, 8)}`,
          code: allocated.code,
          parentTaskId: null,
          title: agent.title?.trim() || "进行中的对话",
          titleLocked: false,
          description: "",
          status: inferAutoTaskStatus(agent),
          blockedBy: [],
          blockerNote: "",
          agentId: agent.id,
          workspaceId:
            agent.workspaceId && agent.workspaceId !== cur.homeWorkspaceId
              ? agent.workspaceId
              : null,
          branch: null,
          deliverables: [],
          updates: [],
          createdAt: now,
          updatedAt: now,
        });
      }
      return {
        ...cur,
        revision: nextRev,
        nextTaskNumber,
        tasks: nextTasks,
        memberAgentIds: Array.from(new Set([...cur.memberAgentIds, input.agentId])),
        dismissedAgentIds: cur.dismissedAgentIds.filter((id) => id !== input.agentId),
      };
    });

    this.invalidateLinkCache();
    for (const oldId of touchedOld) this.notifyChanged(oldId);
    this.notifyChanged(targetHub.id);
    this.notifyActivation({
      hubId: targetHub.id,
      rootWorkspaceId: targetHub.homeWorkspaceId ?? targetHub.id,
      affectedWorkspaceIds: Array.from(
        new Set([targetHub.homeWorkspaceId, agentWsId].filter((id): id is string => Boolean(id))),
      ),
      affectedAgentIds: [input.agentId],
      enabled: true,
    });
    this.scheduleAutoSummary(paseo, targetHub.id);
    return this.buildSnapshot(paseo, agentWsId || targetHub.homeWorkspaceId || targetHub.id, {
      hubId: targetHub.id,
      agentId: input.agentId,
    });
  }

  async leaveHub(
    paseo: PaseoApi,
    input: { hubId: string; agentId: string; workspaceId?: string },
  ): Promise<HubSnapshot> {
    const targetHub = await readStoredHub(input.hubId);
    if (!targetHub) {
      throw new Error(`找不到工作项（${input.hubId}）。`);
    }
    let resolvedAgentWsId: string | null = input.workspaceId ?? null;
    if (!resolvedAgentWsId) {
      try {
        const { entries } = await paseo.agents.list({ scope: "active" });
        resolvedAgentWsId =
          entries.find((e) => e.agent.id === input.agentId)?.agent.workspaceId ?? null;
      } catch {
        // 忽略列表读取异常
      }
    }
    await mutateStoredHub(targetHub.id, (cur) => {
      const now = new Date().toISOString();
      return {
        ...cur,
        revision: cur.revision + 1,
        coordinatorAgentId:
          cur.coordinatorAgentId === input.agentId ? null : cur.coordinatorAgentId,
        memberAgentIds: cur.memberAgentIds.filter((id) => id !== input.agentId),
        dismissedAgentIds: Array.from(new Set([...cur.dismissedAgentIds, input.agentId])),
        tasks: cur.tasks.map((t) =>
          t.agentId === input.agentId && t.status !== "done"
            ? { ...t, agentId: null, updatedAt: now }
            : t,
        ),
      };
    });
    this.invalidateLinkCache();
    this.notifyChanged(targetHub.id);
    this.notifyActivation({
      hubId: targetHub.id,
      rootWorkspaceId: targetHub.homeWorkspaceId ?? targetHub.id,
      affectedWorkspaceIds: Array.from(
        new Set(
          [targetHub.homeWorkspaceId, resolvedAgentWsId].filter((id): id is string => Boolean(id)),
        ),
      ),
      affectedAgentIds: [input.agentId],
      enabled: false,
    });
    this.scheduleAutoSummary(paseo, targetHub.id);
    return this.buildSnapshot(
      paseo,
      resolvedAgentWsId || targetHub.homeWorkspaceId || targetHub.id,
      {
        agentId: input.agentId,
      },
    );
  }

  private resolveMemberWorkspaces(
    homeWs: WorkspaceEntry | undefined,
    allWorkspaces: WorkspaceEntry[],
    hubAgents: readonly AgentEntry[],
  ): Array<{ ws: WorkspaceEntry; membership: "root" | "child" | "attached" }> {
    const result: Array<{ ws: WorkspaceEntry; membership: "root" | "child" | "attached" }> = [];
    const seen = new Set<string>();
    const byId = new Map(allWorkspaces.map((w) => [w.id, w]));

    if (homeWs && !isWsArchived(homeWs)) {
      result.push({ ws: homeWs, membership: "root" });
      seen.add(homeWs.id);
    }

    for (const a of hubAgents) {
      if (!a.workspaceId || seen.has(a.workspaceId)) continue;
      const ws = byId.get(a.workspaceId);
      if (!ws || isWsArchived(ws)) continue;
      let membership: "root" | "child" | "attached" = "attached";
      if (result.length === 0) membership = "root";
      else if (ws.parentWorkspaceId === homeWs?.id) membership = "child";
      result.push({ ws, membership });
      seen.add(ws.id);
    }
    return result;
  }

  private buildDisabledSnapshot(
    currentWs: WorkspaceEntry | undefined,
    currentWorkspaceId: string,
    stored: StoredHubState | null,
    settings: WorkspaceHubSettings,
    availableHubs: HubListItem[],
    agentId?: string,
  ): HubSnapshot {
    const base =
      stored ?? createEmptyStoredHub(currentWorkspaceId, currentWs ? wsTitle(currentWs) : "");
    if (agentId) {
      return {
        enabled: false,
        mode: "todo",
        ownerAgentId: agentId,
        hasSavedState: hasSavedHubData(stored),
        hubId: "",
        homeWorkspaceId: currentWs?.id ?? null,
        currentAgentInHub: false,
        availableHubs,
        revision: 0,
        rootWorkspaceId: currentWorkspaceId,
        currentWorkspaceId,
        projectId: currentWs?.projectId ?? null,
        title: "当前对话待办",
        prefix: base.prefix,
        goal: "",
        summaryUpdatedAt: null,
        summaryGenerating: false,
        integrationBranch: null,
        pinnedConstraints: [],
        coordinatorAgentId: null,
        coordinatorTitle: null,
        coordinatorStatus: null,
        tasks: [],
        proposals: [],
        activeAgents: [],
        unassignedAgents: [],
        workspaces: [],
        overlaps: [],
        summary: computeSummaryBadge({
          enabled: false,
          mode: "todo",
          hubId: "",
          hubTitle: "待办",
          badgeKind: "todo",
          revision: 0,
          tasks: [],
          unassignedCount: 0,
          constraintCount: 0,
        }),
        promptInjectionEnabled: settings.promptInjectionEnabled,
        stateFilePath: getHubStatePath(makeAgentTodoHubId(agentId)),
        updatedAt: base.updatedAt,
      };
    }

    const rev = stored ? stored.revision : 0;
    const title = base.title?.trim() || (currentWs ? wsTitle(currentWs) : currentWorkspaceId);
    return {
      enabled: false,
      mode: "hub",
      ownerAgentId: null,
      hasSavedState: hasSavedHubData(stored),
      hubId: "",
      homeWorkspaceId: currentWs?.id ?? null,
      currentAgentInHub: false,
      availableHubs,
      revision: rev,
      rootWorkspaceId: currentWorkspaceId,
      currentWorkspaceId,
      projectId: currentWs?.projectId ?? null,
      title,
      prefix: base.prefix,
      goal: base.goal.trim(),
      summaryUpdatedAt: base.summaryUpdatedAt,
      summaryGenerating: false,
      integrationBranch: base.integrationBranch,
      pinnedConstraints: base.pinnedConstraints,
      coordinatorAgentId: base.coordinatorAgentId,
      coordinatorTitle: null,
      coordinatorStatus: null,
      tasks: [],
      proposals: [],
      activeAgents: [],
      unassignedAgents: [],
      workspaces: [],
      overlaps: [],
      summary: computeSummaryBadge({
        enabled: false,
        mode: "hub",
        hubId: "",
        hubTitle: "",
        badgeKind: "none",
        revision: rev,
        tasks: [],
        unassignedCount: 0,
        constraintCount: 0,
      }),
      promptInjectionEnabled: settings.promptInjectionEnabled,
      stateFilePath: getHubStatePath(currentWorkspaceId),
      updatedAt: base.updatedAt,
    };
  }

  private assembleTodoSnapshot(params: {
    stored: StoredHubState;
    workspaceId: string;
    agentId?: string;
    currentWs: WorkspaceEntry | undefined;
    allWorkspaces: readonly WorkspaceEntry[];
    allActiveAgents: readonly AgentEntry[];
    availableHubs: readonly HubListItem[];
    settings: WorkspaceHubSettings;
  }): HubSnapshot {
    const {
      stored,
      workspaceId,
      agentId,
      currentWs,
      allWorkspaces,
      allActiveAgents,
      availableHubs,
      settings,
    } = params;
    const ownerAgentId = stored.ownerAgentId ?? stored.memberAgentIds[0] ?? agentId ?? null;
    const ownerAgent = ownerAgentId
      ? (allActiveAgents.find((a) => a.id === ownerAgentId && !a.background) ?? null)
      : null;
    const hubAgents = ownerAgent ? [ownerAgent] : [];
    const allWsTitleById = new Map(allWorkspaces.map((w) => [w.id, wsTitle(w)]));
    const homeWsId = stored.homeWorkspaceId ?? ownerAgent?.workspaceId ?? currentWs?.id ?? null;
    const homeMemberIds = new Set<string>(homeWsId ? [homeWsId] : []);
    const emptyWsById = new Map<string, HubWorkspaceMember>();

    const toLinkedAgent = (a: AgentEntry): LinkedAgentInfo =>
      toLinkedAgentInfo(
        a,
        homeWsId ?? stored.id,
        null,
        emptyWsById,
        allWsTitleById,
        homeMemberIds,
        stored.lastInjectedRevisionByAgent,
      );

    const agentById = new Map(hubAgents.map((a) => [a.id, a]));
    const assignedAgentIds = new Set<string>();
    const taskById = new Map(stored.tasks.map((t) => [t.id, t]));
    const rawTasks = stored.tasks.map((t) =>
      this.projectTaskItem({
        task: t,
        agentById,
        assignedAgentIds,
        taskById,
        wsById: emptyWsById,
        toLinkedAgent,
      }),
    );
    const orderedTasks = sortTasksHierarchically(rawTasks);
    const activeAgents = hubAgents.map(toLinkedAgent);
    const summary = computeSummaryBadge({
      enabled: true,
      mode: "todo",
      hubId: stored.id,
      hubTitle: "当前对话待办",
      badgeKind: "todo",
      revision: stored.revision,
      tasks: orderedTasks,
      unassignedCount: 0,
      constraintCount: 0,
    });

    return {
      enabled: true,
      mode: "todo",
      ownerAgentId,
      hasSavedState: true,
      hubId: stored.id,
      homeWorkspaceId: homeWsId,
      currentAgentInHub: !agentId || agentId === ownerAgentId,
      availableHubs: [...availableHubs],
      revision: stored.revision,
      rootWorkspaceId: stored.id,
      currentWorkspaceId: workspaceId,
      projectId: currentWs?.projectId ?? null,
      title: "当前对话待办",
      prefix: stored.prefix,
      goal: "",
      summaryUpdatedAt: null,
      summaryGenerating: false,
      integrationBranch: null,
      pinnedConstraints: [],
      coordinatorAgentId: null,
      coordinatorTitle: null,
      coordinatorStatus: null,
      tasks: orderedTasks,
      proposals: stored.proposals,
      activeAgents,
      unassignedAgents: [],
      workspaces: [],
      overlaps: [],
      summary,
      promptInjectionEnabled: settings.promptInjectionEnabled,
      stateFilePath: getHubStatePath(stored.id),
      updatedAt: stored.updatedAt,
    };
  }

  async buildSnapshot(
    paseo: PaseoApi,
    workspaceId: string,
    options?: { readOnly?: boolean; agentId?: string; hubId?: string },
  ): Promise<HubSnapshot> {
    const readOnly = options?.readOnly === true;
    const dedupKey = `${workspaceId}:${options?.hubId ?? ""}:${options?.agentId ?? ""}:${readOnly ? "ro" : "rw"}`;
    const existing = this.inFlightSnapshots.get(dedupKey);
    if (existing) return existing;

    const promise = this.buildSnapshotUncached(
      paseo,
      workspaceId,
      readOnly,
      options?.agentId,
      options?.hubId,
    ).finally(() => {
      if (this.inFlightSnapshots.get(dedupKey) === promise) {
        this.inFlightSnapshots.delete(dedupKey);
      }
    });
    this.inFlightSnapshots.set(dedupKey, promise);
    return promise;
  }

  private async resolveWorkspaceLevelSnapshotHub(params: {
    workspaceId: string;
    allWorkspaces: WorkspaceEntry[];
    allActiveAgents: AgentEntry[];
    index: HubIndexSnapshot;
  }): Promise<StoredHubState | null> {
    const { workspaceId, allWorkspaces, allActiveAgents, index } = params;
    // 2. 无聚焦对话时，命中以当前工作区为主工作区的工作项
    const homeHubs = index.byHomeWorkspaceId.get(workspaceId) ?? [];
    if (homeHubs.length > 0) {
      return homeHubs[0]!;
    }

    // 3. 兼容仅通过 workspace metadata 开启的历史工作区
    const currentWs = allWorkspaces.find((w) => w.id === workspaceId);
    const localStored = await readStoredHub(workspaceId);
    if (this.computeEnabled(currentWs, localStored)) {
      return (
        localStored ?? {
          ...createEmptyStoredHub(workspaceId, currentWs ? wsTitle(currentWs) : workspaceId),
          enabled: true,
        }
      );
    }

    // 4. 若当前工作区没有自己的主工作项，但有对话参与了外部工作项，展示最近活跃的工作项
    for (const a of allActiveAgents) {
      if (a.background || a.workspaceId !== workspaceId) continue;
      const memberHub = index.byAgentId.get(a.id);
      if (memberHub) return memberHub;
    }

    return null;
  }

  private async resolveSnapshotHub(params: {
    paseo: PaseoApi;
    workspaceId: string;
    allWorkspaces: WorkspaceEntry[];
    allActiveAgents: AgentEntry[];
    index: HubIndexSnapshot;
    agentId?: string;
    explicitHubId?: string;
  }): Promise<StoredHubState | null> {
    const { paseo, workspaceId, allWorkspaces, allActiveAgents, index, agentId, explicitHubId } =
      params;

    if (explicitHubId?.trim()) {
      const explicit = await readStoredHub(explicitHubId.trim());
      if (explicit?.enabled) return explicit;
    }

    // 直接传入的就是某个已启用 hubId 或单对话 todo_<agentId>（如内部服务、工具或候选待办卡片）
    const directHub = index.byHubId.get(workspaceId) ?? index.todoByHubId.get(workspaceId);
    if (directHub) return directHub;
    if (isAgentTodoHubId(workspaceId)) {
      const legacyTodo = await readStoredHub(workspaceId);
      return legacyTodo?.ownerAgentId
        ? (index.byAgentId.get(legacyTodo.ownerAgentId) ?? null)
        : null;
    }

    // 1. 优先跟随当前聚焦对话所属的多对话工作项或其专属单对话待办账本
    if (agentId) {
      return (
        index.byAgentId.get(agentId) ??
        index.todoByAgentId.get(agentId) ??
        (await this.resolveDedicatedWorkspaceHub(
          paseo,
          workspaceId,
          agentId,
          index,
          allActiveAgents,
        ))
      );
    }

    return this.resolveWorkspaceLevelSnapshotHub({
      workspaceId,
      allWorkspaces,
      allActiveAgents,
      index,
    });
  }

  private async maybePersistResolvedCoordinator(
    rootWsId: string,
    stored: StoredHubState,
    coordinatorId: string | null,
    readOnly: boolean,
  ): Promise<StoredHubState> {
    if (readOnly || !coordinatorId || stored.coordinatorAgentId === coordinatorId) {
      return stored;
    }
    const wasMissing = !stored.coordinatorAgentId;
    const updated = await mutateStoredHub(rootWsId, (cur) => ({
      ...cur,
      revision: wasMissing ? cur.revision + 1 : cur.revision,
      coordinatorAgentId: coordinatorId,
    }));
    this.invalidateLinkCache();
    return updated;
  }

  private async reconcileActiveConversationsIntoTasks(params: {
    rootWsId: string;
    stored: StoredHubState;
    hubAgents: readonly AgentEntry[];
    coordinatorId: string | null;
    readOnly: boolean;
  }): Promise<StoredHubState> {
    const { rootWsId, stored, hubAgents, coordinatorId, readOnly } = params;
    if (readOnly) return stored;

    const dismissed = new Set(stored.dismissedAgentIds);
    const agentById = new Map(hubAgents.map((a) => [a.id, a]));
    const taskCountByAgent = new Map<string, number>();
    for (const t of stored.tasks) {
      if (t.agentId) {
        taskCountByAgent.set(t.agentId, (taskCountByAgent.get(t.agentId) ?? 0) + 1);
      }
    }

    const toCreate: AgentEntry[] = [];
    for (const a of hubAgents) {
      if (a.id === coordinatorId || dismissed.has(a.id) || taskCountByAgent.has(a.id)) continue;
      if (readAgentRole(a.metadata) === "coordinator") continue;
      toCreate.push(a);
    }

    const needsFieldSync = stored.tasks.some((t) => {
      if (!t.agentId) return false;
      const ag = agentById.get(t.agentId);
      if (!ag) return false;
      const liveTitle = ag.title?.trim();
      if (!t.titleLocked && liveTitle && liveTitle !== t.title) return true;
      if (!t.titleLocked && taskCountByAgent.get(t.agentId) === 1) {
        if (t.status === "todo" && isAgentActiveRunning(ag.status)) return true;
        if (
          t.status === "in_progress" &&
          t.updates.length === 0 &&
          inferAutoTaskStatus(ag) === "todo"
        ) {
          return true;
        }
      }
      return false;
    });

    if (toCreate.length === 0 && !needsFieldSync) return stored;

    const updated = await mutateStoredHub(rootWsId, (cur) => {
      const curDismissed = new Set(cur.dismissedAgentIds);
      const now = new Date().toISOString();
      let nextTaskNumber = cur.nextTaskNumber;
      let changed = false;

      const curCountByAgent = new Map<string, number>();
      for (const t of cur.tasks) {
        if (t.agentId) {
          curCountByAgent.set(t.agentId, (curCountByAgent.get(t.agentId) ?? 0) + 1);
        }
      }

      const nextTasks = cur.tasks.map((t) => {
        const res = syncAutoTaskFromAgent(t, agentById, curCountByAgent, now);
        if (res.changed) changed = true;
        return res.task;
      });

      const sortedNew = [...toCreate].sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
      for (const ag of sortedNew) {
        if (curDismissed.has(ag.id) || nextTasks.some((t) => t.agentId === ag.id)) continue;
        const created = buildAutoTrackedTaskForAgent({
          cur,
          nextTasks,
          nextTaskNumber,
          ag,
          now,
        });
        nextTaskNumber = created.nextTaskNumber;
        nextTasks.push(created.task);
        changed = true;
      }

      const memberSet = new Set(cur.memberAgentIds);
      let membersChanged = false;
      for (const ag of hubAgents) {
        if (!memberSet.has(ag.id) && !curDismissed.has(ag.id)) {
          memberSet.add(ag.id);
          membersChanged = true;
        }
      }

      if (!changed && !membersChanged) return cur;
      return {
        ...cur,
        revision: changed ? cur.revision + 1 : cur.revision,
        nextTaskNumber,
        tasks: nextTasks,
        memberAgentIds: Array.from(memberSet),
      };
    });

    this.invalidateLinkCache();
    return updated;
  }

  private async buildSnapshotUncached(
    paseo: PaseoApi,
    workspaceId: string,
    readOnly: boolean,
    agentId?: string,
    explicitHubId?: string,
  ): Promise<HubSnapshot> {
    const [settings, wsRes, agentRes, index] = await Promise.all([
      this.readSettings(),
      paseo.workspaces.list(),
      paseo.agents.list({ scope: "active" }),
      this.getHubIndex(),
    ]);
    const allWorkspaces = wsRes.entries;
    const allActiveAgents = agentRes.entries.map((r) => r.agent);
    const availableHubs = index.enabledHubs.map((h) => this.toHubListItem(h));

    let stored = await this.resolveSnapshotHub({
      paseo,
      workspaceId,
      allWorkspaces,
      allActiveAgents,
      index,
      agentId,
      explicitHubId,
    });

    const currentWs = allWorkspaces.find((w) => w.id === workspaceId);
    if (!stored || !stored.enabled) {
      const savedLocal = await readStoredHub(workspaceId);
      return this.buildDisabledSnapshot(
        currentWs,
        workspaceId,
        savedLocal,
        settings,
        availableHubs,
        agentId,
      );
    }

    if (stored.mode === "todo" || isAgentTodoHubId(stored.id)) {
      return this.assembleTodoSnapshot({
        stored,
        workspaceId,
        agentId,
        currentWs,
        allWorkspaces,
        allActiveAgents,
        availableHubs,
        settings,
      });
    }

    const hubId = stored.id;
    const homeWs = stored.homeWorkspaceId
      ? allWorkspaces.find((w) => w.id === stored!.homeWorkspaceId)
      : undefined;
    const isDedicatedHome = this.isDedicatedSingleHubWorkspace({
      workspaceId: stored.homeWorkspaceId,
      hub: stored,
      index,
      activeAgents: allActiveAgents,
    });
    const hubAgents = collectHubAgents({
      allAgents: allActiveAgents,
      stored,
      byAgentId: index.byAgentId,
      isDedicatedHome,
    });

    const members = this.resolveMemberWorkspaces(homeWs, allWorkspaces, hubAgents);
    const { integrationBranch, workspaces } = await this.collectWorkspaceMembersSnapshot({
      rootWs: homeWs,
      members,
      hubAgents,
      stored,
    });

    const coordinatorAgent = resolveCoordinatorAgent(stored.coordinatorAgentId, hubAgents);
    const coordinatorId = coordinatorAgent ? coordinatorAgent.id : null;
    stored = await this.maybePersistResolvedCoordinator(hubId, stored, coordinatorId, readOnly);
    stored = await this.reconcileActiveConversationsIntoTasks({
      rootWsId: hubId,
      stored,
      hubAgents,
      coordinatorId,
      readOnly,
    });

    const snapshot = this.assembleEnabledSnapshot({
      stored,
      hubId,
      workspaceId,
      agentId,
      homeWs,
      currentWs,
      allWorkspaces,
      hubAgents,
      workspaces,
      integrationBranch,
      coordinatorAgent,
      availableHubs,
      settings,
    });

    this.postProcessBuiltSnapshot(paseo, snapshot, settings, readOnly);
    return snapshot;
  }

  private assembleEnabledSnapshot(params: {
    stored: StoredHubState;
    hubId: string;
    workspaceId: string;
    agentId?: string;
    homeWs: WorkspaceEntry | undefined;
    currentWs: WorkspaceEntry | undefined;
    allWorkspaces: readonly WorkspaceEntry[];
    hubAgents: readonly AgentEntry[];
    workspaces: HubWorkspaceMember[];
    integrationBranch: string | null;
    coordinatorAgent: AgentEntry | null;
    availableHubs: readonly HubListItem[];
    settings: WorkspaceHubSettings;
  }): HubSnapshot {
    const {
      stored,
      hubId,
      workspaceId,
      agentId,
      homeWs,
      currentWs,
      allWorkspaces,
      hubAgents,
      workspaces,
      integrationBranch,
      coordinatorAgent,
      availableHubs,
      settings,
    } = params;
    const coordinatorId = coordinatorAgent ? coordinatorAgent.id : null;
    const homeMemberIds = new Set<string>(homeWs ? [homeWs.id] : []);
    const allWsTitleById = new Map(allWorkspaces.map((w) => [w.id, wsTitle(w)]));
    const wsById = new Map(workspaces.map((w) => [w.id, w]));
    const overlaps = computeOverlappingFiles(
      workspaces.map((w) => ({
        id: w.id,
        title: w.title,
        branch: w.branch,
        dirtyFiles: w.dirtyFiles,
      })),
    );
    const meta = resolveSnapshotMetaFields({
      stored,
      hubId,
      workspaceId,
      homeWs,
      currentWs,
      workspaces,
      coordinatorAgent,
    });
    const toLinkedAgent = (a: AgentEntry): LinkedAgentInfo =>
      toLinkedAgentInfo(
        a,
        meta.anchorWsId,
        coordinatorId,
        wsById,
        allWsTitleById,
        homeMemberIds,
        stored.lastInjectedRevisionByAgent,
      );

    const agentById = new Map(hubAgents.map((a) => [a.id, a]));
    const assignedAgentIds = new Set<string>();
    const taskById = new Map(stored.tasks.map((t) => [t.id, t]));
    const rawTasks = stored.tasks.map((t) =>
      this.projectTaskItem({
        task: t,
        agentById,
        assignedAgentIds,
        taskById,
        wsById,
        toLinkedAgent,
      }),
    );
    const orderedTasks = sortTasksHierarchically(rawTasks);
    const activeAgents = [...hubAgents]
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map(toLinkedAgent);
    const unassignedAgents = activeAgents.filter(
      (a) => a.id !== coordinatorId && !assignedAgentIds.has(a.id),
    );
    const goal = stored.goal.trim();
    const summary = computeSummaryBadge({
      enabled: true,
      hubId,
      hubTitle: meta.hubTitle,
      badgeKind: stored.homeWorkspaceId === workspaceId ? "home" : "member",
      revision: stored.revision,
      tasks: orderedTasks,
      unassignedCount: unassignedAgents.length,
      constraintCount: stored.pinnedConstraints.length,
    });

    return {
      enabled: true,
      mode: "hub",
      ownerAgentId: null,
      hasSavedState: true,
      hubId,
      homeWorkspaceId: stored.homeWorkspaceId,
      currentAgentInHub: agentId ? hubAgents.some((a) => a.id === agentId) : false,
      availableHubs: buildSyncedAvailableHubs({
        availableHubs,
        hubId,
        hubTitle: meta.hubTitle,
        goal,
        homeWorkspaceId: stored.homeWorkspaceId,
        summary,
        updatedAt: stored.updatedAt,
      }),
      revision: stored.revision,
      rootWorkspaceId: hubId,
      currentWorkspaceId: workspaceId,
      projectId: meta.projectId,
      title: meta.hubTitle,
      prefix: stored.prefix,
      goal,
      summaryUpdatedAt: stored.summaryUpdatedAt,
      summaryGenerating: this.summaryInFlight.has(hubId),
      integrationBranch,
      pinnedConstraints: stored.pinnedConstraints,
      coordinatorAgentId: coordinatorId,
      coordinatorTitle: meta.coordinatorTitle,
      coordinatorStatus: meta.coordinatorStatus,
      tasks: orderedTasks,
      proposals: stored.proposals,
      activeAgents,
      unassignedAgents,
      workspaces,
      overlaps,
      summary,
      promptInjectionEnabled: settings.promptInjectionEnabled,
      stateFilePath: getHubStatePath(hubId),
      updatedAt: stored.updatedAt,
    };
  }

  private postProcessBuiltSnapshot(
    paseo: PaseoApi,
    snapshot: HubSnapshot,
    settings: WorkspaceHubSettings,
    readOnly: boolean,
  ): void {
    if (readOnly) return;
    void writeTasksMarkdown(snapshot).catch(() => {});
    const hubId = snapshot.hubId;
    if (
      snapshot.tasks.length > 0 &&
      !snapshot.goal &&
      settings.autoSummaryEnabled &&
      !this.summaryInFlight.has(hubId) &&
      !this.summaryTimers.has(hubId)
    ) {
      this.scheduleAutoSummary(paseo, hubId, { delayMs: AUTO_SUMMARY_INITIAL_DELAY_MS });
    }
  }

  /**
   * 极轻摘要读取：
   * - 传 agentId（输入框胶囊）：仅返回该对话所属的工作项摘要；未加入任何工作项时返回 null。
   * - 不传 agentId（侧边栏工作区行）：区分主工作项工作区、参与执行工作区（仅标归属工作项名，不重复抄总数、不显示编号）与多工作项混用工作区（仅统计本工作区自身任务）。
   */
  async getBadge(
    paseo: PaseoApi,
    workspaceId: string,
    agentId?: string,
  ): Promise<HubSummaryBadge | null> {
    try {
      if (agentId) {
        const resolved = await this.resolveHubRootForAgent(paseo, { agentId, workspaceId });
        if (!resolved) return null;
        const stored = await readStoredHub(resolved.rootId);
        if (!stored || !stored.enabled) return null;
        if (stored.mode === "todo" || isAgentTodoHubId(stored.id)) {
          return computeSummaryBadge({
            enabled: true,
            mode: "todo",
            hubId: stored.id,
            hubTitle: "当前对话待办",
            badgeKind: "todo",
            revision: stored.revision,
            tasks: stored.tasks,
            unassignedCount: 0,
            constraintCount: 0,
          });
        }
        const title = stored.title?.trim() || stored.id;
        return computeSummaryBadge({
          enabled: true,
          mode: "hub",
          hubId: stored.id,
          hubTitle: title,
          badgeKind: stored.homeWorkspaceId === workspaceId ? "home" : "member",
          revision: stored.revision,
          tasks: stored.tasks,
          unassignedCount: 0,
          constraintCount: stored.pinnedConstraints.length,
        });
      }

      return this.computeSidebarWorkspaceBadge(paseo, workspaceId);
    } catch {
      return null;
    }
  }

  private collectWorkspaceSidebarRefs(
    index: HubIndexSnapshot,
    workspaceId: string,
    wsAgents: readonly AgentEntry[],
  ): {
    homeHubs: StoredHubState[];
    referencedHubs: Map<string, StoredHubState>;
    wsTodoTasks: Array<{ status: TaskStatus }>;
    maxTodoRevision: number;
    hasOpenTodos: boolean;
  } {
    const homeHubs = index.byHomeWorkspaceId.get(workspaceId) ?? [];
    const referencedHubs = new Map<string, StoredHubState>();
    for (const h of homeHubs) referencedHubs.set(h.id, h);
    const wsTodoTasks: Array<{ status: TaskStatus }> = [];
    let maxTodoRevision = 0;

    for (const a of wsAgents) {
      const h = index.byAgentId.get(a.id);
      if (h) {
        referencedHubs.set(h.id, h);
        continue;
      }
      const todo = index.todoByAgentId.get(a.id);
      if (todo && todo.tasks.length > 0) {
        maxTodoRevision = Math.max(maxTodoRevision, todo.revision);
        wsTodoTasks.push(...todo.tasks);
      }
    }

    const todoCounts = countTaskStatuses(wsTodoTasks);
    const hasOpenTodos = todoCounts.activeTotal > 0 || todoCounts.watchingCount > 0;
    return { homeHubs, referencedHubs, wsTodoTasks, maxTodoRevision, hasOpenTodos };
  }

  private async computeSidebarWorkspaceBadge(
    paseo: PaseoApi,
    workspaceId: string,
  ): Promise<HubSummaryBadge | null> {
    const index = await this.getHubIndex();

    let wsAgents: AgentEntry[] = [];
    try {
      const { entries } = await paseo.agents.list({ scope: "active" });
      wsAgents = entries
        .map((e) => e.agent)
        .filter((a) => !a.background && a.workspaceId === workspaceId);
    } catch {
      wsAgents = [];
    }

    const { homeHubs, referencedHubs, wsTodoTasks, maxTodoRevision, hasOpenTodos } =
      this.collectWorkspaceSidebarRefs(index, workspaceId, wsAgents);

    if (referencedHubs.size === 0) {
      if (!hasOpenTodos) return null;
      return computeSummaryBadge({
        enabled: true,
        mode: "todo",
        hubId: "",
        hubTitle: "待办",
        badgeKind: "todo",
        revision: maxTodoRevision,
        tasks: wsTodoTasks,
        unassignedCount: 0,
        constraintCount: 0,
      });
    }

    // 情况 1：此工作区是单个工作项的主工作区，且未混入其他工作项 -> 显示该工作项全局汇总（并纳入本区未入组对话的未完成待办）
    if (homeHubs.length === 1 && referencedHubs.size === 1) {
      const hub = homeHubs[0]!;
      const title = hub.title?.trim() || hub.id;
      const tasks = hasOpenTodos ? [...hub.tasks, ...wsTodoTasks] : hub.tasks;
      return computeSummaryBadge({
        enabled: true,
        mode: "hub",
        hubId: hub.id,
        hubTitle: title,
        badgeKind: "home",
        revision: hub.revision,
        tasks,
        unassignedCount: 0,
        constraintCount: hub.pinnedConstraints.length,
      });
    }

    const wsAgentIds = new Set(wsAgents.map((a) => a.id));
    const openTodos = hasOpenTodos ? wsTodoTasks : [];

    // 情况 2：此工作区不是主工作区，仅参与 1 个外部工作项（如子 worktree / 跨区协作工作区）
    if (homeHubs.length === 0 && referencedHubs.size === 1) {
      const hub = Array.from(referencedHubs.values())[0]!;
      return buildMemberWorkspaceBadge(hub, wsAgentIds, openTodos);
    }

    // 情况 3：同一工作区混用多个工作项 -> 只汇总本工作区自身对话承担的任务，不泄漏他区任务
    return buildMultiHubWorkspaceBadge(workspaceId, referencedHubs, wsAgentIds, openTodos);
  }

  async updateBrief(
    paseo: PaseoApi,
    input: {
      workspaceId: string;
      title?: string;
      prefix?: string;
      goal?: string;
      integrationBranch?: string | null;
    },
    callerAgentId?: string,
  ): Promise<HubSnapshot> {
    const { entries } = await paseo.workspaces.list();
    const rootId = await this.resolveRootWorkspaceId(paseo, input.workspaceId, entries);
    const rootWs = entries.find((w) => w.id === rootId);
    await mutateStoredHub(rootId, (cur) => {
      const nextRev = cur.revision + 1;
      return {
        ...cur,
        revision: nextRev,
        title:
          input.title !== undefined
            ? input.title.trim() || (rootWs ? wsTitle(rootWs) : cur.title)
            : cur.title || (rootWs ? wsTitle(rootWs) : undefined),
        ...(input.prefix !== undefined ? { prefix: normalizePrefix(input.prefix) } : {}),
        ...(input.goal !== undefined
          ? {
              goal: input.goal.trim(),
              summaryUpdatedAt: new Date().toISOString(),
              summarySourceRevision: nextRev,
            }
          : {}),
        ...(input.integrationBranch !== undefined
          ? { integrationBranch: input.integrationBranch?.trim() || null }
          : {}),
        ...(callerAgentId
          ? {
              lastInjectedRevisionByAgent: {
                ...cur.lastInjectedRevisionByAgent,
                [callerAgentId]: nextRev,
              },
            }
          : {}),
      };
    });
    this.invalidateLinkCache();
    this.notifyChanged(rootId);
    void this.emitHubBadgeRefresh(rootId);
    return this.buildSnapshot(paseo, rootId);
  }

  async addConstraint(
    paseo: PaseoApi,
    input: { workspaceId: string; text: string; author?: string },
    callerAgentId?: string,
  ): Promise<HubSnapshot> {
    const rootId = await this.resolveRootWorkspaceId(paseo, input.workspaceId);
    const text = input.text.trim();
    if (!text) return this.buildSnapshot(paseo, rootId);
    await mutateStoredHub(rootId, (cur) => {
      if (cur.pinnedConstraints.some((c) => c.text === text)) return cur;
      const nextRev = cur.revision + 1;
      return {
        ...cur,
        revision: nextRev,
        pinnedConstraints: [
          ...cur.pinnedConstraints,
          {
            id: randomUUID().slice(0, 8),
            text,
            author: input.author?.trim() || "我",
            createdAt: new Date().toISOString(),
          },
        ],
        ...(callerAgentId
          ? {
              lastInjectedRevisionByAgent: {
                ...cur.lastInjectedRevisionByAgent,
                [callerAgentId]: nextRev,
              },
            }
          : {}),
      };
    });
    this.invalidateLinkCache();
    this.notifyChanged(rootId);
    void this.emitHubBadgeRefresh(rootId);
    return this.buildSnapshot(paseo, rootId);
  }

  async removeConstraint(
    paseo: PaseoApi,
    input: { workspaceId: string; constraintId: string },
    callerAgentId?: string,
  ): Promise<HubSnapshot> {
    const rootId = await this.resolveRootWorkspaceId(paseo, input.workspaceId);
    await mutateStoredHub(rootId, (cur) => {
      const nextRev = cur.revision + 1;
      return {
        ...cur,
        revision: nextRev,
        pinnedConstraints: cur.pinnedConstraints.filter((c) => c.id !== input.constraintId),
        ...(callerAgentId
          ? {
              lastInjectedRevisionByAgent: {
                ...cur.lastInjectedRevisionByAgent,
                [callerAgentId]: nextRev,
              },
            }
          : {}),
      };
    });
    this.invalidateLinkCache();
    this.notifyChanged(rootId);
    void this.emitHubBadgeRefresh(rootId);
    return this.buildSnapshot(paseo, rootId);
  }

  private async pickPreferredProviderConfig(
    paseo: PaseoApi,
    workspaceId: string,
  ): Promise<{ provider: string; thinkingOptionId?: string; modeId?: string }> {
    const { entries } = await paseo.agents.list({ scope: "active" });
    const sibling = entries
      .map((e) => e.agent)
      .find((a) => a.workspaceId === workspaceId && !a.background && a.provider);
    if (sibling) {
      return buildProviderConfigFromAgent(sibling);
    }
    const available = await paseo.providers.listAvailable();
    const first = available.providers.find((p) => p.available);
    if (!first) {
      throw new Error("当前主机没有可用的 Agent Provider。");
    }
    return { provider: first.provider };
  }

  private async resolveOptionalAgentByRef(
    paseo: PaseoApi,
    rawAgentRef: string | undefined,
  ): Promise<AgentEntry | null> {
    if (!rawAgentRef?.trim()) return null;
    const { entries } = await paseo.agents.list({ scope: "active" });
    const active = entries.map((e) => e.agent).filter((a) => !a.background);
    const found = findAgentByIdOrPrefix(active, rawAgentRef);
    if (found.ambiguous) {
      throw new Error(`对话编号前缀「${rawAgentRef}」匹配到多个对话，请传入更长编号。`);
    }
    return found.agent;
  }

  private async resolveCreateTaskTargetForAgent(
    paseo: PaseoApi,
    workspaceId: string,
    agentId: string,
  ): Promise<{ hubId: string; anchorWsId: string | null; isTodoMode: boolean }> {
    const resolvedForAgent = await this.resolveHubRootForAgent(paseo, {
      agentId,
      workspaceId,
    });
    if (resolvedForAgent) {
      const stored = await readStoredHub(resolvedForAgent.rootId);
      return {
        hubId: resolvedForAgent.rootId,
        anchorWsId: stored?.homeWorkspaceId ?? null,
        isTodoMode: resolvedForAgent.mode === "todo",
      };
    }
    const todo = await this.ensureAgentTodoHub(paseo, { agentId, workspaceId });
    const anchorWsId =
      !workspaceId.startsWith("hub_") && !isAgentTodoHubId(workspaceId) ? workspaceId : null;
    return { hubId: todo.hubId, anchorWsId, isTodoMode: true };
  }

  private toCreateTaskTarget(stored: StoredHubState): {
    hubId: string;
    anchorWsId: string | null;
    isTodoMode: boolean;
  } {
    return {
      hubId: stored.id,
      anchorWsId: stored.homeWorkspaceId ?? null,
      isTodoMode: stored.mode === "todo" || isAgentTodoHubId(stored.id),
    };
  }

  private async resolveDirectCreateTaskTarget(
    workspaceId: string,
    targetAgentRef: string | undefined,
  ): Promise<{ hubId: string; anchorWsId: string | null; isTodoMode: boolean } | null> {
    const isExplicitHubOrTodoId = workspaceId.startsWith("hub_") || isAgentTodoHubId(workspaceId);
    if (!isExplicitHubOrTodoId && targetAgentRef) return null;
    const directStored = await readStoredHub(workspaceId);
    if (!directStored?.enabled) return null;
    if (targetAgentRef && directStored.dismissedAgentIds.includes(targetAgentRef)) return null;
    return this.toCreateTaskTarget(directStored);
  }

  private async resolveCreateTaskTarget(
    paseo: PaseoApi,
    workspaceId: string,
    targetAgentRef: string | undefined,
  ): Promise<{ hubId: string; anchorWsId: string | null; isTodoMode: boolean }> {
    const directTarget = await this.resolveDirectCreateTaskTarget(workspaceId, targetAgentRef);
    if (directTarget) return directTarget;

    if (targetAgentRef) {
      return this.resolveCreateTaskTargetForAgent(paseo, workspaceId, targetAgentRef);
    }

    const { rootId } = await this.resolveRootFast(paseo, workspaceId);
    const fallbackStored = await readStoredHub(rootId);
    if (fallbackStored?.enabled) {
      return this.toCreateTaskTarget(fallbackStored);
    }
    const snap = await this.buildSnapshot(paseo, workspaceId);
    if (!snap.enabled) {
      throw new Error("请先开启或加入一个工作项。");
    }
    return {
      hubId: snap.hubId || snap.rootWorkspaceId,
      anchorWsId: snap.homeWorkspaceId ?? snap.workspaces.find((w) => w.isRoot)?.id ?? null,
      isTodoMode: snap.mode === "todo",
    };
  }

  async createTask(
    paseo: PaseoApi,
    input: {
      workspaceId: string;
      title: string;
      description?: string;
      status?: TaskStatus;
      parentTaskId?: string | null;
      blockedBy?: string[];
      blockerNote?: string;
      agentId?: string;
      spawnAgent?: boolean;
      subscribe?: boolean;
      isolateWorktree?: boolean;
      branch?: string;
      prompt?: string;
    },
    callerAgentId?: string,
  ): Promise<{
    taskId: string;
    code: string;
    agentId: string | null;
    workspaceId: string | null;
    subscribed: boolean;
    snapshot: HubSnapshot;
  }> {
    const targetAgentRef = input.agentId?.trim() || callerAgentId?.trim() || undefined;
    const { hubId, anchorWsId, isTodoMode } = await this.resolveCreateTaskTarget(
      paseo,
      input.workspaceId,
      targetAgentRef,
    );
    const title = input.title.trim();
    const now = new Date().toISOString();

    const resolvedAgent = await this.resolveOptionalAgentByRef(paseo, input.agentId);
    const { assignedAgentId, assignedWsId, agentWsId } = resolveAssignedAgentTarget(
      resolvedAgent,
      input.agentId,
      anchorWsId,
    );

    if (assignedAgentId && !isTodoMode) {
      const touched = await this.detachAgentFromOtherHubs(assignedAgentId, hubId, agentWsId);
      for (const oldId of touched) this.notifyChanged(oldId);
    }

    const { finalTaskId, allocatedCode } = await this.persistCreatedOrAdoptedTask({
      hubId,
      title,
      input,
      assignedAgentId,
      assignedWsId,
      callerAgentId,
      now,
    });
    this.invalidateLinkCache();

    if (input.spawnAgent) {
      const spawned = await this.spawnTaskAgent(
        paseo,
        {
          workspaceId: hubId,
          taskId: finalTaskId,
          subscribe: input.subscribe,
          isolateWorktree: input.isolateWorktree,
          branch: input.branch,
          prompt: input.prompt,
        },
        callerAgentId,
      );
      return {
        taskId: finalTaskId,
        code: allocatedCode,
        agentId: spawned.agentId,
        workspaceId: spawned.workspaceId,
        subscribed: spawned.subscribed,
        snapshot: spawned.snapshot,
      };
    }

    this.notifyChanged(hubId);
    void this.emitHubBadgeRefresh(hubId, {
      workspaceIds: [anchorWsId, resolvedAgent?.workspaceId, isTodoMode ? input.workspaceId : null],
      agentIds: Array.from(
        new Set([resolvedAgent?.id, targetAgentRef].filter((id): id is string => Boolean(id))),
      ),
    });
    if (!isTodoMode) {
      this.scheduleAutoSummary(paseo, hubId);
    }
    return {
      taskId: finalTaskId,
      code: allocatedCode,
      agentId: assignedAgentId,
      workspaceId: assignedWsId,
      subscribed: false,
      snapshot: await this.buildSnapshot(paseo, input.workspaceId, {
        hubId,
        agentId: assignedAgentId ?? callerAgentId,
      }),
    };
  }

  private async persistCreatedOrAdoptedTask(params: {
    hubId: string;
    title: string;
    input: {
      description?: string;
      status?: TaskStatus;
      parentTaskId?: string | null;
      blockedBy?: string[];
      blockerNote?: string;
      spawnAgent?: boolean;
      branch?: string;
    };
    assignedAgentId: string | null;
    assignedWsId: string | null;
    callerAgentId?: string;
    now: string;
  }): Promise<{ finalTaskId: string; allocatedCode: string }> {
    const { hubId, title, input, assignedAgentId, assignedWsId, callerAgentId, now } = params;
    let finalTaskId = `tsk_${randomUUID().slice(0, 8)}`;
    let allocatedCode = "";

    await mutateStoredHub(hubId, (cur) => {
      let resolvedParentId: string | null = null;
      if (input.parentTaskId) {
        const parent = findTaskByCodeOrId(cur.tasks, input.parentTaskId);
        resolvedParentId = parent ? (parent.parentTaskId ?? parent.id) : null;
      }

      const autoCaptured = findAutoCapturedTask({
        tasks: cur.tasks,
        assignedAgentId,
        callerAgentId,
        spawnAgent: input.spawnAgent,
        status: input.status,
        resolvedParentId,
      });
      const resolvedBlockers = (input.blockedBy ?? [])
        .map((ref) => findTaskByCodeOrId(cur.tasks, ref)?.id)
        .filter((id): id is string => Boolean(id && id !== (autoCaptured?.id ?? finalTaskId)));
      const initialStatus = resolveInitialTaskStatus(
        input.status,
        resolvedBlockers.length,
        input.spawnAgent,
      );
      const nextRev = cur.revision + 1;
      const nextMembers = assignedAgentId
        ? Array.from(new Set([...cur.memberAgentIds, assignedAgentId]))
        : cur.memberAgentIds;
      const nextDismissed = assignedAgentId
        ? cur.dismissedAgentIds.filter((id) => id !== assignedAgentId)
        : cur.dismissedAgentIds;
      const callerRevPatch = callerAgentId
        ? {
            lastInjectedRevisionByAgent: {
              ...cur.lastInjectedRevisionByAgent,
              [callerAgentId]: nextRev,
            },
          }
        : {};

      if (autoCaptured) {
        finalTaskId = autoCaptured.id;
        allocatedCode = autoCaptured.code;
        return {
          ...cur,
          revision: nextRev,
          memberAgentIds: nextMembers,
          dismissedAgentIds: nextDismissed,
          tasks: cur.tasks.map((t) =>
            t.id === autoCaptured.id
              ? applyAutoCapturedTaskAdoption({
                  task: t,
                  resolvedParentId,
                  title,
                  description: input.description,
                  status: input.status,
                  initialStatus,
                  blockedBy: input.blockedBy,
                  resolvedBlockers,
                  blockerNote: input.blockerNote,
                  assignedWsId,
                  branch: input.branch,
                  now,
                })
              : t,
          ),
          ...callerRevPatch,
        };
      }

      const { code, nextTaskNumber } = allocateTaskCode(cur, resolvedParentId);
      allocatedCode = code;
      const newTask: StoredTask = {
        id: finalTaskId,
        code,
        parentTaskId: resolvedParentId,
        title,
        titleLocked: true,
        description: input.description?.trim() ?? "",
        status: initialStatus,
        blockedBy: Array.from(new Set(resolvedBlockers)),
        blockerNote: input.blockerNote?.trim() ?? "",
        agentId: assignedAgentId,
        workspaceId: assignedWsId,
        branch: input.branch?.trim() || null,
        deliverables: [],
        updates: [],
        createdAt: now,
        updatedAt: now,
      };
      return {
        ...cur,
        revision: nextRev,
        nextTaskNumber,
        memberAgentIds: nextMembers,
        dismissedAgentIds: nextDismissed,
        tasks: [...cur.tasks, newTask],
        ...callerRevPatch,
      };
    });

    return { finalTaskId, allocatedCode };
  }

  async updateTask(
    paseo: PaseoApi,
    input: {
      workspaceId: string;
      taskId: string;
      title?: string;
      description?: string;
      status?: TaskStatus;
      parentTaskId?: string | null;
      blockedBy?: string[];
      blockerNote?: string;
      branch?: string | null;
      deliverables?: string[];
      addUpdateText?: string;
      updateAuthor?: string;
      updateSource?: "manual" | "agent";
    },
    callerAgentId?: string,
  ): Promise<HubSnapshot> {
    const rootId = await this.resolveRootWorkspaceId(paseo, input.workspaceId);
    const now = new Date().toISOString();

    await mutateStoredHub(rootId, (cur) => {
      const target = findTaskByCodeOrId(cur.tasks, input.taskId);
      if (!target) {
        throw new Error(`找不到任务（${input.taskId}）。`);
      }

      const nextTasks = cur.tasks.map((t) =>
        t.id === target.id ? applySingleTaskPatch(t, cur.tasks, input, now) : t,
      );

      const nextRev = cur.revision + 1;
      return {
        ...cur,
        revision: nextRev,
        tasks: nextTasks,
        ...(callerAgentId
          ? {
              lastInjectedRevisionByAgent: {
                ...cur.lastInjectedRevisionByAgent,
                [callerAgentId]: nextRev,
              },
            }
          : {}),
      };
    });

    this.notifyChanged(rootId);
    void this.emitHubBadgeRefresh(rootId);
    if (
      input.status !== undefined ||
      input.title !== undefined ||
      input.addUpdateText?.trim() ||
      input.blockerNote !== undefined
    ) {
      this.scheduleAutoSummary(paseo, rootId);
    }
    return this.buildSnapshot(paseo, rootId);
  }

  async deleteTask(
    paseo: PaseoApi,
    input: { workspaceId: string; taskId: string },
  ): Promise<HubSnapshot> {
    const rootId = await this.resolveRootWorkspaceId(paseo, input.workspaceId);
    await mutateStoredHub(rootId, (cur) => {
      const target = findTaskByCodeOrId(cur.tasks, input.taskId);
      if (!target) return cur;
      const remaining = removeTaskReference(cur.tasks, target.id);
      const orphanAgentId =
        cur.mode !== "todo" &&
        target.agentId &&
        !remaining.some((t) => t.agentId === target.agentId)
          ? target.agentId
          : null;
      const nextDismissed = orphanAgentId
        ? Array.from(new Set([...cur.dismissedAgentIds, orphanAgentId]))
        : cur.dismissedAgentIds;
      return {
        ...cur,
        revision: cur.revision + 1,
        tasks: remaining,
        dismissedAgentIds: nextDismissed,
      };
    });
    this.invalidateLinkCache();
    this.notifyChanged(rootId);
    void this.emitHubBadgeRefresh(rootId);
    this.scheduleAutoSummary(paseo, rootId);
    return this.buildSnapshot(paseo, rootId);
  }

  async assignTaskAgent(
    paseo: PaseoApi,
    input: { workspaceId: string; taskId: string; agentId: string | null },
    callerAgentId?: string,
  ): Promise<HubSnapshot> {
    const { rootId } = await this.resolveRootFast(paseo, input.workspaceId);
    let resolvedAgent: AgentEntry | null = null;
    let nextWsId: string | null = null;

    if (input.agentId?.trim()) {
      const { entries: agentRows } = await paseo.agents.list({ scope: "active" });
      const active = agentRows.map((e) => e.agent).filter((a) => !a.background);
      const found = findAgentByIdOrPrefix(active, input.agentId);
      if (found.ambiguous) {
        throw new Error(`对话编号前缀「${input.agentId}」匹配到多个对话，请传入更长编号。`);
      }
      if (!found.agent) {
        throw new Error(`找不到活跃对话（${input.agentId}）。`);
      }
      resolvedAgent = found.agent;
      nextWsId = resolvedAgent.workspaceId ?? null;
      const touched = await this.detachAgentFromOtherHubs(resolvedAgent.id, rootId, nextWsId);
      for (const oldId of touched) this.notifyChanged(oldId);
    }

    const finalAgentId = resolvedAgent?.id ?? null;
    await mutateStoredHub(rootId, (cur) => {
      const target = findTaskByCodeOrId(cur.tasks, input.taskId);
      if (!target) {
        throw new Error(`找不到任务（${input.taskId}）。`);
      }
      const now = new Date().toISOString();
      const nextRev = cur.revision + 1;
      const nextMembers = finalAgentId
        ? Array.from(new Set([...cur.memberAgentIds, finalAgentId]))
        : cur.memberAgentIds;
      return {
        ...cur,
        revision: nextRev,
        memberAgentIds: nextMembers,
        dismissedAgentIds: finalAgentId
          ? cur.dismissedAgentIds.filter((id) => id !== finalAgentId)
          : cur.dismissedAgentIds,
        tasks: cur.tasks.map((t) => {
          if (t.id !== target.id) return t;
          let workspaceId = t.workspaceId;
          if (finalAgentId) {
            workspaceId = nextWsId === cur.homeWorkspaceId ? null : (nextWsId ?? t.workspaceId);
          }
          return {
            ...t,
            agentId: finalAgentId,
            workspaceId,
            updatedAt: now,
          };
        }),
        ...(callerAgentId
          ? {
              lastInjectedRevisionByAgent: {
                ...cur.lastInjectedRevisionByAgent,
                [callerAgentId]: nextRev,
              },
            }
          : {}),
      };
    });
    this.invalidateLinkCache();
    this.notifyChanged(rootId);
    void this.emitHubBadgeRefresh(rootId, {
      workspaceIds: [nextWsId],
      agentIds: resolvedAgent ? [resolvedAgent.id] : [],
    });
    return this.buildSnapshot(paseo, rootId);
  }

  async spawnTaskAgent(
    paseo: PaseoApi,
    input: {
      workspaceId: string;
      taskId: string;
      subscribe?: boolean;
      isolateWorktree?: boolean;
      branch?: string;
      prompt?: string;
    },
    parentAgentId?: string,
  ): Promise<{
    agentId: string;
    workspaceId: string;
    branch: string | null;
    subscribed: boolean;
    snapshot: HubSnapshot;
  }> {
    const snap = await this.buildSnapshot(paseo, input.workspaceId);
    if (!snap.enabled) {
      throw new Error("请先开启或加入一个工作项。");
    }
    const hubId = snap.hubId || snap.rootWorkspaceId;
    const rootWs = snap.workspaces.find((w) => w.isRoot) ?? snap.workspaces[0];
    if (!rootWs) {
      throw new Error("当前工作项没有可用的工作空间目录，无法直接派出新对话。");
    }
    const task = snap.tasks.find(
      (t) => t.id === input.taskId || t.code.toLowerCase() === input.taskId.toLowerCase(),
    );
    if (!task) {
      throw new Error(`找不到任务（${input.taskId}）。`);
    }

    const isGit = rootWs.readiness !== "non_git";
    const isolate = isGit && input.isolateWorktree !== false;
    let targetWorkspaceId = rootWs.id;
    let branchName: string | null = task.branch || rootWs.branch;

    if (isolate) {
      branchName = input.branch?.trim() || task.branch || autoBranchName(task.title);
      const slug = normalizeBranchSlug(branchName) || `task-${Date.now().toString(36)}`;
      const createdWs = await paseo.workspaces.create({
        title: `${task.code} ${task.title}`,
        metadata: { [HUB_META_ROOT_KEY]: hubId },
        source: {
          kind: "worktree",
          cwd: rootWs.cwd,
          ...(snap.projectId ? { projectId: snap.projectId } : {}),
          action: "branch-off",
          ...(snap.integrationBranch ? { baseBranch: snap.integrationBranch } : {}),
          branchName,
          worktreeSlug: slug,
        },
      });
      targetWorkspaceId = createdWs.id;
      this.invalidateRootCache();
    }

    const providerCfg = await this.pickPreferredProviderConfig(paseo, rootWs.id);
    const parentRef = parentAgentId || snap.coordinatorAgentId || undefined;
    const shouldSubscribeParent = Boolean(parentAgentId && input.subscribe !== false);
    const promptText = buildSpawnedTaskPrompt(task, input.prompt);
    const createdAgent = await paseo.workspaces.ref(targetWorkspaceId).agents.create({
      title: `${task.code} ${task.title}`,
      config: providerCfg,
      ...(parentRef ? { parent: parentRef } : {}),
      ...(shouldSubscribeParent ? { subscribeParent: true } : {}),
      metadata: {
        [HUB_META_ROOT_KEY]: hubId,
        [AGENT_META_TASK_ID_KEY]: task.id,
      },
      prompt: promptText,
    });

    await mutateStoredHub(hubId, (cur) => ({
      ...cur,
      revision: cur.revision + 1,
      memberAgentIds: Array.from(new Set([...cur.memberAgentIds, createdAgent.id])),
      tasks: cur.tasks.map((t) =>
        t.id === task.id
          ? {
              ...t,
              status: t.status === "todo" ? "in_progress" : t.status,
              agentId: createdAgent.id,
              workspaceId: isolate ? targetWorkspaceId : t.workspaceId,
              branch: branchName ?? t.branch,
              updatedAt: new Date().toISOString(),
            }
          : t,
      ),
    }));

    this.invalidateLinkCache();
    this.notifyChanged(hubId);
    this.notifyActivation({
      hubId,
      rootWorkspaceId: rootWs.id,
      affectedWorkspaceIds: [rootWs.id, targetWorkspaceId],
      affectedAgentIds: [createdAgent.id],
      enabled: true,
    });
    return {
      agentId: createdAgent.id,
      workspaceId: targetWorkspaceId,
      branch: branchName,
      subscribed: shouldSubscribeParent,
      snapshot: await this.buildSnapshot(paseo, hubId),
    };
  }

  async openOrCreateCoordinator(
    paseo: PaseoApi,
    input: { workspaceId: string; initialPrompt?: string },
  ): Promise<{ agentId: string; created: boolean; snapshot: HubSnapshot }> {
    const snap = await this.buildSnapshot(paseo, input.workspaceId);
    if (!snap.enabled) {
      throw new Error("请先开启或加入一个工作项。");
    }
    const hubId = snap.hubId || snap.rootWorkspaceId;
    if (snap.coordinatorAgentId) {
      if (input.initialPrompt?.trim()) {
        await paseo.agents.ref(snap.coordinatorAgentId).send(input.initialPrompt.trim());
      }
      return { agentId: snap.coordinatorAgentId, created: false, snapshot: snap };
    }

    const rootWs = snap.workspaces.find((w) => w.isRoot) ?? snap.workspaces[0];
    const targetWsId = rootWs?.id ?? snap.homeWorkspaceId ?? snap.currentWorkspaceId;
    const providerCfg = await this.pickPreferredProviderConfig(paseo, targetWsId);
    const prompt =
      input.initialPrompt?.trim() ||
      `你是工作项「${snap.title}」的主对话（统筹者）。请先调用 hub_get_tasks() 盘点当前任务与约束并简明汇报。后续工作遵循「默认拆派、轻活例外」：功能改码、真机/长时测试、批量改文档等耗时独立执行默认通过 hub_create_task(spawnAgent=true) 派子对话或交给拉入的对话在后台推进，你保持上下文精炼并负责统筹、验收与轻操作。`;

    const createdAgent = await paseo.workspaces.ref(targetWsId).agents.create({
      title: `主对话 · ${snap.title}`,
      config: providerCfg,
      metadata: {
        [AGENT_META_ROLE_KEY]: "coordinator",
        [HUB_META_ROOT_KEY]: hubId,
      },
      prompt,
    });

    await mutateStoredHub(hubId, (cur) => ({
      ...cur,
      revision: cur.revision + 1,
      coordinatorAgentId: createdAgent.id,
      memberAgentIds: Array.from(new Set([...cur.memberAgentIds, createdAgent.id])),
    }));
    this.invalidateLinkCache();

    this.notifyChanged(hubId);
    return {
      agentId: createdAgent.id,
      created: true,
      snapshot: await this.buildSnapshot(paseo, hubId),
    };
  }

  async setCoordinator(
    paseo: PaseoApi,
    input: { workspaceId: string; agentId: string },
  ): Promise<HubSnapshot> {
    const rootId = await this.resolveRootWorkspaceId(paseo, input.workspaceId);
    await mutateStoredHub(rootId, (cur) => ({
      ...cur,
      revision: cur.revision + 1,
      coordinatorAgentId: input.agentId,
      memberAgentIds: Array.from(new Set([...cur.memberAgentIds, input.agentId])),
    }));
    this.invalidateLinkCache();
    this.notifyChanged(rootId);
    void this.emitHubBadgeRefresh(rootId, { agentIds: [input.agentId] });
    return this.buildSnapshot(paseo, rootId);
  }

  async listLinkableAgents(
    paseo: PaseoApi,
    rootWorkspaceId: string,
    query?: string,
  ): Promise<LinkableAgent[]> {
    const [{ entries: allWorkspaces }, { entries: agentRows }, index] = await Promise.all([
      paseo.workspaces.list(),
      paseo.agents.list({ scope: "active" }),
      this.getHubIndex(),
    ]);
    const hubId = await this.resolveRootWorkspaceId(paseo, rootWorkspaceId);
    const stored = (await readStoredHub(hubId)) ?? createEmptyStoredHub(hubId);
    const allActiveAgents = agentRows.map((r) => r.agent);
    const isDedicatedHome = this.isDedicatedSingleHubWorkspace({
      workspaceId: stored.homeWorkspaceId,
      hub: stored,
      index,
      activeAgents: allActiveAgents,
    });
    const alreadyInHub = new Set(
      collectHubAgents({
        allAgents: allActiveAgents,
        stored,
        byAgentId: index.byAgentId,
        isDedicatedHome,
      }).map((a) => a.id),
    );
    const wsById = new Map(allWorkspaces.map((w) => [w.id, w]));
    const needle = (query ?? "").trim().toLowerCase();

    const candidates: LinkableAgent[] = [];
    for (const row of agentRows) {
      const a = row.agent;
      if (a.background || alreadyInHub.has(a.id) || !a.workspaceId) continue;
      const ws = wsById.get(a.workspaceId);
      if (!ws || isWsArchived(ws)) continue;
      const title = a.title?.trim() || a.id.slice(0, 8);
      const workspaceTitle = wsTitle(ws);
      if (needle) {
        const hay =
          `${title} ${workspaceTitle} ${a.id} ${a.provider} ${a.model ?? ""}`.toLowerCase();
        if (!hay.includes(needle)) continue;
      }
      candidates.push({
        id: a.id,
        title,
        workspaceId: a.workspaceId,
        workspaceTitle,
        projectId: ws.projectId ?? null,
        status: a.status,
        provider: a.provider,
        model: a.model ?? null,
        updatedAt: a.updatedAt,
      });
    }

    candidates.sort((a, b) => {
      const aRunning = isAgentActiveRunning(a.status) ? 1 : 0;
      const bRunning = isAgentActiveRunning(b.status) ? 1 : 0;
      if (aRunning !== bRunning) return bRunning - aRunning;
      return b.updatedAt.localeCompare(a.updatedAt);
    });

    return candidates.slice(0, 40);
  }

  async linkAgent(
    paseo: PaseoApi,
    rootWorkspaceId: string,
    targetAgentRef: string,
    callerAgentId?: string,
  ): Promise<{ agent: AgentEntry; snapshot: HubSnapshot }> {
    const [{ entries: allWorkspaces }, { entries: agentRows }] = await Promise.all([
      paseo.workspaces.list(),
      paseo.agents.list({ scope: "active" }),
    ]);
    const hubId = await this.resolveRootWorkspaceId(paseo, rootWorkspaceId, allWorkspaces);
    const stored = await readStoredHub(hubId);
    if (!stored && !allWorkspaces.some((w) => w.id === hubId)) {
      throw new Error(`找不到目标工作项（${rootWorkspaceId}）。`);
    }

    const active = agentRows.map((r) => r.agent).filter((a) => !a.background);
    const found = findAgentByIdOrPrefix(active, targetAgentRef);
    if (found.ambiguous) {
      throw new Error(`对话编号前缀「${targetAgentRef}」匹配到多个对话，请传入更长编号。`);
    }
    if (!found.agent) {
      throw new Error(`找不到活跃对话（${targetAgentRef}）。`);
    }
    const target = found.agent;
    const touchedOld = await this.detachAgentFromOtherHubs(
      target.id,
      hubId,
      target.workspaceId ?? null,
    );

    await mutateStoredHub(hubId, (cur) => {
      const alreadyMember = cur.memberAgentIds.includes(target.id);
      const hasTask = cur.tasks.some((t) => t.agentId === target.id);
      const wasDismissed = cur.dismissedAgentIds.includes(target.id);
      if (alreadyMember && hasTask && !wasDismissed) return cur;

      const nextRev = cur.revision + 1;
      const nextTasks = [...cur.tasks];
      let nextTaskNumber = cur.nextTaskNumber;
      if (!hasTask && cur.coordinatorAgentId !== target.id) {
        const allocated = allocateTaskCode({ ...cur, tasks: nextTasks, nextTaskNumber }, null);
        nextTaskNumber = allocated.nextTaskNumber;
        const now = new Date().toISOString();
        nextTasks.push({
          id: `tsk_${randomUUID().slice(0, 8)}`,
          code: allocated.code,
          parentTaskId: null,
          title: target.title?.trim() || "关联对话",
          titleLocked: false,
          description: "",
          status: inferAutoTaskStatus(target),
          blockedBy: [],
          blockerNote: "",
          agentId: target.id,
          workspaceId:
            target.workspaceId && target.workspaceId !== cur.homeWorkspaceId
              ? target.workspaceId
              : null,
          branch: null,
          deliverables: [],
          updates: [],
          createdAt: now,
          updatedAt: now,
        });
      }

      return {
        ...cur,
        enabled: true,
        revision: nextRev,
        nextTaskNumber,
        tasks: nextTasks,
        memberAgentIds: Array.from(new Set([...cur.memberAgentIds, target.id])),
        dismissedAgentIds: cur.dismissedAgentIds.filter((id) => id !== target.id),
        ...(callerAgentId
          ? {
              lastInjectedRevisionByAgent: {
                ...cur.lastInjectedRevisionByAgent,
                [callerAgentId]: nextRev,
              },
            }
          : {}),
      };
    });

    this.invalidateLinkCache();
    for (const oldId of touchedOld) this.notifyChanged(oldId);
    this.notifyChanged(hubId);
    const homeWsId = stored?.homeWorkspaceId ?? hubId;
    this.notifyActivation({
      hubId,
      rootWorkspaceId: homeWsId,
      affectedWorkspaceIds: Array.from(
        new Set([homeWsId, target.workspaceId].filter((id): id is string => Boolean(id))),
      ),
      affectedAgentIds: [target.id],
      enabled: true,
    });
    this.scheduleAutoSummary(paseo, hubId);

    return { agent: target, snapshot: await this.buildSnapshot(paseo, hubId) };
  }

  async unlinkAgent(
    paseo: PaseoApi,
    rootWorkspaceId: string,
    targetAgentRef: string,
    callerAgentId?: string,
  ): Promise<HubSnapshot> {
    const hubId = await this.resolveRootWorkspaceId(paseo, rootWorkspaceId);
    const needle = targetAgentRef.trim().toLowerCase();
    let removedAgentId: string | null = null;
    await mutateStoredHub(hubId, (cur) => {
      const candidates = Array.from(
        new Set([
          ...cur.memberAgentIds,
          ...cur.tasks.map((t) => t.agentId).filter((id): id is string => Boolean(id)),
        ]),
      );
      const matchedId =
        candidates.find((id) => id.toLowerCase() === needle) ??
        (needle.length >= 4
          ? candidates.find((id) => id.toLowerCase().startsWith(needle))
          : undefined);
      if (!matchedId) return cur;
      removedAgentId = matchedId;
      const nextRev = cur.revision + 1;
      const now = new Date().toISOString();
      return {
        ...cur,
        revision: nextRev,
        coordinatorAgentId: cur.coordinatorAgentId === matchedId ? null : cur.coordinatorAgentId,
        memberAgentIds: cur.memberAgentIds.filter((id) => id !== matchedId),
        dismissedAgentIds: Array.from(new Set([...cur.dismissedAgentIds, matchedId])),
        tasks: cur.tasks.map((t) =>
          t.agentId === matchedId ? { ...t, agentId: null, updatedAt: now } : t,
        ),
        ...(callerAgentId
          ? {
              lastInjectedRevisionByAgent: {
                ...cur.lastInjectedRevisionByAgent,
                [callerAgentId]: nextRev,
              },
            }
          : {}),
      };
    });
    this.invalidateLinkCache();
    this.notifyChanged(hubId);
    if (removedAgentId) {
      const latestStored = await readStoredHub(hubId);
      let removedWsId: string | null = null;
      try {
        const { entries } = await paseo.agents.list({ scope: "active" });
        removedWsId = entries.find((e) => e.agent.id === removedAgentId)?.agent.workspaceId ?? null;
      } catch {
        // 忽略读取异常
      }
      this.notifyActivation({
        hubId,
        rootWorkspaceId: latestStored?.homeWorkspaceId ?? hubId,
        affectedWorkspaceIds: Array.from(
          new Set(
            [latestStored?.homeWorkspaceId, removedWsId].filter((id): id is string => Boolean(id)),
          ),
        ),
        affectedAgentIds: [removedAgentId],
        enabled: false,
      });
    }
    this.scheduleAutoSummary(paseo, hubId);
    return this.buildSnapshot(paseo, hubId);
  }

  async listLinkableWorkspaces(
    _paseo: PaseoApi,
    _rootWorkspaceId: string,
  ): Promise<LinkableWorkspace[]> {
    return [];
  }

  async attachWorkspace(
    paseo: PaseoApi,
    rootWorkspaceId: string,
    targetWorkspaceId: string,
  ): Promise<HubSnapshot> {
    const { entries } = await paseo.agents.list({ scope: "active" });
    const hubId = await this.resolveRootWorkspaceId(paseo, rootWorkspaceId);
    for (const row of entries) {
      if (!row.agent.background && row.agent.workspaceId === targetWorkspaceId) {
        await this.joinHub(paseo, {
          hubId,
          agentId: row.agent.id,
          workspaceId: targetWorkspaceId,
        });
      }
    }
    return this.buildSnapshot(paseo, hubId);
  }

  async detachWorkspace(
    paseo: PaseoApi,
    rootWorkspaceId: string,
    targetWorkspaceId: string,
    _force = false,
  ): Promise<HubSnapshot> {
    const { entries } = await paseo.agents.list({ scope: "active" });
    const hubId = await this.resolveRootWorkspaceId(paseo, rootWorkspaceId);
    for (const row of entries) {
      if (!row.agent.background && row.agent.workspaceId === targetWorkspaceId) {
        await this.leaveHub(paseo, {
          hubId,
          agentId: row.agent.id,
          workspaceId: targetWorkspaceId,
        });
      }
    }
    return this.buildSnapshot(paseo, hubId);
  }

  async commitWorkspace(
    paseo: PaseoApi,
    input: { rootWorkspaceId: string; targetWorkspaceId: string; message?: string },
  ): Promise<{ ok: boolean; message: string; commitHash: string | null; snapshot: HubSnapshot }> {
    const snap = await this.buildSnapshot(paseo, input.rootWorkspaceId);
    const hubId = snap.hubId || snap.rootWorkspaceId;
    const target = snap.workspaces.find((w) => w.id === input.targetWorkspaceId);
    if (!target) {
      return { ok: false, message: "找不到目标工作区。", commitHash: null, snapshot: snap };
    }
    const msg = input.message?.trim() || `chore(${target.branch || "hub"}): save progress`;
    const result = await commitAllChanges(target.cwd, msg);
    this.invalidateGitCache();
    this.notifyChanged(hubId);
    return { ...result, snapshot: await this.buildSnapshot(paseo, hubId) };
  }

  async integrateBranch(
    paseo: PaseoApi,
    input: { rootWorkspaceId: string; sourceWorkspaceId: string; archiveAfterMerge?: boolean },
  ): Promise<{ ok: boolean; message: string; snapshot: HubSnapshot }> {
    const snap = await this.buildSnapshot(paseo, input.rootWorkspaceId);
    const hubId = snap.hubId || snap.rootWorkspaceId;
    const rootWs = snap.workspaces.find((w) => w.isRoot);
    let source = snap.workspaces.find((w) => w.id === input.sourceWorkspaceId);
    if (!source) {
      const { entries } = await paseo.workspaces.list();
      const ws = entries.find((w) => w.id === input.sourceWorkspaceId);
      if (ws) {
        const g = await inspectGitWorkspace(ws.workspaceDirectory);
        source = {
          id: ws.id,
          title: wsTitle(ws),
          cwd: ws.workspaceDirectory,
          isRoot: false,
          membership: "attached",
          branch: g.branch,
          lastCommit: g.lastCommit,
          dirtyFiles: g.dirtyFiles,
          aheadOfIntegration: 0,
          behindIntegration: 0,
          conflictFiles: [],
          readiness: "ready",
          readinessLabel: "",
          activeAgentCount: 0,
        };
      }
    }
    if (!rootWs || !source) {
      return { ok: false, message: "找不到主工作区或源子工作区。", snapshot: snap };
    }
    if (!snap.integrationBranch || !source.branch) {
      return { ok: false, message: "缺少目标分支或源分支信息。", snapshot: snap };
    }
    const result = await mergeBranchIntoTarget({
      targetCwd: rootWs.cwd,
      targetBranch: snap.integrationBranch,
      sourceCwd: source.cwd,
      sourceBranch: source.branch,
    });
    if (result.ok && input.archiveAfterMerge) {
      try {
        await paseo.workspaces.archive(source.id);
      } catch {
        // 合并成功即可
      }
    }
    if (result.ok) {
      this.invalidateGitCache();
      await mutateStoredHub(hubId, (cur) => ({
        ...cur,
        revision: cur.revision + 1,
      }));
    }
    this.notifyChanged(hubId);
    return { ...result, snapshot: await this.buildSnapshot(paseo, hubId) };
  }

  async readConversationLatest(
    paseo: PaseoApi,
    workspaceId: string | null,
    target: string,
  ): Promise<{ title: string; status: string; latestReply: string }> {
    let resolvedAgentId = target.trim();
    if (workspaceId) {
      try {
        const snap = await this.buildSnapshot(paseo, workspaceId, { readOnly: true });
        const byTask = snap.tasks.find(
          (t) => t.code.toLowerCase() === resolvedAgentId.toLowerCase() || t.id === resolvedAgentId,
        );
        if (byTask?.agent) {
          resolvedAgentId = byTask.agent.id;
        }
      } catch {
        // 回退按 agentId 查询
      }
    }
    const ref = paseo.agents.ref(resolvedAgentId);
    const fetched = await ref.refresh();
    const page = await ref.timeline.refetch({ direction: "tail", limit: 8 });
    const chunks: string[] = [];
    for (const entry of page.entries) {
      const item = entry.item as { type?: string; text?: string };
      if (
        item.type === "assistant_message" &&
        typeof item.text === "string" &&
        item.text.trim() &&
        !isTransientSystemErrorText(item.text)
      ) {
        chunks.push(item.text.trim());
      }
    }
    return {
      title: fetched?.agent.title?.trim() || resolvedAgentId.slice(0, 8),
      status: fetched?.agent.status ?? "unknown",
      latestReply: chunks.slice(-2).join("\n\n").slice(0, 3200) || "（暂无有效回复）",
    };
  }

  async proposeTasks(
    paseo: PaseoApi,
    input: {
      workspaceId: string;
      agentId: string;
      items: ReadonlyArray<{ title: string; note?: string }>;
    },
  ): Promise<StoredTaskProposal> {
    const cleanedItems: ProposedTaskItem[] = input.items
      .map((item, idx) => ({
        id: `p_${idx + 1}_${randomUUID().slice(0, 6)}`,
        title: item.title.trim(),
        note: (item.note ?? "").trim(),
      }))
      .filter((item) => item.title.length > 0)
      .slice(0, 12);

    if (cleanedItems.length === 0) {
      throw new Error("至少需要提供 1 条有效的候选待办事项。");
    }

    const directHub = await readStoredHub(input.workspaceId);
    let rootId = directHub?.id ?? null;
    if (!rootId) {
      const byAgent = await this.resolveHubRootForAgent(paseo, {
        agentId: input.agentId,
        workspaceId: input.workspaceId,
      });
      rootId = byAgent?.rootId ?? (await this.resolveRootFast(paseo, input.workspaceId)).rootId;
    }
    const proposal: StoredTaskProposal = {
      id: `prop_${randomUUID().slice(0, 8)}`,
      workspaceId: rootId,
      agentId: input.agentId,
      items: cleanedItems,
      acceptedItemIds: [],
      createdTaskCodes: {},
      createdAt: new Date().toISOString(),
    };

    await mutateStoredHub(rootId, (cur) => ({
      ...cur,
      proposals: [...cur.proposals, proposal].slice(-MAX_STORED_PROPOSALS),
    }));
    this.notifyChanged(rootId);
    return proposal;
  }

  async acceptProposedTasks(
    paseo: PaseoApi,
    input: {
      workspaceId: string;
      proposalId: string;
      itemIds: readonly string[];
      agentId?: string;
    },
  ): Promise<{ createdCodes: string[]; snapshot: HubSnapshot }> {
    let { rootId } = await this.resolveRootFast(paseo, input.workspaceId);
    const initialStored = await readStoredHub(rootId);
    if (!initialStored?.proposals.some((p) => p.id === input.proposalId)) {
      const allHubs = await listAllStoredHubs();
      const migrated = allHubs.find(
        (h) => h.enabled && h.proposals.some((p) => p.id === input.proposalId),
      );
      if (migrated) {
        rootId = migrated.id;
      }
    }
    const wantedSet = new Set(input.itemIds);
    const createdCodes: string[] = [];

    await mutateStoredHub(rootId, (cur) => {
      const propIndex = cur.proposals.findIndex((p) => p.id === input.proposalId);
      if (propIndex === -1) {
        throw new Error("找不到该候选待办卡片，可能已被清理。");
      }
      const proposal = cur.proposals[propIndex]!;
      const alreadyAccepted = new Set(proposal.acceptedItemIds);
      const nextTasks = [...cur.tasks];
      let nextTaskNumber = cur.nextTaskNumber;
      const nextAccepted = [...proposal.acceptedItemIds];
      const nextCodes = { ...proposal.createdTaskCodes };
      const now = new Date().toISOString();

      const ownerAgentId = input.agentId ?? (proposal.agentId || null);

      for (const item of proposal.items) {
        if (!wantedSet.has(item.id) || alreadyAccepted.has(item.id)) continue;
        const allocated = allocateTaskCode({ ...cur, tasks: nextTasks, nextTaskNumber }, null);
        nextTaskNumber = allocated.nextTaskNumber;
        nextTasks.push({
          id: `tsk_${randomUUID().slice(0, 8)}`,
          code: allocated.code,
          parentTaskId: null,
          title: item.title,
          titleLocked: true,
          description: item.note,
          status: "todo",
          blockedBy: [],
          blockerNote: "",
          agentId: ownerAgentId,
          workspaceId: null,
          branch: null,
          deliverables: [],
          updates: [],
          createdAt: now,
          updatedAt: now,
        });
        alreadyAccepted.add(item.id);
        nextAccepted.push(item.id);
        nextCodes[item.id] = allocated.code;
        createdCodes.push(allocated.code);
      }

      if (createdCodes.length === 0) return cur;

      const nextProposals = [...cur.proposals];
      nextProposals[propIndex] = {
        ...proposal,
        acceptedItemIds: nextAccepted,
        createdTaskCodes: nextCodes,
      };
      return {
        ...cur,
        revision: cur.revision + 1,
        tasks: nextTasks,
        proposals: nextProposals,
        nextTaskNumber,
        memberAgentIds: ownerAgentId
          ? Array.from(new Set([...cur.memberAgentIds, ownerAgentId]))
          : cur.memberAgentIds,
      };
    });

    this.invalidateLinkCache();
    this.notifyChanged(rootId);
    void this.emitHubBadgeRefresh(rootId);
    if (createdCodes.length > 0) {
      this.scheduleAutoSummary(paseo, rootId);
    }
    return {
      createdCodes,
      snapshot: await this.buildSnapshot(paseo, rootId),
    };
  }

  async advanceTask(
    paseo: PaseoApi,
    input: {
      workspaceId: string;
      taskId: string;
      agentId: string;
    },
  ): Promise<{ promptText: string; snapshot: HubSnapshot }> {
    const { rootId } = await this.resolveRootFast(paseo, input.workspaceId);
    let targetCode = "";
    let targetTitle = "";
    let targetNote = "";
    let wasWatching = false;

    await mutateStoredHub(rootId, (cur) => {
      const idx = cur.tasks.findIndex((t) => t.id === input.taskId);
      if (idx === -1) {
        throw new Error("找不到要推进的任务。");
      }
      const prev = cur.tasks[idx]!;
      targetCode = prev.code;
      targetTitle = prev.title;
      wasWatching = prev.status === "watching";
      targetNote = wasWatching
        ? prev.blockerNote.trim() || prev.description.trim()
        : prev.description.trim() || prev.blockerNote.trim();

      const nextTasks = [...cur.tasks];
      nextTasks[idx] = {
        ...prev,
        status: "in_progress",
        agentId: input.agentId,
        updatedAt: new Date().toISOString(),
      };
      const nextRev = cur.revision + 1;
      return {
        ...cur,
        revision: nextRev,
        tasks: nextTasks,
        memberAgentIds: Array.from(new Set([...cur.memberAgentIds, input.agentId])),
        dismissedAgentIds: cur.dismissedAgentIds.filter((id) => id !== input.agentId),
        lastInjectedRevisionByAgent: {
          ...cur.lastInjectedRevisionByAgent,
          [input.agentId]: nextRev,
        },
      };
    });

    this.invalidateLinkCache();
    this.notifyChanged(rootId);
    void this.emitHubBadgeRefresh(rootId, { agentIds: [input.agentId] });
    const verb = wasWatching ? "开始复查" : "开始推进";
    const promptText = targetNote
      ? `${verb} [${targetCode}] ${targetTitle}（${targetNote}）`
      : `${verb} [${targetCode}] ${targetTitle}`;
    return {
      promptText,
      snapshot: await this.buildSnapshot(paseo, rootId),
    };
  }

  private async createContextForkAgent(params: {
    paseo: PaseoApi;
    rootId: string;
    targetWorkspaceId: string;
    sourceAgentId: string;
    sourceAgent: AgentEntry | null;
    task: StoredTask;
    promptText: string;
  }): Promise<string> {
    const { paseo, rootId, targetWorkspaceId, sourceAgentId, sourceAgent, task, promptText } =
      params;
    const sourceRef = paseo.agents.ref(sourceAgentId);
    let forkAttachment:
      | Awaited<ReturnType<typeof sourceRef.buildForkContext>>["attachment"]
      | null = null;
    try {
      const ctx = await sourceRef.buildForkContext();
      if (ctx.attachment) forkAttachment = ctx.attachment;
    } catch {
      // 回退为无聊天历史附件的新对话，避免阻塞任务推进
    }

    const providerCfg = sourceAgent?.provider
      ? buildProviderConfigFromAgent(sourceAgent)
      : await this.pickPreferredProviderConfig(paseo, targetWorkspaceId);

    const created = await paseo.workspaces.ref(targetWorkspaceId).agents.create({
      title: `${task.code} ${task.title}`,
      config: providerCfg,
      parent: sourceAgentId,
      metadata: {
        [HUB_META_ROOT_KEY]: rootId,
        [AGENT_META_TASK_ID_KEY]: task.id,
      },
      ...(forkAttachment ? { attachments: [forkAttachment] } : {}),
      prompt: promptText,
    });
    return created.id;
  }

  async forkTaskToNewAgent(
    paseo: PaseoApi,
    input: { workspaceId: string; taskId: string; sourceAgentId: string },
  ): Promise<{
    agentId: string;
    workspaceId: string;
    forkMode: "native" | "context";
    promptText: string;
    snapshot: HubSnapshot;
  }> {
    const { rootId } = await this.resolveRootFast(paseo, input.workspaceId);
    const stored = await readStoredHub(rootId);
    const task = stored ? findTaskByCodeOrId(stored.tasks, input.taskId) : null;
    if (!stored || !stored.enabled || !task) {
      throw new Error("找不到要 Fork 处理的任务。");
    }

    const { entries } = await paseo.agents.list({ scope: "active" });
    const sourceAgent = entries.find((e) => e.agent.id === input.sourceAgentId)?.agent ?? null;
    const targetWorkspaceId = sourceAgent?.workspaceId ?? stored.homeWorkspaceId ?? rootId;
    const promptText = buildForkTaskPrompt(task);
    const sourceRef = paseo.agents.ref(input.sourceAgentId);

    let forkedHandle: Awaited<ReturnType<typeof sourceRef.fork>> | null = null;
    this.forkingSourceAgents.add(input.sourceAgentId);
    try {
      forkedHandle = await sourceRef.fork({
        workspaceId: targetWorkspaceId,
        title: `${task.code} ${task.title}`,
      });
    } catch {
      forkedHandle = null;
    } finally {
      this.forkingSourceAgents.delete(input.sourceAgentId);
    }

    const forkMode: "native" | "context" = forkedHandle ? "native" : "context";
    const newAgentId = forkedHandle
      ? forkedHandle.id
      : await this.createContextForkAgent({
          paseo,
          rootId,
          targetWorkspaceId,
          sourceAgentId: input.sourceAgentId,
          sourceAgent,
          task,
          promptText,
        });

    await mutateStoredHub(rootId, (cur) => {
      const nextRev = cur.revision + 1;
      const now = new Date().toISOString();
      return {
        ...cur,
        revision: nextRev,
        memberAgentIds: Array.from(new Set([...cur.memberAgentIds, newAgentId])),
        dismissedAgentIds: cur.dismissedAgentIds.filter((id) => id !== newAgentId),
        tasks: cur.tasks.map((t) =>
          t.id === task.id
            ? {
                ...t,
                status: t.status === "done" ? "done" : "in_progress",
                agentId: newAgentId,
                workspaceId:
                  targetWorkspaceId === cur.homeWorkspaceId ? t.workspaceId : targetWorkspaceId,
                updatedAt: now,
              }
            : t,
        ),
        lastInjectedRevisionByAgent: {
          ...cur.lastInjectedRevisionByAgent,
          [newAgentId]: nextRev,
        },
      };
    });

    if (forkedHandle) {
      await forkedHandle.send(promptText);
    }

    this.invalidateLinkCache();
    this.notifyChanged(rootId);
    void this.emitHubBadgeRefresh(rootId, {
      workspaceIds: [targetWorkspaceId],
      agentIds: [newAgentId],
    });
    return {
      agentId: newAgentId,
      workspaceId: targetWorkspaceId,
      forkMode,
      promptText,
      snapshot: await this.buildSnapshot(paseo, rootId),
    };
  }

  /**
   * 自动收拢通过 Paseo 原生 create_agent 派出的子对话到所属任务板，避免「派了活但板上看不见」。
   */
  async handleAgentCreateAfter(
    paseo: PaseoApi,
    agent: {
      id: string;
      workspaceId: string | null;
      parentAgentId: string | null;
      title: string | null;
      background: boolean;
      metadata: Record<string, unknown>;
    },
  ): Promise<void> {
    if (agent.background) return;
    if (readStringMeta(agent.metadata, AGENT_META_TASK_ID_KEY)) {
      await this.notifyReferencingHubs(paseo, agent.id, agent.workspaceId);
      return;
    }
    if (readAgentRole(agent.metadata) === "coordinator") {
      await this.notifyReferencingHubs(paseo, agent.id, agent.workspaceId);
      return;
    }

    if (agent.parentAgentId && !this.forkingSourceAgents.has(agent.parentAgentId)) {
      const parentHub = await this.resolveParentHubForChild(paseo, agent.parentAgentId);
      if (parentHub) {
        await this.autoTrackNativeChildAgent(paseo, parentHub.rootId, agent);
        return;
      }
    }

    if (agent.workspaceId) {
      const index = await this.getHubIndex();
      const dedicated = await this.resolveDedicatedWorkspaceHub(
        paseo,
        agent.workspaceId,
        agent.id,
        index,
      );
      if (dedicated) {
        await this.autoTrackNativeChildAgent(paseo, dedicated.id, agent);
        return;
      }
    }

    await this.notifyReferencingHubs(paseo, agent.id, agent.workspaceId);
  }

  private async resolveParentHubForChild(
    paseo: PaseoApi,
    parentAgentId: string,
  ): Promise<{ rootId: string; title: string } | null> {
    let parentWorkspaceId: string | null = null;
    try {
      const { entries } = await paseo.agents.list({ scope: "active" });
      parentWorkspaceId =
        entries.find((e) => e.agent.id === parentAgentId)?.agent.workspaceId ?? null;
    } catch {
      // 回退仅按链接索引解析
    }
    const resolved = await this.resolveHubRootForAgent(
      paseo,
      {
        agentId: parentAgentId,
        workspaceId: parentWorkspaceId,
      },
      { includeTodo: false },
    );
    return resolved ? { rootId: resolved.rootId, title: resolved.title } : null;
  }

  private async autoTrackNativeChildAgent(
    paseo: PaseoApi,
    hubId: string,
    agent: {
      id: string;
      workspaceId: string | null;
      parentAgentId: string | null;
      title: string | null;
    },
  ): Promise<void> {
    const stored = await readStoredHub(hubId);
    if (!stored || !stored.enabled) return;

    let created = false;
    await mutateStoredHub(hubId, (cur) => {
      if (!cur.enabled || cur.tasks.some((t) => t.agentId === agent.id)) return cur;
      // 主对话派出的子对话属于顶层任务，不随机嵌套到主对话名下的某条任务下
      const parentTask =
        agent.parentAgentId && agent.parentAgentId !== cur.coordinatorAgentId
          ? (cur.tasks.find(
              (t) =>
                t.agentId === agent.parentAgentId && t.status !== "done" && t.status !== "watching",
            ) ?? null)
          : null;
      const resolvedParentTaskId = parentTask ? (parentTask.parentTaskId ?? parentTask.id) : null;
      const { code, nextTaskNumber } = allocateTaskCode(cur, resolvedParentTaskId);
      const now = new Date().toISOString();
      const newTask: StoredTask = {
        id: `tsk_${randomUUID().slice(0, 8)}`,
        code,
        parentTaskId: resolvedParentTaskId,
        title: agent.title?.trim() || (agent.parentAgentId ? "子对话任务" : "进行中的对话"),
        titleLocked: false,
        description: "",
        status: "in_progress",
        blockedBy: [],
        blockerNote: "",
        agentId: agent.id,
        workspaceId:
          agent.workspaceId && agent.workspaceId !== cur.homeWorkspaceId ? agent.workspaceId : null,
        branch: null,
        deliverables: [],
        updates: [],
        createdAt: now,
        updatedAt: now,
      };
      created = true;
      return {
        ...cur,
        revision: cur.revision + 1,
        nextTaskNumber,
        memberAgentIds: Array.from(new Set([...cur.memberAgentIds, agent.id])),
        dismissedAgentIds: cur.dismissedAgentIds.filter((id) => id !== agent.id),
        tasks: [...cur.tasks, newTask],
      };
    });

    if (created) {
      this.invalidateLinkCache();
      this.notifyActivation({
        hubId,
        rootWorkspaceId: stored.homeWorkspaceId ?? hubId,
        affectedWorkspaceIds: Array.from(
          new Set(
            [stored.homeWorkspaceId, agent.workspaceId].filter((id): id is string => Boolean(id)),
          ),
        ),
        affectedAgentIds: [agent.id],
        enabled: true,
      });
      this.scheduleAutoSummary(paseo, hubId);
    }
    this.notifyChanged(hubId);
  }

  /**
   * 对话归档时，自动将其名下未完成任务标为已完成并安排概览刷新。
   */
  async handleAgentArchiveAfter(
    paseo: PaseoApi,
    agent: { id: string; workspaceId: string | null; background: boolean },
  ): Promise<void> {
    if (agent.background) return;
    const roots = await this.findHubRootsReferencingAgent(paseo, {
      agentId: agent.id,
      workspaceId: agent.workspaceId,
    });
    for (const rootId of roots) {
      let updated = false;
      await mutateStoredHub(rootId, (cur) => {
        if (!cur.enabled || cur.coordinatorAgentId === agent.id) return cur;
        const now = new Date().toISOString();
        const nextTasks = cur.tasks.map((t) => {
          if (t.agentId !== agent.id || t.status === "done" || t.status === "watching") return t;
          updated = true;
          return { ...t, status: "done" as const, updatedAt: now };
        });
        if (!updated) return cur;
        return {
          ...cur,
          revision: cur.revision + 1,
          tasks: nextTasks,
        };
      });
      if (updated || isAgentTodoHubId(rootId)) {
        this.invalidateLinkCache();
        void this.emitHubBadgeRefresh(rootId, {
          workspaceIds: [agent.workspaceId],
          agentIds: [agent.id],
        });
        if (updated) {
          this.scheduleAutoSummary(paseo, rootId);
        }
      }
      this.notifyChanged(rootId);
    }
  }

  private async notifyReferencingHubs(
    paseo: PaseoApi,
    agentId: string,
    workspaceId: string | null,
  ): Promise<void> {
    const roots = await this.findHubRootsReferencingAgent(paseo, { agentId, workspaceId });
    for (const rootId of roots) {
      this.notifyChanged(rootId);
    }
  }

  async handleAgentTurnAfter(
    paseo: PaseoApi,
    agent: { id: string; workspaceId: string | null; background: boolean },
  ): Promise<void> {
    if (agent.background) return;
    await this.notifyReferencingHubs(paseo, agent.id, agent.workspaceId);
  }
}
