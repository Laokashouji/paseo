import {
  EditorSelection,
  EditorState as MarkdownState,
  type TransactionSpec,
} from "@codemirror/state";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { highlightTree } from "@lezer/highlight";
import { StyleModule } from "style-mod";
import type { Node as PromptNode } from "@tiptap/pm/model";
import type { EditorState } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import {
  applyMarkdownBackspace,
  buildMarkdownLivePreview,
  composerMarkdownHighlightStyle,
  composerMarkdownThemeRules,
  createComposerMarkdownLanguageExtension,
  getComposerMarkdownThemeKey,
  indentMarkdownListItem,
  insertMarkdownNewline,
  markdownWidgetElement,
  markdownWidgetKey,
  type ComposerMarkdownTheme,
  type MarkdownLivePreviewState,
} from "@/composer/input/markdown-language.web";
import { findTextChange } from "../prompt/text-change";
import {
  documentChange,
  offsetOf,
  positionInLine,
  promptSlice,
  promptText,
  selectionAt,
} from "./prompt-document.web";

function makeTheme(theme: ComposerMarkdownTheme) {
  const className = StyleModule.newName();
  const styles = new StyleModule(composerMarkdownThemeRules(theme), {
    finish: (selector) =>
      selector.includes("&")
        ? selector.replaceAll("&", "." + className)
        : "." + className + " " + selector,
  });
  const highlighter = composerMarkdownHighlightStyle(theme);
  return { className, styles, highlighter };
}

const themes = new Map<string, ReturnType<typeof makeTheme>>();
export function promptMarkdownTheme(theme: ComposerMarkdownTheme) {
  const key = getComposerMarkdownThemeKey(theme);
  let result = themes.get(key);
  if (!result) {
    result = makeTheme(theme);
    themes.set(key, result);
  }
  return result;
}

/** Maps Markdown source ranges into the prompt's paragraphs, where a token occupies one position. */
class PromptSource {
  readonly text: string;
  readonly paragraphs: number[] = [];
  constructor(readonly doc: PromptNode) {
    this.text = promptText(doc);
    doc.forEach((_line, offset) => this.paragraphs.push(offset));
  }

  position(state: MarkdownState, offset: number): number {
    const line = state.doc.lineAt(offset);
    const index = line.number - 1;
    return (
      this.paragraphs[index] +
      1 +
      positionInLine(this.doc.child(index), {
        offset: offset - line.from,
        edge: "nearest",
      })
    );
  }
}

// Visually collapses raw Markdown delimiters without `display: none` so Blink keeps them in the
// layout tree and never loses active IME compositions or collapses selections across them.
const HIDDEN_MARK_STYLE =
  "display:inline-block;width:0;height:0;overflow:hidden;font-size:0;line-height:0;white-space:nowrap;vertical-align:baseline;pointer-events:none;color:transparent";

function createHiddenBoundaryWidget(): HTMLElement {
  const span = document.createElement("span");
  span.setAttribute("aria-hidden", "true");
  span.setAttribute("data-markdown-boundary", "");
  return span;
}

/** CodeMirror computes syntax and list edits; ProseMirror owns the text, token nodes and undo. */
export class PromptMarkdown {
  private source?: PromptSource;
  private viewport = { from: 0, to: 0 };
  private refreshFrame = 0;

  scheduleRefresh(view: EditorView) {
    if (this.refreshFrame) return;
    this.refreshFrame = requestAnimationFrame(() => {
      this.refreshFrame = 0;
      if (view.isDestroyed || !view.dom.isConnected) return;
      const bounds = view.dom.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return;
      if (this.state.doc.length > 8192) {
        const left = bounds.left + 1;
        const top = view.posAtCoords({ left, top: bounds.top + 1 });
        const bottom = view.posAtCoords({ left, top: bounds.bottom - 1 });
        if (top && bottom)
          this.viewport = {
            from: offsetOf(view.state.doc, top.pos),
            to: offsetOf(view.state.doc, bottom.pos),
          };
      }
      view.setProps({});
    });
  }

  dispose() {
    cancelAnimationFrame(this.refreshFrame);
    this.refreshFrame = 0;
  }

  private state = MarkdownState.create({ extensions: createComposerMarkdownLanguageExtension() });
  private atomicRanges?: MarkdownLivePreviewState["atomicRanges"];
  private hiddenMarks: { from: number; to: number }[] = [];
  private replacements: { from: number; to: number }[] = [];

  private sync(state: EditorState) {
    if (state.doc !== this.source?.doc) {
      const next = new PromptSource(state.doc);
      const change = findTextChange(this.source?.text ?? "", next.text);
      if (change) {
        const transaction = this.state.update({
          changes: { from: change.start, to: change.end, insert: change.insert },
        });
        this.state = transaction.state;
        this.replacements = this.replacements
          .filter(
            ({ from, to }) =>
              !(change.start < to && change.end > from) &&
              !(change.start === change.end && change.start > from && change.start < to),
          )
          .map(({ from, to }) => ({
            from: transaction.changes.mapPos(from, 1),
            to: transaction.changes.mapPos(to, -1),
          }))
          .filter((r) => r.from < r.to);
      }
      this.source = next;
    }
    const anchor = offsetOf(state.doc, state.selection.anchor);
    const head = state.selection.empty ? anchor : offsetOf(state.doc, state.selection.head);
    if (this.state.selection.main.anchor !== anchor || this.state.selection.main.head !== head) {
      this.state = this.state.update({ selection: EditorSelection.single(anchor, head) }).state;
    }
    return this.source;
  }

  private commandHost(view: EditorView) {
    const readState = () => {
      this.sync(view.state);
      return this.state;
    };
    return {
      get state() {
        return readState();
      },
      get composing() {
        return view.composing || !view.editable;
      },
      focus: () => view.focus(),
      dispatch: (edit: TransactionSpec) => {
        if (!view.editable || view.composing) return;
        const source = this.sync(view.state);
        const next = this.state.update(edit).state;
        const change = findTextChange(source.text, next.doc.toString());
        if (!change) return;
        const { from, to, insert } = documentChange({
          doc: view.state.doc,
          text: source.text,
          change,
        });
        const tr = view.state.tr.replace(from, to, promptSlice(view.state.schema, insert));
        tr.setSelection(
          selectionAt(tr.doc, { start: next.selection.main.anchor, end: next.selection.main.head }),
        );
        view.dispatch(tr.scrollIntoView());
      },
    };
  }

  private stepAcrossMarker(view: EditorView, key: string, extend: boolean): boolean {
    if (!this.atomicRanges || (!extend && !view.state.selection.empty)) return false;
    this.sync(view.state);
    const { head, anchor } = this.state.selection.main;
    const backward = (key === "ArrowLeft") !== (getComputedStyle(view.dom).direction === "rtl");
    let target: number | undefined;
    this.atomicRanges.between(Math.max(0, head - 1), head + 1, (from, to) => {
      if (backward && from < head && head <= to) target = from;
      if (!backward && from <= head && head < to) target = to;
    });
    if (target === undefined) return false;
    const selection = selectionAt(view.state.doc, { start: extend ? anchor : target, end: target });
    view.dispatch(view.state.tr.setSelection(selection).scrollIntoView());
    return true;
  }

  private deleteAcrossMarker(view: EditorView, direction: "backward" | "forward"): boolean {
    if (!view.editable || view.composing || !view.state.selection.empty) return false;
    const source = this.sync(view.state);
    const { head } = this.state.selection.main;
    const isBackward = direction === "backward";
    const touchesHidden = this.replacements.some(({ from, to }) =>
      isBackward ? from < head && head === to : head === from && from < to,
    );
    if (!touchesHidden) return false;
    const fromOffset = isBackward ? head - 1 : head;
    const toOffset = isBackward ? head : head + 1;
    if (fromOffset < 0 || toOffset > this.state.doc.length) return false;
    const fromPos = source.position(this.state, fromOffset);
    const toPos = source.position(this.state, toOffset);
    if (fromPos >= toPos) return false;
    view.dispatch(view.state.tr.delete(fromPos, toPos).scrollIntoView());
    return true;
  }

  key(view: EditorView, key: string, shift: boolean): boolean {
    if (key === "ArrowLeft" || key === "ArrowRight") return this.stepAcrossMarker(view, key, shift);
    if (key !== "Enter" && shift) return false;
    const host = this.commandHost(view);
    if (key === "Backspace") {
      return (
        applyMarkdownBackspace(host, this.hiddenMarks) || this.deleteAcrossMarker(view, "backward")
      );
    }
    if (key === "Delete") return this.deleteAcrossMarker(view, "forward");
    if (key === "Tab") return indentMarkdownListItem(host);
    return key === "Enter" && insertMarkdownNewline(host);
  }

  decorations(
    state: EditorState,
    view: EditorView | null,
    theme: ComposerMarkdownTheme,
  ): DecorationSet {
    const source = this.sync(state);
    const appearance = promptMarkdownTheme(theme);
    if (view)
      StyleModule.mount(
        view.dom.ownerDocument,
        appearance.highlighter.module
          ? [appearance.styles, appearance.highlighter.module]
          : [appearance.styles],
      );
    const cm = this.state;
    const length = cm.doc.length;
    const start = length <= 8192 ? 0 : Math.max(0, Math.min(length, this.viewport.from) - 2048);
    const end =
      length <= 8192 ? length : Math.min(length, Math.max(start, this.viewport.to) + 2048);
    const ready = ensureSyntaxTree(cm, end, 12);
    if (!ready && view) this.scheduleRefresh(view);
    const tree = ready ?? syntaxTree(cm);
    const composing = view?.composing ?? false;
    const preview = buildMarkdownLivePreview(
      {
        state: cm,
        hasFocus: view?.hasFocus() ?? false,
        composing,
        compositionStarted: false,
        visibleRanges: [{ from: start, to: end }],
      },
      composing ? this.replacements : undefined,
      tree,
    );
    if (!composing) this.replacements = preview.appliedReplaces;
    this.hiddenMarks = preview.inlineHiddenMarks;
    this.atomicRanges = preview.atomicRanges;
    const decorations: Decoration[] = [];
    const position = (offset: number) => source.position(cm, offset);
    highlightTree(
      tree,
      appearance.highlighter,
      (from, to, className) => {
        const markStart = position(from);
        const stop = position(to);
        if (markStart < stop)
          decorations.push(Decoration.inline(markStart, stop, { class: className }));
      },
      start,
      end,
    );
    preview.decorations.between(start, end, (from, to, decoration) => {
      const { attributes, class: className, widget } = decoration.spec;
      if (from === to) {
        const index = cm.doc.lineAt(from).number - 1;
        const pos = source.paragraphs[index];
        decorations.push(
          Decoration.node(pos, pos + state.doc.child(index).nodeSize, {
            ...attributes,
            class: "cm-line " + className,
          }),
        );
        return;
      }
      const markStart = position(from);
      const stop = position(to);
      if (markStart >= stop) return;
      if (className) {
        decorations.push(Decoration.inline(markStart, stop, { ...attributes, class: className }));
        return;
      }
      decorations.push(Decoration.inline(markStart, stop, { style: HIDDEN_MARK_STYLE }));
      // At line start, ProseMirror's selectionToDOM looks right (side +1); place a leading
      // boundary only there so mid-line hidden marks never get bracketed by two contenteditable=false
      // widgets (which breaks Blink's active IME composition range).
      if (from === cm.doc.lineAt(from).from) {
        decorations.push(
          Decoration.widget(markStart, createHiddenBoundaryWidget, {
            side: 1,
            ignoreSelection: true,
          }),
        );
      }
      if (widget && view) {
        decorations.push(
          Decoration.widget(
            stop,
            () => {
              const element = markdownWidgetElement(decoration, this.commandHost(view));
              if (!element) return document.createTextNode("");
              element.setAttribute("data-markdown-widget", "");
              return element;
            },
            { side: -1, ignoreSelection: true, key: markdownWidgetKey(decoration) },
          ),
        );
      } else {
        decorations.push(
          Decoration.widget(stop, createHiddenBoundaryWidget, {
            side: -1,
            ignoreSelection: true,
          }),
        );
      }
    });
    return DecorationSet.create(state.doc, decorations);
  }
}
