import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { create } from "zustand";
import type { QuoteAuthorRole } from "@/chat-quotes";
import { toErrorMessage } from "@/utils/error-messages";

export type SideQuestionDisplayMode = "open" | "minimized" | "closed";

export interface SideQuestionSelectionQuote {
  text: string;
  role?: QuoteAuthorRole;
  ts?: number;
  sourceItemId?: string;
}

export interface SideQuestionTurnEntry {
  id: string;
  question: string;
  quotedSelection?: SideQuestionSelectionQuote | null;
  promptText?: string;
  response: string | null;
  status: "pending" | "done" | "error";
  error: string | null;
  model: string | null;
  createdAt: number;
}

export interface SideQuestionThreadState {
  turns: SideQuestionTurnEntry[];
  displayMode: SideQuestionDisplayMode;
  draftQuote?: SideQuestionSelectionQuote | null;
  focusRequestId?: number;
}

interface SideQuestionStoreState {
  threads: Record<string, SideQuestionThreadState>;
  open: (serverId: string, agentId: string) => void;
  openWithQuote: (serverId: string, agentId: string, quote: SideQuestionSelectionQuote) => void;
  clearDraftQuote: (serverId: string, agentId: string) => void;
  toggle: (serverId: string, agentId: string) => void;
  askQuestion: (input: {
    serverId: string;
    agentId: string;
    question: string;
    quotedSelection?: SideQuestionSelectionQuote | null;
    client: Pick<DaemonClient, "askAgentSideQuestion"> | null;
    disconnectedMessage: string;
  }) => Promise<void>;
  retryTurn: (input: {
    serverId: string;
    agentId: string;
    turnId: string;
    client: Pick<DaemonClient, "askAgentSideQuestion"> | null;
    disconnectedMessage: string;
  }) => Promise<void>;
  minimize: (serverId: string, agentId: string) => void;
  reopen: (serverId: string, agentId: string) => void;
  close: (serverId: string, agentId: string) => void;
  clear: (serverId: string, agentId: string) => void;
}

let nextTurnSequence = 0;

export function buildSideQuestionThreadKey(serverId: string, agentId: string): string {
  return `${serverId}:${agentId}`;
}

function normalizeSelectionQuote(
  quote: SideQuestionSelectionQuote | null | undefined,
): SideQuestionSelectionQuote | null {
  if (!quote) return null;
  const text = quote.text.trim();
  if (!text) return null;
  return {
    text,
    ...(quote.role ? { role: quote.role } : {}),
    ...(quote.ts !== undefined ? { ts: quote.ts } : {}),
    ...(quote.sourceItemId ? { sourceItemId: quote.sourceItemId } : {}),
  };
}

function resolvePromptRoleLabel(role: QuoteAuthorRole | undefined): string | null {
  if (role === "assistant") return "Assistant";
  if (role === "user") return "User";
  return null;
}

export function composeSideQuestionPrompt(
  question: string,
  quotedSelection?: SideQuestionSelectionQuote | null,
): string {
  const trimmedQuestion = question.trim();
  const normalizedQuote = normalizeSelectionQuote(quotedSelection);
  if (!normalizedQuote) {
    return trimmedQuestion;
  }
  const roleLabel = resolvePromptRoleLabel(normalizedQuote.role);
  const header = roleLabel ? `Quoted from ${roleLabel}:` : "Quoted excerpt:";
  const quotedLines = normalizedQuote.text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => (line.length > 0 ? `> ${line}` : ">"))
    .join("\n");
  return `${header}\n${quotedLines}\n\n${trimmedQuestion}`;
}

export function buildSideQuestionForkTitle(
  turn: Pick<SideQuestionTurnEntry, "question">,
): string | undefined {
  const singleLine = turn.question.replace(/\s+/g, " ").trim();
  if (!singleLine) return undefined;
  return singleLine.length > 48 ? `${singleLine.slice(0, 47).trimEnd()}…` : singleLine;
}

export function buildSideQuestionForkDraft(
  turn: Pick<
    SideQuestionTurnEntry,
    "question" | "quotedSelection" | "promptText" | "response" | "status"
  >,
): string {
  const question =
    turn.promptText?.trim() || composeSideQuestionPrompt(turn.question, turn.quotedSelection);
  if (turn.status !== "done" || !turn.response?.trim()) {
    return question;
  }
  const answer = turn.response.trim();
  return [
    `[BTW 旁路提问记录]`,
    `Q: ${question}`,
    ``,
    `A: ${answer}`,
    ``,
    `请基于以上讨论继续处理：`,
  ].join("\n");
}

function collectCompletedHistory(
  turns: readonly SideQuestionTurnEntry[],
  stopBeforeId?: string,
): Array<{ question: string; response: string }> {
  const history: Array<{ question: string; response: string }> = [];
  for (const turn of turns) {
    if (stopBeforeId && turn.id === stopBeforeId) {
      break;
    }
    if (turn.status === "done" && turn.response !== null) {
      history.push({ question: turn.promptText ?? turn.question, response: turn.response });
    }
  }
  return history;
}

function updateTurn(
  turns: SideQuestionTurnEntry[],
  id: string,
  patch: Partial<SideQuestionTurnEntry>,
): SideQuestionTurnEntry[] {
  const index = turns.findIndex((turn) => turn.id === id);
  if (index < 0) return turns;
  const next = turns.slice();
  next[index] = { ...turns[index], ...patch };
  return next;
}

export const useSideQuestionStore = create<SideQuestionStoreState>((set, get) => ({
  threads: {},

  open: (serverId, agentId) => {
    const key = buildSideQuestionThreadKey(serverId, agentId);
    set((state) => {
      const existing = state.threads[key];
      return {
        threads: {
          ...state.threads,
          [key]: {
            turns: existing?.turns ?? [],
            displayMode: "open",
            ...(existing?.draftQuote ? { draftQuote: existing.draftQuote } : {}),
            ...(existing?.focusRequestId !== undefined
              ? { focusRequestId: existing.focusRequestId }
              : {}),
          },
        },
      };
    });
  },

  openWithQuote: (serverId, agentId, quote) => {
    const normalizedQuote = normalizeSelectionQuote(quote);
    if (!normalizedQuote) {
      get().open(serverId, agentId);
      return;
    }
    const key = buildSideQuestionThreadKey(serverId, agentId);
    set((state) => {
      const existing = state.threads[key];
      return {
        threads: {
          ...state.threads,
          [key]: {
            turns: existing?.turns ?? [],
            displayMode: "open",
            draftQuote: normalizedQuote,
            focusRequestId: (existing?.focusRequestId ?? 0) + 1,
          },
        },
      };
    });
  },

  clearDraftQuote: (serverId, agentId) => {
    const key = buildSideQuestionThreadKey(serverId, agentId);
    set((state) => {
      const existing = state.threads[key];
      if (!existing?.draftQuote) return state;
      const { draftQuote: _removed, ...rest } = existing;
      return {
        threads: {
          ...state.threads,
          [key]: rest,
        },
      };
    });
  },

  toggle: (serverId, agentId) => {
    const key = buildSideQuestionThreadKey(serverId, agentId);
    const existing = get().threads[key];
    if (existing?.displayMode === "open") {
      get().close(serverId, agentId);
      return;
    }
    get().open(serverId, agentId);
  },

  askQuestion: async ({
    serverId,
    agentId,
    question,
    quotedSelection,
    client,
    disconnectedMessage,
  }) => {
    const trimmed = question.trim();
    if (!trimmed) return;
    const normalizedQuote = normalizeSelectionQuote(quotedSelection);
    const effectivePrompt = composeSideQuestionPrompt(trimmed, normalizedQuote);
    const key = buildSideQuestionThreadKey(serverId, agentId);
    const existing = get().threads[key];
    const history = existing ? collectCompletedHistory(existing.turns) : [];
    const turnId = `btw-${Date.now()}-${++nextTurnSequence}`;

    const pendingEntry: SideQuestionTurnEntry = {
      id: turnId,
      question: trimmed,
      ...(normalizedQuote ? { quotedSelection: normalizedQuote, promptText: effectivePrompt } : {}),
      response: null,
      status: client ? "pending" : "error",
      error: client ? null : disconnectedMessage,
      model: null,
      createdAt: Date.now(),
    };

    set((state) => {
      const current = state.threads[key];
      const nextThread: SideQuestionThreadState = {
        displayMode: "open",
        turns: [...(current?.turns ?? []), pendingEntry],
        ...(current?.focusRequestId !== undefined
          ? { focusRequestId: current.focusRequestId }
          : {}),
      };
      // 保留未消费的草稿引用（例如从主输入框直接 /btw 发送）；若本次已带上引用则同步清空。
      if (!normalizedQuote && current?.draftQuote) {
        nextThread.draftQuote = current.draftQuote;
      }
      return {
        threads: {
          ...state.threads,
          [key]: nextThread,
        },
      };
    });

    if (!client) {
      return;
    }

    try {
      const result = await client.askAgentSideQuestion(
        agentId,
        effectivePrompt,
        history.length > 0 ? { history } : {},
      );
      set((state) => {
        const thread = state.threads[key];
        if (!thread) return state;
        return {
          threads: {
            ...state.threads,
            [key]: {
              ...thread,
              turns: updateTurn(thread.turns, turnId, {
                response: result.response,
                model: result.model ?? null,
                status: "done",
                error: null,
              }),
            },
          },
        };
      });
    } catch (error) {
      const message = toErrorMessage(error) || "Failed to ask side question";
      set((state) => {
        const thread = state.threads[key];
        if (!thread) return state;
        return {
          threads: {
            ...state.threads,
            [key]: {
              ...thread,
              turns: updateTurn(thread.turns, turnId, {
                status: "error",
                error: message,
              }),
            },
          },
        };
      });
    }
  },

  retryTurn: async ({ serverId, agentId, turnId, client, disconnectedMessage }) => {
    const key = buildSideQuestionThreadKey(serverId, agentId);
    const thread = get().threads[key];
    const target = thread?.turns.find((turn) => turn.id === turnId);
    if (!thread || !target) return;

    const history = collectCompletedHistory(thread.turns, turnId);
    set((state) => {
      const current = state.threads[key];
      if (!current) return state;
      return {
        threads: {
          ...state.threads,
          [key]: {
            ...current,
            displayMode: "open",
            turns: updateTurn(current.turns, turnId, {
              status: client ? "pending" : "error",
              error: client ? null : disconnectedMessage,
            }),
          },
        },
      };
    });

    if (!client) return;

    try {
      const result = await client.askAgentSideQuestion(
        agentId,
        target.promptText ?? target.question,
        history.length > 0 ? { history } : {},
      );
      set((state) => {
        const current = state.threads[key];
        if (!current) return state;
        return {
          threads: {
            ...state.threads,
            [key]: {
              ...current,
              turns: updateTurn(current.turns, turnId, {
                response: result.response,
                model: result.model ?? null,
                status: "done",
                error: null,
              }),
            },
          },
        };
      });
    } catch (error) {
      const message = toErrorMessage(error) || "Failed to ask side question";
      set((state) => {
        const current = state.threads[key];
        if (!current) return state;
        return {
          threads: {
            ...state.threads,
            [key]: {
              ...current,
              turns: updateTurn(current.turns, turnId, {
                status: "error",
                error: message,
              }),
            },
          },
        };
      });
    }
  },

  minimize: (serverId, agentId) => {
    const key = buildSideQuestionThreadKey(serverId, agentId);
    set((state) => {
      const thread = state.threads[key];
      if (!thread) return state;
      if (thread.turns.length === 0) {
        const { [key]: _removed, ...threads } = state.threads;
        return { threads };
      }
      return {
        threads: {
          ...state.threads,
          [key]: { ...thread, displayMode: "minimized" },
        },
      };
    });
  },

  reopen: (serverId, agentId) => {
    get().open(serverId, agentId);
  },

  close: (serverId, agentId) => {
    const key = buildSideQuestionThreadKey(serverId, agentId);
    set((state) => {
      const thread = state.threads[key];
      if (!thread) return state;
      if (thread.turns.length === 0) {
        const { [key]: _removed, ...threads } = state.threads;
        return { threads };
      }
      const { draftQuote: _removedQuote, ...rest } = thread;
      return {
        threads: {
          ...state.threads,
          [key]: { ...rest, displayMode: "closed" },
        },
      };
    });
  },

  clear: (serverId, agentId) => {
    const key = buildSideQuestionThreadKey(serverId, agentId);
    set((state) => {
      const thread = state.threads[key];
      if (!thread) return state;
      if (thread.displayMode === "open") {
        return {
          threads: {
            ...state.threads,
            [key]: { turns: [], displayMode: "open" },
          },
        };
      }
      const { [key]: _removed, ...threads } = state.threads;
      return { threads };
    });
  },
}));
