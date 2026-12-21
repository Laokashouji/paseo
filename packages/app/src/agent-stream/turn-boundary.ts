import { createContext } from "react";
import { isPromptInActiveSegment } from "@/components/rewind/use-rewind-capabilities";
import { getAssistantReply, type StreamItem, type TimelinePosition } from "@/types/stream";

// Memoized history rows still need to observe a provider switch while mounted.
export const ActiveSegmentStartSeqContext = createContext(0);

export function canForkInFlightTurn(input: {
  activeSegmentStartSeq: number;
  turnId: string | null;
  head: readonly StreamItem[];
  tail: readonly StreamItem[];
}): boolean {
  if (input.activeSegmentStartSeq <= 0) return true;
  if (!input.turnId) return false;
  for (const items of [input.head, input.tail]) {
    for (let i = items.length - 1; i >= 0; i--) {
      const item = items[i];
      if (item.kind === "provider_switch") return false;
      if (!item.timelineCursor) continue;
      if (!isPromptInActiveSegment(item.timelineCursor, input.activeSegmentStartSeq)) return false;
      if (item.turnId === input.turnId) return true;
    }
  }
  return false;
}

/** The daemon's timeline cursor; the row's anchor stays in the client. */
interface TimelineBoundaryCursor {
  epoch: string;
  seq: number;
}

export type AssistantTurnForkBoundary =
  | { boundaryCursor: TimelineBoundaryCursor; boundaryMessageId?: string }
  | { boundaryCursor?: undefined; boundaryMessageId: string };

export function resolveAssistantTurnForkBoundary(input: {
  items: readonly StreamItem[];
  startIndex: number;
  supportsTimelineCursor: boolean;
  activeSegmentStartSeq?: number;
  nextTurnCursor?: TimelinePosition;
}): AssistantTurnForkBoundary | undefined {
  const item = input.items[input.startIndex];
  const messageId = getAssistantReply(item)?.messageId;
  const cursor = item?.timelineCursor;
  if (
    input.activeSegmentStartSeq &&
    (!cursor || !isPromptInActiveSegment(cursor, input.activeSegmentStartSeq))
  )
    return undefined;
  if (input.supportsTimelineCursor && cursor) {
    // A row updated in place can stay above the next prompt while its seq advances past it.
    // The daemon accepts only seqEnd, so anchorSeq cannot pin the original snapshot.
    const next = input.nextTurnCursor;
    if (next) {
      const crossesBoundary = next.epoch !== cursor.epoch || cursor.seq >= next.anchorSeq;
      if (crossesBoundary) return undefined;
    }
    return {
      boundaryCursor: { epoch: cursor.epoch, seq: cursor.seq },
      ...(messageId ? { boundaryMessageId: messageId } : {}),
    };
  }
  return messageId ? { boundaryMessageId: messageId } : undefined;
}
