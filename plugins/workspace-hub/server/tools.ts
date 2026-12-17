import {
  defineAgentTool,
  type AgentToolDefinition,
  type PluginHandlerContext,
  type PluginServerContext,
} from "@getpaseo/plugin/server";
import { z } from "zod";
import { TaskStatusSchema, type TaskStatus } from "../shared/schema.js";
import {
  COORDINATOR_SYSTEM_INSTRUCTIONS,
  formatSingleTaskDetail,
  formatTasksForTool,
} from "./context-builder.js";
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
  agentId?: string | null;
}

function hasTaskFieldPatch(input: ToolTaskUpdateInput): boolean {
  return Boolean(
    input.title ||
    input.status ||
    input.blockedBy ||
    input.blockerNote !== undefined ||
    input.branch ||
    input.deliverables ||
    input.update,
  );
}

function hasTaskMutationFields(input: ToolTaskUpdateInput): boolean {
  return Boolean(input.task || input.agentId !== undefined || hasTaskFieldPatch(input));
}

async function resolveAgentHubRoot(
  service: WorkspaceHubService,
  paseo: PaseoApi,
  agent: { id: string; workspaceId: string | null },
): Promise<string | null> {
  const resolved = await service.resolveHubRootForAgent(paseo, {
    agentId: agent.id,
    workspaceId: agent.workspaceId,
  });
  return resolved?.rootId ?? null;
}

async function patchExistingToolTask(params: {
  service: WorkspaceHubService;
  paseo: PaseoApi;
  rootId: string;
  taskId: string;
  taskCode: string;
  agentId: string;
  author: string;
  input: ToolTaskUpdateInput;
}): Promise<{ message: string }> {
  const { service, paseo, rootId, taskId, taskCode, agentId, author, input } = params;
  if (hasTaskFieldPatch(input)) {
    await service.updateTask(
      paseo,
      {
        workspaceId: rootId,
        taskId,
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
      agentId,
    );
  }
  if (input.agentId !== undefined) {
    await service.assignTaskAgent(
      paseo,
      { workspaceId: rootId, taskId, agentId: input.agentId },
      agentId,
    );
  }
  return { message: `已更新任务 [${taskCode}] 并同步版本号。` };
}

async function applyToolTaskUpdate(
  service: WorkspaceHubService,
  paseo: PaseoApi,
  rootId: string,
  agent: { id: string; workspaceId: string | null; title?: string | null },
  author: string,
  input: ToolTaskUpdateInput,
): Promise<{ isError?: boolean; text?: string; message?: string }> {
  if (!hasTaskMutationFields(input)) return {};

  const snap = await service.buildSnapshot(paseo, rootId, { readOnly: true });
  const needle = input.task?.trim();
  const targetTask = needle
    ? snap.tasks.find((t) => t.code.toLowerCase() === needle.toLowerCase() || t.id === needle)
    : snap.tasks.find((t) => t.agent?.id === agent.id);

  if (targetTask) {
    return patchExistingToolTask({
      service,
      paseo,
      rootId,
      taskId: targetTask.id,
      taskCode: targetTask.code,
      agentId: agent.id,
      author,
      input,
    });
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
      workspaceId: rootId,
      title: input.title?.trim() || agent.title?.trim() || "新任务",
      status: input.status ?? "in_progress",
      blockedBy: input.blockedBy,
      blockerNote: input.blockerNote,
      branch: input.branch,
      agentId: input.agentId === undefined ? agent.id : (input.agentId ?? undefined),
    },
    agent.id,
  );
  if (input.update?.trim()) {
    await service.updateTask(
      paseo,
      {
        workspaceId: rootId,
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
  const hubEnable = defineAgentTool({
    name: "hub_enable",
    title: "Workspace Hub: Enable or pause task coordination",
    description:
      "Enable (default) or pause Workspace Hub task coordination for the current workspace (or specified workspaceId). Immediately recognizes active conversations as tasks, surfaces the sidebar panel and composer pill, and unlocks all hub_* tools in the same turn without restarting the conversation.",
    input: z.object({
      enabled: z
        .boolean()
        .optional()
        .describe("Set true to enable task coordination (default: true), or false to pause it."),
      workspaceId: z
        .string()
        .optional()
        .describe("Optional target workspaceId; defaults to the current conversation's workspace."),
      goal: z.string().optional().describe("Optional concise multi-line workspace overview."),
      prefix: z.string().optional().describe("Optional short task code prefix (e.g. T, E2E)."),
      setCurrentAsCoordinator: z
        .boolean()
        .optional()
        .describe(
          "When enabling, designate the current conversation as the workspace coordinator (主对话).",
        ),
    }),
    async execute(input, { agent, paseo }) {
      const targetWorkspaceId = input.workspaceId?.trim() || agent.workspaceId;
      if (!targetWorkspaceId) {
        return { text: "当前对话未绑定任何工作空间，请显式传入 workspaceId。", isError: true };
      }
      const enabled = input.enabled ?? true;
      const snapshot = await service.setHubEnabled(paseo, {
        workspaceId: targetWorkspaceId,
        enabled,
        ...(input.goal !== undefined ? { goal: input.goal } : {}),
        ...(input.prefix !== undefined ? { prefix: input.prefix } : {}),
        ...(enabled && input.setCurrentAsCoordinator ? { coordinatorAgentId: agent.id } : {}),
      });
      if (!enabled) {
        return { text: `已暂停工作空间「${snapshot.title}」的任务协同（已有任务已保留在本地）。` };
      }
      const coordNote =
        snapshot.coordinatorAgentId === agent.id ? "，并已将当前对话设为主对话" : "";
      const summary = snapshot.summary.compactLabel || "暂无任务";
      return {
        text: `已为工作空间「${snapshot.title}」开启任务协同${coordNote}（${summary}）。当前会话可直接调用 hub_get_tasks / hub_create_task / hub_update_task / hub_propose_tasks。\n\n${formatTasksForTool(snapshot, agent.id)}`,
      };
    },
  });

  const hubGetTasks = defineAgentTool({
    name: "hub_get_tasks",
    title: "Workspace Hub: List tasks",
    description:
      "Read the current workspace's goal, pinned shared constraints, coordinator conclusion, all tasks (codes, statuses, blockedBy dependencies, branches, latest updates), and overlapping dirty files.",
    input: z.object({}),
    async execute(_input, { agent, paseo }) {
      const rootId = await resolveAgentHubRoot(service, paseo, agent);
      if (!rootId) {
        return {
          text: "当前工作空间未开启任务协同；如需开启，请先调用 hub_enable。",
          isError: true,
        };
      }
      const snapshot = await service.buildSnapshot(paseo, rootId);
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
      const rootId = await resolveAgentHubRoot(service, paseo, agent);
      if (!rootId) {
        return {
          text: "当前工作空间未开启任务协同；如需开启，请先调用 hub_enable。",
          isError: true,
        };
      }
      const snapshot = await service.buildSnapshot(paseo, rootId, { readOnly: true });
      const found = snapshot.tasks.find(
        (t) => t.code.toLowerCase() === task.trim().toLowerCase() || t.id === task.trim(),
      );
      if (!found) {
        return { text: `找不到任务「${task}」。可先调用 hub_get_tasks 查看编号。`, isError: true };
      }
      const replies: Array<{ title: string; reply: string }> = [];
      if (includeConversation !== false && found.agent) {
        const latest = await service.readConversationLatest(paseo, rootId, found.agent.id);
        replies.push({ title: found.agent.title, reply: latest.latestReply });
      }
      return { text: formatSingleTaskDetail(found, replies) };
    },
  });

  const hubUpdateTask = defineAgentTool({
    name: "hub_update_task",
    title: "Workspace Hub: Update task, constraint, or linked agent",
    description:
      "Update a task's status, owner agent, blocking dependencies, branch, deliverables, or append a concise progress conclusion; can also add a workspace-wide pinned constraint or link/unlink a conversation from another workspace into this hub.",
    input: z.object({
      task: z
        .string()
        .optional()
        .describe(
          "Task code (e.g. T2) or taskId. Omit to auto-target the task linked to this conversation.",
        ),
      title: z.string().optional().describe("Optional updated concise title"),
      status: TaskStatusSchema.optional().describe(
        "in_progress | todo | blocked | done (use blocked with blockerNote when waiting on user decision or external blocker)",
      ),
      agentId: z
        .string()
        .nullable()
        .optional()
        .describe(
          "Assign or transfer this task to a conversation by full ID or unique prefix (cross-workspace conversations are linked automatically); pass null to unassign.",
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
      workspaceSummary: z
        .string()
        .optional()
        .describe(
          "Update the concise multi-line workspace overview (what is in progress, key results, blockers).",
        ),
      linkAgent: z
        .string()
        .optional()
        .describe(
          "Pull an existing conversation from another workspace into this hub by full agentId or unique prefix so it shares task sync and hub tools.",
        ),
      unlinkAgent: z
        .string()
        .optional()
        .describe("Remove an externally linked conversation from this hub by agentId or prefix."),
    }),
    async execute(input, { agent, paseo }) {
      const rootId = await resolveAgentHubRoot(service, paseo, agent);
      if (!rootId) {
        return {
          text: "当前工作空间未开启任务协同；如需开启，请先调用 hub_enable。",
          isError: true,
        };
      }
      const author = agent.title?.trim() || agent.id.slice(0, 7);
      const messages: string[] = [];

      if (input.addConstraint?.trim()) {
        await service.addConstraint(
          paseo,
          { workspaceId: rootId, text: input.addConstraint.trim(), author },
          agent.id,
        );
        messages.push("已新增工作空间置顶约束。");
      }

      if (input.workspaceSummary?.trim()) {
        await service.updateBrief(
          paseo,
          { workspaceId: rootId, goal: input.workspaceSummary.trim() },
          agent.id,
        );
        messages.push("已更新工作区概览。");
      }

      if (input.linkAgent?.trim()) {
        const linked = await service.linkAgent(paseo, rootId, input.linkAgent.trim(), agent.id);
        messages.push(
          `已将跨区对话「${linked.agent.title?.trim() || linked.agent.id.slice(0, 8)}」拉入当前任务组统筹。`,
        );
      }

      if (input.unlinkAgent?.trim()) {
        await service.unlinkAgent(paseo, rootId, input.unlinkAgent.trim(), agent.id);
        messages.push("已移出指定的跨区关联对话。");
      }

      const taskUpdateRes = await applyToolTaskUpdate(service, paseo, rootId, agent, author, input);
      if (taskUpdateRes.isError) return taskUpdateRes;
      if (taskUpdateRes.message) messages.push(taskUpdateRes.message);

      return { text: messages.join(" ") || "无变更。" };
    },
  });

  const hubCreateTask = defineAgentTool({
    name: "hub_create_task",
    title: "Workspace Hub: Create or dispatch task",
    description:
      "Create a task (or sub-task via parentTask) on the workspace board. Set spawnAgent=true to immediately launch a child conversation that reports back automatically, or pass agentId to bind an existing same-workspace or cross-workspace conversation.",
    input: z.object({
      title: z.string().min(1).describe("Concise task title"),
      description: z.string().optional().describe("Goal or implementation brief"),
      parentTask: z
        .string()
        .optional()
        .describe("Optional parent task code (e.g. T1) to create a sub-task"),
      blockedBy: z.array(z.string()).optional().describe("Optional blocking task codes"),
      blockerNote: z.string().optional().describe("Optional blocker note"),
      agentId: z
        .string()
        .optional()
        .describe(
          "Optional existing conversation ID (or unique prefix) to assign to this task; cross-workspace conversations are linked into the hub automatically.",
        ),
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
      const rootId = await resolveAgentHubRoot(service, paseo, agent);
      if (!rootId) {
        return {
          text: "当前工作空间未开启任务协同；如需开启，请先调用 hub_enable。",
          isError: true,
        };
      }
      const res = await service.createTask(
        paseo,
        {
          workspaceId: rootId,
          title: input.title,
          description: input.description,
          parentTaskId: input.parentTask ?? null,
          blockedBy: input.blockedBy,
          blockerNote: input.blockerNote,
          agentId: input.agentId,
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
      const rootId = await resolveAgentHubRoot(service, paseo, agent);
      if (!rootId) {
        return {
          text: "当前工作空间未开启任务协同；如需开启，请先调用 hub_enable。",
          isError: true,
        };
      }
      const proposal = await service.proposeTasks(paseo, {
        workspaceId: rootId,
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
      const rootId = await resolveAgentHubRoot(service, paseo, agent);
      const res = await service.readConversationLatest(paseo, rootId ?? agent.workspaceId, target);
      return {
        text: `${res.title}（${res.status}）\n\n最近回复：\n${res.latestReply}`,
      };
    },
  });

  return [
    hubEnable,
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

  // 对所有前台对话默认挂载 hub_* 工具，方便直接调用 hub_enable 开启并在同轮继续操作；
  // 未开启的工作空间不注入主对话提示词，agent.prompt.before 也保持零注入。
  const removeOpen = server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    if (request.background) return;
    const access = await service.resolveHubAccessForOpen(paseo, {
      agentId: request.agentId,
      workspaceId: request.workspaceId,
      labels: request.labels,
      metadata: request.metadata,
    });

    const shouldAppendCoordinatorPrompt =
      access.enabled &&
      access.isCoordinator &&
      request.purpose === "interactive" &&
      request.capabilities.appendSystemPrompt;

    return {
      ...request,
      tools: [...request.tools, ...tools],
      ...(shouldAppendCoordinatorPrompt
        ? {
            appendSystemPrompt: [
              ...(request.appendSystemPrompt ?? []),
              COORDINATOR_SYSTEM_INSTRUCTIONS,
            ],
          }
        : {}),
    };
  });

  // 通用按轮次增量上下文注入：零 Prompt Cache 破坏、零聊天记录污染
  const removePrompt = server.addHook("agent.prompt.before", async ({ request }, { paseo }) => {
    if (request.background) return;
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
