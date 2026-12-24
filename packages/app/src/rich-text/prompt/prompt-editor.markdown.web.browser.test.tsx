import { act } from "react";
import { userEvent } from "vitest/browser";
import { afterEach, describe, expect, it, vi } from "vitest";
import { composerMarkdownTheme } from "@/composer/input/markdown-theme";
import { createPromptTokenizer } from "@/composer/prompt-tokens";
import { renderPromptToken } from "@/composer/token-pill";
import { darkTheme, lightTheme } from "@/styles/theme";
import { createAssistantMarkdownParser } from "@/utils/assistant-markdown-parser";
import {
  cleanUpMountedEditors,
  commitComposition,
  composeText,
  focusEditor,
  type MountedEditor,
  mountEditor,
  onCleanup,
  UNDO,
  waitForFrames,
} from "./prompt-editor.browser-support";

// Live Preview Markdown inside the web PromptEditor (ProseMirror + PromptMarkdown bridge).

afterEach(cleanUpMountedEditors);

const DARK_MARKDOWN_THEME = composerMarkdownTheme(darkTheme);
const LIGHT_MARKDOWN_THEME = composerMarkdownTheme(lightTheme);

function mountMarkdownEditor(
  initial: Parameters<typeof mountEditor>[0] = {},
  containerStyle?: Partial<CSSStyleDeclaration>,
): MountedEditor {
  return mountEditor(
    {
      markdownTheme: DARK_MARKDOWN_THEME,
      maxHeight: 320,
      ...initial,
    },
    { width: "520px", ...containerStyle },
  );
}

async function expectText(mounted: MountedEditor, text: string) {
  await expect.poll(() => mounted.handle().getText()).toBe(text);
}

function clipboardEvent(element: HTMLElement, type: "copy" | "cut") {
  const event = new ClipboardEvent(type, {
    clipboardData: new DataTransfer(),
    bubbles: true,
    cancelable: true,
  });
  act(() => {
    element.dispatchEvent(event);
  });
  return event;
}

/** Visible text of a paragraph or inline element, ignoring visually collapsed Markdown markers. */
function visibleText(root: Element | null): string {
  if (!root) return "";
  let out = "";
  const walk = (node: Node) => {
    if (node.nodeType === Node.TEXT_NODE) {
      out += node.textContent ?? "";
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node as HTMLElement;
    if (el.hasAttribute("data-markdown-boundary")) return;
    if (el.style.width === "0px" && el.style.height === "0px" && el.style.overflow === "hidden") {
      return;
    }
    for (const child of el.childNodes) walk(child);
  };
  walk(root);
  return out;
}

describe("PromptEditor Markdown Live Preview (web)", () => {
  it("renders Live Preview formatting and hides raw markers while preserving raw Markdown text", async () => {
    const sample = [
      "# Main Heading",
      "## Sub Heading",
      "**bold** *italic* ~~strike~~ `inline()` [docs](https://example.com)",
      "> quoted thought",
      "- bullet item",
      "  - nested bullet",
      "1. ordered item",
      "- [x] completed task",
      "---",
      "```ts",
      "const count = 42;",
      "```",
    ].join("\n");

    const mounted = mountMarkdownEditor({ initialText: sample, maxHeight: 480 });
    const editor = mounted.editor();
    await waitForFrames(2);

    expect(mounted.handle().getText()).toBe(sample);

    const h1 = editor.querySelector<HTMLElement>(".cm-line.cm-md-h1");
    const h2 = editor.querySelector<HTMLElement>(".cm-line.cm-md-h2");
    const strong = editor.querySelector<HTMLElement>(".cm-md-strong");
    const em = editor.querySelector<HTMLElement>(".cm-md-em");
    const strike = editor.querySelector<HTMLElement>(".cm-md-strike");
    const inlineCode = editor.querySelector<HTMLElement>(".cm-md-inline-code");
    const blockquote = editor.querySelector<HTMLElement>(".cm-line.cm-md-blockquote-line");
    const bulletWidgets = editor.querySelectorAll(".cm-md-bullet-widget");
    const orderedWidget = editor.querySelector<HTMLElement>(".cm-md-ordered-widget");
    const taskCheckbox = editor.querySelector<HTMLElement>(".cm-md-task-checkbox");
    const hrBar = editor.querySelector<HTMLElement>(".cm-md-hr-bar");
    const link = editor.querySelector<HTMLElement>(".cm-md-link-live");
    const langBadge = editor.querySelector<HTMLElement>(".cm-md-code-lang-badge");
    const codeLines = editor.querySelectorAll(".cm-line.cm-md-codeblock-line");
    const firstCodeLine = editor.querySelector(".cm-line.cm-md-codeblock-first");
    const lastCodeLine = editor.querySelector(".cm-line.cm-md-codeblock-last");

    expect(visibleText(h1)).toBe("Main Heading");
    expect(visibleText(h2)).toBe("Sub Heading");
    expect(strong?.textContent).toBe("bold");
    expect(em?.textContent).toBe("italic");
    expect(strike?.textContent).toBe("strike");
    expect(inlineCode?.textContent).toBe("inline()");
    expect(visibleText(blockquote)).toBe("quoted thought");
    expect(bulletWidgets.length).toBe(2);
    expect(bulletWidgets[0]?.textContent).toBe("•");
    expect(bulletWidgets[1]?.textContent).toBe("◦");
    expect(orderedWidget?.textContent).toBe("1.");
    expect(taskCheckbox?.getAttribute("aria-checked")).toBe("true");
    expect(hrBar).not.toBeNull();
    expect(link?.textContent).toBe("docs");
    expect(editor.querySelector(".cm-md-url")).toBeNull();
    expect(langBadge?.textContent).toBe("ts");
    expect(codeLines.length).toBe(3);
    expect(firstCodeLine).not.toBeNull();
    expect(lastCodeLine).not.toBeNull();

    const baseFontSize = Number.parseFloat(getComputedStyle(editor).fontSize);
    const h1FontSize = Number.parseFloat(getComputedStyle(h1!).fontSize);
    expect(h1FontSize).toBeGreaterThan(baseFontSize);
    expect(Number.parseInt(getComputedStyle(strong!).fontWeight, 10)).toBeGreaterThanOrEqual(700);
    expect(getComputedStyle(em!).fontStyle).toBe("italic");
    expect(getComputedStyle(inlineCode!).backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
  });

  it("transforms block prefixes and inline syntax immediately upon completing the trigger delimiter", async () => {
    const mounted = mountMarkdownEditor();
    await focusEditor(mounted);
    const editor = mounted.editor();
    const handle = mounted.handle();

    await userEvent.keyboard("-");
    await waitForFrames(1);
    expect(editor.querySelector(".cm-md-bullet-widget")).toBeNull();

    await userEvent.keyboard(" ");
    await expect.poll(() => editor.querySelector(".cm-md-bullet-widget")?.textContent).toBe("•");
    expect(editor.querySelector(".cm-line.cm-md-bullet-line")).not.toBeNull();
    expect(handle.getText()).toBe("- ");

    // Mid-typing "**bold*" should not prematurely hide single-asterisk italic delimiters.
    await userEvent.keyboard("**bold*");
    await waitForFrames(1);
    expect(Array.from(editor.querySelectorAll(".cm-md-em"), (el) => el.textContent).join("")).toBe(
      "*bold*",
    );

    // Completing the second closing asterisk immediately transforms into clean bold text.
    await userEvent.keyboard("*");
    await expect.poll(() => editor.querySelector(".cm-md-strong")?.textContent).toBe("bold");
    expect(handle.getText()).toBe("- **bold**");

    // Completing inline code immediately hides backticks.
    await userEvent.keyboard(" `code()`");
    await expect.poll(() => editor.querySelector(".cm-md-inline-code")?.textContent).toBe("code()");

    // Typing "### " immediately turns the line into a heading with hashes hidden.
    handle.replaceText("###", { start: 3, end: 3 });
    await waitForFrames(1);
    expect(visibleText(editor.querySelector(".cm-line.cm-md-h3"))).toBe("###");
    await userEvent.keyboard(" ");
    await expect.poll(() => visibleText(editor.querySelector(".cm-line.cm-md-h3"))).toBe("");

    // Typing "> " immediately turns the line into a blockquote with ">" hidden.
    handle.replaceText(">", { start: 1, end: 1 });
    await waitForFrames(1);
    expect(editor.querySelector(".cm-line.cm-md-blockquote-line")).toBeNull();
    await userEvent.keyboard(" ");
    await expect
      .poll(() => visibleText(editor.querySelector(".cm-line.cm-md-blockquote-line")))
      .toBe("");

    // Quoted bullet list renders both blockquote and bullet without overlapping decorations.
    handle.replaceText("> - nested bullet", { start: 17, end: 17 });
    await waitForFrames(1);
    expect(editor.querySelector(".cm-line.cm-md-blockquote-line.cm-md-bullet-line")).not.toBeNull();
    expect(editor.querySelector(".cm-md-bullet-widget")?.textContent).toBe("•");
  });

  it("reveals raw inline markers when arrow-keying into hidden syntax or moving the caret inside, and re-hides on exit", async () => {
    const sample = "See **bold** and [docs](https://example.com) now";
    const mounted = mountMarkdownEditor({ initialText: sample });
    await focusEditor(mounted);
    const editor = mounted.editor();
    const handle = mounted.handle();

    handle.setSelection({ start: sample.length, end: sample.length });
    await waitForFrames(1);
    expect(editor.querySelector(".cm-md-strong")?.textContent).toBe("bold");
    expect(editor.querySelector(".cm-md-link-live")?.textContent).toBe("docs");
    expect(editor.querySelector(".cm-md-url")).toBeNull();

    // Place caret inside **bold** -> reveals raw ** delimiters.
    handle.setSelection({ start: 8, end: 8 });
    await waitForFrames(1);
    expect(visibleText(editor.querySelector("p"))).toBe("See **bold** and docs now");

    // Place caret inside link -> bold re-hides, link reveals [docs](https://example.com).
    const linkInsidePos = sample.indexOf("docs") + 2;
    handle.setSelection({ start: linkInsidePos, end: linkInsidePos });
    await waitForFrames(1);
    expect(editor.querySelector(".cm-md-strong")?.textContent).toBe("bold");
    expect(editor.querySelector(".cm-md-url")?.textContent).toBe("https://example.com");

    // Pressing ArrowLeft once at the end of `See **bold**` jumps over closing `**` and reveals raw marks.
    const shortSample = "See **bold**";
    handle.replaceText(shortSample, { start: shortSample.length, end: shortSample.length });
    await waitForFrames(1);
    expect(editor.querySelector(".cm-md-strong")?.textContent).toBe("bold");

    await userEvent.keyboard("{ArrowLeft}");
    await waitForFrames(1);
    expect(handle.getSnapshot().selection).toEqual({ start: 10, end: 10 });
    expect(visibleText(editor.querySelector("p"))).toBe("See **bold**");
  });

  it("exits hidden inline code and other inline delimiters when typing, navigating, or clicking after them", async () => {
    const initial = "直接叫 `CR 规则 / CR 记录 / CR 问题`";
    const mounted = mountMarkdownEditor({ initialText: initial });
    await focusEditor(mounted);
    const editor = mounted.editor();

    // Stepping out with ArrowRight from inside inline code lets subsequent typing land outside.
    mounted.handle().setSelection({ start: initial.length - 1, end: initial.length - 1 });
    await waitForFrames(2);
    await userEvent.keyboard("{ArrowRight}");
    await waitForFrames(2);
    expect(mounted.handle().getSnapshot().selection).toEqual({
      start: initial.length,
      end: initial.length,
    });
    await userEvent.keyboard("后");
    await expectText(mounted, `${initial}后`);

    // Typing a closing backtick from scratch and continuing stays outside inline code.
    mounted.handle().replaceText("直接叫 `abc");
    await waitForFrames(2);
    await userEvent.keyboard("`xyz");
    await expectText(mounted, "直接叫 `abc`xyz");

    // All paired inline constructs stay closed when typing immediately after the closing delimiter.
    for (const [sample, suffix] of [
      ["直接叫 `abc`", "X"],
      ["直接叫 **abc**", "X"],
      ["直接叫 *abc*", "X"],
      ["直接叫 ~~abc~~", "X"],
      ["直接叫 [abc](https://example.com)", "X"],
      ["- 作用退化成了**“提醒已打开文档的 AI”**", "——"],
    ] as const) {
      mounted.handle().replaceText(sample, { start: sample.length, end: sample.length });
      await waitForFrames(2);
      await userEvent.keyboard(suffix);
      await expectText(mounted, `${sample}${suffix}`);
    }

    // Mid-line right after a closing mark, start-of-line before an opening mark, and between adjacent spans.
    mounted.handle().replaceText("直接叫 `abc` def", { start: 9, end: 9 });
    await waitForFrames(2);
    await userEvent.keyboard("X");
    await expectText(mounted, "直接叫 `abc`X def");

    mounted.handle().replaceText("`abc` def", { start: 0, end: 0 });
    await waitForFrames(2);
    await userEvent.keyboard("X");
    await expectText(mounted, "X`abc` def");

    mounted.handle().replaceText("`a``b`", { start: 3, end: 3 });
    await waitForFrames(2);
    await userEvent.keyboard("X");
    await expectText(mounted, "`a`X`b`");

    // End key from inside inline code escapes past the closing backtick.
    mounted.handle().replaceText("直接叫 `abc`", { start: 6, end: 6 });
    await waitForFrames(2);
    await userEvent.keyboard("{End}X");
    await expectText(mounted, "直接叫 `abc`X");

    // Home key from inside inline code at line start escapes before the opening backtick.
    mounted.handle().replaceText("`abc` def", { start: 2, end: 2 });
    await waitForFrames(2);
    await userEvent.keyboard("{Home}X");
    await expectText(mounted, "X`abc` def");

    // Clicking empty space to the right of inline code (both hidden and revealed) lands outside.
    const rect = editor.getBoundingClientRect();
    mounted.handle().replaceText("直接叫 `abc`", { start: 0, end: 0 });
    await waitForFrames(2);
    await userEvent.click(editor, { position: { x: rect.width - 10, y: 10 } });
    await waitForFrames(2);
    await userEvent.keyboard("X");
    await expectText(mounted, "直接叫 `abc`X");

    mounted.handle().replaceText("直接叫 `abc`", { start: 6, end: 6 });
    await waitForFrames(2);
    await userEvent.click(editor, { position: { x: rect.width - 10, y: 10 } });
    await waitForFrames(2);
    await userEvent.keyboard("X");
    await expectText(mounted, "直接叫 `abc`X");

    // ArrowUp onto a line ending with inline code and Shift+Enter at the end stay outside.
    mounted.handle().replaceText("直接叫 `abc`\n第二行内容很长很长", { start: 19, end: 19 });
    await waitForFrames(2);
    await userEvent.keyboard("{ArrowUp}X");
    await expectText(mounted, "直接叫 `abc`X\n第二行内容很长很长");

    mounted.handle().replaceText("直接叫 `abc`", { start: 9, end: 9 });
    await waitForFrames(2);
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}下一行");
    await expectText(mounted, "直接叫 `abc`\n下一行");
  });

  it("composes CJK IME cleanly after hidden inline markers, before opening markers, and after empty block prefixes", async () => {
    const mounted = mountMarkdownEditor();
    await focusEditor(mounted);

    const cases = [
      ["直接叫 `abc`", 9, "hou", "后", "直接叫 `abc`后"],
      ["`b`", 3, "hou", "后", "`b`后"],
      ["`a``b`", 3, "zhong", "中", "`a`中`b`"],
      ["直接叫 **abc**", 11, "hou", "后", "直接叫 **abc**后"],
      ["直接叫 *abc*", 9, "hou", "后", "直接叫 *abc*后"],
      ["直接叫 ~~abc~~", 11, "hou", "后", "直接叫 ~~abc~~后"],
      ["直接叫 [abc](https://example.com)", 30, "hou", "后", "直接叫 [abc](https://example.com)后"],
      ["直接叫 `abc` def", 9, "hou", "后", "直接叫 `abc`后 def"],
      ["`abc` def", 0, "qian", "前", "前`abc` def"],
      ["直接叫 `abc`", 4, "qian", "前", "直接叫 前`abc`"],
      ["直接叫 `abc`", 8, "zhong", "中", "直接叫 `abc中`"],
      ["# ", 2, "biao", "标题", "# 标题"],
      ["> ", 2, "yin", "引用", "> 引用"],
      ["- ", 2, "xiang", "项", "- 项"],
      ["1. ", 3, "yi", "一", "1. 一"],
    ] as const;

    for (const [text, offset, composing, committed, expected] of cases) {
      mounted.handle().replaceText(text, { start: offset, end: offset });
      await waitForFrames(2);
      await composeText(composing);
      await commitComposition(committed);
      await expectText(mounted, expected);
    }
  });

  it("handles Arrow, Backspace, Delete, Copy, task checkbox clicks, and renders revealed inline code as one pill", async () => {
    const mounted = mountMarkdownEditor({ initialText: "直接叫 `abc` def" });
    await focusEditor(mounted);
    const editor = mounted.editor();

    // Round-trip ArrowLeft / ArrowRight across a hidden closing backtick mid-line.
    mounted.handle().setSelection({ start: 10, end: 10 });
    await waitForFrames(2);
    await userEvent.keyboard("{ArrowLeft}");
    expect(mounted.handle().getSnapshot().selection).toEqual({ start: 9, end: 9 });
    await userEvent.keyboard("{ArrowLeft}");
    expect(mounted.handle().getSnapshot().selection).toEqual({ start: 8, end: 8 });

    // While revealed, inline code renders as a single joined pill rather than three separate boxes.
    const openSpan = editor.querySelector<HTMLElement>(".cm-md-inline-code-start");
    const midSpan = editor.querySelector<HTMLElement>(".cm-md-inline-code-mid");
    const closeSpan = editor.querySelector<HTMLElement>(".cm-md-inline-code-end");
    expect(openSpan?.textContent).toBe("`");
    expect(midSpan?.textContent).toBe("abc");
    expect(closeSpan?.textContent).toBe("`");
    expect(getComputedStyle(openSpan!).borderTopRightRadius).toBe("0px");
    expect(getComputedStyle(midSpan!).borderRadius).toBe("0px");
    expect(getComputedStyle(closeSpan!).borderTopLeftRadius).toBe("0px");

    await userEvent.keyboard("{ArrowRight}");
    expect(mounted.handle().getSnapshot().selection).toEqual({ start: 9, end: 9 });
    await userEvent.keyboard("{ArrowRight}");
    expect(mounted.handle().getSnapshot().selection).toEqual({ start: 10, end: 10 });

    // Backspace after hidden closing marks deletes one delimiter char (including links).
    mounted.handle().replaceText("直接叫 `abc`", { start: 9, end: 9 });
    await waitForFrames(2);
    await userEvent.keyboard("{Backspace}");
    await expectText(mounted, "直接叫 `abc");

    mounted.handle().replaceText("直接叫 **abc**", { start: 11, end: 11 });
    await waitForFrames(2);
    await userEvent.keyboard("{Backspace}");
    await expectText(mounted, "直接叫 **abc*");

    mounted.handle().replaceText("[docs](https://example.com)", { start: 27, end: 27 });
    await waitForFrames(2);
    await userEvent.keyboard("{Backspace}");
    await expectText(mounted, "[docs](https://example.com");

    // Delete before hidden opening marks deletes one delimiter char at line start and mid-line.
    mounted.handle().replaceText("`abc` def", { start: 0, end: 0 });
    await waitForFrames(2);
    await userEvent.keyboard("{Delete}");
    await expectText(mounted, "abc` def");

    mounted.handle().replaceText("直接叫 `abc`", { start: 4, end: 4 });
    await waitForFrames(2);
    await userEvent.keyboard("{Delete}");
    await expectText(mounted, "直接叫 abc`");

    // Copying selected text with hidden Markdown markers preserves the raw Markdown source.
    const raw = "直接叫 `CR 规则 / CR 记录 / CR 问题`";
    mounted.handle().replaceText(raw, { start: 0, end: raw.length });
    await waitForFrames(2);
    const copyEvent = clipboardEvent(editor, "copy");
    expect(copyEvent.clipboardData?.getData("text/plain")).toBe(raw);

    // Clicking task checkboxes toggles raw Markdown between [ ] and [x] and reports onChangeText.
    mounted.handle().replaceText("- [ ] ship live preview", { start: 23, end: 23 });
    await waitForFrames(2);
    const checkbox = editor.querySelector<HTMLElement>(".cm-md-task-widget");
    expect(checkbox).not.toBeNull();
    expect(editor.querySelector(".cm-md-task-checkbox")?.getAttribute("aria-checked")).toBe(
      "false",
    );
    act(() => {
      checkbox!.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    });
    await expectText(mounted, "- [x] ship live preview");
    expect(mounted.recorded.changes.at(-1)).toBe("- [x] ship live preview");
    expect(editor.querySelector(".cm-md-task-checkbox")?.getAttribute("aria-checked")).toBe("true");
    expect(editor.querySelector(".cm-line.cm-md-task-checked")).not.toBeNull();

    // Quoted lists keep typing after both hidden prefixes.
    mounted.handle().replaceText("> - nested", { start: 4, end: 4 });
    await waitForFrames(2);
    await userEvent.keyboard("X");
    await expectText(mounted, "> - Xnested");
  });

  it("renders CJK punctuation-bounded bold spans without leaking raw asterisks", async () => {
    const sample = "- 作用退化成了**“提醒已打开文档的 AI”**——偏软约束";
    const mounted = mountMarkdownEditor({ initialText: sample });
    const editor = mounted.editor();
    await waitForFrames(1);

    expect(mounted.handle().getText()).toBe(sample);
    expect(editor.querySelector(".cm-md-bullet-widget")?.textContent).toBe("•");
    expect(editor.querySelector(".cm-md-strong")?.textContent).toBe("“提醒已打开文档的 AI”");
  });

  it("lets onKeyPress intercept Enter while continuing/exiting lists on Shift+Enter and leaving Shift+Tab untouched", async () => {
    const interceptedKeys: string[] = [];
    const mounted = mountMarkdownEditor({
      initialText: "- first item",
      reserveEnter: true,
      onKeyPress: (event) => {
        interceptedKeys.push(event.key);
        if (event.key === "Enter" && !event.shiftKey) {
          event.preventDefault();
        }
      },
    });
    await focusEditor(mounted);
    const handle = mounted.handle();
    handle.setSelection({ start: 12, end: 12 });

    await userEvent.keyboard("{Enter}");
    expect(interceptedKeys).toEqual(["Enter"]);
    expect(handle.getText()).toBe("- first item");

    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    await expectText(mounted, "- first item\n- ");

    // Shift+Enter on an empty bullet item clears the prefix.
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    await expectText(mounted, "- first item\n");

    // Shift+Tab must not indent or mutate list items so global mode switching stays intact.
    handle.replaceText("- list item", { start: 2, end: 2 });
    await waitForFrames(1);
    await userEvent.keyboard("{Shift>}{Tab}{/Shift}");
    expect(handle.getText()).toBe("- list item");
  });

  it("formats empty list prefixes after paragraphs without flashing Setext H2 and avoids duplicate markers during IME", async () => {
    const mounted = mountMarkdownEditor({ initialText: "帮我做几件事" });
    await focusEditor(mounted);
    const editor = mounted.editor();
    const handle = mounted.handle();

    handle.setSelection({ start: 6, end: 6 });
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}1. ");

    await vi.waitFor(() => {
      const lines = editor.querySelectorAll(".cm-line");
      expect(lines.length).toBe(1);
      expect(lines[0]?.classList.contains("cm-md-ordered-line")).toBe(true);
      expect(lines[0]?.querySelector(".cm-md-ordered-widget")?.textContent).toBe("1.");
      expect(visibleText(lines[0]!)).toBe("1.");
    });
    expect(handle.getText()).toBe("帮我做几件事\n1. ");

    await composeText("ceshi");
    await vi.waitFor(() => {
      const line2 = editor.querySelectorAll("p")[1];
      expect(handle.getText()).toBe("帮我做几件事\n1. ceshi");
      expect(line2?.querySelectorAll(".cm-md-ordered-widget").length).toBe(1);
      expect(visibleText(line2!)).toBe("1.ceshi");
    });

    await commitComposition("测试");
    await vi.waitFor(() => {
      const line2 = editor.querySelectorAll("p")[1];
      expect(handle.getText()).toBe("帮我做几件事\n1. 测试");
      expect(line2?.querySelectorAll(".cm-md-ordered-widget").length).toBe(1);
      expect(visibleText(line2!)).toBe("1.测试");
    });

    // Bare `-` below a paragraph does not flash H2; `--` turns into Setext H2; `- ` previews bullet + IME cleanly.
    handle.replaceText("说明如下", { start: 4, end: 4 });
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}-");
    await waitForFrames(1);
    expect(editor.querySelector(".cm-line.cm-md-h2")).toBeNull();

    await userEvent.keyboard("-");
    await expect
      .poll(() => visibleText(editor.querySelector(".cm-line.cm-md-h2")))
      .toBe("说明如下");

    handle.replaceText("说明如下", { start: 4, end: 4 });
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}- ");
    await vi.waitFor(() => {
      expect(editor.querySelector(".cm-line.cm-md-h2")).toBeNull();
      expect(editor.querySelector(".cm-md-bullet-widget")?.textContent).toBe("•");
    });

    await composeText("ceshi");
    await commitComposition("测试");
    await vi.waitFor(() => {
      const line2 = editor.querySelectorAll("p")[1];
      expect(handle.getText()).toBe("说明如下\n- 测试");
      expect(line2?.querySelectorAll(".cm-md-bullet-widget").length).toBe(1);
      expect(visibleText(line2!)).toBe("•测试");
    });

    // Other pending prefixes after paragraphs preview immediately; non-interrupting ones stay plain.
    for (const [sample, expectedGlyph] of [
      ["说明如下\n* ", "•"],
      ["说明如下\n+ ", "•"],
      ["1. first\n  - ", "◦"],
      ["> 引用说明\n> - ", "•"],
    ] as const) {
      handle.replaceText(sample, { start: sample.length, end: sample.length });
      await waitForFrames(1);
      expect(editor.querySelector(".cm-md-bullet-widget")?.textContent).toBe(expectedGlyph);
    }

    for (const [sample, expectedMarker] of [
      ["说明如下\n1) ", "1)"],
      ["- item\n  1. ", "1."],
      ["> 引用说明\n> 1. ", "1."],
    ] as const) {
      handle.replaceText(sample, { start: sample.length, end: sample.length });
      await waitForFrames(1);
      expect(editor.querySelector(".cm-md-ordered-widget")?.textContent).toBe(expectedMarker);
    }

    for (const nonList of ["说明如下\n2. ", "说明如下\n    1. ", "```\n说明如下\n1. \n```"]) {
      handle.replaceText(nonList, { start: nonList.length, end: nonList.length });
      await waitForFrames(1);
      expect(editor.querySelector(".cm-md-ordered-widget")).toBeNull();
    }
  });

  it("defers brand-new replace widgets during IME composition until compositionend so prefixes never duplicate", async () => {
    const mounted = mountMarkdownEditor();
    await focusEditor(mounted);
    const editor = mounted.editor();
    const handle = mounted.handle();

    await userEvent.keyboard("1.");
    await expectText(mounted, "1.");
    expect(editor.querySelector(".cm-md-ordered-widget")).toBeNull();

    // IME composition introduces the space and pinyin in the same text node.
    await composeText(" ni");
    await vi.waitFor(() => {
      const line = editor.querySelector("p");
      expect(handle.getText()).toBe("1. ni");
      expect(line?.querySelector(".cm-md-ordered-widget")).toBeNull();
      expect(visibleText(line)).toBe("1. ni");
    });

    // Committing text ends composition and applies the ordered list widget cleanly.
    await commitComposition(" 你");
    await vi.waitFor(() => {
      const line = editor.querySelector("p");
      expect(handle.getText()).toBe("1. 你");
      expect(line?.querySelectorAll(".cm-md-ordered-widget").length).toBe(1);
      expect(visibleText(line)).toBe("1.你");
    });

    // Committing identical text (no final DOM diff on compositionend) still refreshes.
    handle.replaceText("1.", { start: 2, end: 2 });
    await waitForFrames(1);
    await composeText(" ok");
    await vi.waitFor(() => {
      expect(handle.getText()).toBe("1. ok");
      expect(editor.querySelector(".cm-md-ordered-widget")).toBeNull();
    });

    await commitComposition(" ok");
    await vi.waitFor(() => {
      const line = editor.querySelector("p");
      expect(handle.getText()).toBe("1. ok");
      expect(line?.querySelectorAll(".cm-md-ordered-widget").length).toBe(1);
      expect(visibleText(line)).toBe("1.ok");
    });
  });

  it("reuses StyleModules without growing style tags across re-renders, height updates, and remounts", async () => {
    const mounted = mountMarkdownEditor({ minHeight: 40, maxHeight: 160 });
    await waitForFrames(1);

    const findMarkdownStyleTag = () =>
      Array.from(document.querySelectorAll("style")).find((el) =>
        (el.textContent ?? "").includes(".cm-md-inline-code"),
      );

    const styleTag = findMarkdownStyleTag();
    expect(styleTag).toBeTruthy();

    const initialRules = styleTag!.sheet?.cssRules.length ?? 0;
    const initialLength = (styleTag!.textContent ?? "").length;

    for (let i = 0; i < 15; i += 1) {
      mounted.render({
        markdownTheme: composerMarkdownTheme(darkTheme),
        minHeight: 40 + i,
        maxHeight: 160 + i * 10,
      });
    }

    expect(styleTag!.sheet?.cssRules.length ?? 0).toBe(initialRules);
    expect((styleTag!.textContent ?? "").length).toBe(initialLength);

    // Mounting additional editors with the same theme reuses the cached StyleModule.
    const second = mountMarkdownEditor({ minHeight: 48, maxHeight: 240 });
    expect(second.editor()).toBeTruthy();
    expect(styleTag!.sheet?.cssRules.length ?? 0).toBe(initialRules);
    expect((styleTag!.textContent ?? "").length).toBe(initialLength);

    // Switching to another theme works cleanly without duplicating when switching back.
    mounted.render({ markdownTheme: LIGHT_MARKDOWN_THEME });
    const afterLightLength = (styleTag!.textContent ?? "").length;
    mounted.render({ markdownTheme: DARK_MARKDOWN_THEME });
    mounted.render({ markdownTheme: LIGHT_MARKDOWN_THEME });
    expect((styleTag!.textContent ?? "").length).toBe(afterLightLength);
  });

  it("visually indents nested bullet, ordered, task, 4-space, and blockquote lists at accurate depths", async () => {
    const twoSpaceBullets = ["- level 0", "  - level 1", "    - level 2"].join("\n");
    const fourSpaceBullets = ["- level 0", "    - level 1", "        - level 2"].join("\n");

    const mountedTwo = mountMarkdownEditor({ initialText: twoSpaceBullets });
    await waitForFrames(1);
    const twoLines = Array.from(mountedTwo.editor().querySelectorAll<HTMLElement>(".cm-line"));
    const twoPaddings = twoLines.map((line) =>
      Number.parseFloat(getComputedStyle(line).paddingLeft),
    );
    expect(twoPaddings[1]).toBeGreaterThan(twoPaddings[0]!);
    expect(twoPaddings[2]).toBeGreaterThan(twoPaddings[1]!);
    expect(
      Array.from(
        mountedTwo.editor().querySelectorAll(".cm-md-bullet-widget"),
        (el) => el.textContent,
      ),
    ).toEqual(["•", "◦", "▪"]);

    // 4-space indented lists map to depths 0, 1, 2 (not 0, 2, 4).
    const mountedFour = mountMarkdownEditor({ initialText: fourSpaceBullets });
    await waitForFrames(1);
    const fourLines = Array.from(mountedFour.editor().querySelectorAll<HTMLElement>(".cm-line"));
    const fourPaddings = fourLines.map((line) =>
      Number.parseFloat(getComputedStyle(line).paddingLeft),
    );
    expect(fourPaddings).toEqual(twoPaddings);
    expect(
      Array.from(
        mountedFour.editor().querySelectorAll(".cm-md-bullet-widget"),
        (el) => el.textContent,
      ),
    ).toEqual(["•", "◦", "▪"]);

    // Blockquote nested lists set --cm-list-depth and hide leading spaces after `> `.
    const quotedNested = ["> - quoted 0", ">   - quoted 1", ">     - quoted 2"].join("\n");
    const mountedQuote = mountMarkdownEditor({ initialText: quotedNested });
    await waitForFrames(1);
    const quoteLines = Array.from(mountedQuote.editor().querySelectorAll<HTMLElement>(".cm-line"));
    const quotePaddings = quoteLines.map((line) =>
      Number.parseFloat(getComputedStyle(line).paddingLeft),
    );
    expect(quotePaddings[1]).toBeGreaterThan(quotePaddings[0]!);
    expect(quotePaddings[2]).toBeGreaterThan(quotePaddings[1]!);
    expect(
      Array.from(
        mountedQuote.editor().querySelectorAll(".cm-md-bullet-widget"),
        (el) => el.textContent,
      ),
    ).toEqual(["•", "◦", "▪"]);
    expect(visibleText(quoteLines[1]!)).toBe("◦quoted 1");
    expect(visibleText(quoteLines[2]!)).toBe("▪quoted 2");

    // Nested task lists visually indent cleanly too.
    const nestedTasks = ["- [ ] parent task", "  - [x] child task"].join("\n");
    const mountedTask = mountMarkdownEditor({ initialText: nestedTasks });
    await waitForFrames(1);
    const taskLines = Array.from(mountedTask.editor().querySelectorAll<HTMLElement>(".cm-line"));
    expect(Number.parseFloat(getComputedStyle(taskLines[1]!).paddingLeft)).toBeGreaterThan(
      Number.parseFloat(getComputedStyle(taskLines[0]!).paddingLeft),
    );
  });

  it("supports interactive multi-level ordered and mixed list indentation via Tab, Shift+Enter, and Backspace", async () => {
    const mounted = mountMarkdownEditor();
    const editor = mounted.editor();
    const handle = mounted.handle();

    const siblingButton = document.body.appendChild(document.createElement("button"));
    siblingButton.textContent = "Next";
    onCleanup(() => siblingButton.remove());

    await focusEditor(mounted);

    // Build a 3-level nested ordered list via Shift+Enter and Tab.
    await userEvent.keyboard(
      "1. first{Shift>}{Enter}{/Shift}{Tab}child{Shift>}{Enter}{/Shift}{Tab}grandchild",
    );

    const expectedNested = ["1. first", "   1. child", "      1. grandchild"].join("\n");
    await expectText(mounted, expectedNested);
    expect(document.activeElement).toBe(editor);

    const lines = Array.from(editor.querySelectorAll<HTMLElement>(".cm-line"));
    expect(lines.length).toBe(3);
    expect(lines.every((line) => line.classList.contains("cm-md-ordered-line"))).toBe(true);
    const paddings = lines.map((line) => Number.parseFloat(getComputedStyle(line).paddingLeft));
    expect(paddings[1]).toBeGreaterThan(paddings[0]!);
    expect(paddings[2]).toBeGreaterThan(paddings[1]!);

    // Generated Markdown parses as genuine 3-level nested <ol> in CommonMark / markdown-it.
    const renderedHtml = createAssistantMarkdownParser().render(handle.getText());
    expect((renderedHtml.match(/<ol>/g) ?? []).length).toBe(3);

    // Extra Tab at the deepest valid stop stays in editor and does not corrupt the list.
    await userEvent.keyboard("{Tab}");
    expect(handle.getText()).toBe(expectedNested);
    expect(document.activeElement).toBe(editor);

    // Shift+Enter on empty nested items outdents one level at a time, continuing parent numbering.
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    await expectText(mounted, `${expectedNested}\n      2. `);

    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    await expectText(mounted, `${expectedNested}\n   2. `);

    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    await expectText(mounted, `${expectedNested}\n2. `);

    // Final Shift+Enter at top-level empty item exits the list.
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    await expectText(mounted, `${expectedNested}\n`);
  });

  it("indents blank lines after lists, multi-line list selections, preserves caret on line-start Tab, and handles Backspace outdent", async () => {
    const mounted = mountMarkdownEditor({ initialText: "1. first\n" });
    const editor = mounted.editor();
    const handle = mounted.handle();

    const siblingButton = document.body.appendChild(document.createElement("button"));
    siblingButton.textContent = "Next";
    onCleanup(() => siblingButton.remove());

    await focusEditor(mounted);
    handle.setSelection({ start: "1. first\n".length, end: "1. first\n".length });
    await waitForFrames(1);

    await userEvent.keyboard("{Tab}- sub");
    await expectText(mounted, "1. first\n   - sub");
    expect(document.activeElement).toBe(editor);
    expect(editor.querySelector(".cm-md-bullet-widget")?.textContent).toBe("◦");

    // Multi-line selection Tab indents all selected list items while keeping relative hierarchy and numbering.
    const multiSample = ["1. a", "2. b", "   - b1", "3. c"].join("\n");
    const selStart = multiSample.indexOf("2. b");
    handle.replaceText(multiSample, { start: selStart, end: multiSample.length });
    await waitForFrames(1);
    await userEvent.keyboard("{Tab}");
    await expectText(mounted, ["1. a", "   1. b", "      - b1", "   2. c"].join("\n"));
    expect(document.activeElement).toBe(editor);

    // Pressing Tab when caret sits at line start (before bullet widget) must not reveal raw prefix.
    handle.replaceText("- item", { start: 0, end: 0 });
    await waitForFrames(1);
    await userEvent.keyboard("{Tab}");
    await expectText(mounted, "  - item");
    expect(editor.querySelector(".cm-md-bullet-widget")?.textContent).toBe("◦");

    // Backspace after 3-space child marker outdents cleanly to column 0, and a second Backspace strips `- `.
    handle.replaceText("1. a\n   - child", { start: 10, end: 10 });
    await waitForFrames(1);
    await userEvent.keyboard("{Backspace}");
    await expectText(mounted, "1. a\n- child");
    await userEvent.keyboard("{Backspace}");
    await expectText(mounted, "1. a\nchild");

    // Tab on a plain non-list line still moves focus out of the editor.
    handle.replaceText("plain paragraph", { start: 15, end: 15 });
    await waitForFrames(1);
    await userEvent.keyboard("{Tab}");
    expect(document.activeElement).toBe(siblingButton);
  });

  it("previews 4-space and tab-indented empty nested list prefixes at depth 1 without jumping", async () => {
    const mounted = mountMarkdownEditor();
    const editor = mounted.editor();
    const handle = mounted.handle();

    for (const sample of [
      "1. first\n   - ",
      "1. first\n    - ",
      "1. first\n\t- ",
      "1. first\n   * ",
      "1. first\n    * ",
      "1. first\n\t* ",
      "> 1. first\n>    - ",
      "> 1. first\n>    * ",
    ]) {
      handle.replaceText(sample, { start: sample.length, end: sample.length });
      await waitForFrames(1);
      const widget = editor.querySelector(".cm-md-bullet-widget");
      expect(widget?.textContent, `sample: ${JSON.stringify(sample)}`).toBe("◦");
    }
  });

  it("auto-renumbers subsequent ordered items on Shift+Enter, Tab indent, Backspace, and supports single-step undo", async () => {
    const initial = ["1. 第一项", "2. 第二项", "3. 第三项"].join("\n");
    const mounted = mountMarkdownEditor({ initialText: initial });
    const editor = mounted.editor();
    const handle = mounted.handle();

    const secondLineEnd = initial.indexOf("2. 第二项") + "2. 第二项".length;
    await focusEditor(mounted);
    handle.setSelection({ start: secondLineEnd, end: secondLineEnd });
    await waitForFrames(1);

    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    await expectText(mounted, ["1. 第一项", "2. 第二项", "3. ", "4. 第三项"].join("\n"));
    expect(
      Array.from(editor.querySelectorAll(".cm-md-ordered-widget"), (el) => el.textContent),
    ).toEqual(["1.", "2.", "3.", "4."]);

    // Indenting turns the inserted item into nested `1.` (displayed as `a.`) and pulls `4.` back to `3.`.
    await userEvent.keyboard("{Tab}");
    await expectText(mounted, ["1. 第一项", "2. 第二项", "   1. ", "3. 第三项"].join("\n"));
    expect(
      Array.from(editor.querySelectorAll(".cm-md-ordered-widget"), (el) => el.textContent),
    ).toEqual(["1.", "2.", "a.", "3."]);

    // Backspace outdents `   1. ` back to `3. ` and bumps `3. 第三项` back to `4. 第三项`.
    await userEvent.keyboard("{Backspace}");
    await expectText(mounted, ["1. 第一项", "2. 第二项", "3. ", "4. 第三项"].join("\n"));

    // Another Backspace removes `3. ` and restores `4. 第三项` to `3. 第三项`.
    await userEvent.keyboard("{Backspace}");
    await expectText(mounted, ["1. 第一项", "2. 第二项", "", "3. 第三项"].join("\n"));

    // Single-step undo reverses both the newline insertion and subsequent renumbering together.
    handle.replaceText(initial, { start: secondLineEnd, end: secondLineEnd });
    await waitForFrames(1);
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    await expectText(mounted, ["1. 第一项", "2. 第二项", "3. ", "4. 第三项"].join("\n"));
    await userEvent.keyboard(UNDO);
    await expectText(mounted, initial);
  });

  it("preserves nested list structure in CommonMark when renumbering crosses 9. -> 10.", async () => {
    const initial = ["8. eighth", "9. ninth", "   - child"].join("\n");
    const mounted = mountMarkdownEditor({ initialText: initial });
    const handle = mounted.handle();

    const line1End = "8. eighth".length;
    await focusEditor(mounted);
    handle.setSelection({ start: line1End, end: line1End });
    await waitForFrames(1);

    await userEvent.keyboard("{Shift>}{Enter}{/Shift}inserted");
    await expectText(mounted, ["8. eighth", "9. inserted", "10. ninth", "    - child"].join("\n"));

    const renderedHtml = createAssistantMarkdownParser().render(handle.getText());
    expect((renderedHtml.match(/<ol\b/g) ?? []).length).toBe(1);
    expect((renderedHtml.match(/<ul>/g) ?? []).length).toBe(1);
    expect(renderedHtml).toContain("<li>ninth\n<ul>\n<li>child</li>\n</ul>\n</li>");
  });

  it("displays nested ordered list markers as 1. -> a. -> i. while keeping CommonMark digits in raw text", async () => {
    const nested = [
      "1. level 1",
      "   1. level 2a",
      "   2. level 2b",
      "      1. level 3a",
      "      2. level 3b",
      "         1. level 4",
      "2. level 1 next",
    ].join("\n");
    const mounted = mountMarkdownEditor({ initialText: nested, maxHeight: 360 });
    const editor = mounted.editor();
    const handle = mounted.handle();
    await waitForFrames(1);

    expect(handle.getText()).toBe(nested);
    expect(
      Array.from(editor.querySelectorAll(".cm-md-ordered-widget"), (el) => el.textContent),
    ).toEqual(["1.", "a.", "b.", "i.", "ii.", "1.", "2."]);

    // Ordered list inside a bullet list starts at `1.`; an ordered list under an ordered ancestor uses `a.`.
    const mixed = [
      "- bullet",
      "  1. under bullet",
      "1. ordered",
      "   - mid bullet",
      "     1. nested",
    ].join("\n");
    handle.replaceText(mixed, { start: mixed.length, end: mixed.length });
    await waitForFrames(1);
    expect(
      Array.from(editor.querySelectorAll(".cm-md-ordered-widget"), (el) => el.textContent),
    ).toEqual(["1.", "1.", "a."]);

    // Pending empty nested ordered prefixes render the nested style immediately without flicker.
    for (const [sample, expected] of [
      ["1. first\n   1. ", ["1.", "a."]],
      ["1. first\n   1. child\n      1. ", ["1.", "a.", "i."]],
      ["1) first\n   1) child\n      1) grand", ["1)", "a)", "i)"]],
      ["> 1. quoted\n>    1. nested", ["1.", "a."]],
    ] as const) {
      handle.replaceText(sample, { start: sample.length, end: sample.length });
      await waitForFrames(1);
      expect(
        Array.from(editor.querySelectorAll(".cm-md-ordered-widget"), (el) => el.textContent),
        `sample: ${JSON.stringify(sample)}`,
      ).toEqual(expected);
    }
  });

  it("keeps skill, command, and file pills unclipped inside Markdown bullet, ordered, task, and quoted lists", async () => {
    const tokenize = createPromptTokenizer({
      atStart: [{ name: "ui-designer", kind: "skill" }],
      inline: [{ name: "ui-designer", kind: "skill" }],
    });
    const draft = [
      "- 说，你是用 /ui-designer 说的",
      "- /ui-designer 放行首",
      '1. 再看 /ui-designer 和 @"src/app.ts" 效果',
      "- [ ] 任务里的 /ui-designer 效果",
      "> - 引用里的 /ui-designer 效果",
    ].join("\n");
    const mounted = mountMarkdownEditor({
      initialText: draft,
      tokenize,
      renderToken: renderPromptToken,
    });
    const editor = mounted.editor();
    await expect
      .poll(() => editor.querySelectorAll('[data-testid="composer-token-pill"]').length)
      .toBe(6);
    await waitForFrames(2);

    const pills = Array.from(
      editor.querySelectorAll<HTMLElement>('[data-testid="composer-token-pill"]'),
    );
    for (const pill of pills) {
      const label = pill.lastElementChild as HTMLElement;
      const textNode = label.firstChild!;
      const range = document.createRange();
      range.selectNodeContents(textNode);
      const labelRect = label.getBoundingClientRect();
      const textRect = range.getBoundingClientRect();
      expect(getComputedStyle(label).textIndent).toBe("0px");
      expect(
        textRect.left,
        `${label.textContent} should not be clipped on the left`,
      ).toBeGreaterThanOrEqual(labelRect.left - 1);
      expect(textRect.right, `${label.textContent} should fit inside its pill`).toBeLessThanOrEqual(
        labelRect.right + 1,
      );
    }
  });
});
