import type { PluginClientContext, PluginSubscriptionHandle } from "@getpaseo/plugin/client";
import { useEffect, useSyncExternalStore } from "react";
import {
  watchDecisionBoardSubscription,
  watchWorkspaceDecisionsSubscription,
} from "../shared/rpc.js";
import {
  DECISION_CUSTOM_OPTION_VALUE,
  type DecisionBoardSnapshot,
  type DecisionItem,
  type DecisionWorkspaceSummarySnapshot,
  type WorkspaceDecisionSummary,
} from "../shared/schema.js";

const RELEASE_GRACE_MS = 5_000;

export interface DecisionDraft {
  optionValue: string | null;
  customText: string;
  note: string;
  noteOpen: boolean;
  basedOnRevision: number;
  stale: boolean;
}

export interface AgentDecisionUiState {
  snapshot: DecisionBoardSnapshot | null;
  /** 默认折叠，由用户点击底部常驻栏展开 */
  expanded: boolean;
  expandedItemId: string | null;
  drafts: Record<string, DecisionDraft>;
  /** 记录本会话期间被 Agent 原地修订过的条目，方便展示「已更新」角标 */
  updatedIds: Record<string, number>;
  submitting: boolean;
}

interface AgentBoardEntry {
  state: AgentDecisionUiState;
  seenRevisions: Record<string, number>;
  refCount: number;
  sub: PluginSubscriptionHandle | null;
  releaseTimer: ReturnType<typeof setTimeout> | null;
}

const EMPTY_UI_STATE: AgentDecisionUiState = {
  snapshot: null,
  expanded: false,
  expandedItemId: null,
  drafts: {},
  updatedIds: {},
  submitting: false,
};

let boundClient: PluginClientContext | null = null;
const entries = new Map<string, AgentBoardEntry>();
const listenersByAgent = new Map<string, Set<() => void>>();

let workspaceSummaries: Record<string, WorkspaceDecisionSummary> = {};
let workspaceSummaryRefCount = 0;
let workspaceSummarySub: PluginSubscriptionHandle | null = null;
let workspaceSummaryReleaseTimer: ReturnType<typeof setTimeout> | null = null;
const listenersByWorkspace = new Map<string, Set<() => void>>();

function getOrCreateEntry(agentId: string): AgentBoardEntry {
  let entry = entries.get(agentId);
  if (!entry) {
    entry = {
      state: {
        snapshot: null,
        expanded: false,
        expandedItemId: null,
        drafts: {},
        updatedIds: {},
        submitting: false,
      },
      seenRevisions: {},
      refCount: 0,
      sub: null,
      releaseTimer: null,
    };
    entries.set(agentId, entry);
  }
  return entry;
}

function emit(agentId: string): void {
  const set = listenersByAgent.get(agentId);
  if (!set) return;
  for (const listener of set) {
    listener();
  }
}

function updateState(
  agentId: string,
  updater: (prev: AgentDecisionUiState) => AgentDecisionUiState,
): void {
  const entry = getOrCreateEntry(agentId);
  const next = updater(entry.state);
  if (next === entry.state) return;
  entry.state = next;
  emit(agentId);
}

export function isDecisionDraftReady(
  item: DecisionItem,
  draft: DecisionDraft | undefined,
): boolean {
  if (item.status !== "pending") return false;
  if (!draft || draft.stale || !draft.optionValue) return false;
  if (draft.optionValue === DECISION_CUSTOM_OPTION_VALUE) {
    return item.allowCustom && draft.customText.trim().length > 0;
  }
  return item.options.some((opt) => opt.value === draft.optionValue);
}

export function resolveChosenLabel(item: DecisionItem, draft: DecisionDraft | undefined): string {
  if (!draft || !draft.optionValue) return "";
  if (draft.optionValue === DECISION_CUSTOM_OPTION_VALUE) {
    return draft.customText.trim() || "自定义指令";
  }
  const matched = item.options.find((opt) => opt.value === draft.optionValue);
  return matched ? matched.label : draft.optionValue;
}

export function publishDecisionSnapshot(snapshot: DecisionBoardSnapshot): void {
  const entry = getOrCreateEntry(snapshot.agentId);
  const prev = entry.state;
  const hadSnapshotBefore = prev.snapshot !== null;

  const byId = new Map(snapshot.items.map((item) => [item.id, item]));
  const nextDrafts: Record<string, DecisionDraft> = {};
  const nextUpdatedIds: Record<string, number> = {};

  for (const item of snapshot.items) {
    const prevSeenRev = entry.seenRevisions[item.id];
    if (
      hadSnapshotBefore &&
      prevSeenRev !== undefined &&
      item.revision > prevSeenRev &&
      item.status === "pending"
    ) {
      nextUpdatedIds[item.id] = item.revision;
    } else if (prev.updatedIds[item.id] === item.revision && item.status === "pending") {
      nextUpdatedIds[item.id] = item.revision;
    }
    entry.seenRevisions[item.id] = item.revision;
  }

  for (const [itemId, draft] of Object.entries(prev.drafts)) {
    const current = byId.get(itemId);
    if (!current || current.status !== "pending") {
      continue;
    }
    if (current.revision !== draft.basedOnRevision) {
      // Agent 原地修订了该条目的背景或选项：清空旧勾选并标为 stale，防误提交
      nextDrafts[itemId] = {
        optionValue: null,
        customText: "",
        note: draft.note,
        noteOpen: draft.noteOpen,
        basedOnRevision: current.revision,
        stale: true,
      };
      nextUpdatedIds[itemId] = current.revision;
    } else {
      nextDrafts[itemId] = draft;
    }
  }

  // 若全部决策已清空，下次再出现时恢复默认折叠
  const nextExpanded = snapshot.items.length === 0 ? false : prev.expanded;
  let nextExpandedItemId = prev.expandedItemId;
  if (nextExpandedItemId && !byId.has(nextExpandedItemId)) {
    const firstPending = snapshot.items.find((item) => item.status === "pending");
    nextExpandedItemId = firstPending?.id ?? snapshot.items[0]?.id ?? null;
  }

  entry.state = {
    ...prev,
    snapshot,
    expanded: nextExpanded,
    expandedItemId: nextExpandedItemId,
    drafts: nextDrafts,
    updatedIds: nextUpdatedIds,
  };
  emit(snapshot.agentId);
}

export function setDecisionCardExpanded(agentId: string, expanded: boolean): void {
  updateState(agentId, (prev) => {
    let expandedItemId = prev.expandedItemId;
    if (expanded && prev.snapshot && prev.snapshot.items.length > 0) {
      const stillExists =
        expandedItemId !== null && prev.snapshot.items.some((i) => i.id === expandedItemId);
      if (!stillExists) {
        const firstPending = prev.snapshot.items.find((i) => i.status === "pending");
        expandedItemId = firstPending?.id ?? prev.snapshot.items[0]!.id;
      }
    }
    return {
      ...prev,
      expanded,
      expandedItemId,
    };
  });
}

export function toggleDecisionItemExpanded(agentId: string, itemId: string): void {
  updateState(agentId, (prev) => ({
    ...prev,
    expandedItemId: prev.expandedItemId === itemId ? null : itemId,
  }));
}

export function selectDecisionOption(
  agentId: string,
  item: DecisionItem,
  optionValue: string,
): void {
  updateState(agentId, (prev) => {
    const existing = prev.drafts[item.id];
    const nextUpdatedIds = { ...prev.updatedIds };
    delete nextUpdatedIds[item.id];
    return {
      ...prev,
      updatedIds: nextUpdatedIds,
      drafts: {
        ...prev.drafts,
        [item.id]: {
          optionValue,
          customText: existing?.customText ?? "",
          note: existing?.note ?? "",
          noteOpen: existing?.noteOpen ?? false,
          basedOnRevision: item.revision,
          stale: false,
        },
      },
    };
  });
}

export function setDecisionCustomText(
  agentId: string,
  item: DecisionItem,
  customText: string,
): void {
  updateState(agentId, (prev) => {
    const existing = prev.drafts[item.id];
    return {
      ...prev,
      drafts: {
        ...prev.drafts,
        [item.id]: {
          optionValue: DECISION_CUSTOM_OPTION_VALUE,
          customText,
          note: existing?.note ?? "",
          noteOpen: existing?.noteOpen ?? false,
          basedOnRevision: item.revision,
          stale: false,
        },
      },
    };
  });
}

export function setDecisionNoteOpen(agentId: string, itemId: string, noteOpen: boolean): void {
  updateState(agentId, (prev) => {
    const existing = prev.drafts[itemId];
    if (!existing) return prev;
    return {
      ...prev,
      drafts: {
        ...prev.drafts,
        [itemId]: { ...existing, noteOpen },
      },
    };
  });
}

export function setDecisionNote(agentId: string, itemId: string, note: string): void {
  updateState(agentId, (prev) => {
    const existing = prev.drafts[itemId];
    if (!existing) return prev;
    return {
      ...prev,
      drafts: {
        ...prev.drafts,
        [itemId]: { ...existing, note },
      },
    };
  });
}

export function prefillRecommendedDrafts(agentId: string): void {
  updateState(agentId, (prev) => {
    const items = prev.snapshot?.items ?? [];
    const nextDrafts = { ...prev.drafts };
    const nextUpdatedIds = { ...prev.updatedIds };
    for (const item of items) {
      if (item.status !== "pending") continue;
      const rec = item.options.find((opt) => opt.recommended);
      if (!rec) continue;
      const existing = nextDrafts[item.id];
      nextDrafts[item.id] = {
        optionValue: rec.value,
        customText: "",
        note: existing?.note ?? "",
        noteOpen: existing?.noteOpen ?? false,
        basedOnRevision: item.revision,
        stale: false,
      };
      delete nextUpdatedIds[item.id];
    }
    return {
      ...prev,
      drafts: nextDrafts,
      updatedIds: nextUpdatedIds,
    };
  });
}

export function clearDecisionDrafts(agentId: string): void {
  updateState(agentId, (prev) => ({
    ...prev,
    drafts: {},
  }));
}

export function setDecisionSubmitting(agentId: string, submitting: boolean): void {
  updateState(agentId, (prev) => ({
    ...prev,
    submitting,
  }));
}

export function markDecisionItemsStale(
  agentId: string,
  staleIds: readonly string[],
  snapshot: DecisionBoardSnapshot,
): void {
  publishDecisionSnapshot(snapshot);
  if (staleIds.length === 0) return;
  const byId = new Map(snapshot.items.map((item) => [item.id, item]));
  updateState(agentId, (prev) => {
    const nextDrafts = { ...prev.drafts };
    const nextUpdatedIds = { ...prev.updatedIds };
    for (const id of staleIds) {
      const item = byId.get(id);
      if (!item || item.status !== "pending") continue;
      const existing = nextDrafts[id];
      nextDrafts[id] = {
        optionValue: null,
        customText: "",
        note: existing?.note ?? "",
        noteOpen: existing?.noteOpen ?? false,
        basedOnRevision: item.revision,
        stale: true,
      };
      nextUpdatedIds[id] = item.revision;
    }
    return {
      ...prev,
      expanded: true,
      expandedItemId: staleIds[0] ?? prev.expandedItemId,
      drafts: nextDrafts,
      updatedIds: nextUpdatedIds,
    };
  });
}

export function applySubmittedCleanup(
  agentId: string,
  submittedIds: readonly string[],
  snapshot: DecisionBoardSnapshot,
): void {
  publishDecisionSnapshot(snapshot);
  const submittedSet = new Set(submittedIds);
  updateState(agentId, (prev) => {
    const nextDrafts: Record<string, DecisionDraft> = {};
    for (const [id, draft] of Object.entries(prev.drafts)) {
      if (!submittedSet.has(id)) {
        nextDrafts[id] = draft;
      }
    }
    const nextPending = snapshot.items.find((item) => item.status === "pending");
    return {
      ...prev,
      drafts: nextDrafts,
      expandedItemId: nextPending?.id ?? null,
    };
  });
}

function startSubscription(agentId: string, entry: AgentBoardEntry): void {
  if (!boundClient || entry.sub) return;
  entry.sub = boundClient.subscribe(watchDecisionBoardSubscription, { agentId }, (snapshot) => {
    publishDecisionSnapshot(snapshot);
  });
}

function retainBoard(agentId: string): () => void {
  const entry = getOrCreateEntry(agentId);
  entry.refCount += 1;
  if (entry.releaseTimer) {
    clearTimeout(entry.releaseTimer);
    entry.releaseTimer = null;
  }
  startSubscription(agentId, entry);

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

function subscribeAgentKey(agentId: string, listener: () => void): () => void {
  let set = listenersByAgent.get(agentId);
  if (!set) {
    set = new Set();
    listenersByAgent.set(agentId, set);
  }
  set.add(listener);
  return () => {
    set.delete(listener);
    if (set.size === 0) {
      listenersByAgent.delete(agentId);
    }
  };
}

function emitWorkspace(workspaceId: string): void {
  const set = listenersByWorkspace.get(workspaceId);
  if (!set) return;
  for (const listener of set) {
    listener();
  }
}

function isSameWorkspaceSummary(
  a: WorkspaceDecisionSummary | undefined,
  b: WorkspaceDecisionSummary | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.workspaceId === b.workspaceId &&
    a.pendingCount === b.pendingCount &&
    a.urgentCount === b.urgentCount &&
    a.submittedCount === b.submittedCount &&
    a.activeAgentCount === b.activeAgentCount
  );
}

export function publishWorkspaceDecisionSummaries(
  snapshot: DecisionWorkspaceSummarySnapshot,
): void {
  const next: Record<string, WorkspaceDecisionSummary> = {};
  const changedWorkspaceIds = new Set<string>();

  for (const [workspaceId, incoming] of Object.entries(snapshot.workspaces)) {
    if (incoming.pendingCount <= 0 && incoming.submittedCount <= 0) continue;
    const prev = workspaceSummaries[workspaceId];
    if (isSameWorkspaceSummary(prev, incoming)) {
      next[workspaceId] = prev!;
    } else {
      next[workspaceId] = incoming;
      changedWorkspaceIds.add(workspaceId);
    }
  }

  for (const workspaceId of Object.keys(workspaceSummaries)) {
    if (!(workspaceId in next)) {
      changedWorkspaceIds.add(workspaceId);
    }
  }

  workspaceSummaries = next;
  for (const workspaceId of changedWorkspaceIds) {
    emitWorkspace(workspaceId);
  }
}

function startWorkspaceSummarySubscription(): void {
  if (!boundClient || workspaceSummarySub) return;
  workspaceSummarySub = boundClient.subscribe(
    watchWorkspaceDecisionsSubscription,
    {},
    (snapshot) => {
      publishWorkspaceDecisionSummaries(snapshot);
    },
  );
}

function retainWorkspaceSummaries(): () => void {
  workspaceSummaryRefCount += 1;
  if (workspaceSummaryReleaseTimer) {
    clearTimeout(workspaceSummaryReleaseTimer);
    workspaceSummaryReleaseTimer = null;
  }
  startWorkspaceSummarySubscription();

  return () => {
    workspaceSummaryRefCount = Math.max(0, workspaceSummaryRefCount - 1);
    if (workspaceSummaryRefCount === 0 && workspaceSummarySub && !workspaceSummaryReleaseTimer) {
      workspaceSummaryReleaseTimer = setTimeout(() => {
        workspaceSummaryReleaseTimer = null;
        if (workspaceSummaryRefCount === 0 && workspaceSummarySub) {
          const handle = workspaceSummarySub;
          workspaceSummarySub = null;
          void handle.release().catch(() => {});
        }
      }, RELEASE_GRACE_MS);
    }
  };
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

export function initDecisionStore(client: PluginClientContext): () => void {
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
    listenersByAgent.clear();

    if (workspaceSummaryReleaseTimer) {
      clearTimeout(workspaceSummaryReleaseTimer);
      workspaceSummaryReleaseTimer = null;
    }
    if (workspaceSummarySub) {
      const handle = workspaceSummarySub;
      workspaceSummarySub = null;
      void handle.release().catch(() => {});
    }
    workspaceSummaryRefCount = 0;
    workspaceSummaries = {};
    listenersByWorkspace.clear();
  };
}

export function useAgentDecisionState(agentId: string): AgentDecisionUiState {
  useEffect(() => {
    if (!agentId) return;
    return retainBoard(agentId);
  }, [agentId]);

  return useSyncExternalStore(
    (listener) => (agentId ? subscribeAgentKey(agentId, listener) : () => {}),
    () => (agentId ? (entries.get(agentId)?.state ?? EMPTY_UI_STATE) : EMPTY_UI_STATE),
    () => EMPTY_UI_STATE,
  );
}

export function useWorkspaceDecisionSummary(workspaceId: string): WorkspaceDecisionSummary | null {
  useEffect(() => {
    if (!workspaceId) return;
    return retainWorkspaceSummaries();
  }, [workspaceId]);

  return useSyncExternalStore(
    (listener) => (workspaceId ? subscribeWorkspaceKey(workspaceId, listener) : () => {}),
    () => (workspaceId ? (workspaceSummaries[workspaceId] ?? null) : null),
    () => null,
  );
}
