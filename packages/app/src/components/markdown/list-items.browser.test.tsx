import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { I18nextProvider } from "react-i18next";
import { preloadMarkdownParser } from "react-native-enriched-markdown";
import { afterEach, beforeEach, expect, it } from "vitest";
import { ToastApiProvider } from "@/contexts/toast-api-context";
import { i18n } from "@/i18n/i18next";
import { MarkdownRenderer } from "./renderer";

let root: Root;
let container: HTMLDivElement;

const toast = { show: () => () => {}, copied: () => {}, error: () => {} };
const queryClient = new QueryClient();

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

function render(text: string) {
  flushSync(() => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <I18nextProvider i18n={i18n}>
          <ToastApiProvider api={toast}>
            <MarkdownRenderer text={text} />
          </ToastApiProvider>
        </I18nextProvider>
      </QueryClientProvider>,
    );
  });
}

/** The item's lines as the reader sees them, top to bottom. */
function linesOf(item: Element): string[] {
  return (item as HTMLElement).innerText
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

it("keeps a paragraph after a nested list below that list, on its own line", async () => {
  render(
    [
      "1. **Which way?** (Compared on the page.)",
      "   - **a)** First option.",
      "   - **b)** Second option.",
      "",
      "   RECOMMENDATION: **a**, because it is simpler.",
      "",
      "2. **Next question?** More text.",
    ].join("\n"),
  );

  const item = container.querySelector("ol > li");
  expect(item).not.toBeNull();
  expect(linesOf(item!)).toEqual([
    "Which way? (Compared on the page.)",
    "a) First option.",
    "b) Second option.",
    "RECOMMENDATION: a, because it is simpler.",
  ]);
});

it("puts each paragraph of a list item on its own line", async () => {
  render(["- First paragraph.", "", "  Second paragraph."].join("\n"));

  const item = container.querySelector("ul > li");
  expect(linesOf(item!)).toEqual(["First paragraph.", "Second paragraph."]);
});

it("keeps a one-paragraph item and its marker on one line", async () => {
  render(["1. Only line.", "2. Another."].join("\n"));

  const items = container.querySelectorAll("ol > li");
  expect(Array.from(items, (item) => linesOf(item))).toEqual([["Only line."], ["Another."]]);
  expect(items[0]!.querySelector("p")).toBeNull();
});

it("cycles nested ordered list marker styles across decimal, lower-alpha, and lower-roman", async () => {
  render(
    [
      "1. Level 1",
      "   1. Level 2",
      "      1. Level 3",
      "         1. Level 4",
      "      - Bullet inside level 2",
      "   - Mid bullet",
      "     1. Ordered under ordered via bullet",
      "- Top bullet",
      "  1. First ordered inside bullet",
    ].join("\n"),
  );

  const level1 = container.querySelector(".enrm-text > ol") as HTMLElement | null;
  const level2 = level1?.querySelector(":scope > li > ol") as HTMLElement | null;
  const level3 = level2?.querySelector(":scope > li > ol") as HTMLElement | null;
  const level4 = level3?.querySelector(":scope > li > ol") as HTMLElement | null;
  const bulletInsideLevel2 = level2?.querySelector(":scope > li > ul") as HTMLElement | null;
  const orderedViaBullet = level1?.querySelector(
    ":scope > li > ul > li > ol",
  ) as HTMLElement | null;
  const orderedInsideTopBullet = container.querySelector(
    ".enrm-text > ul > li > ol",
  ) as HTMLElement | null;

  expect(getComputedStyle(level1!).listStyleType).toBe("decimal");
  expect(getComputedStyle(level2!).listStyleType).toBe("lower-alpha");
  expect(getComputedStyle(level3!).listStyleType).toBe("lower-roman");
  expect(getComputedStyle(level4!).listStyleType).toBe("decimal");
  expect(getComputedStyle(orderedViaBullet!).listStyleType).toBe("lower-alpha");
  expect(getComputedStyle(orderedInsideTopBullet!).listStyleType).toBe("decimal");
  expect(getComputedStyle(bulletInsideLevel2!).listStyleType).not.toBe("lower-alpha");
  expect(getComputedStyle(bulletInsideLevel2!).listStyleType).not.toBe("decimal");
});

it.each([
  ["ltr", "normal"],
  ["rtl", "embed"],
])("keeps inline code left-to-right in a %s list", (direction, embedding) => {
  container.dir = direction;
  render("- `config.json`");
  const code = container.querySelector("li code")!;
  const style = getComputedStyle(code);
  expect(style.direction).toBe("ltr");
  expect(style.unicodeBidi).toBe(embedding);
});
