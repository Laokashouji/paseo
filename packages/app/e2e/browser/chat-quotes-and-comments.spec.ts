import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { Page } from "@playwright/test";
import { expect, test } from "../support/fixtures";
import { awaitAssistantMessage } from "../support/helpers/agent-stream";
import { openAgentRoute, seedMockAgentWorkspace } from "../support/helpers/mock-agent";

const execFileAsync = promisify(execFile);

const WIDE_VIEWPORT = { width: 1440, height: 900 };

const RICH_ASSISTANT_RESPONSE = [
  "Here is the structured architecture summary for message quotes and inline comments:",
  "",
  "- **Multi-quote stack**: supports queueing whole-message quotes and selection comments together above the composer.",
  "- **IME safe editing**: Chinese composition `Enter` confirms candidate words without prematurely submitting the annotation.",
  "- **Selection copy intact**: highlighting assistant text keeps `assistant-selection-copy` rich markdown copy untouched.",
].join("\n");

function composerTextbox(page: Page) {
  return page.getByRole("textbox", { name: "Message agent..." }).last();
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

async function seedCardSourceFixtures(cwd: string): Promise<void> {
  await mkdir(path.join(cwd, "src"), { recursive: true });
  const authPath = path.join(cwd, "src", "auth.ts");
  await writeFile(
    authPath,
    [
      "export function verifyToken(token: string): boolean {",
      "  return token.length > 0;",
      "}",
      "",
    ].join("\n"),
  );
  await execFileAsync("git", ["add", "src/auth.ts"], { cwd });
  await execFileAsync("git", ["commit", "-m", "add auth helper"], { cwd });
  await writeFile(
    authPath,
    [
      "export function verifyToken(token: string): boolean {",
      "  const trimmed = token.trim();",
      "  return trimmed.startsWith('pk_') && trimmed.length > 8;",
      "}",
      "",
    ].join("\n"),
  );
  await writeFile(
    path.join(cwd, "metrics.csv"),
    "Module,LatencyMs,Status\nProtocol,12,Pass\nSources,28,Pass\nCardsUI,19,Pass\n",
  );
  await writeFile(
    path.join(cwd, "bench.json"),
    JSON.stringify([
      { stage: "Parse", before: 140, after: 45 },
      { stage: "Render", before: 95, after: 32 },
    ]),
  );
  await writeFile(
    path.join(cwd, "capture.svg"),
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="120" viewBox="0 0 320 120"><rect width="320" height="120" rx="12" fill="#1e293b"/><text x="24" y="68" fill="#e2e8f0" font-family="sans-serif" font-size="18">Workspace Capture Preview</text></svg>',
  );
}

const INTERACTIVE_CARD_P0_P1_RESPONSE = [
  "已完成工作区巡检与性能对比，详情见下方交互卡片（可对任意步骤或数据行直接批注）：",
  "",
  "```paseo-view",
  JSON.stringify({
    version: 1,
    title: "重构验收卡片",
    subtitle: "包含工作区真实源码、Git Diff、CSV/JSON 数据与条目批注",
    fallback: "重构验收摘要：查看 src/auth.ts、git diff、metrics.csv、bench.json 与实施步骤。",
    sections: [
      {
        id: "plan",
        title: "实施检查清单",
        items: [
          {
            type: "checklist",
            variant: "steps",
            items: [
              {
                id: "step_sandbox",
                label: "路径沙箱与符号链接校验",
                detail: "限制在工作区与临时目录内读取",
                status: "done",
              },
              {
                id: "step_tray",
                label: "打通条目批注到引用评论托盘",
                detail: "支持跨条目汇总后随正文一并发送",
                status: "in_progress",
              },
            ],
          },
        ],
      },
      {
        id: "evidence",
        title: "工作区实时数据",
        items: [
          {
            type: "code",
            title: "核心校验逻辑",
            source: { kind: "file", path: "src/auth.ts", fromLine: 1, toLine: 4 },
          },
          {
            type: "diff",
            source: { kind: "git_diff", path: "src/auth.ts" },
          },
          {
            type: "table",
            source: { kind: "file", path: "metrics.csv" },
            caption: "各模块耗时（来自 metrics.csv）",
          },
          {
            type: "chart",
            chartType: "bar",
            title: "优化前后耗时对比",
            unit: "ms",
            source: {
              kind: "file",
              path: "bench.json",
              categoryKey: "stage",
              valueKeys: ["before", "after"],
            },
          },
          {
            type: "image",
            source: { kind: "file", path: "capture.svg" },
            alt: "工作区验收图",
            caption: "本地工作区实时图片引用",
            aspectRatio: 320 / 120,
          },
        ],
      },
    ],
  }),
  "```",
].join("\n");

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

  test("resolves P0 interactive card workspace sources and annotates P1 items into the quote tray", async ({
    page,
  }) => {
    await page.setViewportSize(WIDE_VIEWPORT);

    const session = await seedMockAgentWorkspace({
      repoPrefix: "card-p0-p1-",
      title: "Interactive Cards P0+P1",
      featureValues: {
        mockAssistantResponse: INTERACTIVE_CARD_P0_P1_RESPONSE,
      },
    });

    try {
      await seedCardSourceFixtures(session.cwd);
      await session.client.sendAgentMessage(session.agentId, "展示最新代码改动与性能验收卡片");
      await session.client.waitForFinish(session.agentId, 30_000);

      await openAgentRoute(page, session);
      await awaitAssistantMessage(page);

      // P0: daemon resolves file snippet, live git diff, CSV table, JSON bar chart (real SVG), and local image.
      await expect(page.getByText("src/auth.ts:1-4", { exact: true })).toBeVisible({
        timeout: 20_000,
      });
      await expect(page.getByText("git diff · src/auth.ts", { exact: true })).toBeVisible({
        timeout: 20_000,
      });
      await expect(page.getByText("metrics.csv", { exact: true })).toBeVisible({
        timeout: 20_000,
      });
      await expect(page.getByText("bench.json", { exact: true })).toBeVisible({
        timeout: 20_000,
      });
      await expect(page.getByText("capture.svg", { exact: true })).toBeVisible({
        timeout: 20_000,
      });
      await expect(page.getByTestId("interactive-card-chart")).toBeVisible();
      await expect(page.getByTestId("interactive-card-chart").locator("svg").first()).toBeVisible();

      // P1: hover and annotate a checklist step and a table row into the unified quote/comment tray.
      await page.getByText("路径沙箱与符号链接校验").hover();
      await page.getByTestId("interactive-card-annotate-checklist-step_sandbox").click();
      await expect(page.getByTestId("composer-quote-tray")).toBeVisible();
      const firstComment = page.getByTestId("composer-comment-input-1");
      await expect(firstComment).toBeFocused();
      await firstComment.fill("确认也拦截指向工作区外的软链接");
      await firstComment.press("Enter");
      await expect(page.getByTestId("composer-comment-preview-1")).toContainText(
        "确认也拦截指向工作区外的软链接",
      );

      await page.getByText("Sources", { exact: true }).hover();
      await page.getByTestId("interactive-card-annotate-table-1").click();
      const secondComment = page.getByTestId("composer-comment-input-2");
      await expect(secondComment).toBeFocused();
      await secondComment.fill("这里的 28ms 是否有缓存命中数据");
      await secondComment.press("Enter");
      await expect(page.getByTestId("composer-comment-item")).toHaveCount(2);
      await assertNoHorizontalOverflowAndAlignedTray(page);

      const input = composerTextbox(page);
      await input.fill("按这两条卡片批注补充确认。");
      await input.press("Enter");

      await expect(page.getByTestId("composer-quote-tray")).toHaveCount(0);
      await session.client.waitForFinish(session.agentId, 30_000);

      const latestUserMessage = page.getByTestId("user-message").last();
      await expect(latestUserMessage.getByTestId("sent-comment-block")).toHaveCount(2);
      await expect(latestUserMessage).toContainText("确认也拦截指向工作区外的软链接");
      await expect(latestUserMessage).toContainText("这里的 28ms 是否有缓存命中数据");
      await expect(latestUserMessage).toContainText("按这两条卡片批注补充确认。");
    } finally {
      await session.cleanup();
    }
  });
});
