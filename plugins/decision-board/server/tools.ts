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
} from "../shared/schema.js";
import { formatBoardForTool, type DecisionBoardService } from "./decision-service.js";

export function createDecisionBoardTools(service: DecisionBoardService): AgentToolDefinition[] {
  const decisionUpsert = defineAgentTool({
    name: "decision_upsert",
    title: "Decision Board: Add or update pending decision",
    description:
      "Add a new item or update an existing item in place on this conversation's persistent bottom Decision Card. Use whenever the user needs to choose/approve something (especially in long-running or async conversations where messages scroll by). Pass a stable semantic `id` (e.g. `pr-795`, `release-foundation`, `ops-disk`) so later updates mutate the same entry instead of creating duplicates. Always fill a crisp `summary`, substantive `detail` (Markdown context, impact, risks, evidence so the user does not need to ask again), optional `links`, and clear `options` (mark one `recommended: true` when appropriate; do NOT add a manual 'Other' option — the card includes a built-in custom instruction option by default).",
    input: z.object({
      id: z
        .string()
        .min(1)
        .max(80)
        .describe("Stable slug for this decision item, e.g. 'pr-795' or 'release-foundation'."),
      title: z.string().min(1).max(160).describe("Short clear decision title."),
      summary: z
        .string()
        .min(1)
        .max(400)
        .describe("1-2 sentence executive summary visible in the collapsed row."),
      detail: z
        .string()
        .max(6_000)
        .optional()
        .describe(
          "Full Markdown background, evidence, trade-offs, impact, and rollout/rollback notes shown when the user expands the item.",
        ),
      links: z
        .array(DecisionLinkSchema)
        .max(12)
        .optional()
        .describe("Optional clickable http/https references (PRs, issues, docs)."),
      priority: DecisionPrioritySchema.optional().describe(
        "'urgent' pins the item to the top with a danger tag; defaults to 'normal'.",
      ),
      options: z
        .array(DecisionOptionSchema)
        .min(1)
        .max(12)
        .describe(
          "Ordered choices (`value`, `label`, optional `description`, optional `recommended`). Omit 'Other' because custom input is built in.",
        ),
      allowCustom: z
        .boolean()
        .optional()
        .describe("Default true. Set false only if the answer must strictly be one listed option."),
    }),
    async execute(input, { agent }) {
      try {
        const res = await service.upsertDecision(agent.id, input);
        let verb = "待决策项内容无变化";
        if (res.created) {
          verb = "已新增待决策项";
        } else if (res.changed) {
          verb = "已原地更新待决策项";
        }
        return {
          text: `${verb} [${res.item.id}] (v${res.item.revision})。当前卡片共 ${res.snapshot.pendingCount} 项待拍板、${res.snapshot.submittedCount} 项执行中。`,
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
      "Remove one or more items from this conversation's persistent Decision Card once executed, answered in chat, or resolved externally (e.g. an alert auto-recovered or a PR merged elsewhere). Pass `id` or `ids`.",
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
    description:
      "List all pending and in-flight submitted decision items currently on this conversation's Decision Card.",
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

  // 默认对所有前台对话启用（后台子 Agent 不挂载，避免污染或干扰主对话）
  const removeOpen = server.addHook("agent.open.before", async ({ request }) => {
    if (request.background) return;
    if (request.reason === "resume" || request.reason === "import") {
      service.notifyWorkspaceSummariesChanged();
    }
    return {
      ...request,
      tools: [...request.tools, ...tools],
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
