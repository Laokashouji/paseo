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

interface SnapshotEntry {
  workspaceId: string;
  agentId?: string;
  hubId?: string;
  snapshot: HubSnapshot | null;
  refCount: number;
  sub: PluginSubscriptionHandle | null;
  releaseTimer: ReturnType<typeof setTimeout> | null;
}

interface BadgeEntry {
  workspaceId: string;
  agentId?: string;
  badge: HubSummaryBadge | null;
  loaded: boolean;
  inFlight: Promise<void> | null;
}

let boundClient: PluginClientContext | null = null;
let activationSub: PluginSubscriptionHandle | null = null;
const snapshotEntries = new Map<string, SnapshotEntry>();
const badgeEntries = new Map<string, BadgeEntry>();
const listenersByKey = new Map<string, Set<() => void>>();

function makeSnapshotKey(workspaceId: string, agentId?: string, hubId?: string): string {
  return `snap::${workspaceId}::${agentId ?? ""}::${hubId ?? ""}`;
}

function makeBadgeKey(workspaceId: string, agentId?: string): string {
  return agentId ? `badge::${workspaceId}::${agentId}` : `sidebar::${workspaceId}`;
}

function getOrCreateSnapshotEntry(
  workspaceId: string,
  agentId?: string,
  hubId?: string,
): SnapshotEntry {
  const key = makeSnapshotKey(workspaceId, agentId, hubId);
  let entry = snapshotEntries.get(key);
  if (!entry) {
    entry = {
      workspaceId,
      agentId,
      hubId,
      snapshot: null,
      refCount: 0,
      sub: null,
      releaseTimer: null,
    };
    snapshotEntries.set(key, entry);
  }
  return entry;
}

function getOrCreateBadgeEntry(workspaceId: string, agentId?: string): BadgeEntry {
  const key = makeBadgeKey(workspaceId, agentId);
  let entry = badgeEntries.get(key);
  if (!entry) {
    entry = {
      workspaceId,
      agentId,
      badge: null,
      loaded: false,
      inFlight: null,
    };
    badgeEntries.set(key, entry);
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

async function fetchBadge(workspaceId: string, agentId?: string, force = false): Promise<void> {
  if (!boundClient) return;
  const key = makeBadgeKey(workspaceId, agentId);
  const entry = getOrCreateBadgeEntry(workspaceId, agentId);
  if (!force && entry.loaded) return;
  if (entry.inFlight) return entry.inFlight;

  const client = boundClient;
  let task: Promise<void> | null = null;
  task = (async () => {
    try {
      const next = await client.rpc(getHubBadgeRpc, {
        workspaceId,
        ...(agentId ? { agentId } : {}),
      });
      entry.badge = next;
      entry.loaded = true;
      if (!agentId) {
        syncHeaderLabelsFromBadge(workspaceId, next);
      }
      emit(key);
    } catch {
      // 忽略瞬时拉取失败
    } finally {
      if (entry.inFlight === task) {
        entry.inFlight = null;
      }
    }
  })();
  entry.inFlight = task;
  return task;
}

function refreshAffectedSidebarBadges(snapshot: HubSnapshot): void {
  const touchedWsIds = new Set<string>();
  if (snapshot.homeWorkspaceId) touchedWsIds.add(snapshot.homeWorkspaceId);
  if (snapshot.currentWorkspaceId) touchedWsIds.add(snapshot.currentWorkspaceId);
  for (const ws of snapshot.workspaces) {
    touchedWsIds.add(ws.id);
  }

  for (const [key, entry] of badgeEntries.entries()) {
    if (entry.agentId) continue;
    const matchesHub = Boolean(snapshot.hubId && entry.badge?.hubId === snapshot.hubId);
    if (!touchedWsIds.has(entry.workspaceId) && !matchesHub) continue;
    if (!listenersByKey.has(key) && !entry.loaded) continue;
    void fetchBadge(entry.workspaceId, undefined, true);
  }
}

function syncTodoBadgeEntries(snapshot: HubSnapshot): void {
  if (!snapshot.ownerAgentId) return;
  for (const [key, entry] of badgeEntries.entries()) {
    if (entry.agentId !== snapshot.ownerAgentId) continue;
    entry.badge = snapshot.enabled ? snapshot.summary : null;
    entry.loaded = true;
    emit(key);
  }
}

function clearRemovedHubBadges(hubId: string, activeAgentIds: ReadonlySet<string>): void {
  if (!hubId) return;
  for (const [key, entry] of badgeEntries.entries()) {
    if (!entry.agentId) continue;
    if (entry.badge?.hubId === hubId && !activeAgentIds.has(entry.agentId)) {
      entry.badge = null;
      entry.loaded = true;
      emit(key);
    }
  }
}

function syncAgentBadgeEntriesFromSnapshot(
  snapshot: HubSnapshot,
  activeAgentIds: ReadonlySet<string>,
  target?: { workspaceId?: string; agentId?: string },
): void {
  if (target?.workspaceId && target?.agentId) {
    const targetKey = makeBadgeKey(target.workspaceId, target.agentId);
    if (badgeEntries.has(targetKey) || listenersByKey.has(targetKey)) {
      const entry = getOrCreateBadgeEntry(target.workspaceId, target.agentId);
      const visible = snapshot.enabled && (snapshot.currentAgentInHub || snapshot.mode === "todo");
      entry.badge = visible ? snapshot.summary : null;
      entry.loaded = true;
      emit(targetKey);
    }
  }

  if (snapshot.mode === "todo") {
    syncTodoBadgeEntries(snapshot);
    return;
  }

  for (const agent of snapshot.activeAgents) {
    const key = makeBadgeKey(agent.workspaceId, agent.id);
    if (!badgeEntries.has(key) && !listenersByKey.has(key)) continue;
    const entry = getOrCreateBadgeEntry(agent.workspaceId, agent.id);
    entry.badge = snapshot.enabled ? snapshot.summary : null;
    entry.loaded = true;
    emit(key);
  }

  clearRemovedHubBadges(snapshot.hubId, activeAgentIds);
}

function publishTodoSnapshots(snapshot: HubSnapshot): void {
  for (const [key, entry] of snapshotEntries.entries()) {
    const matchesExplicitHub = Boolean(
      entry.hubId && snapshot.hubId && entry.hubId === snapshot.hubId,
    );
    const matchesProposalCard = Boolean(
      snapshot.hubId && entry.workspaceId === snapshot.hubId && !entry.agentId,
    );
    const matchesOwnerAgent = Boolean(
      entry.agentId && snapshot.ownerAgentId && entry.agentId === snapshot.ownerAgentId,
    );
    if (matchesExplicitHub || matchesProposalCard || matchesOwnerAgent) {
      entry.snapshot = snapshot;
      emit(key);
    }
  }
}

function publishHubSnapshots(
  snapshot: HubSnapshot,
  hubId: string,
  activeAgentIds: ReadonlySet<string>,
): void {
  for (const [key, entry] of snapshotEntries.entries()) {
    if (entry.hubId) {
      if (snapshot.hubId && entry.hubId === snapshot.hubId) {
        entry.snapshot = snapshot;
        emit(key);
      }
      continue;
    }

    if (entry.workspaceId === hubId && !entry.agentId) {
      entry.snapshot = snapshot;
      emit(key);
      continue;
    }

    if (entry.agentId) {
      if (activeAgentIds.has(entry.agentId)) {
        entry.snapshot = snapshot;
        emit(key);
      } else if (snapshot.hubId && entry.snapshot?.hubId === snapshot.hubId && !snapshot.enabled) {
        entry.snapshot = snapshot;
        emit(key);
      }
      continue;
    }

    if (
      entry.workspaceId === snapshot.currentWorkspaceId ||
      (snapshot.homeWorkspaceId && entry.workspaceId === snapshot.homeWorkspaceId)
    ) {
      entry.snapshot = snapshot;
      emit(key);
    }
  }
}

export function publishHubSnapshot(
  snapshot: HubSnapshot,
  target?: { workspaceId?: string; agentId?: string; hubId?: string },
): void {
  if (snapshot.mode !== "todo") {
    syncHeaderLabelsFromSnapshot(snapshot);
  }
  const hubId = snapshot.hubId || snapshot.rootWorkspaceId;
  const activeAgentIds = new Set(snapshot.activeAgents.map((a) => a.id));

  if (target?.workspaceId) {
    const targetKey = makeSnapshotKey(target.workspaceId, target.agentId, target.hubId);
    const targetEntry = getOrCreateSnapshotEntry(target.workspaceId, target.agentId, target.hubId);
    targetEntry.snapshot = snapshot;
    emit(targetKey);
  }

  if (snapshot.mode === "todo") {
    publishTodoSnapshots(snapshot);
  } else {
    publishHubSnapshots(snapshot, hubId, activeAgentIds);
  }

  syncAgentBadgeEntriesFromSnapshot(snapshot, activeAgentIds, target);
  refreshAffectedSidebarBadges(snapshot);
}

export function getCachedHubSnapshot(
  workspaceId: string,
  agentId?: string,
  hubId?: string,
): HubSnapshot | null {
  return snapshotEntries.get(makeSnapshotKey(workspaceId, agentId, hubId))?.snapshot ?? null;
}

function startSubscription(entry: SnapshotEntry): void {
  if (!boundClient || entry.sub) return;
  entry.sub = boundClient.subscribe(
    watchHubSubscription,
    {
      workspaceId: entry.workspaceId,
      ...(entry.agentId ? { agentId: entry.agentId } : {}),
      ...(entry.hubId ? { hubId: entry.hubId } : {}),
    },
    (snapshot) => {
      publishHubSnapshot(snapshot, {
        workspaceId: entry.workspaceId,
        agentId: entry.agentId,
        hubId: entry.hubId,
      });
    },
  );
}

function retainSnapshot(workspaceId: string, agentId?: string, hubId?: string): () => void {
  const entry = getOrCreateSnapshotEntry(workspaceId, agentId, hubId);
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

    for (const [key, entry] of badgeEntries.entries()) {
      const matched =
        wsSet.has(entry.workspaceId) ||
        (entry.agentId ? agentSet.has(entry.agentId) : false) ||
        Boolean(event.hubId && entry.badge?.hubId === event.hubId);
      if (!matched) continue;
      if (!listenersByKey.has(key) && !entry.loaded) continue;
      void fetchBadge(entry.workspaceId, entry.agentId, true);
    }

    for (const entry of snapshotEntries.values()) {
      if (entry.sub) continue;
      const matched =
        wsSet.has(entry.workspaceId) ||
        (entry.agentId ? agentSet.has(entry.agentId) : false) ||
        Boolean(event.hubId && entry.snapshot?.hubId === event.hubId);
      if (matched) {
        entry.snapshot = null;
      }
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
    for (const entry of snapshotEntries.values()) {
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
    snapshotEntries.clear();
    badgeEntries.clear();
    listenersByKey.clear();
  };
}

/**
 * 订阅并返回工作项快照（支持按聚焦对话 agentId 自动跟随，或显式切换查看 hubId）。
 */
export function useHubSnapshot(
  workspaceId: string,
  enabled = true,
  agentId?: string,
  hubId?: string,
): HubSnapshot | null {
  const key = workspaceId ? makeSnapshotKey(workspaceId, agentId, hubId) : "";

  useEffect(() => {
    if (!enabled || !workspaceId) return;
    return retainSnapshot(workspaceId, agentId, hubId);
  }, [agentId, enabled, hubId, workspaceId]);

  return useSyncExternalStore(
    (listener) => (key ? subscribeStoreKey(key, listener) : () => {}),
    () => (key ? (snapshotEntries.get(key)?.snapshot ?? null) : null),
    () => null,
  );
}

/**
 * 轻量摘要读取：
 * - 不传 agentId（侧边栏工作区行）：仅走零 Git 的 getHubBadgeRpc，严格区分主工作区、参与工作区与多工作项混用工作区；
 * - 传 agentId（输入框胶囊）：按当前对话归属读取，已加入工作项时预热快照订阅以实现 0ms 打开弹层。
 */
export function useHubBadge(workspaceId: string, agentId?: string): HubSummaryBadge | null {
  const key = workspaceId ? makeBadgeKey(workspaceId, agentId) : "";

  const badge = useSyncExternalStore(
    (listener) => (key ? subscribeStoreKey(key, listener) : () => {}),
    () => (key ? (badgeEntries.get(key)?.badge ?? null) : null),
    () => null,
  );

  useEffect(() => {
    if (!workspaceId) return;
    void fetchBadge(workspaceId, agentId);
  }, [agentId, workspaceId]);

  useEffect(() => {
    if (!workspaceId || !agentId || !badge?.enabled) return;
    return retainSnapshot(workspaceId, agentId);
  }, [agentId, badge?.enabled, workspaceId]);

  return badge;
}
