import type { PluginHandlerContext, PluginSettings } from "@getpaseo/plugin/server";
import { randomUUID } from "node:crypto";

type PaseoApi = PluginHandlerContext["paseo"];
import {
  AGENT_META_LEGACY_ROLE_KEY,
  AGENT_META_ROLE_KEY,
  AGENT_META_TASK_ID_KEY,
  HUB_META_ENABLED_KEY,
  HUB_META_LEGACY_ENABLED_KEY,
  HUB_META_LEGACY_ROOT_KEY,
  HUB_META_ROOT_KEY,
  PARENT_AGENT_ID_LABEL,
  TASK_STATUS_LABEL,
  TASK_STATUS_ORDER,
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
  listAllStoredHubs,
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
  rootWorkspaceId: string;
  affectedWorkspaceIds: string[];
  affectedAgentIds: string[];
  enabled: boolean;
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

function readWorkspaceMetaRoot(meta: unknown): string | null {
  return readStringMeta(meta, HUB_META_ROOT_KEY) ?? readStringMeta(meta, HUB_META_LEGACY_ROOT_KEY);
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

function collectHubAgents(
  allAgents: readonly AgentEntry[],
  memberIds: ReadonlySet<string>,
  stored: StoredHubState,
): AgentEntry[] {
  const active = allAgents.filter((a) => !a.background);
  const explicitIds = new Set<string>(stored.linkedAgentIds);
  for (const t of stored.tasks) {
    if (t.agentId) explicitIds.add(t.agentId);
  }
  if (stored.coordinatorAgentId) explicitIds.add(stored.coordinatorAgentId);

  const included = new Map<string, AgentEntry>();
  for (const a of active) {
    if ((a.workspaceId && memberIds.has(a.workspaceId)) || explicitIds.has(a.id)) {
      included.set(a.id, a);
    }
  }

  // 把主对话或任务组内对话通过原生 create_agent 派出的子对话也一并收拢进来（含跨工作区子对话）
  let grew = true;
  while (grew) {
    grew = false;
    for (const a of active) {
      if (included.has(a.id)) continue;
      const parentId = readParentAgentId(a);
      if (parentId && included.has(parentId)) {
        included.set(a.id, a);
        grew = true;
      }
    }
  }

  return Array.from(included.values());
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

function computeSummaryBadge(input: {
  enabled: boolean;
  revision: number;
  tasks: ReadonlyArray<{ status: TaskStatus }>;
  unassignedCount: number;
  constraintCount: number;
}): HubSummaryBadge {
  let inProgressCount = 0;
  let blockedCount = 0;
  let todoCount = 0;
  let doneCount = 0;
  for (const t of input.tasks) {
    if (t.status === "in_progress") inProgressCount += 1;
    else if (t.status === "blocked") blockedCount += 1;
    else if (t.status === "todo") todoCount += 1;
    else doneCount += 1;
  }
  const activeTotal = inProgressCount + blockedCount + todoCount;

  if (!input.enabled) {
    return {
      enabled: false,
      revision: input.revision,
      inProgressCount: 0,
      blockedCount: 0,
      todoCount: 0,
      doneCount: 0,
      activeTotal: 0,
      unassignedCount: 0,
      constraintCount: 0,
      compactLabel: "",
      tone: "muted",
    };
  }

  const parts: string[] = [];
  if (inProgressCount > 0) parts.push(`${inProgressCount} 进行中`);
  if (blockedCount > 0) parts.push(`${blockedCount} 阻塞中`);
  if (todoCount > 0) parts.push(`${todoCount} 待推进`);
  if (parts.length === 0) {
    if (doneCount > 0) parts.push(`${doneCount} 已完成`);
    else parts.push("任务板已开启");
  }

  const tone = resolveBadgeTone({
    blockedCount,
    inProgressCount,
    doneCount,
    activeTotal,
  });

  return {
    enabled: true,
    revision: input.revision,
    inProgressCount,
    blockedCount,
    todoCount,
    doneCount,
    activeTotal,
    unassignedCount: input.unassignedCount,
    constraintCount: input.constraintCount,
    compactLabel: parts.join(" · "),
    tone,
  };
}

function resolveBadgeTone(counts: {
  blockedCount: number;
  inProgressCount: number;
  doneCount: number;
  activeTotal: number;
}): HubSummaryBadge["tone"] {
  if (counts.blockedCount > 0) return "danger";
  if (counts.inProgressCount > 0) return "accent";
  if (counts.doneCount > 0 && counts.activeTotal === 0) return "success";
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
  private linkedAgentHubIndex: {
    byAgentId: Map<string, Array<{ rootId: string; title: string }>>;
    cachedAt: number;
  } | null = null;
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
    if (this.disposed) return;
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
    this.linkedAgentHubIndex = null;
  }

  private async getLinkedAgentHubIndex(): Promise<
    Map<string, Array<{ rootId: string; title: string }>>
  > {
    if (this.linkedAgentHubIndex && Date.now() - this.linkedAgentHubIndex.cachedAt < 60_000) {
      return this.linkedAgentHubIndex.byAgentId;
    }
    const hubs = await listAllStoredHubs();
    const byAgentId = new Map<string, Array<{ rootId: string; title: string }>>();
    for (const hub of hubs) {
      if (!hub.enabled) continue;
      const entry = {
        rootId: hub.rootWorkspaceId,
        title: hub.title?.trim() || hub.rootWorkspaceId,
      };
      const refs = new Set<string>(hub.linkedAgentIds);
      for (const task of hub.tasks) {
        if (task.agentId) refs.add(task.agentId);
      }
      if (hub.coordinatorAgentId) refs.add(hub.coordinatorAgentId);
      for (const agentId of refs) {
        const list = byAgentId.get(agentId) ?? [];
        if (!list.some((item) => item.rootId === entry.rootId)) {
          list.push(entry);
          byAgentId.set(agentId, list);
        }
      }
    }
    this.linkedAgentHubIndex = { byAgentId, cachedAt: Date.now() };
    return byAgentId;
  }

  private async safelyReloadIdleAgent(
    paseo: PaseoApi,
    agentId: string,
    knownStatus?: string,
  ): Promise<void> {
    // 仅在对话空闲时刷新会话工具列表，绝不打断正在运行的轮次
    if (knownStatus && knownStatus !== "idle") return;
    try {
      const ref = paseo.agents.ref(agentId) as { reload?: () => Promise<unknown> };
      if (typeof ref.reload === "function") {
        await ref.reload();
      }
    } catch {
      // 忽略暂不支持或离线会话的刷新失败
    }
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
    rootWs: WorkspaceEntry;
    members: Array<{ ws: WorkspaceEntry; membership: "root" | "child" | "attached" }>;
    hubAgents: AgentEntry[];
    stored: StoredHubState;
  }): Promise<{ integrationBranch: string | null; workspaces: HubWorkspaceMember[] }> {
    const { rootWs, members, hubAgents, stored } = params;
    const gitByWsId = new Map<string, GitWorkspaceInfo>();
    await Promise.all(
      members.map(async (m) => {
        gitByWsId.set(m.ws.id, await this.getCachedGitWorkspace(m.ws.workspaceDirectory));
      }),
    );
    const rootGit = gitByWsId.get(rootWs.id) ?? {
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
          m.membership !== "root" && g.isGitRepo
            ? await this.getCachedBranchPreview(
                rootWs.workspaceDirectory,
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

  notifyChanged(rootWorkspaceId: string): void {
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

  async resolveRootWorkspaceId(
    paseo: PaseoApi,
    workspaceId: string,
    allWorkspaces?: WorkspaceEntry[],
  ): Promise<string> {
    const workspaces = allWorkspaces ?? (await paseo.workspaces.list()).entries;
    const byId = new Map(workspaces.map((w) => [w.id, w]));

    const visited = new Set<string>();
    let current = byId.get(workspaceId);
    while (current && !visited.has(current.id)) {
      visited.add(current.id);
      const metaRoot = readWorkspaceMetaRoot(current.metadata);
      if (metaRoot && metaRoot !== current.id && byId.has(metaRoot)) {
        current = byId.get(metaRoot);
        continue;
      }
      if (current.parentWorkspaceId && byId.has(current.parentWorkspaceId)) {
        current = byId.get(current.parentWorkspaceId);
        continue;
      }
      break;
    }

    let resolved = current?.id ?? workspaceId;
    const storedHubs = await listAllStoredHubs();
    for (const hub of storedHubs) {
      if (
        hub.attachedWorkspaceIds.includes(workspaceId) &&
        !hub.detachedWorkspaceIds.includes(workspaceId) &&
        byId.has(hub.rootWorkspaceId)
      ) {
        resolved = hub.rootWorkspaceId;
        break;
      }
    }

    const rootEntry = byId.get(resolved);
    this.rootIdCache.set(workspaceId, {
      rootId: resolved,
      title: rootEntry ? wsTitle(rootEntry) : resolved,
      cachedAt: Date.now(),
    });
    return resolved;
  }

  private async resolveRootFast(
    paseo: PaseoApi,
    workspaceId: string,
  ): Promise<{ rootId: string; title: string }> {
    const cached = this.rootIdCache.get(workspaceId);
    if (cached && Date.now() - cached.cachedAt < 60_000) {
      return { rootId: cached.rootId, title: cached.title };
    }
    // 优先检查 workspaceId 自身是否直接对应一个本地存储的根 Hub（0 RPC）
    const direct = await readStoredHub(workspaceId);
    if (direct && direct.enabled) {
      const title = direct.title?.trim() || workspaceId;
      this.rootIdCache.set(workspaceId, { rootId: workspaceId, title, cachedAt: Date.now() });
      return { rootId: workspaceId, title };
    }
    const rootId = await this.resolveRootWorkspaceId(paseo, workspaceId);
    const updated = this.rootIdCache.get(workspaceId);
    return { rootId, title: updated?.title ?? rootId };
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
      const { rootId } = await this.resolveRootFast(paseo, workspaceId);
      const stored = await readStoredHub(rootId);
      if (stored !== null) return stored.enabled === true;
      const { entries } = await paseo.workspaces.list();
      const rootWs = entries.find((w) => w.id === rootId);
      return this.computeEnabled(rootWs, null);
    } catch {
      return false;
    }
  }

  /**
   * 为指定对话解析其归属的已启用任务板（同时支持本工作空间与跨工作区拉入的单个对话）。
   */
  async resolveHubRootForAgent(
    paseo: PaseoApi,
    input: { agentId: string; workspaceId: string | null; parentAgentId?: string | null },
  ): Promise<{ rootId: string; title: string; isExternal: boolean } | null> {
    const index = await this.getLinkedAgentHubIndex();
    const linkedHubs = index.get(input.agentId) ?? [];

    if (input.workspaceId) {
      const { rootId: ownRootId, title: ownTitle } = await this.resolveRootFast(
        paseo,
        input.workspaceId,
      );
      const ownStored = await readStoredHub(ownRootId);
      if (ownStored?.enabled) {
        const ownedHere =
          ownStored.coordinatorAgentId === input.agentId ||
          ownStored.tasks.some((t) => t.agentId === input.agentId);
        if (!ownedHere) {
          const extHub = linkedHubs.find((h) => h.rootId !== ownRootId);
          if (extHub) {
            return { rootId: extHub.rootId, title: extHub.title, isExternal: true };
          }
        }
        return { rootId: ownRootId, title: ownTitle, isExternal: false };
      }
    }

    const firstLinked = linkedHubs[0];
    if (firstLinked) {
      return { rootId: firstLinked.rootId, title: firstLinked.title, isExternal: true };
    }

    if (input.parentAgentId) {
      const parentLinked = (index.get(input.parentAgentId) ?? [])[0];
      if (parentLinked) {
        return {
          rootId: parentLinked.rootId,
          title: parentLinked.title,
          isExternal: input.workspaceId !== parentLinked.rootId,
        };
      }
      try {
        const { entries } = await paseo.agents.list({ scope: "active" });
        const parentAgent = entries.find((e) => e.agent.id === input.parentAgentId)?.agent;
        if (parentAgent?.workspaceId) {
          const { rootId, title } = await this.resolveRootFast(paseo, parentAgent.workspaceId);
          const parentStored = await readStoredHub(rootId);
          if (parentStored?.enabled) {
            return { rootId, title, isExternal: input.workspaceId !== rootId };
          }
        }
      } catch {
        // 忽略列表查询失败
      }
    }

    return null;
  }

  /**
   * 供 agent.open.before 钩子判断：是否注入 hub_* 工具，以及当前会话是否为主对话。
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
    const stored = await readStoredHub(resolved.rootId);
    const isCoordinator =
      stored?.coordinatorAgentId === input.agentId ||
      readAgentRole(input.metadata) === "coordinator";
    return { enabled: true, isCoordinator, rootId: resolved.rootId };
  }

  /**
   * 返回需要收到状态刷新通知的所有已启用 Hub（包括该对话所在工作区与所有拉入它的跨区 Hub）。
   */
  async findHubRootsReferencingAgent(
    paseo: PaseoApi,
    input: { agentId: string; workspaceId: string | null },
  ): Promise<string[]> {
    const roots = new Set<string>();
    if (input.workspaceId) {
      try {
        if (await this.isWorkspaceEnabled(paseo, input.workspaceId)) {
          const { rootId } = await this.resolveRootFast(paseo, input.workspaceId);
          roots.add(rootId);
        }
      } catch {
        // 忽略单区解析失败
      }
    }
    const index = await this.getLinkedAgentHubIndex();
    for (const ref of index.get(input.agentId) ?? []) {
      roots.add(ref.rootId);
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

    const stored = await this.maybeHealCoordinatorForPrompt(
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
      isCoordinator: stored.coordinatorAgentId === input.agentId,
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
    } catch {
      // 持久化失败不影响本次提醒返回
    }

    return reminder;
  }

  async setHubEnabled(
    paseo: PaseoApi,
    input: {
      workspaceId: string;
      enabled: boolean;
      goal?: string;
      prefix?: string;
      integrationBranch?: string | null;
      coordinatorAgentId?: string;
    },
  ): Promise<HubSnapshot> {
    const { entries: allWorkspaces } = await paseo.workspaces.list();
    const rootId = await this.resolveRootWorkspaceId(paseo, input.workspaceId, allWorkspaces);
    const rootWs =
      allWorkspaces.find((w) => w.id === rootId) ??
      allWorkspaces.find((w) => w.id === input.workspaceId);
    if (!rootWs) {
      throw new Error(`找不到工作空间（${input.workspaceId}）。`);
    }

    await mutateStoredHub(
      rootWs.id,
      (cur) => ({
        ...cur,
        enabled: input.enabled,
        title: cur.title || wsTitle(rootWs),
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
      }),
      { bumpRevision: input.enabled },
    );
    this.invalidateRootCache();
    this.invalidateGitCache();
    this.invalidateLinkCache();

    try {
      await paseo.workspaces.ref(rootWs.id).setMetadata({
        [HUB_META_ENABLED_KEY]: input.enabled ? true : null,
      });
    } catch {
      // 写 state.json 已足够生效
    }

    const snapshot = await this.buildSnapshot(paseo, rootWs.id);
    const affectedWorkspaceIds = Array.from(
      new Set([rootWs.id, input.workspaceId, ...snapshot.workspaces.map((w) => w.id)]),
    );
    this.notifyChanged(rootWs.id);
    this.notifyActivation({
      rootWorkspaceId: rootWs.id,
      affectedWorkspaceIds,
      affectedAgentIds: snapshot.activeAgents.map((a) => a.id),
      enabled: input.enabled,
    });
    return snapshot;
  }

  private resolveMemberWorkspaces(
    rootWs: WorkspaceEntry,
    allWorkspaces: WorkspaceEntry[],
    stored: StoredHubState,
  ): Array<{ ws: WorkspaceEntry; membership: "root" | "child" | "attached" }> {
    const detached = new Set(stored.detachedWorkspaceIds);
    const attached = new Set(stored.attachedWorkspaceIds);
    const result: Array<{ ws: WorkspaceEntry; membership: "root" | "child" | "attached" }> = [
      { ws: rootWs, membership: "root" },
    ];
    const seen = new Set<string>([rootWs.id]);

    for (const w of allWorkspaces) {
      if (seen.has(w.id) || isWsArchived(w) || detached.has(w.id)) continue;
      const metaRoot = readWorkspaceMetaRoot(w.metadata);
      if (w.parentWorkspaceId === rootWs.id || metaRoot === rootWs.id) {
        result.push({ ws: w, membership: "child" });
        seen.add(w.id);
      } else if (attached.has(w.id)) {
        result.push({ ws: w, membership: "attached" });
        seen.add(w.id);
      }
    }
    return result;
  }

  private buildDisabledSnapshot(
    rootWs: WorkspaceEntry,
    currentWorkspaceId: string,
    stored: StoredHubState | null,
    settings: WorkspaceHubSettings,
  ): HubSnapshot {
    const base = stored ?? createEmptyStoredHub(rootWs.id, wsTitle(rootWs));
    const goal = base.goal.trim();
    return {
      enabled: false,
      hasSavedState: hasSavedHubData(stored),
      revision: stored ? stored.revision : 0,
      rootWorkspaceId: rootWs.id,
      currentWorkspaceId,
      projectId: rootWs.projectId,
      title: base.title?.trim() || wsTitle(rootWs),
      prefix: base.prefix,
      goal,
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
        revision: stored ? stored.revision : 0,
        tasks: [],
        unassignedCount: 0,
        constraintCount: 0,
      }),
      promptInjectionEnabled: settings.promptInjectionEnabled,
      stateFilePath: getHubStatePath(rootWs.id),
      updatedAt: base.updatedAt,
    };
  }

  async buildSnapshot(
    paseo: PaseoApi,
    workspaceId: string,
    options?: { readOnly?: boolean; agentId?: string },
  ): Promise<HubSnapshot> {
    const readOnly = options?.readOnly === true;
    const dedupKey = `${workspaceId}:${options?.agentId ?? ""}:${readOnly ? "ro" : "rw"}`;
    const existing = this.inFlightSnapshots.get(dedupKey);
    if (existing) return existing;

    const promise = this.buildSnapshotUncached(
      paseo,
      workspaceId,
      readOnly,
      options?.agentId,
    ).finally(() => {
      if (this.inFlightSnapshots.get(dedupKey) === promise) {
        this.inFlightSnapshots.delete(dedupKey);
      }
    });
    this.inFlightSnapshots.set(dedupKey, promise);
    return promise;
  }

  private async resolveSnapshotRoot(
    paseo: PaseoApi,
    workspaceId: string,
    allWorkspaces: WorkspaceEntry[],
    agentId?: string,
  ): Promise<{ rootWs: WorkspaceEntry; storedExisting: StoredHubState | null }> {
    const rootId = await this.resolveRootWorkspaceId(paseo, workspaceId, allWorkspaces);
    let rootWs =
      allWorkspaces.find((w) => w.id === rootId) ?? allWorkspaces.find((w) => w.id === workspaceId);
    if (!rootWs) {
      throw new Error(`找不到工作空间（${workspaceId}）。`);
    }
    let storedExisting = await readStoredHub(rootWs.id);
    if (!this.computeEnabled(rootWs, storedExisting) && agentId) {
      const agentResolved = await this.resolveHubRootForAgent(paseo, { agentId, workspaceId });
      if (agentResolved && agentResolved.rootId !== rootWs.id) {
        const extRoot = allWorkspaces.find((w) => w.id === agentResolved.rootId);
        if (extRoot) {
          rootWs = extRoot;
          storedExisting = await readStoredHub(extRoot.id);
        }
      }
    }
    return { rootWs, storedExisting };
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
        if (!t.agentId) return t;
        const ag = agentById.get(t.agentId);
        if (!ag) return t;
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
        if (nextTitle === t.title && nextStatus === t.status) return t;
        changed = true;
        return { ...t, title: nextTitle, status: nextStatus, updatedAt: now };
      });

      const sortedNew = [...toCreate].sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
      for (const ag of sortedNew) {
        if (curDismissed.has(ag.id) || nextTasks.some((t) => t.agentId === ag.id)) continue;
        const parentAgentId = readParentAgentId(ag);
        const parentTask = parentAgentId
          ? (nextTasks.find((t) => t.agentId === parentAgentId && t.status !== "done") ?? null)
          : null;
        const resolvedParentId = parentTask ? (parentTask.parentTaskId ?? parentTask.id) : null;
        const allocated = allocateTaskCode(
          { ...cur, tasks: nextTasks, nextTaskNumber },
          resolvedParentId,
        );
        nextTaskNumber = allocated.nextTaskNumber;
        nextTasks.push({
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
          workspaceId: ag.workspaceId && ag.workspaceId !== rootWsId ? ag.workspaceId : null,
          branch: null,
          deliverables: [],
          updates: [],
          createdAt: now,
          updatedAt: now,
        });
        changed = true;
      }

      if (!changed) return cur;
      return {
        ...cur,
        revision: cur.revision + 1,
        nextTaskNumber,
        tasks: nextTasks,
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
  ): Promise<HubSnapshot> {
    const settings = await this.readSettings();
    const { entries: allWorkspaces } = await paseo.workspaces.list();
    const { rootWs, storedExisting } = await this.resolveSnapshotRoot(
      paseo,
      workspaceId,
      allWorkspaces,
      agentId,
    );

    if (!this.computeEnabled(rootWs, storedExisting)) {
      return this.buildDisabledSnapshot(rootWs, workspaceId, storedExisting, settings);
    }

    let stored = storedExisting ?? {
      ...createEmptyStoredHub(rootWs.id, wsTitle(rootWs)),
      enabled: true,
    };
    const members = this.resolveMemberWorkspaces(rootWs, allWorkspaces, stored);
    const memberIds = new Set(members.map((m) => m.ws.id));
    const allWsTitleById = new Map(allWorkspaces.map((w) => [w.id, wsTitle(w)]));

    const { entries: agentRows } = await paseo.agents.list({ scope: "active" });
    const allActiveAgents = agentRows.map((r) => r.agent);
    const hubAgents = collectHubAgents(allActiveAgents, memberIds, stored);

    const { integrationBranch, workspaces } = await this.collectWorkspaceMembersSnapshot({
      rootWs,
      members,
      hubAgents,
      stored,
    });

    const wsById = new Map(workspaces.map((w) => [w.id, w]));
    const overlaps = computeOverlappingFiles(
      workspaces.map((w) => ({
        id: w.id,
        title: w.title,
        branch: w.branch,
        dirtyFiles: w.dirtyFiles,
      })),
    );

    const coordinatorAgent = resolveCoordinatorAgent(stored.coordinatorAgentId, hubAgents);
    const coordinatorId = coordinatorAgent ? coordinatorAgent.id : null;
    stored = await this.maybePersistResolvedCoordinator(rootWs.id, stored, coordinatorId, readOnly);
    stored = await this.reconcileActiveConversationsIntoTasks({
      rootWsId: rootWs.id,
      stored,
      hubAgents,
      coordinatorId,
      readOnly,
    });

    const toLinkedAgent = (a: AgentEntry): LinkedAgentInfo =>
      toLinkedAgentInfo(
        a,
        rootWs.id,
        coordinatorId,
        wsById,
        allWsTitleById,
        memberIds,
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

    const hubTitle = stored.title?.trim() || wsTitle(rootWs);
    const goal = stored.goal.trim();

    const summary = computeSummaryBadge({
      enabled: true,
      revision: stored.revision,
      tasks: orderedTasks,
      unassignedCount: unassignedAgents.length,
      constraintCount: stored.pinnedConstraints.length,
    });

    const snapshot: HubSnapshot = {
      enabled: true,
      hasSavedState: true,
      revision: stored.revision,
      rootWorkspaceId: rootWs.id,
      currentWorkspaceId: workspaceId,
      projectId: rootWs.projectId,
      title: hubTitle,
      prefix: stored.prefix,
      goal,
      summaryUpdatedAt: stored.summaryUpdatedAt,
      summaryGenerating: this.summaryInFlight.has(rootWs.id),
      integrationBranch,
      pinnedConstraints: stored.pinnedConstraints,
      coordinatorAgentId: coordinatorId,
      coordinatorTitle: coordinatorAgent?.title?.trim() ?? null,
      coordinatorStatus: coordinatorAgent?.status ?? null,
      tasks: orderedTasks,
      proposals: stored.proposals,
      activeAgents,
      unassignedAgents,
      workspaces,
      overlaps,
      summary,
      promptInjectionEnabled: settings.promptInjectionEnabled,
      stateFilePath: getHubStatePath(rootWs.id),
      updatedAt: stored.updatedAt,
    };

    if (!readOnly) {
      void writeTasksMarkdown(snapshot).catch(() => {});
      if (
        stored.tasks.length > 0 &&
        !goal &&
        settings.autoSummaryEnabled &&
        !this.summaryInFlight.has(rootWs.id) &&
        !this.summaryTimers.has(rootWs.id)
      ) {
        this.scheduleAutoSummary(paseo, rootWs.id, { delayMs: AUTO_SUMMARY_INITIAL_DELAY_MS });
      }
    }

    return snapshot;
  }

  /**
   * 极轻摘要读取：直接读本地 state.json，不触发 Git 子进程和全量快照计算，保证侧栏与胶囊秒开。
   */
  async getBadge(
    paseo: PaseoApi,
    workspaceId: string,
    agentId?: string,
  ): Promise<HubSummaryBadge | null> {
    try {
      const { rootId } = await this.resolveRootFast(paseo, workspaceId);
      let stored = await readStoredHub(rootId);
      if ((!stored || !stored.enabled) && agentId) {
        const resolved = await this.resolveHubRootForAgent(paseo, { agentId, workspaceId });
        if (resolved) {
          stored = await readStoredHub(resolved.rootId);
        }
      }
      if (!stored || !stored.enabled) return null;
      return computeSummaryBadge({
        enabled: true,
        revision: stored.revision,
        tasks: stored.tasks,
        unassignedCount: 0,
        constraintCount: stored.pinnedConstraints.length,
      });
    } catch {
      return null;
    }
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
    this.notifyChanged(rootId);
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
    this.notifyChanged(rootId);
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
    this.notifyChanged(rootId);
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
    snapshot: HubSnapshot;
  }> {
    const snap = await this.buildSnapshot(paseo, input.workspaceId);
    if (!snap.enabled) {
      throw new Error("请先在当前工作空间开启任务协同。");
    }
    const rootWs = snap.workspaces.find((w) => w.isRoot)!;
    const title = input.title.trim();
    const now = new Date().toISOString();
    const taskId = `tsk_${randomUUID().slice(0, 8)}`;

    const memberIds = new Set(snap.workspaces.map((w) => w.id));
    let resolvedAgent: AgentEntry | null = null;
    let shouldLinkExternal = false;
    if (input.agentId?.trim()) {
      const { entries } = await paseo.agents.list({ scope: "active" });
      const active = entries.map((e) => e.agent).filter((a) => !a.background);
      const found = findAgentByIdOrPrefix(active, input.agentId);
      if (found.ambiguous) {
        throw new Error(`对话编号前缀「${input.agentId}」匹配到多个对话，请传入更长编号。`);
      }
      if (found.agent) {
        resolvedAgent = found.agent;
        shouldLinkExternal = Boolean(
          resolvedAgent.workspaceId && !memberIds.has(resolvedAgent.workspaceId),
        );
      }
    }
    const assignedAgentId = resolvedAgent?.id ?? input.agentId?.trim() ?? null;
    const assignedWsId =
      resolvedAgent?.workspaceId && resolvedAgent.workspaceId !== rootWs.id
        ? resolvedAgent.workspaceId
        : null;

    let allocatedCode = "";
    let resolvedParentId: string | null = null;
    await mutateStoredHub(rootWs.id, (cur) => {
      if (input.parentTaskId) {
        const parent = findTaskByCodeOrId(cur.tasks, input.parentTaskId);
        // 保持 1 层父子结构，若父任务本身是子任务则挂到其顶层父任务下
        resolvedParentId = parent ? (parent.parentTaskId ?? parent.id) : null;
      }
      const { code, nextTaskNumber } = allocateTaskCode(cur, resolvedParentId);
      allocatedCode = code;

      const resolvedBlockers = (input.blockedBy ?? [])
        .map((ref) => findTaskByCodeOrId(cur.tasks, ref)?.id)
        .filter((id): id is string => Boolean(id && id !== taskId));

      const initialStatus = resolveInitialTaskStatus(
        input.status,
        resolvedBlockers.length,
        input.spawnAgent,
      );

      const newTask: StoredTask = {
        id: taskId,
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

      const nextRev = cur.revision + 1;
      const nextLinked =
        shouldLinkExternal && assignedAgentId
          ? Array.from(new Set([...cur.linkedAgentIds, assignedAgentId]))
          : cur.linkedAgentIds;
      const nextDismissed = assignedAgentId
        ? cur.dismissedAgentIds.filter((id) => id !== assignedAgentId)
        : cur.dismissedAgentIds;
      return {
        ...cur,
        revision: nextRev,
        nextTaskNumber,
        linkedAgentIds: nextLinked,
        dismissedAgentIds: nextDismissed,
        tasks: [...cur.tasks, newTask],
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
    if (shouldLinkExternal && resolvedAgent) {
      await this.safelyReloadIdleAgent(paseo, resolvedAgent.id, resolvedAgent.status);
    }

    let spawnedAgentId: string | null = assignedAgentId;
    let spawnedWsId: string | null = assignedWsId;

    if (input.spawnAgent) {
      const spawned = await this.spawnTaskAgent(
        paseo,
        {
          workspaceId: rootWs.id,
          taskId,
          isolateWorktree: input.isolateWorktree,
          branch: input.branch,
          prompt: input.prompt,
        },
        callerAgentId,
      );
      spawnedAgentId = spawned.agentId;
      spawnedWsId = spawned.workspaceId;
      return {
        taskId,
        code: allocatedCode,
        agentId: spawnedAgentId,
        workspaceId: spawnedWsId,
        snapshot: spawned.snapshot,
      };
    }

    this.notifyChanged(rootWs.id);
    this.scheduleAutoSummary(paseo, rootWs.id);
    return {
      taskId,
      code: allocatedCode,
      agentId: spawnedAgentId,
      workspaceId: spawnedWsId,
      snapshot: await this.buildSnapshot(paseo, rootWs.id),
    };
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
        target.agentId && !remaining.some((t) => t.agentId === target.agentId)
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
    let shouldLinkExternal = false;

    if (input.agentId?.trim()) {
      const [{ entries: agentRows }, { entries: allWorkspaces }] = await Promise.all([
        paseo.agents.list({ scope: "active" }),
        paseo.workspaces.list(),
      ]);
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
      const stored = await readStoredHub(rootId);
      const rootWs = allWorkspaces.find((w) => w.id === rootId);
      if (rootWs && stored) {
        const memberIds = new Set(
          this.resolveMemberWorkspaces(rootWs, allWorkspaces, stored).map((m) => m.ws.id),
        );
        shouldLinkExternal = Boolean(nextWsId && !memberIds.has(nextWsId));
      }
    }

    const finalAgentId = resolvedAgent?.id ?? null;
    await mutateStoredHub(rootId, (cur) => {
      const target = findTaskByCodeOrId(cur.tasks, input.taskId);
      if (!target) {
        throw new Error(`找不到任务（${input.taskId}）。`);
      }
      const now = new Date().toISOString();
      const nextRev = cur.revision + 1;
      const nextLinked =
        shouldLinkExternal && finalAgentId
          ? Array.from(new Set([...cur.linkedAgentIds, finalAgentId]))
          : cur.linkedAgentIds;
      return {
        ...cur,
        revision: nextRev,
        linkedAgentIds: nextLinked,
        tasks: cur.tasks.map((t) => {
          if (t.id !== target.id) return t;
          let workspaceId = t.workspaceId;
          if (finalAgentId) {
            workspaceId = nextWsId === rootId ? null : (nextWsId ?? t.workspaceId);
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
    if (shouldLinkExternal && resolvedAgent) {
      await this.safelyReloadIdleAgent(paseo, resolvedAgent.id, resolvedAgent.status);
    }
    this.notifyChanged(rootId);
    return this.buildSnapshot(paseo, rootId);
  }

  async spawnTaskAgent(
    paseo: PaseoApi,
    input: {
      workspaceId: string;
      taskId: string;
      isolateWorktree?: boolean;
      branch?: string;
      prompt?: string;
    },
    parentAgentId?: string,
  ): Promise<{
    agentId: string;
    workspaceId: string;
    branch: string | null;
    snapshot: HubSnapshot;
  }> {
    const snap = await this.buildSnapshot(paseo, input.workspaceId);
    if (!snap.enabled) {
      throw new Error("请先在当前工作空间开启任务协同。");
    }
    const rootWs = snap.workspaces.find((w) => w.isRoot)!;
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
        metadata: { [HUB_META_ROOT_KEY]: rootWs.id },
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
      await mutateStoredHub(rootWs.id, (cur) => ({
        ...cur,
        attachedWorkspaceIds: Array.from(new Set([...cur.attachedWorkspaceIds, createdWs.id])),
      }));
      this.invalidateRootCache();
    }

    const providerCfg = await this.pickPreferredProviderConfig(paseo, rootWs.id);
    const parentRef = parentAgentId || snap.coordinatorAgentId || undefined;
    const defaultPromptLines = [
      `负责任务 [${task.code}] ${task.title}。`,
      task.description ? `任务说明：${task.description}` : "",
      task.blockedByCodes.length > 0 ? `前置依赖：${task.blockedByCodes.join(", ")}` : "",
      task.blockerNote ? `注意事项：${task.blockerNote}` : "",
      "完成后请调用 hub_update_task 同步任务状态与简短结论。",
    ].filter(Boolean);

    const promptText = input.prompt?.trim() || defaultPromptLines.join("\n");
    const createdAgent = await paseo.workspaces.ref(targetWorkspaceId).agents.create({
      title: `${task.code} ${task.title}`,
      config: providerCfg,
      ...(parentRef ? { parent: parentRef } : {}),
      metadata: {
        [HUB_META_ROOT_KEY]: rootWs.id,
        [AGENT_META_TASK_ID_KEY]: task.id,
      },
      prompt: promptText,
    });

    await mutateStoredHub(rootWs.id, (cur) => ({
      ...cur,
      revision: cur.revision + 1,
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
    this.notifyChanged(rootWs.id);
    return {
      agentId: createdAgent.id,
      workspaceId: targetWorkspaceId,
      branch: branchName,
      snapshot: await this.buildSnapshot(paseo, rootWs.id),
    };
  }

  async openOrCreateCoordinator(
    paseo: PaseoApi,
    input: { workspaceId: string; initialPrompt?: string },
  ): Promise<{ agentId: string; created: boolean; snapshot: HubSnapshot }> {
    const snap = await this.buildSnapshot(paseo, input.workspaceId);
    if (!snap.enabled) {
      throw new Error("请先在当前工作空间开启任务协同。");
    }
    if (snap.coordinatorAgentId) {
      if (input.initialPrompt?.trim()) {
        await paseo.agents.ref(snap.coordinatorAgentId).send(input.initialPrompt.trim());
      }
      return { agentId: snap.coordinatorAgentId, created: false, snapshot: snap };
    }

    const rootWs = snap.workspaces.find((w) => w.isRoot)!;
    const providerCfg = await this.pickPreferredProviderConfig(paseo, rootWs.id);
    const prompt =
      input.initialPrompt?.trim() ||
      `你是工作空间「${snap.title}」的主对话（统筹者）。请先调用 hub_get_tasks() 盘点当前任务与约束并简明汇报。后续工作遵循「默认拆派、轻活例外」：功能改码、真机/长时测试、批量改文档等耗时独立执行默认通过 hub_create_task(spawnAgent=true) 派子对话或交给拉入的跨区对话在后台推进，你保持上下文精炼并负责统筹、验收与轻操作。`;

    const createdAgent = await paseo.workspaces.ref(rootWs.id).agents.create({
      title: `主对话 · ${snap.title}`,
      config: providerCfg,
      metadata: {
        [AGENT_META_ROLE_KEY]: "coordinator",
        [HUB_META_ROOT_KEY]: rootWs.id,
      },
      prompt,
    });

    await mutateStoredHub(rootWs.id, (cur) => ({
      ...cur,
      coordinatorAgentId: createdAgent.id,
    }));
    this.invalidateLinkCache();

    this.notifyChanged(rootWs.id);
    return {
      agentId: createdAgent.id,
      created: true,
      snapshot: await this.buildSnapshot(paseo, rootWs.id),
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
    }));
    this.invalidateLinkCache();
    this.notifyChanged(rootId);
    return this.buildSnapshot(paseo, rootId);
  }

  async listLinkableAgents(
    paseo: PaseoApi,
    rootWorkspaceId: string,
    query?: string,
  ): Promise<LinkableAgent[]> {
    const [{ entries: allWorkspaces }, { entries: agentRows }] = await Promise.all([
      paseo.workspaces.list(),
      paseo.agents.list({ scope: "active" }),
    ]);
    const rootWs = allWorkspaces.find((w) => w.id === rootWorkspaceId);
    if (!rootWs) return [];

    const stored = (await readStoredHub(rootWs.id)) ?? createEmptyStoredHub(rootWs.id);
    const memberIds = new Set(
      this.resolveMemberWorkspaces(rootWs, allWorkspaces, stored).map((m) => m.ws.id),
    );
    const alreadyInHub = new Set(
      collectHubAgents(
        agentRows.map((r) => r.agent),
        memberIds,
        stored,
      ).map((a) => a.id),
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
    const rootId = await this.resolveRootWorkspaceId(paseo, rootWorkspaceId, allWorkspaces);
    const rootWs = allWorkspaces.find((w) => w.id === rootId);
    if (!rootWs) {
      throw new Error(`找不到目标工作空间（${rootWorkspaceId}）。`);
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
    const stored = (await readStoredHub(rootWs.id)) ?? createEmptyStoredHub(rootWs.id);
    const memberIds = new Set(
      this.resolveMemberWorkspaces(rootWs, allWorkspaces, stored).map((m) => m.ws.id),
    );
    const isExternal = Boolean(target.workspaceId && !memberIds.has(target.workspaceId));

    await mutateStoredHub(rootWs.id, (cur) => {
      const alreadyLinked = !isExternal || cur.linkedAgentIds.includes(target.id);
      const hasTask = cur.tasks.some((t) => t.agentId === target.id);
      const wasDismissed = cur.dismissedAgentIds.includes(target.id);
      if (alreadyLinked && hasTask && !wasDismissed) return cur;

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
          title: target.title?.trim() || "跨区关联对话",
          titleLocked: false,
          description: "",
          status: inferAutoTaskStatus(target),
          blockedBy: [],
          blockerNote: "",
          agentId: target.id,
          workspaceId:
            target.workspaceId && target.workspaceId !== rootWs.id ? target.workspaceId : null,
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
        linkedAgentIds: isExternal
          ? Array.from(new Set([...cur.linkedAgentIds, target.id]))
          : cur.linkedAgentIds,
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
    if (isExternal) {
      await this.safelyReloadIdleAgent(paseo, target.id, target.status);
    }
    this.notifyChanged(rootWs.id);
    this.notifyActivation({
      rootWorkspaceId: rootWs.id,
      affectedWorkspaceIds: target.workspaceId ? [rootWs.id, target.workspaceId] : [rootWs.id],
      affectedAgentIds: [target.id],
      enabled: true,
    });
    this.scheduleAutoSummary(paseo, rootWs.id);

    return { agent: target, snapshot: await this.buildSnapshot(paseo, rootWs.id) };
  }

  async unlinkAgent(
    paseo: PaseoApi,
    rootWorkspaceId: string,
    targetAgentRef: string,
    callerAgentId?: string,
  ): Promise<HubSnapshot> {
    const rootId = await this.resolveRootWorkspaceId(paseo, rootWorkspaceId);
    const needle = targetAgentRef.trim().toLowerCase();
    let removedAgentId: string | null = null;
    await mutateStoredHub(rootId, (cur) => {
      const matchedId =
        cur.linkedAgentIds.find((id) => id.toLowerCase() === needle) ??
        (needle.length >= 4
          ? cur.linkedAgentIds.find((id) => id.toLowerCase().startsWith(needle))
          : undefined);
      if (!matchedId) return cur;
      removedAgentId = matchedId;
      const nextRev = cur.revision + 1;
      const now = new Date().toISOString();
      return {
        ...cur,
        revision: nextRev,
        linkedAgentIds: cur.linkedAgentIds.filter((id) => id !== matchedId),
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
    this.notifyChanged(rootId);
    if (removedAgentId) {
      this.notifyActivation({
        rootWorkspaceId: rootId,
        affectedWorkspaceIds: [rootId],
        affectedAgentIds: [removedAgentId],
        enabled: false,
      });
    }
    this.scheduleAutoSummary(paseo, rootId);
    return this.buildSnapshot(paseo, rootId);
  }

  async listLinkableWorkspaces(
    paseo: PaseoApi,
    rootWorkspaceId: string,
  ): Promise<LinkableWorkspace[]> {
    const { entries: allWorkspaces } = await paseo.workspaces.list();
    const rootWs = allWorkspaces.find((w) => w.id === rootWorkspaceId);
    if (!rootWs?.projectId) return [];

    const stored = (await readStoredHub(rootWs.id)) ?? createEmptyStoredHub(rootWs.id);
    const memberIds = new Set(
      this.resolveMemberWorkspaces(rootWs, allWorkspaces, stored).map((m) => m.ws.id),
    );
    const rootGit = await inspectGitWorkspace(rootWs.workspaceDirectory);
    const integrationBranch = stored.integrationBranch?.trim() || rootGit.branch || null;

    const candidates = allWorkspaces.filter(
      (w) => !isWsArchived(w) && w.projectId === rootWs.projectId && !memberIds.has(w.id),
    );

    return Promise.all(
      candidates.slice(0, 30).map(async (w) => {
        const g = await inspectGitWorkspace(w.workspaceDirectory);
        const p = g.isGitRepo
          ? await inspectBranchAgainstTarget(rootWs.workspaceDirectory, g.branch, integrationBranch)
          : { ahead: 0, behind: 0, conflictFiles: [] as string[] };
        return {
          id: w.id,
          title: wsTitle(w),
          cwd: w.workspaceDirectory,
          branch: g.branch,
          dirtyCount: g.dirtyFiles.length,
          aheadOfIntegration: p.ahead,
        };
      }),
    );
  }

  async attachWorkspace(
    paseo: PaseoApi,
    rootWorkspaceId: string,
    targetWorkspaceId: string,
  ): Promise<HubSnapshot> {
    await mutateStoredHub(rootWorkspaceId, (cur) => ({
      ...cur,
      enabled: true,
      revision: cur.revision + 1,
      attachedWorkspaceIds: Array.from(new Set([...cur.attachedWorkspaceIds, targetWorkspaceId])),
      detachedWorkspaceIds: cur.detachedWorkspaceIds.filter((id) => id !== targetWorkspaceId),
    }));
    this.invalidateRootCache();
    this.invalidateGitCache();
    this.invalidateLinkCache();
    try {
      await paseo.workspaces
        .ref(targetWorkspaceId)
        .setMetadata({ [HUB_META_ROOT_KEY]: rootWorkspaceId });
    } catch {
      // 忽略 metadata 写入失败
    }
    this.notifyChanged(rootWorkspaceId);
    return this.buildSnapshot(paseo, rootWorkspaceId);
  }

  async detachWorkspace(
    paseo: PaseoApi,
    rootWorkspaceId: string,
    targetWorkspaceId: string,
    force = false,
  ): Promise<HubSnapshot> {
    if (rootWorkspaceId === targetWorkspaceId) {
      throw new Error("不能移出主工作区。");
    }
    if (!force) {
      const snap = await this.buildSnapshot(paseo, rootWorkspaceId);
      const target = snap.workspaces.find((w) => w.id === targetWorkspaceId);
      if (target && target.dirtyFiles.length > 0) {
        throw new Error(
          `工作区「${target.title}」还有 ${target.dirtyFiles.length} 个未提交改动，请确认后再移出。`,
        );
      }
    }
    await mutateStoredHub(rootWorkspaceId, (cur) => ({
      ...cur,
      revision: cur.revision + 1,
      attachedWorkspaceIds: cur.attachedWorkspaceIds.filter((id) => id !== targetWorkspaceId),
      detachedWorkspaceIds: Array.from(new Set([...cur.detachedWorkspaceIds, targetWorkspaceId])),
    }));
    this.invalidateRootCache();
    this.invalidateGitCache();
    this.invalidateLinkCache();
    try {
      await paseo.workspaces.ref(targetWorkspaceId).setMetadata({ [HUB_META_ROOT_KEY]: null });
    } catch {
      // 忽略
    }
    this.notifyChanged(rootWorkspaceId);
    return this.buildSnapshot(paseo, rootWorkspaceId);
  }

  async commitWorkspace(
    paseo: PaseoApi,
    input: { rootWorkspaceId: string; targetWorkspaceId: string; message?: string },
  ): Promise<{ ok: boolean; message: string; commitHash: string | null; snapshot: HubSnapshot }> {
    const snap = await this.buildSnapshot(paseo, input.rootWorkspaceId);
    const target = snap.workspaces.find((w) => w.id === input.targetWorkspaceId);
    if (!target) {
      return { ok: false, message: "找不到目标工作区。", commitHash: null, snapshot: snap };
    }
    const msg = input.message?.trim() || `chore(${target.branch || "hub"}): save progress`;
    const result = await commitAllChanges(target.cwd, msg);
    this.invalidateGitCache();
    this.notifyChanged(snap.rootWorkspaceId);
    return { ...result, snapshot: await this.buildSnapshot(paseo, snap.rootWorkspaceId) };
  }

  async integrateBranch(
    paseo: PaseoApi,
    input: { rootWorkspaceId: string; sourceWorkspaceId: string; archiveAfterMerge?: boolean },
  ): Promise<{ ok: boolean; message: string; snapshot: HubSnapshot }> {
    const snap = await this.buildSnapshot(paseo, input.rootWorkspaceId);
    const rootWs = snap.workspaces.find((w) => w.isRoot);
    const source = snap.workspaces.find((w) => w.id === input.sourceWorkspaceId);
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
      await mutateStoredHub(snap.rootWorkspaceId, (cur) => ({
        ...cur,
        revision: cur.revision + 1,
      }));
    }
    this.notifyChanged(snap.rootWorkspaceId);
    return { ...result, snapshot: await this.buildSnapshot(paseo, snap.rootWorkspaceId) };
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

    const { rootId } = await this.resolveRootFast(paseo, input.workspaceId);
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
    const { rootId } = await this.resolveRootFast(paseo, input.workspaceId);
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
      };
    });

    this.invalidateLinkCache();
    this.notifyChanged(rootId);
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

    await mutateStoredHub(rootId, (cur) => {
      const idx = cur.tasks.findIndex((t) => t.id === input.taskId);
      if (idx === -1) {
        throw new Error("找不到要推进的任务。");
      }
      const prev = cur.tasks[idx]!;
      targetCode = prev.code;
      targetTitle = prev.title;
      targetNote = prev.description.trim() || prev.blockerNote.trim();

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
        lastInjectedRevisionByAgent: {
          ...cur.lastInjectedRevisionByAgent,
          [input.agentId]: nextRev,
        },
      };
    });

    this.invalidateLinkCache();
    this.notifyChanged(rootId);
    const promptText = targetNote
      ? `开始推进 [${targetCode}] ${targetTitle}（${targetNote}）`
      : `开始推进 [${targetCode}] ${targetTitle}`;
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
    const targetWorkspaceId = sourceAgent?.workspaceId ?? rootId;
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
        tasks: cur.tasks.map((t) =>
          t.id === task.id
            ? {
                ...t,
                status: t.status === "done" ? "done" : "in_progress",
                agentId: newAgentId,
                workspaceId: targetWorkspaceId === rootId ? t.workspaceId : targetWorkspaceId,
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

    if (agent.workspaceId && (await this.isWorkspaceEnabled(paseo, agent.workspaceId))) {
      const { rootId } = await this.resolveRootFast(paseo, agent.workspaceId);
      await this.autoTrackNativeChildAgent(paseo, rootId, agent);
      return;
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
    const resolved = await this.resolveHubRootForAgent(paseo, {
      agentId: parentAgentId,
      workspaceId: parentWorkspaceId,
    });
    return resolved ? { rootId: resolved.rootId, title: resolved.title } : null;
  }

  private async autoTrackNativeChildAgent(
    paseo: PaseoApi,
    rootId: string,
    agent: {
      id: string;
      workspaceId: string | null;
      parentAgentId: string | null;
      title: string | null;
    },
  ): Promise<void> {
    const { entries: allWorkspaces } = await paseo.workspaces.list();
    const rootWs = allWorkspaces.find((w) => w.id === rootId);
    const stored = await readStoredHub(rootId);
    if (!rootWs || !stored || !stored.enabled) return;

    const memberIds = new Set(
      this.resolveMemberWorkspaces(rootWs, allWorkspaces, stored).map((m) => m.ws.id),
    );
    const isExternal = Boolean(agent.workspaceId && !memberIds.has(agent.workspaceId));

    let created = false;
    await mutateStoredHub(rootId, (cur) => {
      if (!cur.enabled || cur.tasks.some((t) => t.agentId === agent.id)) return cur;
      const parentTask = agent.parentAgentId
        ? (cur.tasks.find((t) => t.agentId === agent.parentAgentId && t.status !== "done") ?? null)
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
        workspaceId: agent.workspaceId === rootId ? null : agent.workspaceId,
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
        linkedAgentIds: isExternal
          ? Array.from(new Set([...cur.linkedAgentIds, agent.id]))
          : cur.linkedAgentIds,
        dismissedAgentIds: cur.dismissedAgentIds.filter((id) => id !== agent.id),
        tasks: [...cur.tasks, newTask],
      };
    });

    if (created) {
      this.invalidateLinkCache();
      this.scheduleAutoSummary(paseo, rootId);
    }
    this.notifyChanged(rootId);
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
          if (t.agentId !== agent.id || t.status === "done") return t;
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
      if (updated) {
        this.invalidateLinkCache();
        this.scheduleAutoSummary(paseo, rootId);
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
