import type { DaemonCaller } from "../authorization/index.js";
import type {
  PluginAgentPromptBeforeRequest,
  PluginPromptInjection,
} from "@getpaseo/plugin/server";
import { PARENT_AGENT_ID_LABEL } from "@getpaseo/protocol/agent-labels";
import type { JsonValue } from "@getpaseo/protocol/agent-types";
import type { Logger } from "pino";
import type { PluginLifecycle } from "../plugins/lifecycle/index.js";
import type { AgentPromptContentBlock, AgentPromptInput } from "./agent-sdk-types.js";

export interface PromptBeforeHookAgent {
  id: string;
  workspaceId?: string;
  provider: string;
  cwd: string;
  internal?: boolean;
  background?: boolean;
  labels: Record<string, string>;
  metadata: Record<string, JsonValue>;
  config: {
    title?: string | null;
  };
}

function isTypedTextBlock(block: AgentPromptContentBlock): block is { type: "text"; text: string } {
  return block.type === "text" && !("mimeType" in block);
}

export function extractPromptSummary(prompt: AgentPromptInput): {
  userText: string;
  hasAttachments: boolean;
} {
  if (typeof prompt === "string") {
    return { userText: prompt, hasAttachments: false };
  }
  if (!Array.isArray(prompt)) {
    return { userText: "", hasAttachments: false };
  }
  const typedParts: string[] = [];
  let hasAttachments = false;
  for (const block of prompt) {
    if (isTypedTextBlock(block)) {
      typedParts.push(block.text);
    } else {
      hasAttachments = true;
    }
  }
  return {
    userText: typedParts.join("\n"),
    hasAttachments,
  };
}

function toHiddenAttachmentBlock(injection: PluginPromptInjection): AgentPromptContentBlock {
  // 带 mimeType 的文本块会自动送入所有 Provider，且 submittedPromptText 会将其从人类时间线隐藏。
  return {
    type: "text",
    mimeType: "text/plain",
    ...(injection.label ? { title: injection.label } : {}),
    text: injection.text,
  };
}

function partitionInjections(injections: readonly PluginPromptInjection[]) {
  const visibleBefore: string[] = [];
  const visibleAfter: string[] = [];
  const hiddenBefore: AgentPromptContentBlock[] = [];
  const hiddenAfter: AgentPromptContentBlock[] = [];

  for (const inj of injections) {
    const placement = inj.placement ?? "after";
    const visibility = inj.visibility ?? "hidden";
    if (visibility === "visible") {
      (placement === "before" ? visibleBefore : visibleAfter).push(inj.text);
    } else {
      (placement === "before" ? hiddenBefore : hiddenAfter).push(toHiddenAttachmentBlock(inj));
    }
  }
  return { visibleBefore, visibleAfter, hiddenBefore, hiddenAfter };
}

function replaceVisibleBlocks(
  originalBlocks: readonly AgentPromptContentBlock[],
  combinedVisibleText: string,
): AgentPromptContentBlock[] {
  const preservedBlocks: AgentPromptContentBlock[] = [];
  let insertedVisible = false;
  for (const block of originalBlocks) {
    if (isTypedTextBlock(block)) {
      if (!insertedVisible && combinedVisibleText.length > 0) {
        preservedBlocks.push({ type: "text", text: combinedVisibleText });
        insertedVisible = true;
      }
      continue;
    }
    preservedBlocks.push(block);
  }
  if (!insertedVisible && combinedVisibleText.length > 0) {
    preservedBlocks.push({ type: "text", text: combinedVisibleText });
  }
  return preservedBlocks;
}

export function applyPromptBeforeResult(
  originalPrompt: AgentPromptInput,
  result: Pick<PluginAgentPromptBeforeRequest, "userText" | "promptText" | "injections">,
): AgentPromptInput {
  const nonEmptyInjections = result.injections.filter((inj) => inj.text.trim().length > 0);
  const promptRewritten = result.promptText !== result.userText;
  if (!promptRewritten && nonEmptyInjections.length === 0) {
    return originalPrompt;
  }

  const { visibleBefore, visibleAfter, hiddenBefore, hiddenAfter } =
    partitionInjections(nonEmptyInjections);

  const visibleSegments = [
    ...visibleBefore,
    ...(result.promptText.length > 0 ? [result.promptText] : []),
    ...visibleAfter,
  ];
  const combinedVisibleText = visibleSegments.join("\n\n");

  if (typeof originalPrompt === "string") {
    if (hiddenBefore.length === 0 && hiddenAfter.length === 0) {
      return combinedVisibleText;
    }
    const blocks: AgentPromptContentBlock[] = [...hiddenBefore];
    if (combinedVisibleText.length > 0) {
      blocks.push({ type: "text", text: combinedVisibleText });
    }
    blocks.push(...hiddenAfter);
    return blocks;
  }

  if (!Array.isArray(originalPrompt)) {
    return originalPrompt;
  }

  const preservedBlocks = replaceVisibleBlocks(originalPrompt, combinedVisibleText);
  return [...hiddenBefore, ...preservedBlocks, ...hiddenAfter];
}

export async function applyAgentPromptBeforeHook(params: {
  lifecycle: PluginLifecycle | undefined;
  agent: PromptBeforeHookAgent;
  prompt: AgentPromptInput;
  delivery: "turn" | "steer";
  caller?: DaemonCaller;
  logger?: Logger;
}): Promise<AgentPromptInput> {
  const { lifecycle, agent, prompt, delivery, logger } = params;
  if (!lifecycle || agent.internal) {
    return prompt;
  }
  const { userText, hasAttachments } = extractPromptSummary(prompt);
  try {
    const updated = await lifecycle.before(
      "agent.prompt.before",
      {
        agentId: agent.id,
        workspaceId: agent.workspaceId ?? null,
        parentAgentId: agent.labels[PARENT_AGENT_ID_LABEL] ?? null,
        provider: agent.provider,
        cwd: agent.cwd,
        title: agent.config.title ?? null,
        background: agent.background === true,
        labels: { ...agent.labels },
        metadata: { ...agent.metadata },
        delivery,
        userText,
        hasAttachments,
        promptText: userText,
        injections: [],
      },
      params.caller,
    );
    return applyPromptBeforeResult(prompt, updated);
  } catch (error) {
    logger?.warn(
      { err: error, agentId: agent.id, delivery },
      "agent.prompt.before hook failed; continuing with original prompt",
    );
    return prompt;
  }
}
