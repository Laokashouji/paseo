import { describe, expect, it } from "vitest";
import { reduceStreamUpdate, type StreamItem } from "@/types/stream";
import { canForkInFlightTurn, resolveAssistantTurnForkBoundary } from "./turn-boundary";

function timestamp(seed: number): Date {
  return new Date(`2026-01-01T00:00:${seed.toString().padStart(2, "0")}.000Z`);
}

function userMessage(id: string, seed: number): Extract<StreamItem, { kind: "user_message" }> {
  return {
    kind: "user_message",
    id,
    text: id,
    timestamp: timestamp(seed),
  };
}

function assistantMessage(
  id: string,
  seed: number,
  messageId?: string,
): Extract<StreamItem, { kind: "assistant_message" }> {
  return {
    kind: "assistant_message",
    id,
    text: id,
    timestamp: timestamp(seed),
    ...(messageId ? { messageId } : {}),
  };
}

describe("resolveAssistantTurnForkBoundary", () => {
  it("forks a failed assistant turn from its Paseo timeline cursor without a provider message id", () => {
    const failedTurn = {
      ...assistantMessage("assistant-error", 2),
      timelineCursor: { epoch: "timeline-1", seq: 42, anchorSeq: 42 },
    };

    expect(
      resolveAssistantTurnForkBoundary({
        items: [userMessage("user-1", 1), failedTurn],
        startIndex: 1,
        supportsTimelineCursor: true,
      }),
    ).toEqual({
      boundaryCursor: { epoch: "timeline-1", seq: 42 },
    });
  });

  it("includes the provider message id with a supported timeline cursor", () => {
    const selected = {
      ...assistantMessage("assistant-1", 2, "msg-assistant-1"),
      timelineCursor: { epoch: "timeline-1", seq: 42, anchorSeq: 42 },
    };

    expect(
      resolveAssistantTurnForkBoundary({
        items: [selected],
        startIndex: 0,
        supportsTimelineCursor: true,
      }),
    ).toEqual({
      boundaryCursor: { epoch: "timeline-1", seq: 42 },
      boundaryMessageId: "msg-assistant-1",
    });
  });

  it("falls back to the provider message id when timeline cursors are unsupported", () => {
    const selected = {
      ...assistantMessage("assistant-1", 2, "msg-assistant-1"),
      timelineCursor: { epoch: "timeline-1", seq: 42, anchorSeq: 42 },
    };

    expect(
      resolveAssistantTurnForkBoundary({
        items: [selected],
        startIndex: 0,
        supportsTimelineCursor: false,
      }),
    ).toEqual({ boundaryMessageId: "msg-assistant-1" });
  });

  it("does not borrow a provider message id from another assistant in the same turn", () => {
    const first = assistantMessage("assistant-1", 2, "msg-assistant-1");
    const selected = assistantMessage("assistant-2", 3);

    expect(
      resolveAssistantTurnForkBoundary({
        items: [userMessage("user-1", 1), first, selected],
        startIndex: 2,
        supportsTimelineCursor: false,
      }),
    ).toBeUndefined();
  });

  it("cannot use a user message as a legacy boundary", () => {
    expect(
      resolveAssistantTurnForkBoundary({
        items: [userMessage("user-1", 1), assistantMessage("assistant-1", 2, "msg-assistant-1")],
        startIndex: 0,
        supportsTimelineCursor: false,
      }),
    ).toBeUndefined();
  });

  it("does not offer an unavailable boundary", () => {
    expect(
      resolveAssistantTurnForkBoundary({
        items: [assistantMessage("assistant-1", 2)],
        startIndex: 0,
        supportsTimelineCursor: false,
      }),
    ).toBeUndefined();
  });

  it("resolves a fork boundary from the reply a plugin card replaced", () => {
    const reply = {
      ...assistantMessage("assistant-1", 2, "msg-assistant-1"),
      timelineCursor: { epoch: "timeline-1", seq: 42, anchorSeq: 42 },
    };
    const card: StreamItem = {
      kind: "plugin",
      id: "genui/assistant-1/1",
      source: reply,
      timelineCursor: reply.timelineCursor,
      timestamp: reply.timestamp,
      pluginId: "genui",
      pluginItemId: "assistant-1/1",
      itemKind: "genui-block",
      version: 1,
      data: {},
    };

    expect(
      resolveAssistantTurnForkBoundary({
        items: [userMessage("user-1", 1), card],
        startIndex: 1,
        supportsTimelineCursor: true,
      }),
    ).toEqual({
      boundaryCursor: { epoch: "timeline-1", seq: 42 },
      boundaryMessageId: "msg-assistant-1",
    });
    expect(
      resolveAssistantTurnForkBoundary({
        items: [userMessage("user-1", 1), card],
        startIndex: 1,
        supportsTimelineCursor: false,
      }),
    ).toEqual({ boundaryMessageId: "msg-assistant-1" });
  });

  it("withholds a plugin cursor that advanced beyond the next prompt", () => {
    const card = {
      type: "plugin",
      id: "status",
      pluginId: "test",
      kind: "status",
      version: 1,
      data: {},
    } as const;
    const items = [
      { type: "user_message", text: "A" } as const,
      card,
      { type: "user_message", text: "B" } as const,
      card,
    ].reduce<StreamItem[]>(
      (state, item, index) =>
        reduceStreamUpdate(
          state,
          { type: "timeline", provider: "codex", item },
          timestamp(index + 1),
          { timelineCursor: { epoch: "e", seq: index + 1, anchorSeq: index + 1 } },
        ),
      [],
    );
    expect(items.map((item) => item.timelineCursor?.seq)).toEqual([1, 4, 3]);
    const input = {
      items,
      startIndex: 1,
      supportsTimelineCursor: true,
      nextTurnCursor: items[2].timelineCursor,
    };
    expect(resolveAssistantTurnForkBoundary(input)).toBeUndefined();
  });

  it("forks from an appended plugin card by cursor", () => {
    const appended: StreamItem = {
      kind: "plugin",
      id: "plugin/card-1",
      timelineCursor: { epoch: "timeline-1", seq: 42, anchorSeq: 42 },
      timestamp: timestamp(2),
      pluginId: "plugin",
      pluginItemId: "card-1",
      itemKind: "card",
      version: 1,
      data: {},
    };

    expect(
      resolveAssistantTurnForkBoundary({
        items: [userMessage("user-1", 1), appended],
        startIndex: 1,
        supportsTimelineCursor: true,
      }),
    ).toEqual({ boundaryCursor: { epoch: "timeline-1", seq: 42 } });
  });
});

describe("provider segment fork boundaries", () => {
  const oldReply = {
    ...assistantMessage("old", 1, "old-provider-id"),
    turnId: "turn-1",
    timelineCursor: { epoch: "e1", seq: 8, anchorSeq: 3 },
  };
  const activeReply = {
    ...assistantMessage("active", 2, "new-provider-id"),
    turnId: "turn-2",
    timelineCursor: { epoch: "e1", seq: 7, anchorSeq: 6 },
  };
  it.each([true, false])(
    "checks the row anchor before either fork lookup (cursor %s)",
    (supportsTimelineCursor) => {
      const boundary = (item: StreamItem, start: number) =>
        resolveAssistantTurnForkBoundary({
          items: [item],
          startIndex: 0,
          activeSegmentStartSeq: start,
          supportsTimelineCursor,
        });
      expect(boundary(oldReply, 3)).toBeUndefined();
      expect(boundary(oldReply, 5)).toBeUndefined();
      expect(boundary(assistantMessage("no-cursor", 1, "old-id"), 5)).toBeUndefined();
      expect(boundary(activeReply, 5)?.boundaryMessageId).toBe("new-provider-id");
    },
  );

  it("requires evidence for the running turn after a switch, including when the head is empty", () => {
    const check = (turnId: string | null, tail: StreamItem[], head: StreamItem[]) =>
      canForkInFlightTurn({ activeSegmentStartSeq: 5, turnId, tail, head });
    expect(check("turn-1", [oldReply], [activeReply])).toBe(false);
    expect(check("turn-2", [oldReply], [activeReply])).toBe(true);
    expect(check("turn-2", [oldReply, activeReply], [])).toBe(true);
    expect(check("turn-2", [oldReply], [])).toBe(false);
    expect(check(null, [], [activeReply])).toBe(false);
    expect(
      canForkInFlightTurn({ activeSegmentStartSeq: 0, turnId: null, tail: [], head: [] }),
    ).toBe(true);
  });
});
