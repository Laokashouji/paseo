import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { i18n } from "@/i18n/i18next";
import { ChatQuoteTray } from "./quote-tray";
import { useChatQuoteStore } from "./store";
import { MAX_QUOTE_STACK_ITEMS } from "./types";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

// App sources compile against the classic JSX runtime, which expects React on the global.
beforeEach(async () => {
  vi.stubGlobal("React", React);
  await i18n.changeLanguage("en");
  useChatQuoteStore.setState({
    quotesByDraftKey: {},
    editingQuoteIdByDraftKey: {},
    focusRequestByDraftKey: {},
  });
});

interface Mounted {
  root: Root;
  container: HTMLDivElement;
}

const mounted: Mounted[] = [];

function mountTray(node: ReactNode): Mounted {
  const container = document.createElement("div");
  container.style.width = "480px";
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(node));
  const entry = { root, container };
  mounted.push(entry);
  return entry;
}

afterEach(() => {
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
});

function getScrollNode(container: HTMLElement): HTMLElement {
  const node = container.querySelector('[data-testid="composer-quote-tray-scroll"]');
  if (!(node instanceof HTMLElement)) {
    throw new Error("composer-quote-tray-scroll did not render");
  }
  return node;
}

async function waitForAnimationFrame(): Promise<void> {
  await new Promise<void>((resolve) => {
    requestAnimationFrame(() => resolve());
  });
}

function seedComments(draftKey: string, count: number): void {
  const store = useChatQuoteStore.getState();
  for (let i = 1; i <= count; i += 1) {
    const added = store.addComment({
      draftKey,
      text: `Selected passage ${i} with enough detail to occupy a card`,
      body: `Comment note ${i}`,
      role: "assistant",
    });
    if (added) {
      store.finishCommentEdit({ draftKey, id: added.id, cancel: false });
    }
  }
}

describe("ChatQuoteTray auto-scroll", () => {
  it("scrolls to the newest comment when appending into an overflowing tray", async () => {
    const draftKey = "agent:srv-1:scroll-append";
    seedComments(draftKey, 6);

    const { container } = mountTray(<ChatQuoteTray draftKey={draftKey} />);
    const scrollNode = getScrollNode(container);
    expect(scrollNode.scrollHeight).toBeGreaterThan(scrollNode.clientHeight);

    scrollNode.scrollTop = 0;
    expect(scrollNode.scrollTop).toBe(0);

    act(() => {
      useChatQuoteStore.getState().addComment({
        draftKey,
        text: "Newly highlighted passage for comment 7",
        role: "assistant",
      });
    });
    await waitForAnimationFrame();

    const maxScrollTop = scrollNode.scrollHeight - scrollNode.clientHeight;
    expect(maxScrollTop).toBeGreaterThan(0);
    expect(scrollNode.scrollTop).toBeGreaterThanOrEqual(maxScrollTop - 2);
    const input = container.querySelector('[data-testid="composer-comment-input-7"]');
    expect(input).toBe(document.activeElement);
  });

  it("still scrolls to the newest comment when the tray is at MAX_QUOTE_STACK_ITEMS", async () => {
    const draftKey = "agent:srv-1:scroll-max-items";
    seedComments(draftKey, MAX_QUOTE_STACK_ITEMS);

    const { container } = mountTray(<ChatQuoteTray draftKey={draftKey} />);
    const scrollNode = getScrollNode(container);
    expect(scrollNode.scrollHeight).toBeGreaterThan(scrollNode.clientHeight);

    scrollNode.scrollTop = 0;
    expect(scrollNode.scrollTop).toBe(0);

    act(() => {
      useChatQuoteStore.getState().addComment({
        draftKey,
        text: "Overflow replacement comment",
        role: "assistant",
      });
    });
    await waitForAnimationFrame();

    const maxScrollTop = scrollNode.scrollHeight - scrollNode.clientHeight;
    expect(scrollNode.scrollTop).toBeGreaterThanOrEqual(maxScrollTop - 2);
  });

  it("scrolls to the newest quote when appending a message quote into an overflowing tray", async () => {
    const draftKey = "agent:srv-1:scroll-quote";
    seedComments(draftKey, 6);

    const { container } = mountTray(<ChatQuoteTray draftKey={draftKey} />);
    const scrollNode = getScrollNode(container);
    scrollNode.scrollTop = 0;

    act(() => {
      useChatQuoteStore.getState().addQuote({
        draftKey,
        text: "Appended full message quote",
        role: "assistant",
        sourceItemId: "msg-latest",
      });
    });
    await waitForAnimationFrame();

    const maxScrollTop = scrollNode.scrollHeight - scrollNode.clientHeight;
    expect(scrollNode.scrollTop).toBeGreaterThanOrEqual(maxScrollTop - 2);
  });

  it("does not jump to the bottom when removing a comment or editing an earlier one", async () => {
    const draftKey = "agent:srv-1:scroll-no-jump";
    seedComments(draftKey, 6);

    const { container } = mountTray(<ChatQuoteTray draftKey={draftKey} />);
    const scrollNode = getScrollNode(container);
    expect(scrollNode.scrollHeight).toBeGreaterThan(scrollNode.clientHeight);

    scrollNode.scrollTop = 0;
    const quotes = useChatQuoteStore.getState().getQuotes(draftKey);
    const firstQuote = quotes[0];
    const lastQuote = quotes[quotes.length - 1];

    // Removing the last comment changes the trailing id, but must not force-scroll.
    act(() => {
      useChatQuoteStore.getState().removeQuote({ draftKey, id: lastQuote.id });
    });
    await waitForAnimationFrame();
    expect(scrollNode.scrollTop).toBe(0);

    // Expanding the first comment for editing increases content size, but must not jump to end.
    act(() => {
      useChatQuoteStore.getState().setEditingQuoteId({ draftKey, id: firstQuote.id });
    });
    await waitForAnimationFrame();
    expect(scrollNode.scrollTop).toBe(0);
  });

  it("does not jump back to the bottom when editing an earlier comment after MAX_QUOTE_STACK_ITEMS append", async () => {
    const draftKey = "agent:srv-1:scroll-max-edit-earlier";
    seedComments(draftKey, MAX_QUOTE_STACK_ITEMS);

    const { container } = mountTray(<ChatQuoteTray draftKey={draftKey} />);
    const scrollNode = getScrollNode(container);
    scrollNode.scrollTop = 0;

    act(() => {
      useChatQuoteStore.getState().addComment({
        draftKey,
        text: "Appended at max stack",
        role: "assistant",
      });
    });
    await waitForAnimationFrame();
    await waitForAnimationFrame();

    const maxScrollTop = scrollNode.scrollHeight - scrollNode.clientHeight;
    expect(scrollNode.scrollTop).toBeGreaterThanOrEqual(maxScrollTop - 2);

    scrollNode.scrollTop = 0;
    const firstPreview = container.querySelector('[data-testid="composer-comment-preview-1"]');
    if (!(firstPreview instanceof HTMLElement)) {
      throw new Error("composer-comment-preview-1 did not render");
    }
    act(() => {
      firstPreview.click();
    });
    await waitForAnimationFrame();
    expect(scrollNode.scrollTop).toBe(0);
  });

  it("does not force-scroll when switching draft keys", async () => {
    const firstKey = "agent:srv-1:draft-a";
    const secondKey = "agent:srv-1:draft-b";
    seedComments(firstKey, 6);
    seedComments(secondKey, 6);

    const entry = mountTray(<ChatQuoteTray draftKey={firstKey} />);
    const scrollNode = getScrollNode(entry.container);
    scrollNode.scrollTop = 0;

    act(() => {
      entry.root.render(<ChatQuoteTray draftKey={secondKey} />);
    });
    await waitForAnimationFrame();

    expect(scrollNode.scrollTop).toBe(0);
  });
});
