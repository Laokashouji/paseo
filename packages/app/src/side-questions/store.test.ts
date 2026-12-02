import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  buildSideQuestionForkDraft,
  buildSideQuestionForkTitle,
  buildSideQuestionThreadKey,
  composeSideQuestionPrompt,
  useSideQuestionStore,
} from "./store";

beforeEach(() => {
  useSideQuestionStore.setState({ threads: {} });
});

describe("useSideQuestionStore", () => {
  it("appends ephemeral turns, forwards prior Q&A history, and supports minimize/close/reopen/clear", async () => {
    const askAgentSideQuestion = vi
      .fn()
      .mockResolvedValueOnce({ response: "MANGO-42", synthetic: false, model: "claude-opus" })
      .mockResolvedValueOnce({ response: "Mango", synthetic: false, model: "claude-opus" });

    await useSideQuestionStore.getState().askQuestion({
      serverId: "srv-1",
      agentId: "agent-1",
      question: "What is the secret code?",
      client: { askAgentSideQuestion },
      disconnectedMessage: "Disconnected",
    });

    const key = buildSideQuestionThreadKey("srv-1", "agent-1");
    expect(askAgentSideQuestion).toHaveBeenNthCalledWith(
      1,
      "agent-1",
      "What is the secret code?",
      {},
    );
    expect(useSideQuestionStore.getState().threads[key]).toMatchObject({
      displayMode: "open",
      turns: [
        {
          question: "What is the secret code?",
          response: "MANGO-42",
          status: "done",
          error: null,
          model: "claude-opus",
        },
      ],
    });

    await useSideQuestionStore.getState().askQuestion({
      serverId: "srv-1",
      agentId: "agent-1",
      question: "Which fruit?",
      client: { askAgentSideQuestion },
      disconnectedMessage: "Disconnected",
    });

    expect(askAgentSideQuestion).toHaveBeenNthCalledWith(2, "agent-1", "Which fruit?", {
      history: [{ question: "What is the secret code?", response: "MANGO-42" }],
    });

    useSideQuestionStore.getState().minimize("srv-1", "agent-1");
    expect(useSideQuestionStore.getState().threads[key]?.displayMode).toBe("minimized");
    expect(useSideQuestionStore.getState().threads[key]?.turns).toHaveLength(2);

    useSideQuestionStore.getState().close("srv-1", "agent-1");
    expect(useSideQuestionStore.getState().threads[key]?.displayMode).toBe("closed");
    expect(useSideQuestionStore.getState().threads[key]?.turns).toHaveLength(2);

    useSideQuestionStore.getState().reopen("srv-1", "agent-1");
    expect(useSideQuestionStore.getState().threads[key]?.displayMode).toBe("open");
    expect(useSideQuestionStore.getState().threads[key]?.turns).toHaveLength(2);

    useSideQuestionStore.getState().clear("srv-1", "agent-1");
    expect(useSideQuestionStore.getState().threads[key]).toEqual({
      turns: [],
      displayMode: "open",
    });

    useSideQuestionStore.getState().close("srv-1", "agent-1");
    expect(useSideQuestionStore.getState().threads[key]).toBeUndefined();
  });

  it("opens an empty panel via open/toggle and cleans it up when closed empty", () => {
    const key = buildSideQuestionThreadKey("srv-1", "agent-2");

    useSideQuestionStore.getState().toggle("srv-1", "agent-2");
    expect(useSideQuestionStore.getState().threads[key]).toEqual({
      turns: [],
      displayMode: "open",
    });

    useSideQuestionStore.getState().toggle("srv-1", "agent-2");
    expect(useSideQuestionStore.getState().threads[key]).toBeUndefined();

    useSideQuestionStore.getState().open("srv-1", "agent-2");
    expect(useSideQuestionStore.getState().threads[key]?.displayMode).toBe("open");

    useSideQuestionStore.getState().minimize("srv-1", "agent-2");
    expect(useSideQuestionStore.getState().threads[key]).toBeUndefined();
  });

  it("records errors and retries failed turns cleanly", async () => {
    const askAgentSideQuestion = vi
      .fn()
      .mockRejectedValueOnce(new Error("Temporary network error"))
      .mockResolvedValueOnce({ response: "Recovered answer", model: "claude-sonnet" });

    await useSideQuestionStore.getState().askQuestion({
      serverId: "srv-1",
      agentId: "agent-1",
      question: "Check status?",
      client: { askAgentSideQuestion },
      disconnectedMessage: "Disconnected",
    });

    const key = buildSideQuestionThreadKey("srv-1", "agent-1");
    const failedTurn = useSideQuestionStore.getState().threads[key]!.turns[0]!;
    expect(failedTurn.status).toBe("error");
    expect(failedTurn.error).toBe("Temporary network error");

    await useSideQuestionStore.getState().retryTurn({
      serverId: "srv-1",
      agentId: "agent-1",
      turnId: failedTurn.id,
      client: { askAgentSideQuestion },
      disconnectedMessage: "Disconnected",
    });

    const retried = useSideQuestionStore.getState().threads[key]!.turns[0]!;
    expect(retried.status).toBe("done");
    expect(retried.response).toBe("Recovered answer");
  });

  it("builds branch title and handoff draft for completed and failed turns", () => {
    expect(buildSideQuestionForkTitle({ question: "  检查   config.json   是否兼容  " })).toBe(
      "检查 config.json 是否兼容",
    );
    expect(
      buildSideQuestionForkTitle({
        question: "这是一个非常非常非常非常非常非常非常非常非常非常非常非常非常长的问题标题",
      })?.length,
    ).toBeLessThanOrEqual(48);

    expect(
      buildSideQuestionForkDraft({
        question: "为什么会超时？",
        response: "因为默认超时只有 1500ms。",
        status: "done",
      }),
    ).toContain("Q: 为什么会超时？\n\nA: 因为默认超时只有 1500ms。");

    expect(
      buildSideQuestionForkDraft({
        question: "帮我跑一下单测",
        response: null,
        status: "error",
      }),
    ).toBe("帮我跑一下单测");
  });

  it("stages selection quotes, composes prompts, preserves quote context in history/retry/fork, and clears staged quotes", async () => {
    expect(
      composeSideQuestionPrompt("为什么这样设计？", {
        text: "line 1\nline 2",
        role: "assistant",
      }),
    ).toBe("Quoted from Assistant:\n> line 1\n> line 2\n\n为什么这样设计？");
    expect(composeSideQuestionPrompt("直接提问", null)).toBe("直接提问");

    const key = buildSideQuestionThreadKey("srv-1", "agent-quote");
    useSideQuestionStore.getState().openWithQuote("srv-1", "agent-quote", {
      text: "  const timeout = 1500;  ",
      role: "assistant",
      ts: 1700000000000,
      sourceItemId: "msg-1",
    });
    expect(useSideQuestionStore.getState().threads[key]).toMatchObject({
      displayMode: "open",
      turns: [],
      draftQuote: {
        text: "const timeout = 1500;",
        role: "assistant",
        ts: 1700000000000,
        sourceItemId: "msg-1",
      },
      focusRequestId: 1,
    });

    // Re-triggering while already open bumps focusRequestId and replaces the staged quote.
    useSideQuestionStore.getState().openWithQuote("srv-1", "agent-quote", {
      text: "retryCount = 3",
      role: "user",
    });
    expect(useSideQuestionStore.getState().threads[key]).toMatchObject({
      displayMode: "open",
      draftQuote: { text: "retryCount = 3", role: "user" },
      focusRequestId: 2,
    });

    // Clearing the draft quote keeps the panel open without removing turns.
    useSideQuestionStore.getState().clearDraftQuote("srv-1", "agent-quote");
    expect(useSideQuestionStore.getState().threads[key]?.draftQuote).toBeUndefined();
    expect(useSideQuestionStore.getState().threads[key]?.displayMode).toBe("open");

    // Stage a quote again and submit a side question that initially fails, then succeeds on retry.
    useSideQuestionStore.getState().openWithQuote("srv-1", "agent-quote", {
      text: "lockA -> lockB",
      role: "assistant",
    });
    const askAgentSideQuestion = vi
      .fn()
      .mockRejectedValueOnce(new Error("Transient failure"))
      .mockResolvedValueOnce({ response: "因为加锁顺序不一致。", model: "claude-opus" })
      .mockResolvedValueOnce({ response: "统一按 ID 排序加锁。", model: "claude-opus" });

    const staged = useSideQuestionStore.getState().threads[key]?.draftQuote;
    await useSideQuestionStore.getState().askQuestion({
      serverId: "srv-1",
      agentId: "agent-quote",
      question: "为什么会死锁？",
      quotedSelection: staged,
      client: { askAgentSideQuestion },
      disconnectedMessage: "Disconnected",
    });

    const expectedComposed = "Quoted from Assistant:\n> lockA -> lockB\n\n为什么会死锁？";
    expect(askAgentSideQuestion).toHaveBeenNthCalledWith(1, "agent-quote", expectedComposed, {});
    expect(useSideQuestionStore.getState().threads[key]?.draftQuote).toBeUndefined();

    const firstTurn = useSideQuestionStore.getState().threads[key]!.turns[0]!;
    expect(firstTurn.question).toBe("为什么会死锁？");
    expect(firstTurn.quotedSelection).toEqual({ text: "lockA -> lockB", role: "assistant" });
    expect(firstTurn.promptText).toBe(expectedComposed);

    // Retrying resends the composed prompt with quoted context intact.
    await useSideQuestionStore.getState().retryTurn({
      serverId: "srv-1",
      agentId: "agent-quote",
      turnId: firstTurn.id,
      client: { askAgentSideQuestion },
      disconnectedMessage: "Disconnected",
    });
    expect(askAgentSideQuestion).toHaveBeenNthCalledWith(2, "agent-quote", expectedComposed, {});

    // Follow-up history preserves the composed prompt so the model retains excerpt context.
    await useSideQuestionStore.getState().askQuestion({
      serverId: "srv-1",
      agentId: "agent-quote",
      question: "怎么修？",
      client: { askAgentSideQuestion },
      disconnectedMessage: "Disconnected",
    });
    expect(askAgentSideQuestion).toHaveBeenNthCalledWith(3, "agent-quote", "怎么修？", {
      history: [{ question: expectedComposed, response: "因为加锁顺序不一致。" }],
    });

    const completedFirstTurn = useSideQuestionStore.getState().threads[key]!.turns[0]!;
    expect(buildSideQuestionForkTitle(completedFirstTurn)).toBe("为什么会死锁？");
    expect(buildSideQuestionForkDraft(completedFirstTurn)).toContain(expectedComposed);

    // Closing a thread with turns discards any newly staged draft quote.
    useSideQuestionStore.getState().openWithQuote("srv-1", "agent-quote", {
      text: "stale excerpt",
    });
    useSideQuestionStore.getState().close("srv-1", "agent-quote");
    expect(useSideQuestionStore.getState().threads[key]?.displayMode).toBe("closed");
    expect(useSideQuestionStore.getState().threads[key]?.draftQuote).toBeUndefined();
  });
});
