import type { PluginClientContext, PluginSubscriptionHandle } from "@getpaseo/plugin/client";
import { useEffect, useSyncExternalStore } from "react";
import {
  getHubBadgeRpc,
  watchHubActivationSubscription,
  watchHubSubscription,
} from "../shared/rpc.js";
import type { HubSnapshot, HubSummaryBadge } from "../shared/schema.js";
import { syncHeaderLabelsFromBadge, syncHeaderLabelsFromSnapshot } from "./theme.js";

const RELEASE_GRACE_MS = 5_000;

interface StoreEntry {
  workspaceId: string;
  agentId?: string;
  snapshot: HubSnapshot | null;
  badge: HubSummaryBadge | null;
  badgeLoaded: boolean;
  refCount: number;
  sub: PluginSubscriptionHandle | null;
  releaseTimer: ReturnType<typeof setTimeout> | null;
  badgeInFlight: Promise<void> | null;
}

let boundClient: PluginClientContext | null = null;
let activationSub: PluginSubscriptionHandle | null = null;
const entries = new Map<string, StoreEntry>();
const listenersByKey = new Map<string, Set<() => void>>();

function makeStoreKey(workspaceId: string, agentId?: string): string {
  return agentId ? `${workspaceId}::${agentId}` : workspaceId;
}

function getOrCreateEntry(workspaceId: string, agentId?: string): StoreEntry {
  const key = makeStoreKey(workspaceId, agentId);
  let entry = entries.get(key);
  if (!entry) {
    entry = {
      workspaceId,
      agentId,
      snapshot: null,
      badge: null,
      badgeLoaded: false,
      refCount: 0,
      sub: null,
      releaseTimer: null,
      badgeInFlight: null,
    };
    entries.set(key, entry);
  }
  return entry;
}

function emit(key: string): void {
  const listeners = listenersByKey.get(key);
  if (!listeners) return;
  for (const listener of listeners) {
    listener();
  }
}

export function publishHubSnapshot(snapshot: HubSnapshot): void {
  syncHeaderLabelsFromSnapshot(snapshot);
  const memberIds = new Set<string>([snapshot.rootWorkspaceId]);
  for (const ws of snapshot.workspaces) {
    memberIds.add(ws.id);
  }
  const activeAgentIds = new Set(snapshot.activeAgents.map((a) => a.id));

  for (const id of memberIds) {
    const entry = getOrCreateEntry(id);
    entry.snapshot = snapshot;
    entry.badge = snapshot.summary;
    entry.badgeLoaded = true;
    emit(id);
  }

  for (const agent of snapshot.activeAgents) {
    const agentKey = makeStoreKey(agent.workspaceId, agent.id);
    if (entries.has(agentKey) || listenersByKey.has(agentKey)) {
      const entry = getOrCreateEntry(agent.workspaceId, agent.id);
      entry.snapshot = snapshot;
      entry.badge = snapshot.summary;
      entry.badgeLoaded = true;
      emit(agentKey);
    }
  }

  // 同步已有按 agentId 订阅的缓存条目（含解除跨区关联后的清理）
  for (const [key, entry] of entries.entries()) {
    if (!entry.agentId) continue;
    if (memberIds.has(entry.workspaceId) || activeAgentIds.has(entry.agentId)) {
      entry.snapshot = snapshot;
      entry.badge = snapshot.summary;
      entry.badgeLoaded = true;
      emit(key);
    } else if (entry.snapshot?.rootWorkspaceId === snapshot.rootWorkspaceId) {
      entry.snapshot = null;
      entry.badge = null;
      entry.badgeLoaded = true;
      emit(key);
    }
  }
}

export function getCachedHubSnapshot(workspaceId: string, agentId?: string): HubSnapshot | null {
  return (
    entries.get(makeStoreKey(workspaceId, agentId))?.snapshot ??
    entries.get(workspaceId)?.snapshot ??
    null
  );
}

function startSubscription(entry: StoreEntry): void {
  if (!boundClient || entry.sub) return;
  entry.sub = boundClient.subscribe(
    watchHubSubscription,
    { workspaceId: entry.workspaceId, ...(entry.agentId ? { agentId: entry.agentId } : {}) },
    (snapshot) => {
      publishHubSnapshot(snapshot);
    },
  );
}

function retainSnapshot(workspaceId: string, agentId?: string): () => void {
  const entry = getOrCreateEntry(workspaceId, agentId);
  entry.refCount += 1;
  if (entry.releaseTimer) {
    clearTimeout(entry.releaseTimer);
    entry.releaseTimer = null;
  }
  startSubscription(entry);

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

async function ensureBadgeLoaded(workspaceId: string, agentId?: string): Promise<void> {
  if (!boundClient) return;
  const key = makeStoreKey(workspaceId, agentId);
  const entry = getOrCreateEntry(workspaceId, agentId);
  if (entry.snapshot || entry.badgeLoaded) return;
  if (entry.badgeInFlight) return entry.badgeInFlight;

  const client = boundClient;
  let task: Promise<void> | null = null;
  task = (async () => {
    try {
      const next = await client.rpc(getHubBadgeRpc, {
        workspaceId,
        ...(agentId ? { agentId } : {}),
      });
      entry.badge = next;
      entry.badgeLoaded = true;
      if (next && !agentId) {
        syncHeaderLabelsFromBadge(workspaceId, next);
      }
      emit(key);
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

function subscribeStoreKey(key: string, listener: () => void): () => void {
  let set = listenersByKey.get(key);
  if (!set) {
    set = new Set();
    listenersByKey.set(key, set);
  }
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0) {
      listenersByKey.delete(key);
    }
  };
}

export function initHubStore(client: PluginClientContext): () => void {
  boundClient = client;
  activationSub = client.subscribe(watchHubActivationSubscription, {}, (event) => {
    const wsSet = new Set(event.affectedWorkspaceIds);
    const agentSet = new Set(event.affectedAgentIds);
    for (const entry of entries.values()) {
      const matched =
        wsSet.has(entry.workspaceId) ||
        (entry.agentId ? agentSet.has(entry.agentId) : false) ||
        entry.snapshot?.rootWorkspaceId === event.rootWorkspaceId;
      if (!matched || entry.sub) continue;
      entry.snapshot = null;
      entry.badgeLoaded = false;
      if (!event.enabled) {
        entry.badge = null;
        emit(makeStoreKey(entry.workspaceId, entry.agentId));
      }
      void ensureBadgeLoaded(entry.workspaceId, entry.agentId);
    }
  });
  return () => {
    if (boundClient === client) {
      boundClient = null;
    }
    if (activationSub) {
      const sub = activationSub;
      activationSub = null;
      void sub.release().catch(() => {});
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
    listenersByKey.clear();
  };
}

/**
 * 订阅并返回共享工作空间快照（同步读取内存缓存，0ms 响应弹层打开与对话切换）。
 * 传入 agentId 时同时支持跨工作区拉入的单个对话看到所属任务组快照。
 */
export function useHubSnapshot(
  workspaceId: string,
  enabled = true,
  agentId?: string,
): HubSnapshot | null {
  const key = workspaceId ? makeStoreKey(workspaceId, agentId) : "";

  useEffect(() => {
    if (!enabled || !workspaceId) return;
    return retainSnapshot(workspaceId, agentId);
  }, [agentId, enabled, workspaceId]);

  return useSyncExternalStore(
    (listener) => (key ? subscribeStoreKey(key, listener) : () => {}),
    () => (key ? (entries.get(key)?.snapshot ?? entries.get(workspaceId)?.snapshot ?? null) : null),
    () => null,
  );
}

/**
 * 轻量摘要读取：未启用工作空间仅拉 1 次零 Git 的 badge，不建立全量订阅；
 * 已启用工作空间或被跨区拉入的单个对话复用共享快照订阅，零重复请求。
 */
export function useHubBadge(workspaceId: string, agentId?: string): HubSummaryBadge | null {
  const key = workspaceId ? makeStoreKey(workspaceId, agentId) : "";

  const badge = useSyncExternalStore(
    (listener) => (key ? subscribeStoreKey(key, listener) : () => {}),
    () => {
      if (!key) return null;
      const entry = entries.get(key);
      if (entry?.snapshot?.summary) return entry.snapshot.summary;
      if (entry?.badge !== undefined && entry?.badge !== null) return entry.badge;
      const wsEntry = entries.get(workspaceId);
      return wsEntry?.snapshot?.summary ?? wsEntry?.badge ?? null;
    },
    () => null,
  );

  useEffect(() => {
    if (!workspaceId) return;
    void ensureBadgeLoaded(workspaceId, agentId);
  }, [agentId, workspaceId]);

  useEffect(() => {
    if (!workspaceId || !badge?.enabled) return;
    return retainSnapshot(workspaceId, agentId);
  }, [agentId, badge?.enabled, workspaceId]);

  return badge;
}
