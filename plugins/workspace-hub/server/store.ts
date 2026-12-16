import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  StoredHubStateSchema,
  TASK_STATUS_LABEL,
  TASK_STATUS_ORDER,
  type HubSnapshot,
  type StoredHubState,
} from "../shared/schema.js";

const writeQueues = new Map<string, Promise<unknown>>();

export function getHubStateBaseDir(): string {
  const custom = process.env.PASEO_WORKSPACE_HUB_DIR?.trim();
  if (custom) return path.resolve(custom);
  return path.join(os.homedir(), ".local", "state", "paseo-workspace-hub");
}

function sanitizeId(id: string): string {
  return id.replace(/[^a-zA-Z0-9._-]/g, "_");
}

export function getHubDir(rootWorkspaceId: string): string {
  return path.join(getHubStateBaseDir(), "hubs", sanitizeId(rootWorkspaceId));
}

export function getHubStatePath(rootWorkspaceId: string): string {
  return path.join(getHubDir(rootWorkspaceId), "state.json");
}

export function getHubTasksMarkdownPath(rootWorkspaceId: string): string {
  return path.join(getHubDir(rootWorkspaceId), "TASKS.md");
}

export function createEmptyStoredHub(rootWorkspaceId: string, title?: string): StoredHubState {
  return {
    version: 4,
    rootWorkspaceId,
    enabled: false,
    revision: 1,
    ...(title ? { title } : {}),
    prefix: "T",
    goal: "",
    summaryUpdatedAt: null,
    summarySourceRevision: 0,
    integrationBranch: null,
    pinnedConstraints: [],
    coordinatorAgentId: null,
    tasks: [],
    proposals: [],
    nextTaskNumber: 1,
    attachedWorkspaceIds: [],
    detachedWorkspaceIds: [],
    linkedAgentIds: [],
    dismissedAgentIds: [],
    lastInjectedRevisionByAgent: {},
    updatedAt: new Date().toISOString(),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeLegacyUpdate(raw: unknown): Record<string, unknown> | null {
  if (!isRecord(raw) || typeof raw.id !== "string" || typeof raw.text !== "string") return null;
  return {
    id: raw.id,
    author: typeof raw.author === "string" ? raw.author : "系统",
    text: raw.text,
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : new Date().toISOString(),
    source: raw.source === "manual" ? "manual" : "agent",
  };
}

function normalizeLegacyTask(raw: unknown): Record<string, unknown> | null {
  if (!isRecord(raw) || typeof raw.id !== "string" || typeof raw.code !== "string") return null;
  const legacyAgentIds = Array.isArray(raw.agentIds)
    ? raw.agentIds.filter((id): id is string => typeof id === "string" && id.trim().length > 0)
    : [];
  const agentId =
    typeof raw.agentId === "string" && raw.agentId.trim()
      ? raw.agentId.trim()
      : (legacyAgentIds[0] ?? null);
  const rawUpdates = Array.isArray(raw.updates) ? raw.updates : [];
  const updates = rawUpdates
    .map(normalizeLegacyUpdate)
    .filter((entry): entry is Record<string, unknown> => entry !== null);
  // 旧状态 needs_decision 统一收口为阻塞中（blocked）
  const status = raw.status === "needs_decision" ? "blocked" : raw.status;
  return {
    ...raw,
    status,
    titleLocked: typeof raw.titleLocked === "boolean" ? raw.titleLocked : true,
    agentId,
    updates,
  };
}

function parseStoredHub(raw: unknown): StoredHubState | null {
  const direct = StoredHubStateSchema.safeParse(raw);
  if (direct.success) return direct.data;
  if (
    !isRecord(raw) ||
    (raw.version !== 3 && raw.version !== 4) ||
    typeof raw.rootWorkspaceId !== "string"
  ) {
    return null;
  }
  const rawTasks = Array.isArray(raw.tasks) ? raw.tasks : [];
  const tasks = rawTasks
    .map(normalizeLegacyTask)
    .filter((task): task is Record<string, unknown> => task !== null);
  let goal = "";
  if (typeof raw.goal === "string" && raw.goal.trim()) {
    goal = raw.goal.trim();
  } else if (typeof raw.aiGoal === "string") {
    goal = raw.aiGoal.trim();
  }
  const upgraded = StoredHubStateSchema.safeParse({
    ...raw,
    version: 4,
    goal,
    tasks,
  });
  return upgraded.success ? upgraded.data : null;
}

export async function readStoredHub(rootWorkspaceId: string): Promise<StoredHubState | null> {
  try {
    const raw = await readFile(getHubStatePath(rootWorkspaceId), "utf8");
    return parseStoredHub(JSON.parse(raw));
  } catch {
    return null;
  }
}

export async function listAllStoredHubs(): Promise<StoredHubState[]> {
  const hubsDir = path.join(getHubStateBaseDir(), "hubs");
  let entries: string[];
  try {
    entries = await readdir(hubsDir);
  } catch {
    return [];
  }
  const results: StoredHubState[] = [];
  for (const name of entries) {
    try {
      const raw = await readFile(path.join(hubsDir, name, "state.json"), "utf8");
      const parsed = parseStoredHub(JSON.parse(raw));
      if (parsed) results.push(parsed);
    } catch {
      // 跳过无效或损坏状态文件
    }
  }
  return results;
}

async function atomicWriteFile(filePath: string, content: string): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  await writeFile(tmpPath, content, "utf8");
  await rename(tmpPath, filePath);
}

export async function writeStoredHub(state: StoredHubState): Promise<StoredHubState> {
  const normalized = StoredHubStateSchema.parse({
    ...state,
    version: 4,
    updatedAt: new Date().toISOString(),
  });
  await atomicWriteFile(
    getHubStatePath(normalized.rootWorkspaceId),
    `${JSON.stringify(normalized, null, 2)}\n`,
  );
  return normalized;
}

export async function mutateStoredHub(
  rootWorkspaceId: string,
  mutator: (current: StoredHubState) => StoredHubState,
  options?: { bumpRevision?: boolean },
): Promise<StoredHubState> {
  const key = sanitizeId(rootWorkspaceId);
  const prev = writeQueues.get(key) ?? Promise.resolve();
  const next = prev
    .catch(() => {})
    .then(async () => {
      const current =
        (await readStoredHub(rootWorkspaceId)) ?? createEmptyStoredHub(rootWorkspaceId);
      const updated = mutator(current);
      const bumped: StoredHubState = options?.bumpRevision
        ? { ...updated, revision: Math.max(current.revision, updated.revision) + 1 }
        : updated;
      return writeStoredHub(bumped);
    });
  writeQueues.set(key, next);
  try {
    return await next;
  } finally {
    if (writeQueues.get(key) === next) {
      writeQueues.delete(key);
    }
  }
}

export async function writeTasksMarkdown(snapshot: HubSnapshot): Promise<void> {
  const lines: string[] = [
    `# ${snapshot.title}（rev ${snapshot.revision}）`,
    "",
    `- 汇合分支: \`${snapshot.integrationBranch ?? "未指定"}\``,
    `- 更新时间: ${snapshot.updatedAt}`,
    "",
  ];

  if (snapshot.goal) {
    lines.push("## 目标", "", snapshot.goal, "");
  }

  if (snapshot.pinnedConstraints.length > 0) {
    lines.push("## 当前约束", "");
    for (const c of snapshot.pinnedConstraints) {
      lines.push(`- [${c.author}] ${c.text}`);
    }
    lines.push("");
  }

  lines.push("## 任务清单", "");
  for (const status of TASK_STATUS_ORDER) {
    const items = snapshot.tasks.filter((t) => t.status === status);
    if (items.length === 0) continue;
    lines.push(`### ${TASK_STATUS_LABEL[status]} (${items.length})`, "");
    for (const t of items) {
      const indent = t.parentTaskId ? "  " : "";
      const depParts: string[] = [];
      if (t.blockedByCodes.length > 0) depParts.push(`阻塞于 ${t.blockedByCodes.join(", ")}`);
      if (t.blockerNote) depParts.push(t.blockerNote);
      const dep = depParts.length > 0 ? ` [${depParts.join(" · ")}]` : "";
      const branch = t.branch ? ` (${t.branch})` : "";
      const latest = t.latestUpdate ? ` — ${t.latestUpdate}` : "";
      lines.push(`${indent}- **${t.code}** ${t.title}${dep}${branch}${latest}`);
    }
    lines.push("");
  }

  await atomicWriteFile(
    getHubTasksMarkdownPath(snapshot.rootWorkspaceId),
    `${lines.join("\n").trim()}\n`,
  );
}
