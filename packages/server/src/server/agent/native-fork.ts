import {
  forkLineageLabels,
  getForkRootAgentIdFromLabels,
  isOpenAgentTabLabel,
  PARENT_AGENT_ID_LABEL,
  PARENT_SERVER_ID_LABEL,
} from "@getpaseo/protocol/agent-labels";
import type { AgentSessionForkInput } from "./agent-sdk-types.js";
import type { AgentTimelineCursor, AgentTimelineRow } from "./agent-timeline-store-types.js";

export interface NativeForkBoundaryResolution {
  nextUserMessageId?: string;
  currentTurnUserMessageId?: string;
  boundaryAssistantMessageId?: string;
}

/**
 * Resolves a Paseo timeline boundary into provider-level fork arguments.
 *
 * - Omitting both `boundaryCursor` and `boundaryMessageId` forks the full conversation.
 * - Pointing at the latest completed turn (no subsequent `user_message` row exists) also forks
 *   the full committed session so trailing tool results or blocks are never dropped.
 * - Pointing at an earlier turn returns `nextUserMessageId` (the first user prompt strictly after
 *   the boundary), matching each provider's exclusive/rewind turn boundary, plus fallback turn
 *   anchors for inclusive providers.
 */
export function resolveNativeForkBoundary(input: {
  rows: readonly AgentTimelineRow[];
  timelineEpoch: string;
  activeSegmentStartSeq: number;
  boundaryCursor?: AgentTimelineCursor | null;
  boundaryMessageId?: string | null;
}): { anchors: NativeForkBoundaryResolution; history: readonly AgentTimelineRow[] } {
  const boundaryCursor = input.boundaryCursor ?? null;
  const boundaryMessageId = input.boundaryMessageId?.trim() || null;
  if (!boundaryCursor && !boundaryMessageId) {
    return { anchors: {}, history: input.rows };
  }

  if (boundaryCursor && boundaryCursor.epoch !== input.timelineEpoch) {
    throw new Error("Selected timeline position is no longer available.");
  }

  const switchedAt = input.activeSegmentStartSeq;
  const oldSegmentError = "Cannot fork from a message before the latest provider switch.";
  if (boundaryCursor && switchedAt > 0 && boundaryCursor.seq <= switchedAt) {
    throw new Error(oldSegmentError);
  }
  const boundaryIndex = boundaryCursor
    ? input.rows.findIndex((row) => row.seq === boundaryCursor.seq)
    : input.rows.findLastIndex(
        (row) => row.item.type === "assistant_message" && row.item.messageId === boundaryMessageId,
      );
  if (boundaryIndex < 0) {
    throw new Error(
      boundaryCursor
        ? "Selected timeline position is no longer available."
        : "Selected assistant message is no longer available.",
    );
  }

  const boundarySeq = input.rows[boundaryIndex].seq;
  if (switchedAt > 0 && boundarySeq <= switchedAt) throw new Error(oldSegmentError);
  const activeRows = input.rows.filter((row) => row.seq > switchedAt);
  return {
    anchors: resolveTurnAnchors(activeRows, boundarySeq),
    history: input.rows.slice(0, boundaryIndex + 1),
  };
}

function resolveTurnAnchors(
  rows: readonly AgentTimelineRow[],
  boundarySeq: number,
): NativeForkBoundaryResolution {
  let nextUserRow: AgentTimelineRow | null = null;
  let currentTurnUserRow: AgentTimelineRow | null = null;
  let boundaryAssistantRow: AgentTimelineRow | null = null;

  for (const row of rows) {
    if (row.seq <= boundarySeq) {
      if (row.item.type === "user_message") {
        currentTurnUserRow = row;
        boundaryAssistantRow = null;
      } else if (row.item.type === "assistant_message") {
        boundaryAssistantRow = row;
      }
      continue;
    }
    if (row.item.type === "user_message") {
      nextUserRow = row;
      break;
    }
  }

  return resolveProviderBoundary(nextUserRow, currentTurnUserRow, boundaryAssistantRow);
}

function resolveProviderBoundary(
  nextUserRow: AgentTimelineRow | null,
  currentTurnUserRow: AgentTimelineRow | null,
  boundaryAssistantRow: AgentTimelineRow | null,
): NativeForkBoundaryResolution {
  if (!nextUserRow) {
    return {};
  }

  if (
    nextUserRow.item.type === "user_message" &&
    nextUserRow.item.clientMessageId &&
    nextUserRow.item.messageId === nextUserRow.item.clientMessageId &&
    !nextUserRow.providerMessageId
  ) {
    throw new Error("Cannot fork before the provider acknowledges the following prompt.");
  }

  const nextUserMessageId =
    nextUserRow.providerMessageId ??
    (nextUserRow.item.type === "user_message" ? nextUserRow.item.messageId : undefined);
  const currentTurnUserMessageId =
    currentTurnUserRow?.providerMessageId ??
    (currentTurnUserRow?.item.type === "user_message"
      ? currentTurnUserRow.item.messageId
      : undefined);
  const boundaryAssistantMessageId =
    boundaryAssistantRow?.item.type === "assistant_message"
      ? boundaryAssistantRow.item.messageId
      : undefined;

  if (!nextUserMessageId && !currentTurnUserMessageId && !boundaryAssistantMessageId) {
    throw new Error("Selected turn cannot be resolved to a native provider message boundary.");
  }

  return {
    ...(nextUserMessageId ? { nextUserMessageId } : {}),
    ...(currentTurnUserMessageId ? { currentTurnUserMessageId } : {}),
    ...(boundaryAssistantMessageId ? { boundaryAssistantMessageId } : {}),
  };
}

export function buildNativeForkLabels(input: {
  sourceAgentId: string;
  sourceLabels?: Record<string, string> | null;
  extraLabels?: Record<string, string>;
}): Record<string, string> {
  const sanitizedExtra: Record<string, string> = {};
  for (const [key, value] of Object.entries(input.extraLabels ?? {})) {
    if (
      key === PARENT_AGENT_ID_LABEL ||
      key === PARENT_SERVER_ID_LABEL ||
      isOpenAgentTabLabel(key)
    ) {
      continue;
    }
    sanitizedExtra[key] = value;
  }
  const rootAgentId = getForkRootAgentIdFromLabels(input.sourceLabels) ?? input.sourceAgentId;
  return {
    ...sanitizedExtra,
    ...forkLineageLabels({
      sourceAgentId: input.sourceAgentId,
      rootAgentId,
      mode: "native",
    }),
  };
}

export function resolveForkAgentTitle(input: {
  explicitTitle?: string | null;
  sourceTitle?: string | null;
}): string {
  const explicit = input.explicitTitle?.trim();
  if (explicit) {
    return explicit;
  }
  const source = input.sourceTitle?.trim();
  if (!source) {
    return "Forked conversation";
  }
  return `${source} (fork)`;
}

export function buildSessionForkInput(input: {
  boundary: NativeForkBoundaryResolution;
  targetCwd: string;
  title: string;
}): AgentSessionForkInput {
  return {
    ...input.boundary,
    targetCwd: input.targetCwd,
    title: input.title,
  };
}
