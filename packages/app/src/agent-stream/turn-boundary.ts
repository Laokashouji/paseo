import { createContext } from "react";
import { isPromptInActiveSegment } from "@/components/rewind/use-rewind-capabilities";
import { getAssistantReply, type StreamItem } from "@/types/stream";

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
}): AssistantTurnForkBoundary | undefined {
  const reply = getAssistantReply(input.items[input.startIndex]);
  if (!reply) {
    return undefined;
  }
  if (
    input.activeSegmentStartSeq &&
    (!reply.timelineCursor ||
      !isPromptInActiveSegment(reply.timelineCursor, input.activeSegmentStartSeq))
  ) {
    return undefined;
  }
  if (input.supportsTimelineCursor && reply.timelineCursor) {
    return {
      boundaryCursor: { epoch: reply.timelineCursor.epoch, seq: reply.timelineCursor.seq },
      ...(reply.messageId ? { boundaryMessageId: reply.messageId } : {}),
    };
  }
  return reply.messageId ? { boundaryMessageId: reply.messageId } : undefined;
}
