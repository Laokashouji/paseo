import {
  defineAgentTool,
  type AgentToolDefinition,
  type PluginServerContext,
} from "@getpaseo/plugin/server";
import { z } from "zod";
import {
  DecisionLinkSchema,
  DecisionOptionSchema,
  DecisionPrioritySchema,
  MAX_DECISIONS_PER_AGENT,
} from "../shared/schema.js";
import {
  DECISION_CARD_ROUTING_SYSTEM_INSTRUCTIONS,
  formatBoardForTool,
  type DecisionBoardService,
} from "./decision-service.js";

const DecisionInputSchema = z.object({
  id: z.string().min(1).max(80).describe("Stable id for this question."),
  title: z.string().min(1).max(160).describe("Short question."),
  summary: z.string().min(1).max(400).describe("One or two sentences for the collapsed row."),
  detail: z.string().max(6_000).optional().describe("Markdown context, evidence and trade-offs."),
  links: z.array(DecisionLinkSchema).max(12).optional().describe("HTTP(S) references."),
  priority: DecisionPrioritySchema.optional().describe("Urgent items appear first."),
  options: z
    .array(DecisionOptionSchema)
    .min(1)
    .max(12)
    .describe("Ordered alternatives. Omit 'Other' as custom input is built in."),
  allowCustom: z.boolean().optional().describe("Defaults to true."),
});

export function createDecisionBoardTools(service: DecisionBoardService): AgentToolDefinition[] {
  const decisionUpsert = defineAgentTool({
    name: "decision_upsert",
    title: "Decision Board: Group independent questions or update pending items",
    description:
      "Decision Card for 2+ questions only. Group independent ones at wrap-up. Send the first at top level and the rest in additionalItems in one call. For one question, use plain text regardless of option count. Never split one question. A single item can only update a pending id.",
    input: DecisionInputSchema.extend({
      additionalItems: z
        .array(DecisionInputSchema)
        .max(MAX_DECISIONS_PER_AGENT - 1)
        .optional()
        .describe("Required for new decisions. Omit to edit one pending item."),
    }),
    async execute({ additionalItems = [], ...first }, { agent }) {
      try {
        const { changes, snapshot } = await service.upsertDecisions(
          agent.id,
          [first, ...additionalItems],
          {
            updateOnly: additionalItems.length === 0,
          },
        );
        const results = changes.map(({ created, changed, item }) => {
          let verb = "待决策项内容无变化";
          if (created) verb = "已新增待决策项";
          else if (changed) verb = "已原地更新待决策项";
          return `${verb} [${item.id}] (v${item.revision})`;
        });
        return {
          text: `${results.join("、")}。当前卡片共 ${snapshot.pendingCount} 项待拍板、${snapshot.submittedCount} 项执行中。`,
        };
      } catch (err) {
        return {
          text: err instanceof Error ? err.message : String(err),
          isError: true,
        };
      }
    },
  });

  const decisionRemove = defineAgentTool({
    name: "decision_remove",
    title: "Decision Board: Remove resolved or obsolete decisions",
    description:
      "Remove resolved items from Paseo's bottom Decision Card. Call once executed, answered in chat, or resolved externally (e.g. alert recovered or PR merged elsewhere). Pass `id` or `ids`.",
    input: z.object({
      id: z.string().min(1).max(80).optional().describe("Single decision id to remove."),
      ids: z
        .array(z.string().min(1).max(80))
        .max(50)
        .optional()
        .describe("Multiple decision ids to remove in one call."),
      reason: z.string().max(240).optional().describe("Optional short reason for auditability."),
    }),
    async execute(input, { agent }) {
      const targetIds = [...(input.id ? [input.id] : []), ...(input.ids ?? [])];
      if (targetIds.length === 0) {
        return { text: "请传入 id 或 ids 指定要移除的决策项。", isError: true };
      }
      const res = await service.removeDecisions(agent.id, targetIds);
      if (res.removedIds.length === 0) {
        return {
          text: `未找到匹配的决策项（${targetIds.join(", ")}）。当前卡片剩余 ${res.snapshot.pendingCount} 项待拍板、${res.snapshot.submittedCount} 项执行中。`,
        };
      }
      const reasonSuffix = input.reason?.trim() ? `（原因：${input.reason.trim()}）` : "";
      return {
        text: `已从决策卡移除 [${res.removedIds.join(", ")}]${reasonSuffix}。当前剩余 ${res.snapshot.pendingCount} 项待拍板、${res.snapshot.submittedCount} 项执行中。`,
      };
    },
  });

  const decisionList = defineAgentTool({
    name: "decision_list",
    title: "Decision Board: List active decisions",
    description: "List pending/in-flight items on Paseo's bottom Decision Card.",
    input: z.object({}),
    async execute(_input, { agent }) {
      const snapshot = await service.getSnapshot(agent.id);
      return { text: formatBoardForTool(snapshot) };
    },
  });

  return [decisionUpsert, decisionRemove, decisionList];
}

export function attachDecisionBoardHooks(
  server: PluginServerContext,
  service: DecisionBoardService,
): () => void {
  const tools = createDecisionBoardTools(service);

  // 前台交互会话即使延迟加载 MCP 也能看到多项决策的使用条件。
  const removeOpen = server.addHook("agent.open.before", async ({ request }) => {
    if (request.background) return;
    if (request.reason === "resume" || request.reason === "import") {
      service.notifyWorkspaceSummariesChanged();
    }
    const canAppendPrompt =
      request.purpose === "interactive" && request.capabilities.appendSystemPrompt;
    const nextPrompts = [...(request.appendSystemPrompt ?? [])];
    if (canAppendPrompt && !nextPrompts.includes(DECISION_CARD_ROUTING_SYSTEM_INSTRUCTIONS)) {
      nextPrompts.push(DECISION_CARD_ROUTING_SYSTEM_INSTRUCTIONS);
    }
    return {
      ...request,
      tools: [...request.tools, ...tools],
      ...(nextPrompts.length > (request.appendSystemPrompt?.length ?? 0)
        ? { appendSystemPrompt: nextPrompts }
        : {}),
    };
  });

  // 仅当该对话存在活跃决策项时注入隐藏提醒，同时登记进入本轮的已提交项以便轮次结束后自动收口
  const removePrompt = server.addHook("agent.prompt.before", async ({ request }) => {
    if (request.background) return;
    if (request.userText.trim().startsWith("/")) return;
    const reminder = await service.prepareTurnPromptReminder(request.agentId, request.userText);
    if (!reminder) return;
    return {
      ...request,
      injections: [
        ...request.injections,
        {
          text: reminder,
          placement: "after",
          visibility: "hidden",
          label: "decision-board.sync",
        },
      ],
    };
  });

  // 本轮正常完成后自动收口本轮处理的已提交项（失败或取消则保留，避免误清）
  const removeTurnAfter = server.addHook("agent.turn.after", async ({ agent, outcome }) => {
    if (agent.background) return;
    await service.handleTurnAfter(agent.id, outcome);
  });

  // 对话或工作区归档/关闭时及时刷新左侧目录待决策汇总，避免残留已归档对话计数
  const removeArchive = server.addHook("agent.archive.after", async ({ agent }) => {
    if (agent.background) return;
    service.clearAgentTracking(agent.id);
    service.notifyWorkspaceSummariesChanged();
  });
  const removeClose = server.addHook("agent.close.after", async ({ agent }) => {
    if (agent.background) return;
    service.notifyWorkspaceSummariesChanged();
  });
  const removeWorkspaceArchive = server.addHook("workspace.archive.after", async () => {
    service.notifyWorkspaceSummariesChanged();
  });

  return () => {
    removeOpen();
    removePrompt();
    removeTurnAfter();
    removeArchive();
    removeClose();
    removeWorkspaceArchive();
  };
}
