import type { PluginClientContext, PluginSubscriptionHandle } from "@getpaseo/plugin/client";
import { useEffect, useSyncExternalStore } from "react";
import { getHubBadgeRpc, watchHubSubscription } from "../shared/rpc.js";
import type { HubSnapshot, HubSummaryBadge } from "../shared/schema.js";
import { syncHeaderLabelsFromBadge, syncHeaderLabelsFromSnapshot } from "./theme.js";

const RELEASE_GRACE_MS = 5_000;

interface WorkspaceEntry {
  snapshot: HubSnapshot | null;
  badge: HubSummaryBadge | null;
  badgeLoaded: boolean;
  refCount: number;
  sub: PluginSubscriptionHandle | null;
  releaseTimer: ReturnType<typeof setTimeout> | null;
  badgeInFlight: Promise<void> | null;
}

let boundClient: PluginClientContext | null = null;
const entries = new Map<string, WorkspaceEntry>();
const listenersByWorkspace = new Map<string, Set<() => void>>();

function getOrCreateEntry(workspaceId: string): WorkspaceEntry {
  let entry = entries.get(workspaceId);
  if (!entry) {
    entry = {
      snapshot: null,
      badge: null,
      badgeLoaded: false,
      refCount: 0,
      sub: null,
      releaseTimer: null,
      badgeInFlight: null,
    };
    entries.set(workspaceId, entry);
  }
  return entry;
}

function emit(workspaceId: string): void {
  const listeners = listenersByWorkspace.get(workspaceId);
  if (!listeners) return;
  for (const listener of listeners) {
    listener();
  }
}

export function publishHubSnapshot(snapshot: HubSnapshot): void {
  syncHeaderLabelsFromSnapshot(snapshot);
  const memberIds = new Set<string>([snapshot.rootWorkspaceId, snapshot.currentWorkspaceId]);
  for (const ws of snapshot.workspaces) {
    memberIds.add(ws.id);
  }
  for (const id of memberIds) {
    const entry = getOrCreateEntry(id);
    entry.snapshot = snapshot;
    entry.badge = snapshot.summary;
    entry.badgeLoaded = true;
    emit(id);
  }
}

export function getCachedHubSnapshot(workspaceId: string): HubSnapshot | null {
  return entries.get(workspaceId)?.snapshot ?? null;
}

function startSubscription(workspaceId: string, entry: WorkspaceEntry): void {
  if (!boundClient || entry.sub) return;
  entry.sub = boundClient.subscribe(watchHubSubscription, { workspaceId }, (snapshot) => {
    publishHubSnapshot(snapshot);
  });
}

function retainSnapshot(workspaceId: string): () => void {
  const entry = getOrCreateEntry(workspaceId);
  entry.refCount += 1;
  if (entry.releaseTimer) {
    clearTimeout(entry.releaseTimer);
    entry.releaseTimer = null;
  }
  startSubscription(workspaceId, entry);

  return () => {
    entry.refCount = Math.max(0, entry.refCount - 1);
    if (entry.refCount === 0 && entry.sub && !entry.releaseTimer) {
      entry.releaseTimer = setTimeout(() => {
        entry.releaseTimer = null;
        if (entry.refCount === 0 && entry.sub) {
          const handle = entry.sub;
          entry.sub = null;
          void handle.release().catch(() => {});
        }
      }, RELEASE_GRACE_MS);
    }
  };
}

async function ensureBadgeLoaded(workspaceId: string): Promise<void> {
  if (!boundClient) return;
  const entry = getOrCreateEntry(workspaceId);
  if (entry.snapshot || entry.badgeLoaded) return;
  if (entry.badgeInFlight) return entry.badgeInFlight;

  const client = boundClient;
  let task: Promise<void> | null = null;
  task = (async () => {
    try {
      const next = await client.rpc(getHubBadgeRpc, { workspaceId });
      entry.badge = next;
      entry.badgeLoaded = true;
      if (next) {
        syncHeaderLabelsFromBadge(workspaceId, next);
      }
      emit(workspaceId);
    } catch {
      // 忽略瞬时拉取失败
    } finally {
      if (entry.badgeInFlight === task) {
        entry.badgeInFlight = null;
      }
    }
  })();
  entry.badgeInFlight = task;
  return task;
}

function subscribeWorkspaceKey(workspaceId: string, listener: () => void): () => void {
  let set = listenersByWorkspace.get(workspaceId);
  if (!set) {
    set = new Set();
    listenersByWorkspace.set(workspaceId, set);
  }
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0) {
      listenersByWorkspace.delete(workspaceId);
    }
  };
}

export function initHubStore(client: PluginClientContext): () => void {
  boundClient = client;
  return () => {
    if (boundClient === client) {
      boundClient = null;
    }
    for (const entry of entries.values()) {
      if (entry.releaseTimer) {
        clearTimeout(entry.releaseTimer);
        entry.releaseTimer = null;
      }
      if (entry.sub) {
        const handle = entry.sub;
        entry.sub = null;
        void handle.release().catch(() => {});
      }
    }
    entries.clear();
    listenersByWorkspace.clear();
  };
}

/**
 * 订阅并返回共享工作空间快照（同步读取内存缓存，0ms 响应弹层打开与对话切换）。
 */
export function useHubSnapshot(workspaceId: string, enabled = true): HubSnapshot | null {
  useEffect(() => {
    if (!enabled || !workspaceId) return;
    return retainSnapshot(workspaceId);
  }, [enabled, workspaceId]);

  return useSyncExternalStore(
    (listener) => (workspaceId ? subscribeWorkspaceKey(workspaceId, listener) : () => {}),
    () => (workspaceId ? (entries.get(workspaceId)?.snapshot ?? null) : null),
    () => null,
  );
}

/**
 * 轻量摘要读取：未启用工作空间仅拉 1 次零 Git 的 badge，不建立全量订阅；
 * 已启用工作空间复用同一个共享快照订阅，零重复请求。
 */
export function useHubBadge(workspaceId: string): HubSummaryBadge | null {
  const badge = useSyncExternalStore(
    (listener) => (workspaceId ? subscribeWorkspaceKey(workspaceId, listener) : () => {}),
    () => {
      if (!workspaceId) return null;
      const entry = entries.get(workspaceId);
      return entry?.snapshot?.summary ?? entry?.badge ?? null;
    },
    () => null,
  );

  useEffect(() => {
    if (!workspaceId) return;
    void ensureBadgeLoaded(workspaceId);
  }, [workspaceId]);

  useEffect(() => {
    if (!workspaceId || !badge?.enabled) return;
    return retainSnapshot(workspaceId);
  }, [badge?.enabled, workspaceId]);

  return badge;
}
