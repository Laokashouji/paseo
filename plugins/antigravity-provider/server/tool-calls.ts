import path from "node:path";
import {
  parseMcpToolName,
  type AcpToolCallSnapshot,
  type AcpTransformer,
} from "@getpaseo/plugin/server/acp";
import type {
  ProviderTimelineItem,
  ProviderToolCallDetail,
} from "@getpaseo/plugin/server/provider";
import { z } from "zod";

export type JsonValue = AcpToolCallSnapshot["input"];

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
const fileWrite = z.object({ Path: z.string(), Content: z.string().optional() });
const fileEdit = z.object({
  Path: z.string().optional(),
  Target: z.string().optional(),
  Replacement: z.string().optional(),
  Edits: z
    .array(
      z.object({
        Target: z.string().optional(),
        Replacement: z.string().optional(),
      }),
    )
    .optional(),
});
const webSearch = z.object({ query: z.string() });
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

const invokeSubagentSchema = z.object({
  TypeName: z.string().optional(),
  Role: z.string().optional(),
  Model: z.string().optional(),
  Prompt: z.string().optional(),
  Workspace: z.string().optional(),
});
const sendMessageSchema = z.object({
  Recipient: z.string().optional(),
  Message: z.string().optional(),
});
const manageSubagentsSchema = z.object({
  Action: z.string().optional(),
  ConversationIds: z.array(z.string()).optional(),
});
const defineSubagentSchema = z.object({
  Name: z.string().optional(),
  Description: z.string().optional(),
  SystemPrompt: z.string().optional(),
});
const updateStepsSchema = z.object({
  steps: z.array(
    z.object({
      title: z.string(),
      status: z.enum(["pending", "in_progress", "done", "completed", "skipped", "failed"]),
    }),
  ),
});

export interface AntigravityInvokeSubagentInput {
  typeName?: string;
  role?: string;
  model?: string;
  prompt?: string;
  workspace?: string;
}

export interface AntigravitySendMessageInput {
  recipient?: string;
  message?: string;
}

export interface AntigravityManageSubagentsInput {
  action?: string;
  conversationIds?: string[];
}

/** The ACP `rawOutput` as text for a plain-text detail, matching the unknown detail's output. */
function toolOutputText(output: JsonValue): string | undefined {
  if (typeof output === "string") return nonEmpty(output);
  if (output === null) return undefined;
  return nonEmpty(JSON.stringify(output));
}

function nonEmpty(value: string | undefined): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function parseInvokeSubagentInput(
  input: JsonValue,
): AntigravityInvokeSubagentInput | undefined {
  const parsed = invokeSubagentSchema.safeParse(input).data;
  if (!parsed) return undefined;
  const result: AntigravityInvokeSubagentInput = {
    typeName: nonEmpty(parsed.TypeName),
    role: nonEmpty(parsed.Role),
    model: nonEmpty(parsed.Model),
    prompt: nonEmpty(parsed.Prompt),
    workspace: nonEmpty(parsed.Workspace),
  };
  if (!result.typeName && !result.role && !result.model && !result.prompt && !result.workspace) {
    return undefined;
  }
  return result;
}

export function parseSendMessageInput(input: JsonValue): AntigravitySendMessageInput | undefined {
  const parsed = sendMessageSchema.safeParse(input).data;
  if (!parsed) return undefined;
  const recipient = nonEmpty(parsed.Recipient);
  const message = nonEmpty(parsed.Message);
  if (!recipient && !message) return undefined;
  return { recipient, message };
}

export function parseManageSubagentsInput(
  input: JsonValue,
): AntigravityManageSubagentsInput | undefined {
  const parsed = manageSubagentsSchema.safeParse(input).data;
  if (!parsed) return undefined;
  const action = nonEmpty(parsed.Action);
  const conversationIds = parsed.ConversationIds?.map((id) => id.trim()).filter(Boolean);
  if (!action && (!conversationIds || conversationIds.length === 0)) return undefined;
  return {
    action,
    ...(conversationIds && conversationIds.length > 0 ? { conversationIds } : {}),
  };
}

export function buildSubAgentDetail(params: {
  role?: string;
  typeName?: string;
  prompt?: string;
  childSessionId: string;
}): ProviderToolCallDetail {
  return {
    type: "sub_agent",
    subAgentType: params.role ?? params.typeName,
    description: params.prompt,
    childSessionId: params.childSessionId,
    log: "",
  };
}

type TodoItem = Extract<ProviderTimelineItem, { type: "todo" }>["items"][number];

function mapUpdateStep(
  step: z.infer<typeof updateStepsSchema>["steps"][number],
  seenTitles: Map<string, number>,
): TodoItem | null {
  const title = step.title.trim();
  if (!title) return null;
  const occurrence = (seenTitles.get(title) ?? 0) + 1;
  seenTitles.set(title, occurrence);
  const id = JSON.stringify([title, occurrence]);
  switch (step.status) {
    case "done":
    case "completed":
      return { id, text: title, status: "completed", completed: true };
    case "in_progress":
      return { id, text: title, status: "in_progress", completed: false };
    case "pending":
      return { id, text: title, status: "pending", completed: false };
    case "skipped":
      return { id, text: `${title} (skipped)`, status: "completed", completed: true };
    case "failed":
      return { id, text: `${title} (failed)`, status: "pending", completed: false };
  }
}

export function mapUpdateStepsTodo(
  input: JsonValue,
): Extract<ProviderTimelineItem, { type: "todo" }> | null {
  const parsed = updateStepsSchema.safeParse(input);
  if (!parsed.success) return null;
  const seenTitles = new Map<string, number>();
  const items = parsed.data.steps.flatMap((step) => {
    const mapped = mapUpdateStep(step, seenTitles);
    return mapped ? [mapped] : [];
  });
  return { type: "todo", id: "acp-plan", items };
}

function invokeSubagentPlainTextDetail(
  input: JsonValue,
  outputText?: string,
): ProviderToolCallDetail | undefined {
  const parsed = parseInvokeSubagentInput(input);
  if (!parsed) return undefined;
  const label = [parsed.role ?? parsed.typeName, parsed.model ? `(${parsed.model})` : null]
    .filter(Boolean)
    .join(" ");
  const headerLines = [
    parsed.role ? `Role: ${parsed.role}` : null,
    parsed.typeName ? `Type: ${parsed.typeName}` : null,
    parsed.model ? `Model: ${parsed.model}` : null,
    parsed.workspace ? `Workspace: ${parsed.workspace}` : null,
  ].filter(Boolean);
  const sections = [headerLines.join("\n"), parsed.prompt, nonEmpty(outputText)].filter(Boolean);
  return {
    type: "plain_text",
    icon: "bot",
    ...(label ? { label } : {}),
    ...(sections.length > 0 ? { text: sections.join("\n\n") } : {}),
  };
}

function sendMessagePlainTextDetail(input: JsonValue): ProviderToolCallDetail | undefined {
  const parsed = parseSendMessageInput(input);
  if (!parsed) return undefined;
  return {
    type: "plain_text",
    icon: "bot",
    label: parsed.recipient ? `To ${parsed.recipient}` : "Send message",
    ...(parsed.message ? { text: parsed.message } : {}),
  };
}

function manageSubagentsPlainTextDetail(
  input: JsonValue,
  outputText?: string,
): ProviderToolCallDetail | undefined {
  const parsed = parseManageSubagentsInput(input);
  const trimmedOutput = nonEmpty(outputText);
  if (!parsed && !trimmedOutput) return undefined;
  const countSuffix =
    parsed?.conversationIds && parsed.conversationIds.length > 0
      ? ` (${parsed.conversationIds.length})`
      : "";
  const label = parsed?.action ? `${parsed.action}${countSuffix}` : undefined;
  const headerLines = [
    parsed?.action ? `Action: ${parsed.action}` : null,
    parsed?.conversationIds && parsed.conversationIds.length > 0
      ? `Conversation IDs: ${parsed.conversationIds.join(", ")}`
      : null,
  ].filter(Boolean);
  const sections = [headerLines.join("\n"), trimmedOutput].filter(Boolean);
  return {
    type: "plain_text",
    icon: "bot",
    ...(label ? { label } : {}),
    ...(sections.length > 0 ? { text: sections.join("\n\n") } : {}),
  };
}

function defineSubagentPlainTextDetail(input: JsonValue): ProviderToolCallDetail | undefined {
  const parsed = defineSubagentSchema.safeParse(input).data;
  if (!parsed) return undefined;
  const name = nonEmpty(parsed.Name);
  const description = nonEmpty(parsed.Description);
  const systemPrompt = nonEmpty(parsed.SystemPrompt);
  if (!name && !description && !systemPrompt) return undefined;
  const text = [description, systemPrompt].filter(Boolean).join("\n\n");
  return {
    type: "plain_text",
    icon: "bot",
    ...(name ? { label: name } : {}),
    ...(text ? { text } : {}),
  };
}

function parseTranscriptCommandOutput(outputText: string | undefined): {
  output?: string;
  exitCode?: number;
} {
  if (!outputText) return {};
  const exitMatch = /^Command exited with code (-?\d+)\.(?:\r?\n|$)/.exec(outputText);
  const exitCode = exitMatch ? Number(exitMatch[1]) : undefined;
  const commandOutputMatch = /\r?\nCommand output:\r?\n([\s\S]*)$/.exec(outputText);
  if (commandOutputMatch) {
    return { exitCode, output: commandOutputMatch[1] };
  }
  if (exitMatch) {
    const rest = outputText.slice(exitMatch[0].length).trim();
    if (!rest || rest === "No output from the command.") return { exitCode };
    return { exitCode, output: rest };
  }
  return { output: outputText };
}

function stripToolSummary(input: JsonValue): JsonValue {
  if (typeof input === "object" && input !== null && !Array.isArray(input)) {
    const { toolSummary: _summary, ...args } = input;
    return args;
  }
  return input;
}

type SubagentDetailMapper = (
  input: JsonValue,
  outputText?: string,
) => ProviderToolCallDetail | undefined;

const subagentToolDetails: Record<string, SubagentDetailMapper> = {
  invoke_subagent: invokeSubagentPlainTextDetail,
  send_message: sendMessagePlainTextDetail,
  manage_subagents: manageSubagentsPlainTextDetail,
  define_subagent: defineSubagentPlainTextDetail,
};

export function mapTranscriptToolDetail(
  name: string,
  input: JsonValue,
  outputText?: string,
): ProviderToolCallDetail {
  return (
    mapTranscriptDetail(name, input, outputText) ?? {
      type: "unknown",
      input: name.startsWith("mcp_") ? stripToolSummary(input) : input,
      output: outputText ?? null,
    }
  );
}

function mapTranscriptDetail(
  name: string,
  input: JsonValue,
  outputText?: string,
): ProviderToolCallDetail | undefined {
  if (Object.hasOwn(subagentToolDetails, name)) {
    return subagentToolDetails[name](input, outputText);
  }
  switch (name) {
    case "run_command":
      return mapTranscriptShellDetail(input, outputText);
    case "read_file":
      return mapTranscriptReadDetail(input, outputText);
    case "edit_file":
      return mapTranscriptEditDetail(input);
    case "write_file":
      return mapTranscriptWriteDetail(input);
    case "search_web":
      return mapTranscriptSearchDetail(input, outputText);
    default:
      return undefined;
  }
}

function mapTranscriptShellDetail(
  input: JsonValue,
  outputText: string | undefined,
): ProviderToolCallDetail | undefined {
  const parsed = shellInput.safeParse(input).data;
  if (!parsed) return undefined;
  const { output, exitCode } = parseTranscriptCommandOutput(outputText);
  return { type: "shell", command: parsed.CommandLine, output, exitCode };
}

function mapTranscriptReadDetail(
  input: JsonValue,
  outputText: string | undefined,
): ProviderToolCallDetail | undefined {
  const parsed = fileRead.safeParse(input).data;
  if (!parsed?.Path) return undefined;
  return {
    type: "read",
    filePath: parsed.Path,
    offset: parsed.StartLine,
    limit: readLineLimit(parsed.StartLine, parsed.EndLine),
    ...(outputText !== undefined ? { content: outputText } : {}),
  };
}

function mapTranscriptEditDetail(input: JsonValue): ProviderToolCallDetail | undefined {
  const parsed = fileEdit.safeParse(input).data;
  if (!parsed?.Path) return undefined;
  return {
    type: "edit",
    filePath: parsed.Path,
    oldString: parsed.Target ?? parsed.Edits?.[0]?.Target,
    newString: parsed.Replacement ?? parsed.Edits?.[0]?.Replacement,
  };
}

function mapTranscriptWriteDetail(input: JsonValue): ProviderToolCallDetail | undefined {
  const parsed = fileWrite.safeParse(input).data;
  if (!parsed) return undefined;
  return { type: "write", filePath: parsed.Path, content: parsed.Content };
}

function mapTranscriptSearchDetail(
  input: JsonValue,
  outputText: string | undefined,
): ProviderToolCallDetail | undefined {
  const parsed = webSearch.safeParse(input).data;
  if (!parsed) return undefined;
  return {
    type: "search",
    toolName: "web_search",
    query: parsed.query,
    ...(outputText !== undefined ? { content: outputText } : {}),
  };
}

function readLineLimit(offset: number | undefined, end: number | undefined): number | undefined {
  return offset !== undefined && end !== undefined && end >= offset ? end - offset + 1 : undefined;
}

export const mapToolCallTimeline: NonNullable<AcpTransformer["toolCallTimeline"]> = (call) => {
  if (call.name !== "update_steps" || call.status === "failed") return undefined;
  if (call.status === "pending" || call.status === "in_progress") return { items: [] };
  const todo = mapUpdateStepsTodo(call.input);
  return todo ? { items: [todo] } : undefined;
};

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
  const name = call.name;
  if (name === "invoke_subagent") {
    const detail = mapInvokeSubagentDetail(call);
    if (detail?.type === "sub_agent" && detail.childSessionId) return detail;
  }
  if (name !== undefined && Object.hasOwn(subagentToolDetails, name)) {
    return subagentToolDetails[name](call.input, toolOutputText(call.output));
  }
  const detail = mapNamedNativeDetail(call);
  if (detail) return detail;
  return mapReadDetail(call);
}

function mapNamedNativeDetail(call: AcpToolCallSnapshot): ProviderToolCallDetail | undefined {
  switch (call.name) {
    case "run_command":
      return mapShellDetail(call);
    case "write_file":
      return mapWriteDetail(call);
    case "search_web":
      return mapSearchDetail(call);
    case "edit_file":
      return mapEditFileDetail(call);
    case "run_workflow":
      return mapRunWorkflowDetail(call);
    case "swarm":
      return mapSwarmDetail(call);
    case "ask_question":
      return mapAskQuestionDetail(call);
    default:
      return undefined;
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

function mapWriteDetail(call: AcpToolCallSnapshot): ProviderToolCallDetail | undefined {
  const input = fileWrite.safeParse(call.input).data;
  if (!input) return undefined;
  return { type: "write", filePath: input.Path, content: input.Content };
}

function mapSearchDetail(call: AcpToolCallSnapshot): ProviderToolCallDetail | undefined {
  const input = webSearch.safeParse(call.input).data;
  if (!input) return undefined;
  return { type: "search", toolName: "web_search", query: input.query };
}

function mapReadDetail(call: AcpToolCallSnapshot): ProviderToolCallDetail | undefined {
  if (call.kind !== "read") return undefined;
  const input = fileRead.safeParse(call.input).data;
  const filePath = call.locations[0] ?? input?.Path;
  if (!filePath) return undefined;
  const { StartLine: offset, EndLine: end } = input ?? {};
  return { type: "read", filePath, offset, limit: readLineLimit(offset, end) };
}

function mapInvokeSubagentDetail(call: AcpToolCallSnapshot): ProviderToolCallDetail | undefined {
  const input = invokeSubagentSchema.safeParse(call.input).data;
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
        formatPseudoHunk(index + 1, entry.Target ?? "", entry.Replacement ?? ""),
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
    detail: { type: "unknown", input, output: call.output },
  };
}
