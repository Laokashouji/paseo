import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useMemo, useRef, type CSSProperties, type ReactNode } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { preloadMarkdownParser } from "react-native-enriched-markdown";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ToastApiProvider } from "@/contexts/toast-api-context";
import { i18n } from "@/i18n/i18next";
import { MarkdownRenderer } from "./renderer";
import { useMarkdownBreakoutWidthVar } from "./table-breakout";
import { computeTableColumnRule, estimateLineDisplayEm } from "./table-block.web";

const SIX_COLUMN_REVIEW_TABLE = [
  "| 编号 | 页面与位置 | 问题类型 | App 现状 | Web / 真实口径 | 建议动作 |",
  "| --- | --- | --- | --- | --- | --- |",
  "| 1 | 章节试读页 [`IpChapterReaderPage.kt`](src/IpChapterReaderPage.kt) | 自造虚假文案 | - 4 条文末提示均写着「申请通过后可查看完整原著」 | - Web 与 App 均无「审批通过后解锁完整原著」能力，试读上限固定为前 18 章或 7000 字<br>- 详情页仅写「短故事最多试读前 7000 字 / 最多可试读前 18 章」 | 删掉「申请通过后可查看完整原著」，改为与详情页一致的客观上限提示 |",
  "| 2 | 章节试读页 `IpChapterReaderPage.kt` | 自造 UI 文案 | - 除平铺水印外，每章正文顶部又插了一行「本内容仅供授权编剧试读评估，请勿截图、录屏或外传原著内容。」 | - Web 试读页只有平铺水印（「仅限个人使用，请勿外传」），没有这段正文上方提示 | 删除正文顶部的自造声明，仅保留平铺水印 |",
].join("\n");

const TWO_COLUMN_TABLE = [
  "| 字段 | 说明 |",
  "| --- | --- |",
  "| `contentWidth` | 控制聊天消息正文容器的默认阅读宽度，支持默认 820px、宽屏 1200px 和铺满可用区域三种预设 |",
].join("\n");

const SHORT_THREE_COLUMN_TABLE = [
  "| ID | 状态 | 备注 |",
  "| --- | --- | --- |",
  "| 1 | 完成 | 正常 |",
].join("\n");

const QUOTED_WIDE_TABLE = SIX_COLUMN_REVIEW_TABLE.split("\n")
  .map((line) => `> ${line}`)
  .join("\n");

const toast = { show: () => () => {}, copied: () => {}, error: () => {} };
const queryClient = new QueryClient();

let root: Root;
let container: HTMLDivElement;

const ROWS_HOST_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  width: "100%",
};

function ReadingPaneFixture({
  paneWidth,
  readingWidth = 820,
  children,
}: {
  paneWidth: number;
  readingWidth?: number;
  children: ReactNode;
}) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  useMarkdownBreakoutWidthVar(hostRef, { horizontalInset: 16 });
  const paneStyle = useMemo<CSSProperties>(
    () => ({
      width: paneWidth,
      paddingLeft: 16,
      paddingRight: 16,
      boxSizing: "border-box",
      overflowX: "hidden",
    }),
    [paneWidth],
  );
  const readingColumnStyle = useMemo<CSSProperties>(
    () => ({
      width: "100%",
      maxWidth: readingWidth,
      alignSelf: "center",
      paddingLeft: 8,
      paddingRight: 8,
      boxSizing: "border-box",
    }),
    [readingWidth],
  );
  return (
    <QueryClientProvider client={queryClient}>
      <I18nextProvider i18n={i18n}>
        <ToastApiProvider api={toast}>
          <div data-testid="pane" style={paneStyle}>
            <div ref={hostRef} data-testid="rows-host" style={ROWS_HOST_STYLE}>
              <div data-testid="reading-column" style={readingColumnStyle}>
                {children}
              </div>
            </div>
          </div>
        </ToastApiProvider>
      </I18nextProvider>
    </QueryClientProvider>
  );
}

beforeEach(async () => {
  await i18n.changeLanguage("en");
  await preloadMarkdownParser();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  flushSync(() => root.unmount());
  container.remove();
});

describe("web Markdown table readability and wide breakout", () => {
  it("estimates CJK and Latin line display widths accurately", () => {
    expect(estimateLineDisplayEm("编号")).toBeCloseTo(2, 2);
    expect(estimateLineDisplayEm("自造虚假文案")).toBeCloseTo(6, 2);
    expect(estimateLineDisplayEm("IpChapterReaderPage.kt", true)).toBeGreaterThan(12);

    const shortIdCol = computeTableColumnRule({
      headerEm: 2,
      maxBodyEm: 0.56,
      colCount: 6,
      fontSize: 15,
    });
    expect(shortIdCol.headerNoWrap).toBe(true);
    expect(shortIdCol.minWidthPx).toBeGreaterThanOrEqual(60);
    expect(shortIdCol.minWidthPx).toBeLessThan(90);

    const shortTypeCol = computeTableColumnRule({
      headerEm: 4,
      maxBodyEm: 6.1,
      colCount: 6,
      fontSize: 15,
    });
    expect(shortTypeCol.headerNoWrap).toBe(true);
    expect(shortTypeCol.minWidthPx).toBeGreaterThanOrEqual(120);

    const proseCol = computeTableColumnRule({
      headerEm: 4,
      maxBodyEm: 30,
      colCount: 6,
      fontSize: 15,
    });
    expect(proseCol.minWidthPx).toBe(180);
  });

  it("expands a wide 6-column table into blank margins and keeps links and short columns readable", async () => {
    flushSync(() => {
      root.render(
        <ReadingPaneFixture paneWidth={1500}>
          <MarkdownRenderer text={SIX_COLUMN_REVIEW_TABLE} allowTableBreakout />
        </ReadingPaneFixture>,
      );
    });

    await expect.poll(() => container.querySelectorAll("table thead th").length).toBe(6);

    const pane = container.querySelector<HTMLElement>('[data-testid="pane"]')!;
    const readingColumn = container.querySelector<HTMLElement>('[data-testid="reading-column"]')!;
    const wrapper = container.querySelector<HTMLElement>('[data-paseo-table-breakout="true"]')!;
    const table = container.querySelector<HTMLTableElement>("table")!;
    const headers = Array.from(table.querySelectorAll<HTMLTableCellElement>("thead th"));
    const firstRowCells = Array.from(
      table.querySelectorAll<HTMLTableCellElement>("tbody tr:first-child td"),
    );

    expect(wrapper).toBeTruthy();
    const paneRect = pane.getBoundingClientRect();
    const readingRect = readingColumn.getBoundingClientRect();
    const wrapperRect = wrapper.getBoundingClientRect();

    // Breaks out well beyond the 820px reading column while staying within the pane gutters.
    expect(wrapperRect.width).toBeGreaterThan(readingRect.width + 200);
    expect(wrapperRect.left).toBeGreaterThanOrEqual(paneRect.left + 16);
    expect(wrapperRect.right).toBeLessThanOrEqual(paneRect.right - 16);

    // Centered symmetrically around the reading column.
    const readingCenter = (readingRect.left + readingRect.right) / 2;
    const wrapperCenter = (wrapperRect.left + wrapperRect.right) / 2;
    expect(Math.abs(wrapperCenter - readingCenter)).toBeLessThanOrEqual(2);

    // Short headers stay single-line and readable.
    for (const th of headers) {
      expect(th.style.whiteSpace).toBe("nowrap");
      expect(th.getBoundingClientRect().height).toBeLessThan(50);
    }

    // Column 2 (file link) and Column 3 (short CJK label) are not crushed into narrow slivers.
    const fileLink = firstRowCells[1]!.querySelector("a");
    expect(fileLink).toBeTruthy();
    expect(window.getComputedStyle(fileLink!).overflowWrap).toBe("break-word");
    expect(firstRowCells[1]!.getBoundingClientRect().width).toBeGreaterThanOrEqual(160);
    expect(firstRowCells[2]!.getBoundingClientRect().width).toBeGreaterThanOrEqual(110);
  });

  it("scrolls horizontally instead of crushing columns when the pane is narrow", async () => {
    flushSync(() => {
      root.render(
        <ReadingPaneFixture paneWidth={820}>
          <MarkdownRenderer text={SIX_COLUMN_REVIEW_TABLE} allowTableBreakout />
        </ReadingPaneFixture>,
      );
    });

    await expect.poll(() => container.querySelectorAll("table thead th").length).toBe(6);

    const readingColumn = container.querySelector<HTMLElement>('[data-testid="reading-column"]')!;
    const table = container.querySelector<HTMLTableElement>("table")!;
    const wrapper = table.parentElement!;

    expect(wrapper.getBoundingClientRect().width).toBeLessThanOrEqual(
      readingColumn.getBoundingClientRect().width,
    );
    expect(table.getBoundingClientRect().width).toBeGreaterThan(wrapper.clientWidth);
    expect(wrapper.scrollWidth).toBeGreaterThan(wrapper.clientWidth);
  });

  it("keeps 2-column tables and short 3-column tables aligned with the reading column", async () => {
    flushSync(() => {
      root.render(
        <ReadingPaneFixture paneWidth={1500}>
          <MarkdownRenderer
            text={`${TWO_COLUMN_TABLE}\n\n${SHORT_THREE_COLUMN_TABLE}`}
            allowTableBreakout
          />
        </ReadingPaneFixture>,
      );
    });

    await expect.poll(() => container.querySelectorAll("table").length).toBe(2);

    const readingColumn = container.querySelector<HTMLElement>('[data-testid="reading-column"]')!;
    const expectedWidth = readingColumn.getBoundingClientRect().width - 16;
    const tables = Array.from(container.querySelectorAll<HTMLTableElement>("table"));

    // 2-column table never breaks out.
    expect(tables[0]!.parentElement?.hasAttribute("data-paseo-table-breakout")).toBe(false);
    expect(
      Math.abs(tables[0]!.parentElement!.getBoundingClientRect().width - expectedWidth),
    ).toBeLessThanOrEqual(2);

    // Short 3-column table has breakout enabled, yet its natural width fits in the reading column.
    expect(
      Math.abs(tables[1]!.parentElement!.getBoundingClientRect().width - expectedWidth),
    ).toBeLessThanOrEqual(2);
  });

  it("never breaks out tables nested inside blockquotes or when allowTableBreakout is false", async () => {
    flushSync(() => {
      root.render(
        <ReadingPaneFixture paneWidth={1500}>
          <MarkdownRenderer text={QUOTED_WIDE_TABLE} allowTableBreakout />
          <MarkdownRenderer text={SIX_COLUMN_REVIEW_TABLE} />
        </ReadingPaneFixture>,
      );
    });

    await expect.poll(() => container.querySelectorAll("table").length).toBe(2);

    const readingColumn = container.querySelector<HTMLElement>('[data-testid="reading-column"]')!;
    const readingRect = readingColumn.getBoundingClientRect();
    const blockquote = container.querySelector<HTMLElement>("blockquote")!;
    const tables = Array.from(container.querySelectorAll<HTMLTableElement>("table"));

    expect(tables[0]!.parentElement?.hasAttribute("data-paseo-table-breakout")).toBe(false);
    expect(tables[0]!.parentElement!.getBoundingClientRect().right).toBeLessThanOrEqual(
      blockquote.getBoundingClientRect().right + 1,
    );

    expect(tables[1]!.parentElement?.hasAttribute("data-paseo-table-breakout")).toBe(false);
    expect(tables[1]!.parentElement!.getBoundingClientRect().width).toBeLessThanOrEqual(
      readingRect.width,
    );
  });
});
