import { ensureSyntaxTree } from "@codemirror/language";
import { EditorState, type TransactionSpec } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import {
  applyMarkdownBackspace,
  computeMarkdownBackspaceEdit,
  computeMarkdownListIndentEdit,
  computeMarkdownNewlineContinuation,
  createComposerMarkdownLanguageExtension,
  createComposerMarkdownTheme,
  formatOrderedListMarker,
  indentMarkdownListItem,
  insertMarkdownNewline,
  type ComposerMarkdownTheme,
  type MarkdownCommandView,
  type MarkdownListEditContext,
} from "./markdown-language.web";

describe("computeMarkdownNewlineContinuation", () => {
  it("continues bullet lists and preserves indentation", () => {
    expect(computeMarkdownNewlineContinuation("- first item", 12)).toEqual({
      replaceFrom: 12,
      replaceTo: 12,
      insert: "\n- ",
    });
    expect(computeMarkdownNewlineContinuation("  * nested", 10)).toEqual({
      replaceFrom: 10,
      replaceTo: 10,
      insert: "\n  * ",
    });
  });

  it("exits an empty bullet list item", () => {
    expect(computeMarkdownNewlineContinuation("- ", 2)).toEqual({
      replaceFrom: 0,
      replaceTo: 2,
      insert: "",
    });
  });

  it("increments ordered list numbers and exits empty items", () => {
    expect(computeMarkdownNewlineContinuation("1. step one", 11)).toEqual({
      replaceFrom: 11,
      replaceTo: 11,
      insert: "\n2. ",
    });
    expect(computeMarkdownNewlineContinuation("  9) item", 9)).toEqual({
      replaceFrom: 9,
      replaceTo: 9,
      insert: "\n  10) ",
    });
    expect(computeMarkdownNewlineContinuation("2. ", 3)).toEqual({
      replaceFrom: 0,
      replaceTo: 3,
      insert: "",
    });
  });

  it("continues checked and unchecked task lists as unchecked", () => {
    expect(computeMarkdownNewlineContinuation("- [x] done", 10)).toEqual({
      replaceFrom: 10,
      replaceTo: 10,
      insert: "\n- [ ] ",
    });
    expect(computeMarkdownNewlineContinuation("- [ ] ", 6)).toEqual({
      replaceFrom: 0,
      replaceTo: 6,
      insert: "",
    });
  });

  it("continues and exits blockquotes", () => {
    expect(computeMarkdownNewlineContinuation("> quoted", 8)).toEqual({
      replaceFrom: 8,
      replaceTo: 8,
      insert: "\n> ",
    });
    expect(computeMarkdownNewlineContinuation("> ", 2)).toEqual({
      replaceFrom: 0,
      replaceTo: 2,
      insert: "",
    });
  });

  it("outdents empty nested list items one level before exiting the list", () => {
    expect(computeMarkdownNewlineContinuation("  - ", 4)).toEqual({
      replaceFrom: 0,
      replaceTo: 4,
      insert: "- ",
    });
    expect(computeMarkdownNewlineContinuation("    - [ ] ", 10)).toEqual({
      replaceFrom: 0,
      replaceTo: 10,
      insert: "  - [ ] ",
    });

    const underOrdered: MarkdownListEditContext = {
      ancestors: [
        {
          indent: "",
          indentColumn: 0,
          contentColumn: 3,
          kind: "ordered",
          orderedNumber: 1,
          orderedDelim: ".",
        },
        {
          indent: "   ",
          indentColumn: 3,
          contentColumn: 6,
          kind: "ordered",
          orderedNumber: 1,
          orderedDelim: ".",
        },
      ],
      precedingItems: [
        {
          indent: "   ",
          indentColumn: 3,
          contentColumn: 6,
          kind: "ordered",
          orderedNumber: 1,
          orderedDelim: ".",
        },
        {
          indent: "",
          indentColumn: 0,
          contentColumn: 3,
          kind: "ordered",
          orderedNumber: 1,
          orderedDelim: ".",
        },
      ],
    };
    expect(computeMarkdownNewlineContinuation("   2. ", 6, underOrdered)).toEqual({
      replaceFrom: 0,
      replaceTo: 6,
      insert: "2. ",
    });
    expect(computeMarkdownNewlineContinuation("   - ", 5, underOrdered)).toEqual({
      replaceFrom: 0,
      replaceTo: 5,
      insert: "2. ",
    });
  });

  it("continues and outdents lists inside blockquotes", () => {
    expect(computeMarkdownNewlineContinuation("> - item", 8)).toEqual({
      replaceFrom: 8,
      replaceTo: 8,
      insert: "\n> - ",
    });
    expect(computeMarkdownNewlineContinuation(">   - nested", 12)).toEqual({
      replaceFrom: 12,
      replaceTo: 12,
      insert: "\n>   - ",
    });
    expect(computeMarkdownNewlineContinuation(">   - ", 6)).toEqual({
      replaceFrom: 2,
      replaceTo: 6,
      insert: "- ",
    });
    expect(computeMarkdownNewlineContinuation("> - ", 4)).toEqual({
      replaceFrom: 2,
      replaceTo: 4,
      insert: "",
    });
  });

  it("returns null for ordinary lines", () => {
    expect(computeMarkdownNewlineContinuation("plain text", 10)).toBeNull();
    expect(computeMarkdownNewlineContinuation("# heading", 9)).toBeNull();
  });
});

describe("computeMarkdownBackspaceEdit", () => {
  it("strips top-level list, task, ordered, heading, and blockquote prefixes right after the marker", () => {
    expect(computeMarkdownBackspaceEdit("- item", 2)).toEqual({
      replaceFrom: 0,
      replaceTo: 2,
      insert: "",
    });
    expect(computeMarkdownBackspaceEdit("- ", 2)).toEqual({
      replaceFrom: 0,
      replaceTo: 2,
      insert: "",
    });
    expect(computeMarkdownBackspaceEdit("- [ ] todo", 6)).toEqual({
      replaceFrom: 0,
      replaceTo: 6,
      insert: "",
    });
    expect(computeMarkdownBackspaceEdit("1. first", 3)).toEqual({
      replaceFrom: 0,
      replaceTo: 3,
      insert: "",
    });
    expect(computeMarkdownBackspaceEdit("### Title", 4)).toEqual({
      replaceFrom: 0,
      replaceTo: 4,
      insert: "",
    });
    expect(computeMarkdownBackspaceEdit("> quoted", 2)).toEqual({
      replaceFrom: 0,
      replaceTo: 2,
      insert: "",
    });
  });

  it("outdents indented list items by one level before removing the marker", () => {
    expect(computeMarkdownBackspaceEdit("  - nested", 4)).toEqual({
      replaceFrom: 0,
      replaceTo: 2,
      insert: "",
    });
    expect(computeMarkdownBackspaceEdit("    - [x] deep", 10)).toEqual({
      replaceFrom: 2,
      replaceTo: 4,
      insert: "",
    });
    expect(computeMarkdownBackspaceEdit("\t1. tabbed", 4)).toEqual({
      replaceFrom: 0,
      replaceTo: 1,
      insert: "",
    });
  });

  it("removes only the innermost level of nested blockquotes", () => {
    expect(computeMarkdownBackspaceEdit("> > nested", 4)).toEqual({
      replaceFrom: 2,
      replaceTo: 4,
      insert: "",
    });
  });

  it("outdents to parent indent stop and renumbers ordered items when context is provided", () => {
    const underOrdered: MarkdownListEditContext = {
      ancestors: [
        {
          indent: "",
          indentColumn: 0,
          contentColumn: 3,
          kind: "ordered",
          orderedNumber: 1,
          orderedDelim: ".",
        },
      ],
      precedingItems: [
        {
          indent: "",
          indentColumn: 0,
          contentColumn: 3,
          kind: "ordered",
          orderedNumber: 1,
          orderedDelim: ".",
        },
      ],
    };
    expect(computeMarkdownBackspaceEdit("   - child", 5, underOrdered)).toEqual({
      replaceFrom: 0,
      replaceTo: 3,
      insert: "",
    });
    expect(computeMarkdownBackspaceEdit("   1. child", 6, underOrdered)).toEqual({
      replaceFrom: 0,
      replaceTo: 6,
      insert: "2. ",
    });
    expect(computeMarkdownBackspaceEdit(">   - quoted", 6)).toEqual({
      replaceFrom: 2,
      replaceTo: 4,
      insert: "",
    });
    expect(computeMarkdownBackspaceEdit("> - quoted", 4)).toEqual({
      replaceFrom: 2,
      replaceTo: 4,
      insert: "",
    });
  });

  it("returns null when caret is inside body text or on an ordinary line", () => {
    expect(computeMarkdownBackspaceEdit("- item", 3)).toBeNull();
    expect(computeMarkdownBackspaceEdit("### Title", 5)).toBeNull();
    expect(computeMarkdownBackspaceEdit("plain text", 5)).toBeNull();
    expect(computeMarkdownBackspaceEdit("- item", 0)).toBeNull();
  });
});

describe("computeMarkdownListIndentEdit", () => {
  it("indents bullet, ordered, and task list items by two spaces", () => {
    expect(computeMarkdownListIndentEdit("- item")).toEqual({
      replaceFrom: 0,
      replaceTo: 0,
      insert: "  ",
    });
    expect(computeMarkdownListIndentEdit("1. first")).toEqual({
      replaceFrom: 0,
      replaceTo: 0,
      insert: "  ",
    });
    expect(computeMarkdownListIndentEdit("  - [ ] todo")).toEqual({
      replaceFrom: 0,
      replaceTo: 0,
      insert: "  ",
    });
  });

  it("aligns nested indentation to parent content column and resets nested ordered numbers", () => {
    const underOrderedOne: MarkdownListEditContext = {
      ancestors: [
        {
          indent: "",
          indentColumn: 0,
          contentColumn: 3,
          kind: "ordered",
          orderedNumber: 1,
          orderedDelim: ".",
        },
      ],
      precedingItems: [
        {
          indent: "",
          indentColumn: 0,
          contentColumn: 3,
          kind: "ordered",
          orderedNumber: 1,
          orderedDelim: ".",
        },
      ],
    };
    expect(computeMarkdownListIndentEdit("2. sub", underOrderedOne)).toEqual({
      replaceFrom: 0,
      replaceTo: 3,
      insert: "   1. ",
    });
    expect(computeMarkdownListIndentEdit("- sub", underOrderedOne)).toEqual({
      replaceFrom: 0,
      replaceTo: 0,
      insert: "   ",
    });
    expect(computeMarkdownListIndentEdit("  - sub", underOrderedOne)).toEqual({
      replaceFrom: 0,
      replaceTo: 2,
      insert: "   ",
    });
    // Already at the deepest valid stop under `1. ` — do not over-indent into broken Markdown.
    expect(computeMarkdownListIndentEdit("   - sub", underOrderedOne)).toBeNull();

    const underOrderedTen: MarkdownListEditContext = {
      ancestors: [
        {
          indent: "",
          indentColumn: 0,
          contentColumn: 4,
          kind: "ordered",
          orderedNumber: 10,
          orderedDelim: ".",
        },
      ],
      precedingItems: [
        {
          indent: "",
          indentColumn: 0,
          contentColumn: 4,
          kind: "ordered",
          orderedNumber: 10,
          orderedDelim: ".",
        },
      ],
    };
    expect(computeMarkdownListIndentEdit("11. sub", underOrderedTen)).toEqual({
      replaceFrom: 0,
      replaceTo: 4,
      insert: "    1. ",
    });

    const withExistingSubOrdered: MarkdownListEditContext = {
      ancestors: [
        {
          indent: "",
          indentColumn: 0,
          contentColumn: 3,
          kind: "ordered",
          orderedNumber: 1,
          orderedDelim: ".",
        },
        {
          indent: "   ",
          indentColumn: 3,
          contentColumn: 6,
          kind: "ordered",
          orderedNumber: 2,
          orderedDelim: ".",
        },
      ],
      precedingItems: [
        {
          indent: "   ",
          indentColumn: 3,
          contentColumn: 6,
          kind: "ordered",
          orderedNumber: 2,
          orderedDelim: ".",
        },
        {
          indent: "",
          indentColumn: 0,
          contentColumn: 3,
          kind: "ordered",
          orderedNumber: 1,
          orderedDelim: ".",
        },
      ],
    };
    expect(computeMarkdownListIndentEdit("2. next", withExistingSubOrdered)).toEqual({
      replaceFrom: 0,
      replaceTo: 3,
      insert: "   3. ",
    });
    expect(
      computeMarkdownListIndentEdit("> - quoted", { ancestors: [], precedingItems: [] }),
    ).toEqual({
      replaceFrom: 2,
      replaceTo: 2,
      insert: "  ",
    });
  });

  it("returns null for non-list lines and respects max nesting depth", () => {
    expect(computeMarkdownListIndentEdit("plain text")).toBeNull();
    expect(computeMarkdownListIndentEdit("### heading")).toBeNull();
    expect(computeMarkdownListIndentEdit("            - too deep")).toBeNull();
  });
});

describe("createComposerMarkdownTheme", () => {
  const baseTheme: ComposerMarkdownTheme = {
    colorScheme: "dark",
    foreground: "#e4e4e7",
    foregroundMuted: "#a1a1aa",
    foregroundExtraMuted: "#71717a",
    accent: "#20744a",
    accentBright: "#34d399",
    accentForeground: "#ffffff",
    border: "#27272a",
    codeBackground: "#18181b",
    selection: "rgba(52, 211, 153, 0.25)",
    cursor: "#ffffff",
    uiFont: "Inter, sans-serif",
    monoFont: "JetBrains Mono, monospace",
    contentFontSize: 14,
    codeFontSize: 13,
    syntax: {
      keyword: "#c084fc",
      comment: "#71717a",
      string: "#86efac",
      number: "#fbbf24",
      literal: "#fb923c",
      function: "#38bdf8",
      definition: "#60a5fa",
      class: "#f59e0b",
      type: "#60a5fa",
      tag: "#f87171",
      attribute: "#fcd34d",
      property: "#93c5fd",
      variable: "#e4e4e7",
      operator: "#f472b6",
      punctuation: "#a1a1aa",
      regexp: "#34d399",
      escape: "#f472b6",
      meta: "#71717a",
      heading: "#e4e4e7",
      link: "#34d399",
      diffAddition: "#4ade80",
      diffDeletion: "#f87171",
    },
  };

  it("reuses the same extension reference for distinct theme objects with identical values", () => {
    const first = createComposerMarkdownTheme({ ...baseTheme, syntax: { ...baseTheme.syntax } });
    const second = createComposerMarkdownTheme({ ...baseTheme, syntax: { ...baseTheme.syntax } });

    expect(second).toBe(first);
  });

  it("creates a distinct extension when theme colors or font sizes change", () => {
    const base = createComposerMarkdownTheme(baseTheme);
    const zoomed = createComposerMarkdownTheme({ ...baseTheme, contentFontSize: 16 });
    const recolored = createComposerMarkdownTheme({
      ...baseTheme,
      syntax: { ...baseTheme.syntax, keyword: "#f43f5e" },
    });
    const relinked = createComposerMarkdownTheme({
      ...baseTheme,
      linkColor: "#60a5fa",
    });

    expect(zoomed).not.toBe(base);
    expect(recolored).not.toBe(base);
    expect(relinked).not.toBe(base);
  });
});

interface TestEditorHarness {
  view: MarkdownCommandView;
  text: () => string;
  selection: () => { anchor: number; head: number };
}

function createCommandHarness(
  doc: string,
  selection: { anchor: number; head?: number },
): TestEditorHarness {
  let state = EditorState.create({
    doc,
    selection: { anchor: selection.anchor, head: selection.head ?? selection.anchor },
    extensions: [createComposerMarkdownLanguageExtension()],
  });
  ensureSyntaxTree(state, state.doc.length, 5000);

  const view: MarkdownCommandView = {
    get state() {
      return state;
    },
    composing: false,
    dispatch(edit: TransactionSpec) {
      state = state.update(edit).state;
      ensureSyntaxTree(state, state.doc.length, 5000);
    },
  };

  return {
    view,
    text: () => state.doc.toString(),
    selection: () => ({
      anchor: state.selection.main.anchor,
      head: state.selection.main.head,
    }),
  };
}

describe("ordered list auto-renumbering commands", () => {
  it("renumbers subsequent sibling items when pressing Enter in the middle of an ordered list", () => {
    const initial = ["1. first", "2. second", "3. third", "4. fourth"].join("\n");
    const caret = initial.indexOf("2. second") + "2. second".length;
    const harness = createCommandHarness(initial, { anchor: caret });

    expect(insertMarkdownNewline(harness.view)).toBe(true);
    expect(harness.text()).toBe(
      ["1. first", "2. second", "3. ", "4. third", "5. fourth"].join("\n"),
    );
    expect(harness.selection()).toEqual({
      anchor: harness.text().indexOf("3. ") + 3,
      head: harness.text().indexOf("3. ") + 3,
    });
  });

  it("splits an ordered item mid-line and renumbers subsequent items while keeping delimiter and start offset", () => {
    const splitDoc = ["1. a", "2. hello world", "3. c"].join("\n");
    const splitPos = splitDoc.indexOf("world");
    const splitHarness = createCommandHarness(splitDoc, { anchor: splitPos });

    expect(insertMarkdownNewline(splitHarness.view)).toBe(true);
    expect(splitHarness.text()).toBe(["1. a", "2. hello ", "3. world", "4. c"].join("\n"));
    expect(splitHarness.selection()).toEqual({
      anchor: splitHarness.text().indexOf("world"),
      head: splitHarness.text().indexOf("world"),
    });

    const parenDoc = ["5) alpha", "6) beta", "7) gamma", "1. separate"].join("\n");
    const parenPos = parenDoc.indexOf("6) beta") + "6) beta".length;
    const parenHarness = createCommandHarness(parenDoc, { anchor: parenPos });

    expect(insertMarkdownNewline(parenHarness.view)).toBe(true);
    expect(parenHarness.text()).toBe(
      ["5) alpha", "6) beta", "7) ", "8) gamma", "1. separate"].join("\n"),
    );
  });

  it("skips nested sublists and continuation lines without touching outer or inner levels", () => {
    const outerDoc = [
      "1. first",
      "2. second",
      "   - nested bullet",
      "   1. nested ordered 1",
      "   2. nested ordered 2",
      "   indented note",
      "3. third",
    ].join("\n");
    const outerPos = outerDoc.indexOf("2. second") + "2. second".length;
    const outerHarness = createCommandHarness(outerDoc, { anchor: outerPos });

    expect(insertMarkdownNewline(outerHarness.view)).toBe(true);
    expect(outerHarness.text()).toBe(
      [
        "1. first",
        "2. second",
        "3. ",
        "   - nested bullet",
        "   1. nested ordered 1",
        "   2. nested ordered 2",
        "   indented note",
        "4. third",
      ].join("\n"),
    );

    const innerDoc = ["1. first", "   1. s1", "   2. s2", "   3. s3", "2. second"].join("\n");
    const innerPos = innerDoc.indexOf("   2. s2") + "   2. s2".length;
    const innerHarness = createCommandHarness(innerDoc, { anchor: innerPos });

    expect(insertMarkdownNewline(innerHarness.view)).toBe(true);
    expect(innerHarness.text()).toBe(
      ["1. first", "   1. s1", "   2. s2", "   3. ", "   4. s3", "2. second"].join("\n"),
    );
  });

  it("ignores fenced code blocks inside list items and stops at top-level fences, bullets, and blockquotes", () => {
    const fencedDoc = [
      "1. first",
      "2. second",
      "   ```md",
      "   3. inside code",
      "   4. also inside code",
      "   ```",
      "3. third",
      "  ```",
      "  4. inside top-level two-space fence",
      "  ```",
      "4. after top-level fence",
    ].join("\n");
    const fencedPos = fencedDoc.indexOf("2. second") + "2. second".length;
    const fencedHarness = createCommandHarness(fencedDoc, { anchor: fencedPos });

    expect(insertMarkdownNewline(fencedHarness.view)).toBe(true);
    expect(fencedHarness.text()).toBe(
      [
        "1. first",
        "2. second",
        "3. ",
        "   ```md",
        "   3. inside code",
        "   4. also inside code",
        "   ```",
        "4. third",
        "  ```",
        "  4. inside top-level two-space fence",
        "  ```",
        "4. after top-level fence",
      ].join("\n"),
    );

    const quotedDoc = ["> 1. first", "> 2. second", "> 3. third", "1. outside quote"].join("\n");
    const quotedPos = quotedDoc.indexOf("> 2. second") + "> 2. second".length;
    const quotedHarness = createCommandHarness(quotedDoc, { anchor: quotedPos });

    expect(insertMarkdownNewline(quotedHarness.view)).toBe(true);
    expect(quotedHarness.text()).toBe(
      ["> 1. first", "> 2. second", "> 3. ", "> 4. third", "1. outside quote"].join("\n"),
    );
  });

  it("renumbers loose lists across blank lines while preserving independent lists restarted at 1.", () => {
    const looseDoc = ["1. first", "", "2. second", "", "3. third"].join("\n");
    const loosePos = looseDoc.indexOf("2. second") + "2. second".length;
    const looseHarness = createCommandHarness(looseDoc, { anchor: loosePos });

    expect(insertMarkdownNewline(looseHarness.view)).toBe(true);
    expect(looseHarness.text()).toBe(
      ["1. first", "", "2. second", "3. ", "", "4. third"].join("\n"),
    );

    const separateDoc = ["1. first", "2. second", "", "1. new list", "2. item"].join("\n");
    const separatePos = separateDoc.indexOf("2. second") + "2. second".length;
    const separateHarness = createCommandHarness(separateDoc, { anchor: separatePos });

    expect(insertMarkdownNewline(separateHarness.view)).toBe(true);
    expect(separateHarness.text()).toBe(
      ["1. first", "2. second", "3. ", "", "1. new list", "2. item"].join("\n"),
    );
  });

  it("shifts nested child indentation when renumbering crosses a digit boundary (9. -> 10.)", () => {
    const doc = [
      "8. eighth",
      "9. ninth",
      "   - sub item",
      "     - deep item",
      "10. tenth",
      "    - stays at four",
    ].join("\n");
    const pos = doc.indexOf("8. eighth") + "8. eighth".length;
    const harness = createCommandHarness(doc, { anchor: pos });

    expect(insertMarkdownNewline(harness.view)).toBe(true);
    expect(harness.text()).toBe(
      [
        "8. eighth",
        "9. ",
        "10. ninth",
        "    - sub item",
        "      - deep item",
        "11. tenth",
        "    - stays at four",
      ].join("\n"),
    );
  });

  it("closes numbering gaps when exiting an empty ordered item or outdenting a nested item on Enter", () => {
    const exitDoc = ["1. first", "2. ", "3. third", "4. fourth"].join("\n");
    const exitPos = exitDoc.indexOf("2. ") + 3;
    const exitHarness = createCommandHarness(exitDoc, { anchor: exitPos });

    expect(insertMarkdownNewline(exitHarness.view)).toBe(true);
    expect(exitHarness.text()).toBe(["1. first", "", "2. third", "3. fourth"].join("\n"));

    const outdentNestedDoc = ["1. first", "   1. s1", "   2. ", "   3. s3", "2. second"].join("\n");
    const outdentNestedPos = outdentNestedDoc.indexOf("   2. ") + 6;
    const outdentNestedHarness = createCommandHarness(outdentNestedDoc, {
      anchor: outdentNestedPos,
    });

    expect(insertMarkdownNewline(outdentNestedHarness.view)).toBe(true);
    expect(outdentNestedHarness.text()).toBe(
      ["1. first", "   1. s1", "2. ", "   1. s3", "3. second"].join("\n"),
    );

    const outdentMixedDoc = ["1. first", "   - s1", "   - ", "2. second"].join("\n");
    const outdentMixedPos = outdentMixedDoc.lastIndexOf("   - ") + 5;
    const outdentMixedHarness = createCommandHarness(outdentMixedDoc, {
      anchor: outdentMixedPos,
    });

    expect(insertMarkdownNewline(outdentMixedHarness.view)).toBe(true);
    expect(outdentMixedHarness.text()).toBe(["1. first", "   - s1", "2. ", "3. second"].join("\n"));
  });

  it("renumbers subsequent items on Backspace marker removal and outdent", () => {
    const emptyBackspaceDoc = ["1. first", "2. ", "3. third"].join("\n");
    const emptyBackspaceHarness = createCommandHarness(emptyBackspaceDoc, {
      anchor: emptyBackspaceDoc.indexOf("2. ") + 3,
    });
    expect(applyMarkdownBackspace(emptyBackspaceHarness.view, [])).toBe(true);
    expect(emptyBackspaceHarness.text()).toBe(["1. first", "", "2. third"].join("\n"));

    const lazyDoc = ["1. first", "2. note", "3. third"].join("\n");
    const lazyHarness = createCommandHarness(lazyDoc, { anchor: lazyDoc.indexOf("note") });
    expect(applyMarkdownBackspace(lazyHarness.view, [])).toBe(true);
    expect(lazyHarness.text()).toBe(["1. first", "note", "2. third"].join("\n"));

    const separatedDoc = ["1. first", "", "2. para", "3. third"].join("\n");
    const separatedHarness = createCommandHarness(separatedDoc, {
      anchor: separatedDoc.indexOf("para"),
    });
    expect(applyMarkdownBackspace(separatedHarness.view, [])).toBe(true);
    expect(separatedHarness.text()).toBe(["1. first", "", "para", "1. third"].join("\n"));

    const firstItemDoc = ["1. para", "2. second", "3. third"].join("\n");
    const firstItemHarness = createCommandHarness(firstItemDoc, {
      anchor: firstItemDoc.indexOf("para"),
    });
    expect(applyMarkdownBackspace(firstItemHarness.view, [])).toBe(true);
    expect(firstItemHarness.text()).toBe(["para", "1. second", "2. third"].join("\n"));

    const outdentDoc = ["1. first", "   1. sub1", "   2. sub2", "2. second"].join("\n");
    const outdentHarness = createCommandHarness(outdentDoc, {
      anchor: outdentDoc.indexOf("sub1"),
    });
    expect(applyMarkdownBackspace(outdentHarness.view, [])).toBe(true);
    expect(outdentHarness.text()).toBe(
      ["1. first", "2. sub1", "   1. sub2", "3. second"].join("\n"),
    );
  });

  it("renumbers both parent and target levels on single-line and multi-line Tab indentation", () => {
    const singleDoc = ["1. a", "2. b", "   1. s1", "   2. s2", "3. c"].join("\n");
    const singleHarness = createCommandHarness(singleDoc, {
      anchor: singleDoc.indexOf("2. b") + 3,
    });
    expect(indentMarkdownListItem(singleHarness.view)).toBe(true);
    expect(singleHarness.text()).toBe(
      ["1. a", "   1. b", "   2. s1", "   3. s2", "2. c"].join("\n"),
    );

    const multiDoc = ["1. a", "2. b", "3. c", "4. d"].join("\n");
    const selStart = multiDoc.indexOf("2. b");
    const line4Start = multiDoc.indexOf("4. d");
    const multiHarness = createCommandHarness(multiDoc, { anchor: selStart, head: line4Start });

    expect(indentMarkdownListItem(multiHarness.view)).toBe(true);
    expect(multiHarness.text()).toBe(["1. a", "   1. b", "   2. c", "2. d"].join("\n"));
    // Selection ending at line 4 start must stay at line 4 start, not consume the renumbered "2".
    expect(multiHarness.selection().head).toBe(multiHarness.text().indexOf("2. d"));
  });
});

describe("formatOrderedListMarker", () => {
  it("cycles decimal, lower-alpha, and lower-roman markers by ordered nesting depth", () => {
    expect(formatOrderedListMarker("1.", 0)).toBe("1.");
    expect(formatOrderedListMarker("12)", 0)).toBe("12)");

    expect(formatOrderedListMarker("1.", 1)).toBe("a.");
    expect(formatOrderedListMarker("2.", 1)).toBe("b.");
    expect(formatOrderedListMarker("26.", 1)).toBe("z.");
    expect(formatOrderedListMarker("27.", 1)).toBe("aa.");
    expect(formatOrderedListMarker("28.", 1)).toBe("ab.");
    expect(formatOrderedListMarker("52.", 1)).toBe("az.");
    expect(formatOrderedListMarker("53.", 1)).toBe("ba.");
    expect(formatOrderedListMarker("3)", 1)).toBe("c)");

    expect(formatOrderedListMarker("1.", 2)).toBe("i.");
    expect(formatOrderedListMarker("2.", 2)).toBe("ii.");
    expect(formatOrderedListMarker("4.", 2)).toBe("iv.");
    expect(formatOrderedListMarker("9.", 2)).toBe("ix.");
    expect(formatOrderedListMarker("14.", 2)).toBe("xiv.");
    expect(formatOrderedListMarker("42)", 2)).toBe("xlii)");

    // Cycles back every 3 ordered levels.
    expect(formatOrderedListMarker("1.", 3)).toBe("1.");
    expect(formatOrderedListMarker("2.", 4)).toBe("b.");
    expect(formatOrderedListMarker("3.", 5)).toBe("iii.");
  });

  it("falls back to raw decimal for zero or out-of-range roman values", () => {
    expect(formatOrderedListMarker("0.", 1)).toBe("0.");
    expect(formatOrderedListMarker("0.", 2)).toBe("0.");
    expect(formatOrderedListMarker("4000.", 2)).toBe("4000.");
  });
});
