import {
  NodeType,
  Parser,
  Tree,
  type Input,
  type PartialParse,
  type TreeFragment,
} from "@lezer/common";
import { styleTags } from "@lezer/highlight";
import { StreamModeHighlighter, type StreamMode } from "./stream-modes.js";
import { syntaxRoleTags } from "./syntax-roles.js";
import type { HighlightStyle } from "./types.js";

const tokenTypes = new Map<HighlightStyle, NodeType>();
function tokenType(role: HighlightStyle): NodeType {
  let type = tokenTypes.get(role);
  if (!type) {
    const tag = syntaxRoleTags.find((entry) => entry.role === role)!.tag;
    type = NodeType.define({
      id: tokenTypes.size + 1,
      name: role,
      props: [styleTags({ [role]: tag })],
    });
    tokenTypes.set(role, type);
  }
  return type;
}

// Markdown 的嵌套解析需要 Lezer Tree，流式语法沿用无界面的逐行着色器。
export class StreamFenceParser extends Parser {
  constructor(private readonly mode: StreamMode) {
    super();
  }

  createParse(
    input: Input,
    _fragments: readonly TreeFragment[],
    ranges: readonly { from: number; to: number }[],
  ): PartialParse {
    const highlighter = new StreamModeHighlighter(this.mode);
    const start = ranges[0].from;
    let pos = start;
    let rangeIndex = 0;
    let stoppedAt: number | null = null;
    const children: Tree[] = [];
    const positions: number[] = [];
    return {
      get parsedPos() {
        return pos;
      },
      get stoppedAt() {
        return stoppedAt;
      },
      stopAt(at) {
        stoppedAt = at;
      },
      advance() {
        const range = ranges[rangeIndex];
        if (!range || (stoppedAt !== null && pos >= stoppedAt)) {
          return new Tree(NodeType.none, children, positions, pos - start).balance();
        }
        const limit = Math.min(range.to, stoppedAt ?? range.to);
        let end = pos;
        let newline = false;
        while (end < limit) {
          const chunk = input.read(end, Math.min(end + 4096, limit));
          const index = chunk.indexOf("\n");
          end += index < 0 ? chunk.length : index;
          if (index >= 0) {
            newline = true;
            break;
          }
        }
        let offset = pos;
        for (const token of highlighter.highlightLine(input.read(pos, end))) {
          if (token.style) {
            positions.push(offset - start);
            children.push(new Tree(tokenType(token.style), [], [], token.text.length));
          }
          offset += token.text.length;
        }
        pos = newline ? end + 1 : end;
        if (pos === range.to) pos = ranges[++rangeIndex]?.from ?? pos;
        return null;
      },
    };
  }
}
