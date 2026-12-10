import path from "node:path";
import {
  parseMcpToolName,
  type AcpToolCallSnapshot,
  type AcpTransformer,
} from "@getpaseo/plugin/server/acp";
import type { ProviderToolCallDetail } from "@getpaseo/plugin/server/provider";
import { z } from "zod";

type JsonValue = AcpToolCallSnapshot["input"];

const wrappedMcpInput = z.object({
  ServerName: z.string().min(1),
  ToolName: z.string().min(1),
  Arguments: z.json().optional(),
});
const shellInput = z.object({ CommandLine: z.string() });
const shellOutput = z.object({
  output: z.string().optional(),
  exit_code: z.number().nullable().optional(),
});
const fileRead = z.object({
  Path: z.string().optional(),
  StartLine: z.int().positive().optional(),
  EndLine: z.int().positive().optional(),
});
const artifactMetadataSchema = z.object({
  Summary: z.string().optional(),
  UserFacing: z.boolean().optional(),
  RequestFeedback: z.boolean().optional(),
});
const fileWrite = z.object({
  Path: z.string(),
  Content: z.string().optional(),
  ArtifactMetadata: artifactMetadataSchema.optional(),
});
const fileEditEntry = z.object({
  Target: z.string(),
  Replacement: z.string(),
});
const fileEdit = z.object({
  Path: z.string(),
  Target: z.string().optional(),
  Replacement: z.string().optional(),
  Edits: z.array(fileEditEntry).optional(),
  ArtifactMetadata: artifactMetadataSchema.optional(),
});
const webSearch = z.object({ query: z.string() });
const invokeSubagentInput = z.object({
  TypeName: z.string().optional(),
  Role: z.string().optional(),
  Prompt: z.string().optional(),
  Model: z.string().optional(),
  Workspace: z.string().optional(),
});
const runWorkflowInput = z.object({
  Description: z.string().optional(),
  ScriptPath: z.string().optional(),
  Script: z.string().optional(),
  Cwd: z.string().optional(),
});
const swarmInput = z.object({
  action: z.string(),
  name: z.string().optional(),
  title: z.string().optional(),
  brief: z.string().optional(),
  model: z.string().optional(),
  workspace: z.string().optional(),
  n: z.number().optional(),
  tasks: z.array(z.string()).optional(),
});
const askQuestionInput = z.object({
  questions: z
    .array(
      z.object({
        question: z.string(),
        options: z.array(z.string()).optional(),
      }),
    )
    .optional(),
});

export interface AntigravityArtifactMeta {
  path: string;
  summary: string;
  userFacing: boolean;
  requestFeedback: boolean;
}

export function extractArtifactMetaFromToolCall(
  call: Pick<AcpToolCallSnapshot, "name" | "input">,
): AntigravityArtifactMeta | null {
  if (call.name !== "write_file" && call.name !== "edit_file") return null;
  if (!call.input || typeof call.input !== "object" || Array.isArray(call.input)) return null;
  const rawPath = Reflect.get(call.input, "Path");
  const rawMeta = Reflect.get(call.input, "ArtifactMetadata");
  if (typeof rawPath !== "string" || !rawPath.trim()) return null;
  const parsed = artifactMetadataSchema.safeParse(rawMeta);
  if (!parsed.success) return null;
  return {
    path: rawPath.trim(),
    summary: parsed.data.Summary?.trim() ?? "",
    userFacing: parsed.data.UserFacing === true,
    requestFeedback: parsed.data.RequestFeedback === true,
  };
}

export const mapToolCall: NonNullable<AcpTransformer["toolCall"]> = (call, context) => {
  if (call.name === "call_mcp_tool") {
    const wrapped = wrappedMcpInput.safeParse(call.input).data;
    if (wrapped) return mapWrappedMcpCall(call, wrapped);
  }
  if (call.name?.startsWith("mcp_")) {
    return mapMcpCall(call, call.name, context.mcpServerNames ?? []);
  }
  const detail = mapNativeDetail(call);
  const metadata = buildToolMetadata(call);
  if (!detail && !metadata) return call;
  return {
    ...call,
    ...(detail ? { detail } : {}),
    ...(metadata ? { metadata: { ...call.metadata, ...metadata } } : {}),
  };
};

function buildToolMetadata(call: AcpToolCallSnapshot): Record<string, JsonValue> | undefined {
  const artifact = extractArtifactMetaFromToolCall(call);
  if (artifact) {
    return {
      antigravityArtifact: {
        path: artifact.path,
        fileName: path.basename(artifact.path),
        summary: artifact.summary,
        userFacing: artifact.userFacing,
        requestFeedback: artifact.requestFeedback,
      },
    };
  }
  if (call.name === "swarm") {
    const input = swarmInput.safeParse(call.input).data;
    if (input) {
      return {
        antigravitySwarm: {
          action: input.action,
          ...(input.name ? { name: input.name } : {}),
          ...(input.title ? { title: input.title } : {}),
        },
      };
    }
  }
  return undefined;
}

function mapNativeDetail(call: AcpToolCallSnapshot): ProviderToolCallDetail | undefined {
  switch (call.name) {
    case "run_command":
      return mapShellDetail(call);
    case "write_file":
      return mapWriteFileDetail(call);
    case "edit_file":
      return mapEditFileDetail(call);
    case "search_web":
      return mapSearchWebDetail(call);
    case "invoke_subagent":
      return mapInvokeSubagentDetail(call);
    case "run_workflow":
      return mapRunWorkflowDetail(call);
    case "swarm":
      return mapSwarmDetail(call);
    case "ask_question":
      return mapAskQuestionDetail(call);
    default:
      return mapReadKindDetail(call);
  }
}

function mapShellDetail(call: AcpToolCallSnapshot): ProviderToolCallDetail | undefined {
  const input = shellInput.safeParse(call.input).data;
  if (!input) return undefined;
  const output = shellOutput.safeParse(call.output).data;
  return {
    type: "shell",
    command: input.CommandLine,
    output: output?.output,
    exitCode: output?.exit_code,
  };
}

function mapWriteFileDetail(call: AcpToolCallSnapshot): ProviderToolCallDetail | undefined {
  const input = fileWrite.safeParse(call.input).data;
  return input ? { type: "write", filePath: input.Path, content: input.Content } : undefined;
}

function mapSearchWebDetail(call: AcpToolCallSnapshot): ProviderToolCallDetail | undefined {
  const input = webSearch.safeParse(call.input).data;
  return input ? { type: "search", toolName: "web_search", query: input.query } : undefined;
}

function mapInvokeSubagentDetail(call: AcpToolCallSnapshot): ProviderToolCallDetail | undefined {
  const input = invokeSubagentInput.safeParse(call.input).data;
  if (!input) return undefined;
  const outputText = stringifyOutput(call.output, call.content);
  const childSessionId = extractConversationId(outputText);
  const firstLine = input.Prompt?.split("\n")
    .map((line) => line.trim())
    .find((line) => line.length > 0);
  return {
    type: "sub_agent",
    subAgentType: input.TypeName ?? "subagent",
    description: input.Role?.trim() || firstLine || call.title,
    ...(childSessionId ? { childSessionId } : {}),
    log: outputText ?? "",
  };
}

function mapRunWorkflowDetail(call: AcpToolCallSnapshot): ProviderToolCallDetail | undefined {
  const input = runWorkflowInput.safeParse(call.input).data;
  if (!input) return undefined;
  const label =
    input.Description?.trim() ||
    (input.ScriptPath ? `Workflow · ${path.basename(input.ScriptPath)}` : "Workflow");
  const outputText = stringifyOutput(call.output, call.content);
  const sections: string[] = [];
  if (input.ScriptPath) sections.push(`Script: ${input.ScriptPath}`);
  if (outputText) sections.push(outputText);
  else if (input.Script) sections.push(trimBlock(input.Script, 600));
  return {
    type: "plain_text",
    label,
    icon: "sparkles",
    text: sections.join("\n\n") || undefined,
  };
}

function formatSwarmTarget(input: z.infer<typeof swarmInput>): string | undefined {
  if (input.action === "title") return input.title;
  if (!input.name) return undefined;
  if (input.tasks?.length) return `@${input.name}-1..${input.tasks.length}`;
  if (input.n && input.n > 1) return `@${input.name}-1..${input.n}`;
  return `@${input.name}`;
}

function mapSwarmDetail(call: AcpToolCallSnapshot): ProviderToolCallDetail | undefined {
  const input = swarmInput.safeParse(call.input).data;
  if (!input) return undefined;
  const target = formatSwarmTarget(input);
  const label = target ? `Swarm · ${input.action} ${target}` : `Swarm · ${input.action}`;
  const outputText = stringifyOutput(call.output, call.content);
  const parts: string[] = [];
  if (input.model) parts.push(`Model: ${input.model}`);
  if (input.workspace) parts.push(`Workspace: ${input.workspace}`);
  if (input.brief) parts.push(input.brief.trim());
  if (outputText) parts.push(outputText);
  return {
    type: "plain_text",
    label,
    icon: "bot",
    text: parts.join("\n\n") || undefined,
  };
}

function mapAskQuestionDetail(call: AcpToolCallSnapshot): ProviderToolCallDetail | undefined {
  const input = askQuestionInput.safeParse(call.input).data;
  if (!input?.questions?.length) return undefined;
  const first = input.questions[0]!.question.trim();
  const body = input.questions
    .map((item, index) => {
      const opts = item.options?.length ? `\n  - ${item.options.join("\n  - ")}` : "";
      return `${index + 1}. ${item.question}${opts}`;
    })
    .join("\n\n");
  const answer = stringifyOutput(call.output, call.content);
  return {
    type: "plain_text",
    label: first || "Question",
    icon: "bot",
    text: answer ? `${body}\n\n${answer}` : body,
  };
}

function mapReadKindDetail(call: AcpToolCallSnapshot): ProviderToolCallDetail | undefined {
  if (call.kind !== "read") return undefined;
  const input = fileRead.safeParse(call.input).data;
  const filePath = call.locations[0] ?? input?.Path;
  if (!filePath) return undefined;
  const { StartLine: offset, EndLine: end } = input ?? {};
  return {
    type: "read",
    filePath,
    offset,
    limit:
      offset !== undefined && end !== undefined && end >= offset ? end - offset + 1 : undefined,
  };
}

function mapEditFileDetail(call: AcpToolCallSnapshot): ProviderToolCallDetail | undefined {
  const input = fileEdit.safeParse(call.input).data;
  const diffs = extractContentDiffs(call.content);
  const filePath = input?.Path ?? diffs[0]?.path ?? call.locations[0];
  if (!filePath) return undefined;

  if (diffs.length === 1) {
    return {
      type: "edit",
      filePath,
      oldString: diffs[0]!.oldText,
      newString: diffs[0]!.newText,
      unifiedDiff: extractContentText(call.content),
    };
  }
  if (diffs.length > 1) {
    return {
      type: "edit",
      filePath,
      unifiedDiff: diffs
        .map((diff, index) => formatPseudoHunk(index + 1, diff.oldText ?? "", diff.newText ?? ""))
        .join("\n"),
    };
  }
  if (input?.Edits && input.Edits.length > 0) {
    if (input.Edits.length === 1) {
      return {
        type: "edit",
        filePath,
        oldString: input.Edits[0]!.Target,
        newString: input.Edits[0]!.Replacement,
      };
    }
    return {
      type: "edit",
      filePath,
      unifiedDiff: input.Edits.map((entry, index) =>
        formatPseudoHunk(index + 1, entry.Target, entry.Replacement),
      ).join("\n"),
    };
  }
  if (input?.Target !== undefined || input?.Replacement !== undefined) {
    return {
      type: "edit",
      filePath,
      oldString: input.Target,
      newString: input.Replacement,
    };
  }
  return undefined;
}

function formatPseudoHunk(index: number, oldText: string, newText: string): string {
  const removed = oldText
    .split("\n")
    .map((line) => `-${line}`)
    .join("\n");
  const added = newText
    .split("\n")
    .map((line) => `+${line}`)
    .join("\n");
  return `@@ edit #${index} @@\n${removed}\n${added}`;
}

function extractContentDiffs(
  content: JsonValue | undefined,
): Array<{ path?: string; oldText?: string; newText?: string }> {
  if (!Array.isArray(content)) return [];
  const diffs: Array<{ path?: string; oldText?: string; newText?: string }> = [];
  for (const item of content) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    if (Reflect.get(item, "type") !== "diff") continue;
    const rawPath = Reflect.get(item, "path");
    const rawOld = Reflect.get(item, "oldText");
    const rawNew = Reflect.get(item, "newText");
    diffs.push({
      path: typeof rawPath === "string" ? rawPath : undefined,
      oldText: typeof rawOld === "string" ? rawOld : undefined,
      newText: typeof rawNew === "string" ? rawNew : undefined,
    });
  }
  return diffs;
}

function extractContentText(content: JsonValue | undefined): string | undefined {
  if (!Array.isArray(content)) return undefined;
  const texts: string[] = [];
  for (const item of content) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    if (Reflect.get(item, "type") !== "content") continue;
    const body = Reflect.get(item, "content");
    if (!body || typeof body !== "object" || Array.isArray(body)) continue;
    if (Reflect.get(body, "type") === "text") {
      const text = Reflect.get(body, "text");
      if (typeof text === "string" && text.length > 0) texts.push(text);
    }
  }
  return texts.length > 0 ? texts.join("\n") : undefined;
}

function stringifyOutput(output: JsonValue, content: JsonValue | undefined): string | undefined {
  const contentText = extractContentText(content);
  if (contentText) return contentText;
  if (typeof output === "string" && output.trim()) return output.trim();
  if (output && typeof output === "object" && !Array.isArray(output)) {
    for (const key of ["output", "text", "result", "content", "message"]) {
      const val = Reflect.get(output, key);
      if (typeof val === "string" && val.trim()) return val.trim();
    }
    const serialized = JSON.stringify(output, null, 2);
    if (serialized && serialized !== "{}") return serialized;
  }
  return undefined;
}

const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i;

function extractConversationId(text: string | undefined): string | undefined {
  if (!text) return undefined;
  return UUID_PATTERN.exec(text)?.[0];
}

function trimBlock(text: string, maxChars: number): string {
  const trimmed = text.trim();
  return trimmed.length > maxChars ? `${trimmed.slice(0, maxChars)}\n…` : trimmed;
}

function mapWrappedMcpCall(
  call: AcpToolCallSnapshot,
  wrapped: z.infer<typeof wrappedMcpInput>,
): AcpToolCallSnapshot {
  const mcp = { server: wrapped.ServerName, tool: wrapped.ToolName };
  return {
    ...call,
    name: `${mcp.server}.${mcp.tool}`,
    mcp,
    detail: { type: "unknown", input: wrapped.Arguments ?? null, output: call.output },
  };
}

function mapMcpCall(
  call: AcpToolCallSnapshot,
  wireName: string,
  serverNames: readonly string[],
): AcpToolCallSnapshot {
  // Paseo's own server can also appear when replaying with MCP disabled.
  const mcp = parseMcpToolName(wireName, [...serverNames, "paseo"]);
  let input = call.input;
  if (typeof input === "object" && input !== null && !Array.isArray(input)) {
    const { toolSummary: _summary, ...args } = input;
    input = args;
  }
  return {
    ...call,
    name: mcp ? `${mcp.server}.${mcp.tool}` : wireName,
    mcp,
    detail: { type: "unknown", input, output: call.output ?? call.content ?? null },
  };
}
