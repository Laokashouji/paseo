import { describe, expect, it } from "vitest";
import {
  computeMarkdownBackspaceEdit,
  computeMarkdownListIndentEdit,
  computeMarkdownNewlineContinuation,
  createComposerMarkdownTheme,
  type ComposerMarkdownTheme,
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
