import {
  defineAgentTool,
  type AgentToolDefinition,
  type PluginHandlerContext,
  type PluginServerContext,
} from "@getpaseo/plugin/server";
import { z } from "zod";
import { TaskStatusSchema, type TaskStatus } from "../shared/schema.js";
import { formatSingleTaskDetail, formatTasksForTool } from "./context-builder.js";
import type { WorkspaceHubService } from "./hub-service.js";

type PaseoApi = PluginHandlerContext["paseo"];

interface ToolTaskUpdateInput {
  task?: string;
  title?: string;
  status?: TaskStatus;
  blockedBy?: string[];
  blockerNote?: string;
  branch?: string;
  deliverables?: string[];
  update?: string;
}

function hasTaskMutationFields(input: ToolTaskUpdateInput): boolean {
  return Boolean(
    input.task ||
    input.title ||
    input.status ||
    input.blockedBy ||
    input.blockerNote !== undefined ||
    input.branch ||
    input.deliverables ||
    input.update,
  );
}

async function applyToolTaskUpdate(
  service: WorkspaceHubService,
  paseo: PaseoApi,
  agent: { id: string; workspaceId: string | null; title?: string | null },
  author: string,
  input: ToolTaskUpdateInput,
): Promise<{ isError?: boolean; text?: string; message?: string }> {
  if (!hasTaskMutationFields(input) || !agent.workspaceId) return {};

  const snap = await service.buildSnapshot(paseo, agent.workspaceId, { readOnly: true });
  const needle = input.task?.trim();
  const targetTask = needle
    ? snap.tasks.find((t) => t.code.toLowerCase() === needle.toLowerCase() || t.id === needle)
    : snap.tasks.find((t) => t.agent?.id === agent.id);

  if (targetTask) {
    await service.updateTask(
      paseo,
      {
        workspaceId: agent.workspaceId,
        taskId: targetTask.id,
        title: input.title,
        status: input.status,
        blockedBy: input.blockedBy,
        blockerNote: input.blockerNote,
        branch: input.branch,
        deliverables: input.deliverables,
        addUpdateText: input.update,
        updateAuthor: author,
        updateSource: "agent",
      },
      agent.id,
    );
    return { message: `已更新任务 [${targetTask.code}] 并同步版本号。` };
  }

  if (!input.title && !input.update) {
    return {
      text: "当前对话尚未绑定任务，请传入 task 编号，或传 title/update 自动建任务。",
      isError: true,
    };
  }

  const created = await service.createTask(
    paseo,
    {
      workspaceId: agent.workspaceId,
      title: input.title?.trim() || agent.title?.trim() || "新任务",
      status: input.status ?? "in_progress",
      blockedBy: input.blockedBy,
      blockerNote: input.blockerNote,
      branch: input.branch,
      agentId: agent.id,
    },
    agent.id,
  );
  if (input.update?.trim()) {
    await service.updateTask(
      paseo,
      {
        workspaceId: agent.workspaceId,
        taskId: created.taskId,
        deliverables: input.deliverables,
        addUpdateText: input.update.trim(),
        updateAuthor: author,
        updateSource: "agent",
      },
      agent.id,
    );
  }
  return { message: `已创建并同步任务 [${created.code}]。` };
}

export function createHubAgentTools(service: WorkspaceHubService): AgentToolDefinition[] {
  const hubGetTasks = defineAgentTool({
    name: "hub_get_tasks",
    title: "Workspace Hub: List tasks",
    description:
      "Read the current workspace's goal, pinned shared constraints, coordinator conclusion, all tasks (codes, statuses, blockedBy dependencies, branches, latest updates), and overlapping dirty files.",
    input: z.object({}),
    async execute(_input, { agent, paseo }) {
      if (!agent.workspaceId) {
        return { text: "当前对话未绑定到任何 Paseo Workspace。", isError: true };
      }
      const snapshot = await service.buildSnapshot(paseo, agent.workspaceId);
      return { text: formatTasksForTool(snapshot, agent.id) };
    },
  });

  const hubReadTask = defineAgentTool({
    name: "hub_read_task",
    title: "Workspace Hub: Read task detail",
    description:
      "Read full details, blocking dependencies, update log, and optionally the latest replies from linked conversations for a task code (e.g. T1, E2E-2).",
    input: z.object({
      task: z.string().min(1).describe("Task code (e.g. T1, T1.1) or taskId"),
      includeConversation: z
        .boolean()
        .optional()
        .describe("Also fetch the latest replies from linked conversations (default: true)"),
    }),
    async execute({ task, includeConversation }, { agent, paseo }) {
      if (!agent.workspaceId) {
        return { text: "当前对话未绑定到任何 Paseo Workspace。", isError: true };
      }
      const snapshot = await service.buildSnapshot(paseo, agent.workspaceId, { readOnly: true });
      const found = snapshot.tasks.find(
        (t) => t.code.toLowerCase() === task.trim().toLowerCase() || t.id === task.trim(),
      );
      if (!found) {
        return { text: `找不到任务「${task}」。可先调用 hub_get_tasks 查看编号。`, isError: true };
      }
      const replies: Array<{ title: string; reply: string }> = [];
      if (includeConversation !== false && found.agent) {
        const latest = await service.readConversationLatest(
          paseo,
          agent.workspaceId,
          found.agent.id,
        );
        replies.push({ title: found.agent.title, reply: latest.latestReply });
      }
      return { text: formatSingleTaskDetail(found, replies) };
    },
  });

  const hubUpdateTask = defineAgentTool({
    name: "hub_update_task",
    title: "Workspace Hub: Update task or shared constraint",
    description:
      "Update a task's status, blocking dependencies, branch, deliverables, or append a concise progress conclusion; can also add a workspace-wide pinned constraint visible to all sibling conversations.",
    input: z.object({
      task: z
        .string()
        .optional()
        .describe(
          "Task code (e.g. T2) or taskId. Omit to auto-target the task linked to this conversation.",
        ),
      title: z.string().optional().describe("Optional updated concise title"),
      status: TaskStatusSchema.optional().describe(
        "todo | in_progress | needs_decision | blocked | done",
      ),
      blockedBy: z.array(z.string()).optional().describe("Task codes/IDs that block this task"),
      blockerNote: z.string().optional().describe("Short blocker or decision note"),
      branch: z.string().optional().describe("Actual working git branch"),
      deliverables: z.array(z.string()).optional().describe("Key MR/PR/doc links"),
      update: z.string().optional().describe("Concise progress update or conclusion to append"),
      addConstraint: z
        .string()
        .optional()
        .describe(
          "Add a workspace-wide pinned constraint (e.g. merge order or shared-file freeze)",
        ),
    }),
    async execute(input, { agent, paseo }) {
      if (!agent.workspaceId) {
        return { text: "当前对话未绑定到任何 Paseo Workspace。", isError: true };
      }
      const author = agent.title?.trim() || agent.id.slice(0, 7);
      const messages: string[] = [];

      if (input.addConstraint?.trim()) {
        await service.addConstraint(
          paseo,
          { workspaceId: agent.workspaceId, text: input.addConstraint.trim(), author },
          agent.id,
        );
        messages.push("已新增工作空间置顶约束。");
      }

      const taskUpdateRes = await applyToolTaskUpdate(service, paseo, agent, author, input);
      if (taskUpdateRes.isError) return taskUpdateRes;
      if (taskUpdateRes.message) messages.push(taskUpdateRes.message);

      return { text: messages.join(" ") || "无变更。" };
    },
  });

  const hubCreateTask = defineAgentTool({
    name: "hub_create_task",
    title: "Workspace Hub: Create or dispatch task",
    description:
      "Create a task (or sub-task via parentTask) on the workspace board. Set spawnAgent=true to immediately launch a child conversation (isolated git worktree by default) that reports back automatically.",
    input: z.object({
      title: z.string().min(1).describe("Concise task title"),
      description: z.string().optional().describe("Goal or implementation brief"),
      parentTask: z
        .string()
        .optional()
        .describe("Optional parent task code (e.g. T1) to create a sub-task"),
      blockedBy: z.array(z.string()).optional().describe("Optional blocking task codes"),
      blockerNote: z.string().optional().describe("Optional blocker note"),
      spawnAgent: z
        .boolean()
        .optional()
        .describe("Immediately launch a child conversation for this task"),
      isolateWorktree: z
        .boolean()
        .optional()
        .describe("Create an isolated git worktree & branch when spawning (default: true)"),
      branch: z.string().optional().describe("Optional branch name"),
      prompt: z
        .string()
        .optional()
        .describe("Optional initial prompt for the spawned conversation"),
    }),
    async execute(input, { agent, paseo }) {
      if (!agent.workspaceId) {
        return { text: "当前对话未绑定到任何 Paseo Workspace。", isError: true };
      }
      const res = await service.createTask(
        paseo,
        {
          workspaceId: agent.workspaceId,
          title: input.title,
          description: input.description,
          parentTaskId: input.parentTask ?? null,
          blockedBy: input.blockedBy,
          blockerNote: input.blockerNote,
          spawnAgent: input.spawnAgent,
          isolateWorktree: input.isolateWorktree,
          branch: input.branch,
          prompt: input.prompt,
        },
        agent.id,
      );
      return {
        text: JSON.stringify(
          {
            ok: true,
            code: res.code,
            taskId: res.taskId,
            agentId: res.agentId,
            workspaceId: res.workspaceId,
          },
          null,
          2,
        ),
      };
    },
  });

  const hubProposeTasks = defineAgentTool({
    name: "hub_propose_tasks",
    title: "Workspace Hub: Propose todo candidates",
    description:
      "Present a short interactive checklist of candidate todo items in the chat so the user can check which ones to add to the workspace todo list and advance them one by one.",
    input: z.object({
      items: z
        .array(
          z.object({
            title: z.string().min(1).describe("Concise task title (6-24 chars)"),
            note: z.string().optional().describe("Optional 1-line context or acceptance note"),
          }),
        )
        .min(1)
        .max(12)
        .describe("Candidate todo items for the user to select"),
    }),
    async execute({ items }, { agent, paseo }) {
      if (!agent.workspaceId) {
        return { text: "当前对话未绑定工作空间。", isError: true };
      }
      const proposal = await service.proposeTasks(paseo, {
        workspaceId: agent.workspaceId,
        agentId: agent.id,
        items,
      });
      return {
        text: JSON.stringify({
          kind: "workspace-hub.proposal",
          proposalId: proposal.id,
          workspaceId: proposal.workspaceId,
          items: proposal.items,
        }),
      };
    },
  });

  const hubReadConversation = defineAgentTool({
    name: "hub_read_conversation",
    title: "Workspace Hub: Read sibling conversation",
    description:
      "Read the latest assistant replies from a sibling conversation by task code (e.g. T1) or agentId.",
    input: z.object({
      target: z.string().min(1).describe("Task code (e.g. T1) or agentId"),
    }),
    async execute({ target }, { agent, paseo }) {
      const res = await service.readConversationLatest(paseo, agent.workspaceId, target);
      return {
        text: `${res.title}（${res.status}）\n\n最近回复：\n${res.latestReply}`,
      };
    },
  });

  return [
    hubGetTasks,
    hubReadTask,
    hubUpdateTask,
    hubCreateTask,
    hubProposeTasks,
    hubReadConversation,
  ];
}

export function attachHubHooks(
  server: PluginServerContext,
  service: WorkspaceHubService,
): () => void {
  const tools = createHubAgentTools(service);

  const removeOpen = server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    if (request.background || !request.workspaceId) return;
    const enabled = await service.isWorkspaceEnabled(paseo, request.workspaceId);
    if (!enabled) return;
    return {
      ...request,
      tools: [...request.tools, ...tools],
    };
  });

  // 通用按轮次增量上下文注入：零 Prompt Cache 破坏、零聊天记录污染
  const removePrompt = server.addHook("agent.prompt.before", async ({ request }, { paseo }) => {
    if (request.background || !request.workspaceId) return;
    // 不干扰原生斜杠命令（如 /compact、/clear）
    if (request.userText.trim().startsWith("/")) return;
    const reminder = await service.buildIncrementalPromptReminder(paseo, {
      workspaceId: request.workspaceId,
      agentId: request.agentId,
    });
    if (!reminder) return;
    return {
      ...request,
      injections: [
        ...request.injections,
        {
          text: reminder,
          placement: "after",
          visibility: "hidden",
          label: "workspace-hub.sync",
        },
      ],
    };
  });

  return () => {
    removeOpen();
    removePrompt();
  };
}
