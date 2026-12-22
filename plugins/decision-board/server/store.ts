import { randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { StoredDecisionBoardSchema, type StoredDecisionBoard } from "../shared/schema.js";

const agentQueues = new Map<string, Promise<unknown>>();

export function getDecisionBoardStateDir(): string {
  const custom = process.env.PASEO_DECISION_BOARD_DIR?.trim();
  if (custom) return path.resolve(custom);
  return path.join(os.homedir(), ".local", "state", "paseo-decision-board");
}

function sanitizeAgentId(agentId: string): string {
  return agentId.replace(/[^a-zA-Z0-9._-]/g, "_");
}

export function getDecisionBoardAgentsDir(): string {
  return path.join(getDecisionBoardStateDir(), "agents");
}

export function getDecisionBoardFileName(agentId: string): string {
  return `${sanitizeAgentId(agentId)}.json`;
}

export function getDecisionBoardPath(agentId: string): string {
  return path.join(getDecisionBoardAgentsDir(), getDecisionBoardFileName(agentId));
}

export async function listStoredBoardFileNames(): Promise<Set<string>> {
  try {
    const names = await readdir(getDecisionBoardAgentsDir());
    return new Set(names);
  } catch {
    return new Set();
  }
}

export function createEmptyStoredBoard(agentId: string): StoredDecisionBoard {
  return {
    version: 1,
    agentId,
    revision: 0,
    items: [],
    updatedAt: new Date().toISOString(),
  };
}

export async function readStoredBoard(agentId: string): Promise<StoredDecisionBoard | null> {
  try {
    const raw = await readFile(getDecisionBoardPath(agentId), "utf8");
    const parsed = StoredDecisionBoardSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

async function atomicWriteFile(filePath: string, content: string): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  const tmpPath = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  await writeFile(tmpPath, content, "utf8");
  await rename(tmpPath, filePath);
}

export async function writeStoredBoard(board: StoredDecisionBoard): Promise<StoredDecisionBoard> {
  const normalized = StoredDecisionBoardSchema.parse({
    ...board,
    version: 1,
    updatedAt: new Date().toISOString(),
  });
  await atomicWriteFile(
    getDecisionBoardPath(normalized.agentId),
    `${JSON.stringify(normalized, null, 2)}\n`,
  );
  return normalized;
}

/**
 * 串行化同一对话下的读写修改，避免并发工具调用与用户提交互相覆盖。
 */
export async function withAgentBoardLock<T>(agentId: string, fn: () => Promise<T>): Promise<T> {
  const key = sanitizeAgentId(agentId);
  const prev = agentQueues.get(key) ?? Promise.resolve();
  const next = prev.catch(() => {}).then(fn);
  agentQueues.set(key, next);
  try {
    return await next;
  } finally {
    if (agentQueues.get(key) === next) {
      agentQueues.delete(key);
    }
  }
}
