import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { awaitAssistantMessage } from "../support/helpers/agent-stream";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";

const WIDE_VIEWPORT = { width: 1440, height: 900 };

const RICH_ASSISTANT_RESPONSE = [
  "Here is the structured architecture summary for message quotes and inline comments:",
  "",
  "- **Multi-quote stack**: supports queueing whole-message quotes and selection comments together above the composer.",
  "- **IME safe editing**: Chinese composition `Enter` confirms candidate words without prematurely submitting the annotation.",
  "- **Selection copy intact**: highlighting assistant text keeps `assistant-selection-copy` rich markdown copy untouched.",
].join("\n");

function composerTextbox(page: Page) {
  return page.locator("textarea:visible").last();
}

async function selectSubstringInAssistantMessage(page: Page, targetText: string): Promise<void> {
  const selected = await page.evaluate((needle) => {
    const containers = Array.from(
      document.querySelectorAll<HTMLElement>('[data-testid="assistant-message"]'),
    );
    for (let i = containers.length - 1; i >= 0; i -= 1) {
      const container = containers[i]!;
      const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
      let node = walker.nextNode();
      while (node) {
        const value = node.textContent ?? "";
        const offset = value.indexOf(needle);
        if (offset !== -1) {
          const range = document.createRange();
          range.setStart(node, offset);
          range.setEnd(node, offset + needle.length);
          const selection = window.getSelection();
          selection?.removeAllRanges();
          selection?.addRange(range);
          document.dispatchEvent(new Event("selectionchange"));
          document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
          return selection?.toString() ?? "";
        }
        node = walker.nextNode();
      }
    }
    return "";
  }, targetText);

  expect(selected).toBe(targetText);
}

async function assertNoHorizontalOverflowAndAlignedTray(page: Page): Promise<void> {
  const layout = await page.evaluate(() => {
    const docOverflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
    const tray = document.querySelector<HTMLElement>('[data-testid="composer-quote-tray"]');
    const trayRect = tray?.getBoundingClientRect() ?? null;
    const cards = Array.from(
      document.querySelectorAll<HTMLElement>(
        '[data-testid="composer-quote-item"], [data-testid="composer-comment-item"]',
      ),
    ).map((el) => el.getBoundingClientRect());
    const popover = document.querySelector<HTMLElement>('[data-testid="chat-selection-popover"]');
    const popoverRect = popover?.getBoundingClientRect() ?? null;

    return {
      viewportWidth: window.innerWidth,
      docOverflow,
      trayRect: trayRect
        ? {
            left: trayRect.left,
            right: trayRect.right,
            height: trayRect.height,
          }
        : null,
      cards: cards.map((r) => ({ left: r.left, right: r.right })),
      popoverRect: popoverRect
        ? {
            left: popoverRect.left,
            right: popoverRect.right,
            top: popoverRect.top,
            bottom: popoverRect.bottom,
          }
        : null,
    };
  });

  expect(layout.docOverflow).toBeLessThanOrEqual(2);
  if (layout.trayRect) {
    expect(layout.trayRect.height).toBeLessThanOrEqual(204);
    expect(layout.trayRect.left).toBeGreaterThanOrEqual(0);
    expect(layout.trayRect.right).toBeLessThanOrEqual(layout.viewportWidth + 1);
    for (const card of layout.cards) {
      expect(card.left).toBeGreaterThanOrEqual(layout.trayRect.left - 2);
      expect(card.right).toBeLessThanOrEqual(layout.trayRect.right + 2);
    }
  }
  if (layout.popoverRect) {
    expect(layout.popoverRect.left).toBeGreaterThanOrEqual(0);
    expect(layout.popoverRect.right).toBeLessThanOrEqual(layout.viewportWidth + 1);
    expect(layout.popoverRect.top).toBeGreaterThanOrEqual(0);
  }
}

test.describe("Chat quotes, inline selection comments, multi-quote & comment stack", () => {
  test.describe.configure({ timeout: 180_000 });

  test("supports multi-quote stack, selection comment with IME, intact selection copy, draft isolation/persistence, and structured rendering", async ({
    page,
    context,
  }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.setViewportSize(WIDE_VIEWPORT);

    const sessionA = await seedMockAgentWorkspace({
      repoPrefix: "chat-quotes-a-",
      title: "Quotes Workspace A",
      featureValues: {
        mockAssistantResponse: RICH_ASSISTANT_RESPONSE,
      },
    });
    const sessionB = await seedMockAgentWorkspace({
      repoPrefix: "chat-quotes-b-",
      title: "Quotes Workspace B",
      featureValues: {
        mockAssistantResponse: "Workspace B isolated assistant reply for draft isolation check.",
      },
    });

    try {
      await sessionA.client.sendAgentMessage(
        sessionA.agentId,
        "First user message to quote in workspace A.",
      );
      await sessionA.client.waitForFinish(sessionA.agentId, 30_000);

      await sessionA.client.sendAgentMessage(
        sessionA.agentId,
        "Second user message to build a multi-quote stack.",
      );
      await sessionA.client.waitForFinish(sessionA.agentId, 30_000);

      await sessionB.client.sendAgentMessage(
        sessionB.agentId,
        "Message inside isolated workspace B.",
      );
      await sessionB.client.waitForFinish(sessionB.agentId, 30_000);

      await openAgentRoute(page, sessionA);
      await awaitAssistantMessage(page);

      // Regular workspace keeps Fork menu and adds Quote button on assistant turns.
      await expect(page.getByTestId("assistant-fork-menu-trigger").last()).toBeVisible();
      await expect(page.getByTestId("assistant-message-quote-button").last()).toBeVisible();

      // 1. Quote assistant turn.
      await page.getByTestId("assistant-message-quote-button").last().click();
      await expect(page.getByTestId("composer-quote-tray")).toBeVisible();
      await expect(page.getByTestId("composer-quote-item")).toHaveCount(1);

      // 2. Hover user message bubble and quote it to stack a second whole-message quote.
      const firstUserMsg = page
        .getByTestId("user-message")
        .filter({ hasText: "First user message to quote in workspace A." })
        .first();
      await firstUserMsg.getByText("First user message to quote in workspace A.").hover();
      await firstUserMsg.getByTestId("user-message-quote-button").click();
      await expect(page.getByTestId("composer-quote-item")).toHaveCount(2);

      // 3. Highlight text in assistant message -> popover appears AND native selection copy remains intact.
      const copyTarget = "Multi-quote stack";
      await selectSubstringInAssistantMessage(page, copyTarget);
      await expect(page.getByTestId("chat-selection-popover")).toBeVisible();
      await expect(page.getByTestId("selection-popover-comment")).toBeVisible();
      await expect(page.getByTestId("selection-popover-quote")).toBeVisible();

      // Trigger browser copy event without clicking popover: assistant-selection-copy must still copy the selected markdown.
      const copiedText = await page.evaluate(() => {
        const dt = new DataTransfer();
        const event = new ClipboardEvent("copy", {
          bubbles: true,
          cancelable: true,
          clipboardData: dt,
        });
        const activeTarget = window.getSelection()?.anchorNode?.parentElement ?? document.body;
        activeTarget.dispatchEvent(event);
        return dt.getData("text/plain") || window.getSelection()?.toString() || "";
      });
      expect(copiedText).toContain("Multi-quote stack");

      // 4. Click "Comment" on selection popover -> inline comment card opens & respects Chinese IME composition.
      await page.getByTestId("selection-popover-comment").click();
      await expect(page.getByTestId("composer-comment-item")).toHaveCount(1);
      const commentInput = page.getByTestId("composer-comment-input-1");
      await expect(commentInput).toBeFocused();

      // Simulate CJK IME composition Enter: must NOT commit early.
      await commentInput.evaluate((el) => {
        el.dispatchEvent(
          new CompositionEvent("compositionstart", { bubbles: true, data: "zhongwen" }),
        );
        el.dispatchEvent(
          new KeyboardEvent("keydown", {
            key: "Enter",
            bubbles: true,
            cancelable: true,
            isComposing: true,
          }),
        );
      });
      await expect(commentInput).toBeVisible();

      await commentInput.evaluate((el) => {
        el.dispatchEvent(
          new CompositionEvent("compositionend", { bubbles: true, data: "中文批注" }),
        );
      });
      await commentInput.fill("请确认这段引用逻辑在窄屏下不会溢出");
      await commentInput.press("Enter");
      await expect(page.getByTestId("composer-comment-preview-1")).toContainText(
        "请确认这段引用逻辑在窄屏下不会溢出",
      );

      // 5. Add two more selection quotes to verify bounded height + scrollability + no overflow.
      await selectSubstringInAssistantMessage(page, "IME safe editing");
      await page.getByTestId("selection-popover-quote").click();
      await selectSubstringInAssistantMessage(page, "Selection copy intact");
      await page.getByTestId("selection-popover-quote").click();

      await expect(page.getByTestId("composer-quote-item")).toHaveCount(4);
      await assertNoHorizontalOverflowAndAlignedTray(page);

      const scrollMetrics = await page.evaluate(() => {
        const scroller = document.querySelector<HTMLElement>(
          '[data-testid="composer-quote-tray-scroll"]',
        );
        return scroller
          ? {
              clientHeight: scroller.clientHeight,
              scrollHeight: scroller.scrollHeight,
            }
          : null;
      });
      expect(scrollMetrics).not.toBeNull();
      expect(scrollMetrics!.clientHeight).toBeLessThanOrEqual(200);
      expect(scrollMetrics!.scrollHeight).toBeGreaterThan(scrollMetrics!.clientHeight);

      // 6. Remove a single item from the stack.
      const removeButtons = page.locator('[data-testid^="composer-quote-remove-"]');
      await removeButtons.first().click();
      await expect(page.getByTestId("composer-quote-item")).toHaveCount(3);
      await expect(page.getByTestId("composer-comment-item")).toHaveCount(1);

      // 7. Cross-draft isolation + persistence across reload.
      await openAgentRoute(page, sessionB);
      await awaitAssistantMessage(page);
      await expect(page.getByTestId("composer-quote-tray")).toHaveCount(0);

      await page.getByTestId("assistant-message-quote-button").last().click();
      await expect(page.getByTestId("composer-quote-item")).toHaveCount(1);

      // Navigate back to session A and reload page: session A's quote+comment stack must persist independently.
      await openAgentRoute(page, sessionA);
      await page.reload({ waitUntil: "domcontentloaded" });
      await awaitAssistantMessage(page);
      await expect(page.getByTestId("composer-quote-tray")).toBeVisible();
      await expect(page.getByTestId("composer-quote-item")).toHaveCount(3);
      await expect(page.getByTestId("composer-comment-item")).toHaveCount(1);

      // 8. Submit composed message with quotes + comment -> tray clears and sent bubble renders structured blocks.
      const input = composerTextbox(page);
      await input.fill("综合以上引用与划词批注，请给出一版重构方案。");
      await input.press("Enter");

      await expect(page.getByTestId("composer-quote-tray")).toHaveCount(0);
      await sessionA.client.waitForFinish(sessionA.agentId, 30_000);

      const latestUserMessage = page.getByTestId("user-message").last();
      await expect(latestUserMessage.getByTestId("sent-quote-stack")).toBeVisible();
      await expect(latestUserMessage.getByTestId("sent-quote-block")).toHaveCount(3);
      await expect(latestUserMessage.getByTestId("sent-comment-block")).toHaveCount(1);
      await expect(latestUserMessage).toContainText("请确认这段引用逻辑在窄屏下不会溢出");
      await expect(latestUserMessage).toContainText("综合以上引用与划词批注，请给出一版重构方案。");
    } finally {
      await Promise.allSettled([sessionA.cleanup(), sessionB.cleanup()]);
    }
  });
});
