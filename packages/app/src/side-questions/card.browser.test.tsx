import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { PortalProvider } from "@gorhom/portal";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { page, userEvent } from "vitest/browser";
import { i18n } from "@/i18n/i18next";
import { MessageSelectionPopoverSurface } from "@/chat-quotes/selection-popover.web";
import { useSessionStore } from "@/stores/session-store";
import { buildSideQuestionThreadKey, useSideQuestionStore } from "./store";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let SideQuestionCard: typeof import("./card").SideQuestionCard;

beforeAll(async () => {
  await page.viewport(1280, 800);
  ({ SideQuestionCard } = await import("./card"));
});

let root: Root;
let host: HTMLDivElement;

function openAgentTwoWithQuote(payload: {
  text: string;
  role?: "user" | "assistant";
  ts?: number;
  sourceItemId?: string;
}) {
  useSideQuestionStore.getState().openWithQuote("srv-1", "agent-2", payload);
}

beforeEach(async () => {
  vi.stubGlobal("React", React);
  await i18n.changeLanguage("zh-CN");
  useSideQuestionStore.setState({ threads: {} });
  host = document.createElement("div");
  host.style.position = "relative";
  host.style.width = "880px";
  host.style.height = "600px";
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  act(() => root.unmount());
  host.remove();
  useSideQuestionStore.setState({ threads: {} });
  useSessionStore.setState({ sessions: {} });
  await i18n.changeLanguage("en");
  vi.unstubAllGlobals();
});

describe("SideQuestionCard selection quote flow", () => {
  it("renders removable quote preview bar, submits composed prompt, and shows quoted excerpt in history", async () => {
    const askAgentSideQuestion = vi.fn().mockResolvedValue({
      response: "这里因为两处加锁顺序相反，可能导致死锁。",
      synthetic: false,
      model: "claude-opus",
    });

    useSessionStore.setState({
      sessions: {
        "srv-1": {
          client: { askAgentSideQuestion } as unknown as DaemonClient,
        } as typeof useSessionStore extends {
          getState: () => { sessions: Record<string, infer T> };
        }
          ? T
          : never,
      },
    });

    const queryClient = new QueryClient();
    act(() => {
      useSideQuestionStore.getState().openWithQuote("srv-1", "agent-1", {
        text: "**lockA** -> `lockB`",
        role: "assistant",
      });
      root.render(
        <QueryClientProvider client={queryClient}>
          <PortalProvider>
            <SideQuestionCard serverId="srv-1" agentId="agent-1" />
          </PortalProvider>
        </QueryClientProvider>,
      );
    });

    await expect.element(page.getByTestId("side-question-card")).toBeVisible();
    await expect.element(page.getByTestId("side-question-draft-quote")).toBeVisible();
    await expect.element(page.getByText("引用 助手")).toBeVisible();
    await expect.element(page.getByText("lockA -> lockB")).toBeVisible();
    expect(host.querySelector('[data-testid="side-question-empty"]')).toBeNull();

    // Removing the staged quote hides the preview bar and keeps the BTW card open.
    await userEvent.click(page.getByTestId("side-question-draft-quote-remove"));
    await expect.element(page.getByTestId("side-question-empty")).toBeVisible();
    expect(host.querySelector('[data-testid="side-question-draft-quote"]')).toBeNull();

    // Stage a new quote while the card is already open, then type and send a side question.
    act(() => {
      useSideQuestionStore.getState().openWithQuote("srv-1", "agent-1", {
        text: "timeoutMs = 1500",
        role: "assistant",
      });
    });

    await expect.element(page.getByTestId("side-question-draft-quote")).toBeVisible();
    await expect.element(page.getByText("timeoutMs = 1500")).toBeVisible();

    const input = page.getByTestId("side-question-followup-input");
    await userEvent.fill(input, "为什么设这么短？");
    await userEvent.click(page.getByTestId("side-question-followup-send"));

    await expect.element(page.getByText("这里因为两处加锁顺序相反，可能导致死锁。")).toBeVisible();
    expect(askAgentSideQuestion).toHaveBeenCalledWith(
      "agent-1",
      "Quoted from Assistant:\n> timeoutMs = 1500\n\n为什么设这么短？",
      {},
    );
    expect(host.querySelector('[data-testid="side-question-draft-quote"]')).toBeNull();

    const key = buildSideQuestionThreadKey("srv-1", "agent-1");
    const turnId = useSideQuestionStore.getState().threads[key]?.turns[0]?.id;
    expect(turnId).toBeTruthy();
    await expect.element(page.getByTestId(`side-question-turn-quote-${turnId}`)).toBeVisible();
    await expect.element(page.getByText("为什么设这么短？")).toBeVisible();
  });

  it("opens SideQuestionCard with staged quote and focuses input when clicking Side question in selection popover", async () => {
    const queryClient = new QueryClient();
    const onComment = vi.fn();
    const onQuote = vi.fn();

    act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <PortalProvider>
            <MessageSelectionPopoverSurface
              enabled
              onCommentSelection={onComment}
              onQuoteSelection={onQuote}
              onSideQuestionSelection={openAgentTwoWithQuote}
            >
              <div
                data-message-text="true"
                data-quote-role="assistant"
                data-quote-item-id="msg-select-1"
              >
                <p data-testid="selectable-message">
                  缓存未命中时会回退到全量重算，延迟会明显增加。
                </p>
              </div>
            </MessageSelectionPopoverSurface>
            <SideQuestionCard serverId="srv-1" agentId="agent-2" />
          </PortalProvider>
        </QueryClientProvider>,
      );
    });

    const paragraph = host.querySelector('[data-testid="selectable-message"]');
    if (!(paragraph instanceof HTMLElement) || !paragraph.firstChild) {
      throw new Error("selectable-message not found");
    }
    const range = document.createRange();
    range.setStart(paragraph.firstChild, 0);
    range.setEnd(paragraph.firstChild, 14);
    act(() => {
      const selection = window.getSelection();
      selection?.removeAllRanges();
      selection?.addRange(range);
      document.dispatchEvent(new Event("selectionchange"));
    });

    await expect.element(page.getByTestId("selection-popover-side-question")).toBeVisible();
    await expect.element(page.getByText("旁路提问")).toBeVisible();

    await userEvent.click(page.getByTestId("selection-popover-side-question"));

    await expect.element(page.getByTestId("side-question-card")).toBeVisible();
    const draftQuoteBar = page.getByTestId("side-question-draft-quote");
    await expect.element(draftQuoteBar).toBeVisible();
    await expect.element(draftQuoteBar.getByText("缓存未命中时会回退到全量重算")).toBeVisible();
    await expect.element(page.getByTestId("side-question-followup-input")).toHaveFocus();
  });

  it("stretches the sm FormTextInput frame across the footer while keeping its focus ring", async () => {
    const queryClient = new QueryClient();
    act(() => {
      useSideQuestionStore.getState().openWithQuote("srv-1", "agent-1", {
        text: "DevBox 无飞书登录态",
        role: "assistant",
      });
      root.render(
        <QueryClientProvider client={queryClient}>
          <PortalProvider>
            <SideQuestionCard serverId="srv-1" agentId="agent-1" />
          </PortalProvider>
        </QueryClientProvider>,
      );
    });

    await expect.element(page.getByTestId("side-question-followup-input")).toHaveFocus();

    const frame = host.querySelector<HTMLElement>(
      '[data-testid="side-question-followup-input-container"]',
    );
    const input = host.querySelector<HTMLInputElement>(
      '[data-testid="side-question-followup-input"]',
    );
    const sendButton = host.querySelector<HTMLElement>(
      '[data-testid="side-question-followup-send"]',
    );
    const draftQuote = host.querySelector<HTMLElement>('[data-testid="side-question-draft-quote"]');
    if (!frame || !input || !sendButton || !draftQuote) {
      throw new Error("Expected BTW footer elements");
    }

    const frameRect = frame.getBoundingClientRect();
    const sendRect = sendButton.getBoundingClientRect();
    const quoteRect = draftQuote.getBoundingClientRect();

    // The frame fills the remaining footer width beside the 28px send button.
    expect(frameRect.width).toBeGreaterThan(quoteRect.width * 0.75);
    expect(Math.abs(quoteRect.right - 12 - sendRect.right)).toBeLessThanOrEqual(4);
    expect(Math.abs(frameRect.height - sendRect.height)).toBeLessThanOrEqual(4);

    // Focused FormTextInput keeps the design-system focus ring on the frame, not the raw input,
    // and uses the compact `sm` typography matching the quote excerpt above it.
    const frameStyle = getComputedStyle(frame);
    expect(frameStyle.outlineStyle).toBe("solid");
    expect(Number.parseFloat(frameStyle.outlineWidth)).toBeGreaterThan(0);
    expect(getComputedStyle(input).outlineWidth).toBe("0px");
    const quoteExcerpt = Array.from(draftQuote.querySelectorAll<HTMLElement>("div")).find(
      (el) => el.textContent === "DevBox 无飞书登录态",
    );
    if (!quoteExcerpt) {
      throw new Error("Expected quote excerpt text element");
    }
    expect(getComputedStyle(input).fontSize).toBe(getComputedStyle(quoteExcerpt).fontSize);
  });
});
