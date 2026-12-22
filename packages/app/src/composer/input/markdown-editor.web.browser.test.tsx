import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cdp, userEvent } from "vitest/browser";
import type { EditingTextInputHandle } from "@/components/ui/text-input";
import { resolveLinkedClipboardMarkdown } from "@/composer/pasted-text.web";
import { createAssistantMarkdownParser } from "@/utils/assistant-markdown-parser";
import { ComposerMarkdownInput, type ComposerMarkdownInputProps } from "./markdown-editor.web";

interface MountedEditor {
  root: Root;
  container: HTMLDivElement;
  inputRef: React.MutableRefObject<EditingTextInputHandle | null>;
  content: HTMLElement;
}

const mountedEditors: MountedEditor[] = [];
const COMPOSER_DATASET = { composerInput: "" };

beforeEach(() => vi.stubGlobal("React", React));

afterEach(() => {
  for (const mounted of mountedEditors.splice(0)) {
    act(() => mounted.root.unmount());
    mounted.container.remove();
  }
});

function mountEditor(
  props: Partial<ComposerMarkdownInputProps> = {},
  inputRef: React.MutableRefObject<EditingTextInputHandle | null> = React.createRef(),
): MountedEditor {
  const container = document.createElement("div");
  container.style.width = "520px";
  document.body.appendChild(container);
  const root = createRoot(container);

  act(() => {
    root.render(
      <ComposerMarkdownInput
        ref={inputRef}
        initialValue=""
        dataSet={COMPOSER_DATASET}
        accessibilityLabel="Message input"
        testID="composer-markdown-input"
        minHeight={40}
        maxHeight={220}
        {...props}
      />,
    );
  });

  const content = inputRef.current?.getNativeRef();
  if (!(content instanceof HTMLElement)) {
    throw new Error("ComposerMarkdownInput did not expose its contentDOM synchronously on mount");
  }

  const mounted = { root, container, inputRef, content };
  mountedEditors.push(mounted);
  return mounted;
}

describe("ComposerMarkdownInput (web Live Preview)", () => {
  it("renders Live Preview formatting and hides raw markers while preserving raw Markdown text", () => {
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

    const mounted = mountEditor({ initialValue: sample, maxHeight: 480 });
    const { container, content, inputRef } = mounted;

    expect(inputRef.current?.getText()).toBe(sample);
    expect(content.getAttribute("data-composer-input")).toBe("");
    expect(content.getAttribute("role")).toBe("textbox");
    expect(content.getAttribute("aria-multiline")).toBe("true");
    expect(content.getAttribute("aria-label")).toBe("Message input");

    const h1 = container.querySelector(".cm-line.cm-md-h1") as HTMLElement | null;
    const h2 = container.querySelector(".cm-line.cm-md-h2") as HTMLElement | null;
    const strong = container.querySelector(".cm-md-strong") as HTMLElement | null;
    const em = container.querySelector(".cm-md-em") as HTMLElement | null;
    const strike = container.querySelector(".cm-md-strike") as HTMLElement | null;
    const inlineCode = container.querySelector(".cm-md-inline-code") as HTMLElement | null;
    const blockquote = container.querySelector(
      ".cm-line.cm-md-blockquote-line",
    ) as HTMLElement | null;
    const bulletWidgets = container.querySelectorAll(".cm-md-bullet-widget");
    const orderedWidget = container.querySelector(".cm-md-ordered-widget") as HTMLElement | null;
    const taskCheckbox = container.querySelector(".cm-md-task-checkbox") as HTMLElement | null;
    const hrBar = container.querySelector(".cm-md-hr-bar") as HTMLElement | null;
    const link = container.querySelector(".cm-md-link-live") as HTMLElement | null;
    const langBadge = container.querySelector(".cm-md-code-lang-badge") as HTMLElement | null;
    const codeLines = container.querySelectorAll(".cm-line.cm-md-codeblock-line");
    const firstCodeLine = container.querySelector(".cm-line.cm-md-codeblock-first");
    const lastCodeLine = container.querySelector(".cm-line.cm-md-codeblock-last");

    expect(h1?.textContent).toBe("Main Heading");
    expect(h2?.textContent).toBe("Sub Heading");
    expect(strong?.textContent).toBe("bold");
    expect(em?.textContent).toBe("italic");
    expect(strike?.textContent).toBe("strike");
    expect(inlineCode?.textContent).toBe("inline()");
    expect(blockquote?.textContent).toBe("quoted thought");
    expect(bulletWidgets.length).toBe(2);
    expect(bulletWidgets[0]?.textContent).toBe("•");
    expect(bulletWidgets[1]?.textContent).toBe("◦");
    expect(orderedWidget?.textContent).toBe("1.");
    expect(taskCheckbox?.getAttribute("aria-checked")).toBe("true");
    expect(hrBar).not.toBeNull();
    expect(link?.textContent).toBe("docs");
    expect(container.querySelector(".cm-md-url")).toBeNull();
    expect(langBadge?.textContent).toBe("ts");
    expect(codeLines.length).toBe(3);
    expect(firstCodeLine).not.toBeNull();
    expect(lastCodeLine).not.toBeNull();

    const baseFontSize = Number.parseFloat(getComputedStyle(content).fontSize);
    const h1FontSize = Number.parseFloat(getComputedStyle(h1!).fontSize);
    expect(h1FontSize).toBeGreaterThan(baseFontSize);
    expect(Number.parseInt(getComputedStyle(strong!).fontWeight, 10)).toBeGreaterThanOrEqual(700);
    expect(getComputedStyle(em!).fontStyle).toBe("italic");
    expect(getComputedStyle(inlineCode!).backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
  });

  it("transforms block prefixes and inline syntax immediately upon completing the trigger delimiter", () => {
    const mounted = mountEditor();
    const { container, inputRef } = mounted;
    const handle = inputRef.current!;

    act(() => {
      handle.focus();
      handle.insertText?.("-");
    });
    // Lone "-" without space stays literal.
    expect(container.querySelector(".cm-md-bullet-widget")).toBeNull();

    act(() => {
      handle.insertText?.(" ");
    });
    // As soon as space is typed, "- " immediately renders as a bullet list item.
    expect(container.querySelector(".cm-md-bullet-widget")?.textContent).toBe("•");
    expect(container.querySelector(".cm-line.cm-md-bullet-line")).not.toBeNull();
    expect(handle.getText()).toBe("- ");

    // Mid-typing "**bold*" should not prematurely hide single-asterisk italic delimiters.
    act(() => {
      handle.insertText?.("**bold*");
    });
    expect(container.querySelector(".cm-md-em")?.textContent).toBe("*bold*");

    // Completing the second closing asterisk immediately transforms into clean bold text.
    act(() => {
      handle.insertText?.("*");
    });
    expect(container.querySelector(".cm-md-strong")?.textContent).toBe("bold");
    expect(handle.getText()).toBe("- **bold**");

    // Completing inline code immediately hides backticks.
    act(() => {
      handle.insertText?.(" `code()`");
    });
    expect(container.querySelector(".cm-md-inline-code")?.textContent).toBe("code()");

    // Typing "### " immediately turns the line into a heading with hashes hidden.
    act(() => {
      handle.replaceText("###", { start: 3, end: 3 });
    });
    expect(container.querySelector(".cm-line.cm-md-h3")?.textContent).toBe("###");
    act(() => {
      handle.insertText?.(" ");
    });
    expect(container.querySelector(".cm-line.cm-md-h3")?.textContent).toBe("");

    // Typing "> " immediately turns the line into a blockquote with ">" hidden.
    act(() => {
      handle.replaceText(">", { start: 1, end: 1 });
    });
    expect(container.querySelector(".cm-line.cm-md-blockquote-line")).toBeNull();
    act(() => {
      handle.insertText?.(" ");
    });
    expect(container.querySelector(".cm-line.cm-md-blockquote-line")?.textContent).toBe("");

    // Quoted bullet list renders both blockquote and bullet without overlapping decorations.
    act(() => {
      handle.replaceText("> - nested bullet", { start: 17, end: 17 });
    });
    expect(
      container.querySelector(".cm-line.cm-md-blockquote-line.cm-md-bullet-line"),
    ).not.toBeNull();
    expect(container.querySelector(".cm-md-bullet-widget")?.textContent).toBe("•");
  });

  it("reveals raw inline markers when arrow-keying into hidden syntax via atomic ranges", () => {
    const sample = "See **bold**";
    const mounted = mountEditor({ initialValue: sample });
    const { container, content, inputRef } = mounted;
    const handle = inputRef.current!;

    act(() => {
      handle.focus();
      handle.setSelection({ start: sample.length, end: sample.length });
    });
    expect(container.querySelector(".cm-md-strong")?.textContent).toBe("bold");

    // Pressing ArrowLeft once at the end jumps atomically over closing "**" and reveals raw marks.
    act(() => {
      content.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowLeft", bubbles: true, cancelable: true }),
      );
    });
    expect(handle.getSelection?.()).toEqual({ start: 10, end: 10 });
    expect(container.querySelector(".cm-md-strong")?.textContent).toBe("**bold**");
  });

  it("reveals raw inline markers when the caret enters an inline node and re-hides when leaving", () => {
    const sample = "See **bold** and [docs](https://example.com) now";
    const mounted = mountEditor({ initialValue: sample });
    const { container, inputRef } = mounted;
    const handle = inputRef.current!;

    act(() => {
      handle.focus();
      handle.setSelection({ start: sample.length, end: sample.length });
    });
    expect(container.querySelector(".cm-md-strong")?.textContent).toBe("bold");
    expect(container.querySelector(".cm-md-link-live")?.textContent).toBe("docs");
    expect(container.querySelector(".cm-md-url")).toBeNull();

    // Place caret inside **bold** -> reveals raw ** delimiters.
    act(() => {
      handle.setSelection({ start: 8, end: 8 });
    });
    expect(container.querySelector(".cm-md-strong")?.textContent).toBe("**bold**");
    expect(container.querySelector(".cm-md-link-live")?.textContent).toBe("docs");

    // Place caret inside link -> bold re-hides, link reveals [docs](https://example.com).
    const linkInsidePos = sample.indexOf("docs") + 2;
    act(() => {
      handle.setSelection({ start: linkInsidePos, end: linkInsidePos });
    });
    expect(container.querySelector(".cm-md-strong")?.textContent).toBe("bold");
    expect(container.querySelector(".cm-md-url")?.textContent).toBe("https://example.com");
  });

  it("supports clicking task checkboxes to toggle raw Markdown between [ ] and [x]", () => {
    const changes: string[] = [];
    const mounted = mountEditor({
      initialValue: "- [ ] ship live preview",
      onChangeText: (text) => changes.push(text),
    });
    const { container, inputRef } = mounted;

    const checkboxWidget = container.querySelector(".cm-md-task-widget") as HTMLElement | null;
    expect(checkboxWidget).not.toBeNull();
    expect(container.querySelector(".cm-md-task-checkbox")?.getAttribute("aria-checked")).toBe(
      "false",
    );

    act(() => {
      checkboxWidget!.dispatchEvent(
        new MouseEvent("mousedown", { bubbles: true, cancelable: true }),
      );
    });

    expect(inputRef.current?.getText()).toBe("- [x] ship live preview");
    expect(changes.at(-1)).toBe("- [x] ship live preview");
    expect(container.querySelector(".cm-md-task-checkbox")?.getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(container.querySelector(".cm-line.cm-md-task-checked")).not.toBeNull();
  });

  it("renders CJK punctuation-bounded bold spans without leaking raw asterisks", () => {
    const sample = "- 作用退化成了**“提醒已打开文档的 AI”**——偏软约束";
    const mounted = mountEditor({ initialValue: sample });
    const { container, inputRef } = mounted;

    expect(inputRef.current?.getText()).toBe(sample);
    expect(container.querySelector(".cm-md-bullet-widget")?.textContent).toBe("•");
    expect(container.querySelector(".cm-md-strong")?.textContent).toBe("“提醒已打开文档的 AI”");
  });

  it("supports Tab list indentation and Backspace prefix/outdent/safe inline deletion", () => {
    const mounted = mountEditor({ initialValue: "- item" });
    const { content, inputRef } = mounted;
    const handle = inputRef.current!;

    act(() => {
      handle.focus();
      handle.setSelection({ start: 2, end: 2 });
      content.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true }),
      );
    });
    expect(handle.getText()).toBe("  - item");

    // First Backspace at marker boundary outdents from 2 spaces back to top-level.
    act(() => {
      content.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true }),
      );
    });
    expect(handle.getText()).toBe("- item");

    // Second Backspace at top-level marker boundary converts list item back to plain text.
    act(() => {
      content.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true }),
      );
    });
    expect(handle.getText()).toBe("item");

    // Backspace immediately after a hidden inline link deletes only ")" so the URL is not lost.
    act(() => {
      handle.replaceText("[docs](https://example.com)", { start: 27, end: 27 });
      content.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true }),
      );
    });
    expect(handle.getText()).toBe("[docs](https://example.com");
  });

  it("supports handle focus, selection, replaceText, insertText, and reset while keeping focus", () => {
    const changes: string[] = [];
    const mounted = mountEditor({ onChangeText: (text) => changes.push(text) });
    const handle = mounted.inputRef.current!;

    act(() => {
      handle.focus();
      handle.replaceText("hello world", { start: 6, end: 11 });
    });

    expect(handle.isFocused()).toBe(true);
    expect(document.activeElement).toBe(mounted.content);
    expect(handle.getText()).toBe("hello world");
    expect(handle.getSelection?.()).toEqual({ start: 6, end: 11 });
    // Remote replaceText does not echo back through onChangeText.
    expect(changes).toEqual([]);

    act(() => {
      expect(handle.insertText?.("[Paseo](https://paseo.sh)")).toBe(true);
    });

    expect(handle.getText()).toBe("hello [Paseo](https://paseo.sh)");
    expect(changes).toEqual(["hello [Paseo](https://paseo.sh)"]);

    act(() => {
      handle.setSelection({ start: 0, end: 5 });
    });
    expect(handle.getSelection?.()).toEqual({ start: 0, end: 5 });

    act(() => {
      handle.reset();
    });
    expect(handle.getText()).toBe("");
    expect(handle.isFocused()).toBe(true);
  });

  it("lets composer onKeyPress intercept Enter while continuing lists on Shift+Enter", () => {
    const interceptedKeys: string[] = [];
    const changes: string[] = [];
    const mounted = mountEditor({
      initialValue: "- first item",
      onChangeText: (text) => changes.push(text),
      onKeyPress: (event) => {
        const native = event.nativeEvent as { key: string; shiftKey?: boolean };
        interceptedKeys.push(native.key);
        if (native.key === "Enter" && !native.shiftKey) {
          event.preventDefault();
        }
      },
    });
    const handle = mounted.inputRef.current!;

    act(() => {
      handle.focus();
      handle.setSelection({ start: 12, end: 12 });
      mounted.content.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      );
    });

    expect(interceptedKeys).toEqual(["Enter"]);
    expect(handle.getText()).toBe("- first item");

    act(() => {
      mounted.content.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });

    expect(handle.getText()).toBe("- first item\n- ");
    expect(changes.at(-1)).toBe("- first item\n- ");

    // Pressing Shift+Enter on an empty bullet item clears the prefix.
    act(() => {
      mounted.content.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Enter",
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        }),
      );
    });

    expect(handle.getText()).toBe("- first item\n");
  });

  it("defers onChangeText during IME composition and flushes on compositionend", async () => {
    const changes: string[] = [];
    const mounted = mountEditor({ onChangeText: (text) => changes.push(text) });
    const handle = mounted.inputRef.current!;

    act(() => {
      handle.focus();
      mounted.content.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      handle.insertText?.("你好");
    });

    expect(changes).toEqual([]);

    await act(async () => {
      mounted.content.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
      await Promise.resolve();
    });

    expect(changes).toEqual(["你好"]);
    expect(handle.getText()).toBe("你好");
  });

  it("respects minHeight and maxHeight bounds while scrolling long drafts", () => {
    const longDraft = Array.from({ length: 30 }, (_, index) => `- Line ${index + 1}`).join("\n");
    const mounted = mountEditor({ initialValue: longDraft, minHeight: 40, maxHeight: 140 });
    const editorEl = mounted.container.querySelector(".cm-editor") as HTMLElement;
    const scrollerEl = mounted.container.querySelector(".cm-scroller") as HTMLElement;

    expect(editorEl.getBoundingClientRect().height).toBeLessThanOrEqual(141);
    expect(scrollerEl.scrollHeight).toBeGreaterThan(scrollerEl.clientHeight);
  });

  it("does not intercept Shift+Tab so global composer mode switching stays intact", () => {
    const mounted = mountEditor({ initialValue: "- list item" });
    const event = new KeyboardEvent("keydown", {
      key: "Tab",
      shiftKey: true,
      bubbles: true,
      cancelable: true,
    });
    act(() => {
      mounted.inputRef.current?.focus();
      mounted.inputRef.current?.setSelection({ start: 2, end: 2 });
      mounted.content.dispatchEvent(event);
    });
    expect(event.defaultPrevented).toBe(false);
    expect(mounted.inputRef.current?.getText()).toBe("- list item");
  });

  it("inserts converted linked HTML paste exactly once via capture listener without double paste", () => {
    const changes: string[] = [];
    const mounted = mountEditor({ onChangeText: (text) => changes.push(text) });
    const handle = mounted.inputRef.current!;

    const onCapturePaste = (event: ClipboardEvent) => {
      const markdown = resolveLinkedClipboardMarkdown(event.clipboardData);
      if (markdown !== null && handle.insertText?.(markdown)) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    mounted.content.addEventListener("paste", onCapturePaste, true);

    try {
      const clipboard = new DataTransfer();
      clipboard.setData("text/html", 'Check <a href="https://paseo.sh">Paseo</a>');
      clipboard.setData("text/plain", "Check Paseo");
      const pasteEvent = new ClipboardEvent("paste", {
        clipboardData: clipboard,
        bubbles: true,
        cancelable: true,
      });

      act(() => {
        handle.focus();
        mounted.content.dispatchEvent(pasteEvent);
      });

      expect(pasteEvent.defaultPrevented).toBe(true);
      expect(handle.getText()).toBe("Check [Paseo](https://paseo.sh)");
      expect(changes).toEqual(["Check [Paseo](https://paseo.sh)"]);
    } finally {
      mounted.content.removeEventListener("paste", onCapturePaste, true);
    }
  });

  it("formats empty list prefixes immediately after a paragraph and avoids duplicate markers during IME composition", async () => {
    const client = cdp();
    const mounted = mountEditor({ initialValue: "帮我做几件事" });
    const { container, inputRef } = mounted;
    const handle = inputRef.current!;

    act(() => {
      handle.focus();
      handle.setSelection({ start: 6, end: 6 });
    });

    await userEvent.keyboard("{Shift>}{Enter}{/Shift}1. ");

    await vi.waitFor(() => {
      const lines = container.querySelectorAll(".cm-line");
      expect(lines.length).toBe(2);
      expect(lines[1]?.classList.contains("cm-md-ordered-line")).toBe(true);
      expect(lines[1]?.querySelector(".cm-md-ordered-widget")?.textContent).toBe("1.");
      expect(lines[1]?.textContent).toBe("1.");
    });
    expect(handle.getText()).toBe("帮我做几件事\n1. ");

    // Start Chinese IME composition immediately after `1. ` without committing yet.
    await client.send("Input.imeSetComposition", {
      text: "ceshi",
      selectionStart: 5,
      selectionEnd: 5,
    });

    await vi.waitFor(() => {
      const line2 = container.querySelectorAll(".cm-line")[1];
      expect(handle.getText()).toBe("帮我做几件事\n1. ceshi");
      expect(line2?.classList.contains("cm-md-ordered-line")).toBe(true);
      expect(line2?.querySelectorAll(".cm-md-ordered-widget").length).toBe(1);
      expect(line2?.textContent).toBe("1.ceshi");
    });

    // Commit Chinese text via IME.
    await client.send("Input.insertText", { text: "测试" });

    await vi.waitFor(() => {
      const line2 = container.querySelectorAll(".cm-line")[1];
      expect(handle.getText()).toBe("帮我做几件事\n1. 测试");
      expect(line2?.querySelectorAll(".cm-md-ordered-widget").length).toBe(1);
      expect(line2?.textContent).toBe("1.测试");
    });

    // Also verify `- ` after a paragraph with IME composition never flashes H2 or duplicates text.
    act(() => {
      handle.replaceText("帮我做几件事", { start: 6, end: 6 });
    });
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}- ");

    await vi.waitFor(() => {
      const lines = container.querySelectorAll(".cm-line");
      expect(lines[0]?.classList.contains("cm-md-h2")).toBe(false);
      expect(lines[1]?.classList.contains("cm-md-bullet-line")).toBe(true);
      expect(lines[1]?.querySelector(".cm-md-bullet-widget")?.textContent).toBe("•");
    });

    await client.send("Input.imeSetComposition", {
      text: "ceshi",
      selectionStart: 5,
      selectionEnd: 5,
    });
    await vi.waitFor(() => {
      const line2 = container.querySelectorAll(".cm-line")[1];
      expect(handle.getText()).toBe("帮我做几件事\n- ceshi");
      expect(line2?.querySelectorAll(".cm-md-bullet-widget").length).toBe(1);
      expect(line2?.textContent).toBe("•ceshi");
    });

    await client.send("Input.insertText", { text: "测试" });
    await vi.waitFor(() => {
      const line2 = container.querySelectorAll(".cm-line")[1];
      expect(handle.getText()).toBe("帮我做几件事\n- 测试");
      expect(line2?.querySelectorAll(".cm-md-bullet-widget").length).toBe(1);
      expect(line2?.textContent).toBe("•测试");
    });
  });

  it("formats empty bullet and nested list prefixes after paragraphs without flashing Setext H2", () => {
    const mounted = mountEditor({ initialValue: "说明如下" });
    const { container, inputRef } = mounted;
    const handle = inputRef.current!;

    act(() => {
      handle.focus();
      handle.setSelection({ start: 4, end: 4 });
      handle.insertText?.("\n-");
    });
    // Bare `-` on the active line below a paragraph should not flash the paragraph into H2.
    expect(container.querySelector(".cm-line.cm-md-h2")).toBeNull();

    // Typing a second `-` turns it into an intentional Setext H2 heading.
    act(() => {
      handle.insertText?.("-");
    });
    expect(container.querySelector(".cm-line.cm-md-h2")?.textContent).toBe("说明如下");

    // Replacing with `- ` renders a clean bullet list item without turning line 1 into H2.
    act(() => {
      handle.replaceText("说明如下\n- ", { start: 7, end: 7 });
    });
    expect(container.querySelector(".cm-line.cm-md-h2")).toBeNull();
    expect(container.querySelector(".cm-line.cm-md-bullet-line")).not.toBeNull();
    expect(container.querySelector(".cm-md-bullet-widget")?.textContent).toBe("•");

    // `* `, `+ `, `1) `, nested lists, and quoted lists after paragraphs all preview immediately.
    for (const [sample, expectedGlyph] of [
      ["说明如下\n* ", "•"],
      ["说明如下\n+ ", "•"],
      ["1. first\n  - ", "◦"],
      ["> 引用说明\n> - ", "•"],
    ] as const) {
      act(() => {
        handle.replaceText(sample, { start: sample.length, end: sample.length });
      });
      expect(container.querySelector(".cm-md-bullet-widget")?.textContent).toBe(expectedGlyph);
    }

    for (const [sample, expectedMarker] of [
      ["说明如下\n1) ", "1)"],
      ["- item\n  1. ", "1."],
      ["> 引用说明\n> 1. ", "1."],
    ] as const) {
      act(() => {
        handle.replaceText(sample, { start: sample.length, end: sample.length });
      });
      expect(container.querySelector(".cm-md-ordered-widget")?.textContent).toBe(expectedMarker);
    }

    // Non-interrupting patterns (non-1 ordered after paragraph, 4-space indent, fenced code) stay plain.
    for (const nonList of ["说明如下\n2. ", "说明如下\n    1. ", "```\n说明如下\n1. \n```"]) {
      act(() => {
        handle.replaceText(nonList, { start: nonList.length, end: nonList.length });
      });
      expect(container.querySelector(".cm-md-ordered-widget")).toBeNull();
    }
  });

  it("defers brand-new replace widgets during IME composition until compositionend so prefixes never duplicate", async () => {
    const client = cdp();
    const mounted = mountEditor();
    const { container, inputRef } = mounted;
    const handle = inputRef.current!;

    act(() => {
      handle.focus();
    });

    // Type `1.` without space so no replace widget exists before composition begins.
    await userEvent.keyboard("1.");
    await vi.waitFor(() => {
      expect(handle.getText()).toBe("1.");
      expect(container.querySelector(".cm-md-ordered-widget")).toBeNull();
    });

    // IME composition introduces the space and pinyin in the same text node.
    await client.send("Input.imeSetComposition", {
      text: " ni",
      selectionStart: 3,
      selectionEnd: 3,
    });

    await vi.waitFor(() => {
      const line = container.querySelector(".cm-line");
      expect(handle.getText()).toBe("1. ni");
      expect(line?.querySelector(".cm-md-ordered-widget")).toBeNull();
      expect(line?.textContent).toBe("1. ni");
    });

    // Committing text ends composition and immediately applies the ordered list widget.
    await client.send("Input.insertText", { text: " 你" });

    await vi.waitFor(() => {
      const line = container.querySelector(".cm-line");
      expect(handle.getText()).toBe("1. 你");
      expect(line?.querySelectorAll(".cm-md-ordered-widget").length).toBe(1);
      expect(line?.textContent).toBe("1.你");
    });

    // Also verify committing identical text (no final DOM diff on compositionend) still refreshes.
    act(() => {
      handle.replaceText("1.", { start: 2, end: 2 });
    });
    await client.send("Input.imeSetComposition", {
      text: " ok",
      selectionStart: 3,
      selectionEnd: 3,
    });
    await vi.waitFor(() => {
      expect(handle.getText()).toBe("1. ok");
      expect(container.querySelector(".cm-md-ordered-widget")).toBeNull();
    });

    await client.send("Input.insertText", { text: " ok" });
    await vi.waitFor(() => {
      const line = container.querySelector(".cm-line");
      expect(handle.getText()).toBe("1. ok");
      expect(line?.querySelectorAll(".cm-md-ordered-widget").length).toBe(1);
      expect(line?.textContent).toBe("1.ok");
    });
  });

  it("reuses CodeMirror StyleModules without growing style tags across re-renders, resizes, and remounts", () => {
    const mounted = mountEditor({ minHeight: 40, maxHeight: 160 });
    const { root, container, inputRef } = mounted;

    const findCodeMirrorStyleTag = () =>
      Array.from(document.querySelectorAll("style")).find((el) =>
        (el.textContent ?? "").includes(".cm-focused"),
      );

    const styleTag = findCodeMirrorStyleTag();
    expect(styleTag).toBeTruthy();

    const initialRules = styleTag!.sheet?.cssRules.length ?? 0;
    const initialLength = (styleTag!.textContent ?? "").length;

    const textContentDescriptor = Object.getOwnPropertyDescriptor(Node.prototype, "textContent");
    let styleTextWrites = 0;
    Object.defineProperty(styleTag!, "textContent", {
      configurable: true,
      get() {
        return textContentDescriptor?.get?.call(this);
      },
      set(value) {
        styleTextWrites += 1;
        textContentDescriptor?.set?.call(this, value);
      },
    });

    try {
      // Re-render repeatedly with fresh prop objects and changing pixel heights (e.g. window resize).
      const freshDataSets = Array.from({ length: 15 }, () => ({ composerInput: "" }));
      for (let i = 0; i < freshDataSets.length; i++) {
        act(() => {
          root.render(
            <ComposerMarkdownInput
              ref={inputRef}
              initialValue=""
              dataSet={freshDataSets[i]}
              accessibilityLabel="Message input"
              testID="composer-markdown-input"
              minHeight={40 + i}
              maxHeight={160 + i * 10}
            />,
          );
        });
      }

      const cmEditor = container.querySelector(".cm-editor") as HTMLElement | null;
      expect(cmEditor).not.toBeNull();
      expect(getComputedStyle(cmEditor!).minHeight).toBe("54px");
      expect(getComputedStyle(cmEditor!).maxHeight).toBe("300px");
      expect(styleTextWrites).toBe(0);
      expect(styleTag!.sheet?.cssRules.length ?? 0).toBe(initialRules);
      expect((styleTag!.textContent ?? "").length).toBe(initialLength);

      // Mounting additional editors (as retained workspaces do) must not append new CSS rules.
      const second = mountEditor({ minHeight: 48, maxHeight: 240 });
      expect(second.container.querySelector(".cm-editor")).not.toBeNull();
      expect(styleTag!.sheet?.cssRules.length ?? 0).toBe(initialRules);
      expect((styleTag!.textContent ?? "").length).toBe(initialLength);
    } finally {
      delete (styleTag as unknown as Record<string, unknown>).textContent;
    }
  });

  it("visually indents nested bullet, ordered, task, 4-space, and blockquote lists at accurate depths", () => {
    const twoSpaceBullets = ["- level 0", "  - level 1", "    - level 2"].join("\n");
    const fourSpaceBullets = ["- level 0", "    - level 1", "        - level 2"].join("\n");

    const mountedTwo = mountEditor({ initialValue: twoSpaceBullets, maxHeight: 300 });
    const twoLines = Array.from(mountedTwo.container.querySelectorAll(".cm-line")) as HTMLElement[];
    const twoPaddings = twoLines.map((line) =>
      Number.parseFloat(getComputedStyle(line).paddingLeft),
    );
    expect(twoPaddings[1]).toBeGreaterThan(twoPaddings[0]!);
    expect(twoPaddings[2]).toBeGreaterThan(twoPaddings[1]!);
    expect(
      Array.from(mountedTwo.container.querySelectorAll(".cm-md-bullet-widget")).map(
        (el) => el.textContent,
      ),
    ).toEqual(["•", "◦", "▪"]);

    // 4-space indented lists must map to depths 0, 1, 2 (not 0, 2, 4).
    const mountedFour = mountEditor({ initialValue: fourSpaceBullets, maxHeight: 300 });
    const fourLines = Array.from(
      mountedFour.container.querySelectorAll(".cm-line"),
    ) as HTMLElement[];
    const fourPaddings = fourLines.map((line) =>
      Number.parseFloat(getComputedStyle(line).paddingLeft),
    );
    expect(fourPaddings).toEqual(twoPaddings);
    expect(
      Array.from(mountedFour.container.querySelectorAll(".cm-md-bullet-widget")).map(
        (el) => el.textContent,
      ),
    ).toEqual(["•", "◦", "▪"]);

    // Blockquote nested lists must set --cm-list-depth and hide leading spaces after `> `.
    const quotedNested = ["> - quoted 0", ">   - quoted 1", ">     - quoted 2"].join("\n");
    const mountedQuote = mountEditor({ initialValue: quotedNested, maxHeight: 300 });
    const quoteLines = Array.from(
      mountedQuote.container.querySelectorAll(".cm-line"),
    ) as HTMLElement[];
    const quotePaddings = quoteLines.map((line) =>
      Number.parseFloat(getComputedStyle(line).paddingLeft),
    );
    expect(quotePaddings[1]).toBeGreaterThan(quotePaddings[0]!);
    expect(quotePaddings[2]).toBeGreaterThan(quotePaddings[1]!);
    expect(
      Array.from(mountedQuote.container.querySelectorAll(".cm-md-bullet-widget")).map(
        (el) => el.textContent,
      ),
    ).toEqual(["•", "◦", "▪"]);
    expect(quoteLines[1]?.textContent).toBe("◦quoted 1");
    expect(quoteLines[2]?.textContent).toBe("▪quoted 2");

    // Nested task lists visually indent cleanly too.
    const nestedTasks = ["- [ ] parent task", "  - [x] child task"].join("\n");
    const mountedTask = mountEditor({ initialValue: nestedTasks, maxHeight: 300 });
    const taskLines = Array.from(
      mountedTask.container.querySelectorAll(".cm-line"),
    ) as HTMLElement[];
    expect(Number.parseFloat(getComputedStyle(taskLines[1]!).paddingLeft)).toBeGreaterThan(
      Number.parseFloat(getComputedStyle(taskLines[0]!).paddingLeft),
    );
  });

  it("supports interactive multi-level ordered and mixed list indentation via Tab, Shift+Enter, and Backspace", async () => {
    const mounted = mountEditor({ initialValue: "", maxHeight: 300 });
    const { container, inputRef, content } = mounted;
    const handle = inputRef.current!;

    // Add a sibling button to verify Tab never leaks focus out while indenting lists.
    const siblingButton = document.createElement("button");
    siblingButton.textContent = "Next";
    mounted.container.appendChild(siblingButton);

    act(() => {
      handle.focus();
    });

    // Build a 3-level nested ordered list via Shift+Enter and Tab.
    await userEvent.keyboard(
      "1. first{Shift>}{Enter}{/Shift}{Tab}child{Shift>}{Enter}{/Shift}{Tab}grandchild",
    );

    const expectedNested = ["1. first", "   1. child", "      1. grandchild"].join("\n");
    await vi.waitFor(() => {
      expect(handle.getText()).toBe(expectedNested);
    });
    expect(document.activeElement).toBe(content);

    // Verify Live Preview renders all three lines as ordered list items with strictly increasing padding.
    const lines = Array.from(container.querySelectorAll(".cm-line")) as HTMLElement[];
    expect(lines.length).toBe(3);
    expect(lines.every((line) => line.classList.contains("cm-md-ordered-line"))).toBe(true);
    const paddings = lines.map((line) => Number.parseFloat(getComputedStyle(line).paddingLeft));
    expect(paddings[1]).toBeGreaterThan(paddings[0]!);
    expect(paddings[2]).toBeGreaterThan(paddings[1]!);

    // Verify the generated Markdown parses as genuine 3-level nested <ol> in CommonMark / markdown-it.
    const renderedHtml = createAssistantMarkdownParser().render(handle.getText());
    expect((renderedHtml.match(/<ol>/g) ?? []).length).toBe(3);

    // Extra Tab at the deepest valid stop stays in editor and does not corrupt the list.
    await userEvent.keyboard("{Tab}");
    expect(handle.getText()).toBe(expectedNested);
    expect(document.activeElement).toBe(content);

    // Shift+Enter on empty nested items outdents one level at a time, continuing parent numbering.
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    expect(handle.getText()).toBe(`${expectedNested}\n      2. `);

    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    expect(handle.getText()).toBe(`${expectedNested}\n   2. `);

    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    expect(handle.getText()).toBe(`${expectedNested}\n2. `);

    // Final Shift+Enter at top-level empty item exits the list.
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    expect(handle.getText()).toBe(`${expectedNested}\n`);
  });

  it("indents blank lines after lists, multi-line list selections, and preserves caret when indenting at line start", async () => {
    const mounted = mountEditor({ initialValue: "1. first\n", maxHeight: 300 });
    const { container, inputRef, content } = mounted;
    const handle = inputRef.current!;

    const siblingButton = document.createElement("button");
    siblingButton.textContent = "Next";
    mounted.container.appendChild(siblingButton);

    // Pressing Tab on an empty line right after `1. first` indents to 3 spaces so `- ` nests cleanly.
    act(() => {
      handle.focus();
      handle.setSelection({ start: "1. first\n".length, end: "1. first\n".length });
    });
    await userEvent.keyboard("{Tab}- sub");
    await vi.waitFor(() => {
      expect(handle.getText()).toBe("1. first\n   - sub");
    });
    expect(document.activeElement).toBe(content);
    expect(container.querySelector(".cm-md-bullet-widget")?.textContent).toBe("◦");

    // Multi-line selection Tab indents all selected list items while keeping relative hierarchy and numbering.
    const multiSample = ["1. a", "2. b", "   - b1", "3. c"].join("\n");
    const selStart = multiSample.indexOf("2. b");
    act(() => {
      handle.replaceText(multiSample, { start: selStart, end: multiSample.length });
    });
    await userEvent.keyboard("{Tab}");
    await vi.waitFor(() => {
      expect(handle.getText()).toBe(["1. a", "   1. b", "      - b1", "   2. c"].join("\n"));
    });
    expect(document.activeElement).toBe(content);

    // Pressing Tab when caret sits at line start (before bullet widget) must not explode raw prefix.
    act(() => {
      handle.replaceText("- item", { start: 0, end: 0 });
    });
    await userEvent.keyboard("{Tab}");
    await vi.waitFor(() => {
      expect(handle.getText()).toBe("  - item");
    });
    expect(container.querySelector(".cm-md-bullet-widget")?.textContent).toBe("◦");

    // Backspace after 3-space child marker outdents cleanly to column 0 (no stray leading space).
    act(() => {
      handle.replaceText("1. a\n   - child", { start: 10, end: 10 });
    });
    await userEvent.keyboard("{Backspace}");
    await vi.waitFor(() => {
      expect(handle.getText()).toBe("1. a\n- child");
    });

    // Tab on a plain non-list line still moves focus out of the editor.
    act(() => {
      handle.replaceText("plain paragraph", { start: 15, end: 15 });
    });
    await userEvent.keyboard("{Tab}");
    expect(document.activeElement).toBe(siblingButton);
  });

  it("previews 4-space and tab-indented empty nested list prefixes at depth 1 without jumping", () => {
    const mounted = mountEditor({ initialValue: "", maxHeight: 300 });
    const { container, inputRef } = mounted;
    const handle = inputRef.current!;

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
      act(() => {
        handle.replaceText(sample, { start: sample.length, end: sample.length });
      });
      const widget = container.querySelector(".cm-md-bullet-widget");
      expect(widget?.textContent, `sample: ${JSON.stringify(sample)}`).toBe("◦");
    }
  });

  it("auto-renumbers subsequent ordered items on Shift+Enter, Tab indent, Backspace, and supports single-step undo", async () => {
    const initial = ["1. 第一项", "2. 第二项", "3. 第三项"].join("\n");
    const mounted = mountEditor({ initialValue: initial, maxHeight: 300 });
    const { container, inputRef } = mounted;
    const handle = inputRef.current!;

    const secondLineEnd = initial.indexOf("2. 第二项") + "2. 第二项".length;
    act(() => {
      handle.focus();
      handle.setSelection({ start: secondLineEnd, end: secondLineEnd });
    });

    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    await vi.waitFor(() => {
      expect(handle.getText()).toBe(["1. 第一项", "2. 第二项", "3. ", "4. 第三项"].join("\n"));
    });
    expect(
      Array.from(container.querySelectorAll(".cm-md-ordered-widget")).map((el) => el.textContent),
    ).toEqual(["1.", "2.", "3.", "4."]);

    // Indenting the newly inserted item turns it into a nested `1.` (displayed as `a.`) and pulls `4.` back to `3.`.
    await userEvent.keyboard("{Tab}");
    await vi.waitFor(() => {
      expect(handle.getText()).toBe(["1. 第一项", "2. 第二项", "   1. ", "3. 第三项"].join("\n"));
    });
    expect(
      Array.from(container.querySelectorAll(".cm-md-ordered-widget")).map((el) => el.textContent),
    ).toEqual(["1.", "2.", "a.", "3."]);

    // Backspace outdents `   1. ` back to `3. ` and bumps `3. 第三项` back to `4. 第三项`.
    await userEvent.keyboard("{Backspace}");
    await vi.waitFor(() => {
      expect(handle.getText()).toBe(["1. 第一项", "2. 第二项", "3. ", "4. 第三项"].join("\n"));
    });

    // Another Backspace removes `3. ` and restores `4. 第三项` to `3. 第三项`.
    await userEvent.keyboard("{Backspace}");
    await vi.waitFor(() => {
      expect(handle.getText()).toBe(["1. 第一项", "2. 第二项", "", "3. 第三项"].join("\n"));
    });

    // Verify single-step undo reverses both the newline insertion and subsequent renumbering together.
    act(() => {
      handle.replaceText(initial, { start: secondLineEnd, end: secondLineEnd });
    });
    await userEvent.keyboard("{Shift>}{Enter}{/Shift}");
    await vi.waitFor(() => {
      expect(handle.getText()).toBe(["1. 第一项", "2. 第二项", "3. ", "4. 第三项"].join("\n"));
    });
    await userEvent.keyboard("{Control>}z{/Control}");
    await vi.waitFor(() => {
      expect(handle.getText()).toBe(initial);
    });
  });

  it("preserves nested list structure in CommonMark when renumbering crosses 9. -> 10.", async () => {
    const initial = ["8. eighth", "9. ninth", "   - child"].join("\n");
    const mounted = mountEditor({ initialValue: initial, maxHeight: 300 });
    const { inputRef } = mounted;
    const handle = inputRef.current!;

    const line1End = "8. eighth".length;
    act(() => {
      handle.focus();
      handle.setSelection({ start: line1End, end: line1End });
    });

    await userEvent.keyboard("{Shift>}{Enter}{/Shift}inserted");
    await vi.waitFor(() => {
      expect(handle.getText()).toBe(
        ["8. eighth", "9. inserted", "10. ninth", "    - child"].join("\n"),
      );
    });

    const renderedHtml = createAssistantMarkdownParser().render(handle.getText());
    expect((renderedHtml.match(/<ol\b/g) ?? []).length).toBe(1);
    expect((renderedHtml.match(/<ul>/g) ?? []).length).toBe(1);
    expect(renderedHtml).toContain("<li>ninth\n<ul>\n<li>child</li>\n</ul>\n</li>");
  });

  it("displays nested ordered list markers as 1. -> a. -> i. while keeping CommonMark digits in raw text", () => {
    const nested = [
      "1. level 1",
      "   1. level 2a",
      "   2. level 2b",
      "      1. level 3a",
      "      2. level 3b",
      "         1. level 4",
      "2. level 1 next",
    ].join("\n");
    const mounted = mountEditor({ initialValue: nested, maxHeight: 360 });
    const { container, inputRef } = mounted;
    const handle = inputRef.current!;

    expect(handle.getText()).toBe(nested);
    expect(
      Array.from(container.querySelectorAll(".cm-md-ordered-widget")).map((el) => el.textContent),
    ).toEqual(["1.", "a.", "b.", "i.", "ii.", "1.", "2."]);

    // Ordered list inside a bullet list starts at `1.`; an ordered list under an ordered ancestor uses `a.`.
    const mixed = [
      "- bullet",
      "  1. under bullet",
      "1. ordered",
      "   - mid bullet",
      "     1. nested",
    ].join("\n");
    act(() => {
      handle.replaceText(mixed, { start: mixed.length, end: mixed.length });
    });
    expect(
      Array.from(container.querySelectorAll(".cm-md-ordered-widget")).map((el) => el.textContent),
    ).toEqual(["1.", "1.", "a."]);

    // Pending empty nested ordered prefixes render the nested style immediately without flicker.
    for (const [sample, expected] of [
      ["1. first\n   1. ", ["1.", "a."]],
      ["1. first\n   1. child\n      1. ", ["1.", "a.", "i."]],
      ["1) first\n   1) child\n      1) grand", ["1)", "a)", "i)"]],
      ["> 1. quoted\n>    1. nested", ["1.", "a."]],
    ] as const) {
      act(() => {
        handle.replaceText(sample, { start: sample.length, end: sample.length });
      });
      expect(
        Array.from(container.querySelectorAll(".cm-md-ordered-widget")).map((el) => el.textContent),
        `sample: ${JSON.stringify(sample)}`,
      ).toEqual(expected);
    }
  });
});
