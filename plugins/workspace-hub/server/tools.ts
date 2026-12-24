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
  TODO_ROUTING_SYSTEM_INSTRUCTIONS,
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

function formatAutoEnabledHubMeta(ensured: Exclude<EnsuredTodoHub, { errorText: string }>) {
  if (!ensured.autoEnabled) return undefined;
  return {
    hubId: ensured.rootId,
    title: ensured.hubTitle,
    mode: ensured.autoEnabledMode,
    ...(ensured.otherWorkspaceHubs?.length
      ? { otherWorkspaceHubs: ensured.otherWorkspaceHubs }
      : {}),
  };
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
  options?: { includeTodo?: boolean },
): Promise<{ rootId: string; mode: "todo" | "hub" } | null> {
  const resolved = await service.resolveHubRootForAgent(
    paseo,
    {
      agentId: agent.id,
      workspaceId: agent.workspaceId,
    },
    options,
  );
  return resolved ? { rootId: resolved.rootId, mode: resolved.mode } : null;
}

type EnsuredTodoHub =
  | {
      rootId: string;
      mode: "todo" | "hub";
      autoEnabled: boolean;
      autoEnabledMode?: "agent_todo" | "workspace_default" | "dedicated_work_item";
      hubTitle?: string;
      otherWorkspaceHubs?: Array<{ hubId: string; title: string }>;
    }
  | { errorText: string };

async function ensureAgentHubRootForTodo(
  service: WorkspaceHubService,
  paseo: PaseoApi,
  agent: { id: string; workspaceId: string | null; title?: string | null },
  options?: { requireMultiAgentHub?: boolean },
): Promise<EnsuredTodoHub> {
  const existing = await resolveAgentHubRoot(service, paseo, agent, {
    includeTodo: !options?.requireMultiAgentHub,
  });
  if (existing) {
    return { rootId: existing.rootId, mode: existing.mode, autoEnabled: false };
  }

  // 普通对话记待办：默认仅初始化当前对话专属的轻量待办账本（mode="todo"），
  // 绝不顺带开启多对话工作项、不扫描同区其他对话、不触发概览模型。
  if (!options?.requireMultiAgentHub) {
    const todo = await service.ensureAgentTodoHub(paseo, {
      agentId: agent.id,
      workspaceId: agent.workspaceId,
    });
    return {
      rootId: todo.hubId,
      mode: "todo",
      autoEnabled: todo.created,
      ...(todo.created ? { autoEnabledMode: "agent_todo" as const, hubTitle: "当前对话待办" } : {}),
    };
  }

  const workspaceId = agent.workspaceId?.trim() || null;
  if (!workspaceId) {
    return {
      errorText:
        '当前对话未绑定任何工作空间，请先调用 hub_enable(createNew=true, title="...") 创建工作项。',
    };
  }

  const allHubs = await service.listHubs();
  const sameWorkspaceHubs = allHubs.filter((h) => h.homeWorkspaceId === workspaceId);

  if (sameWorkspaceHubs.length === 0) {
    const snap = await service.setHubEnabled(paseo, {
      workspaceId,
      enabled: true,
      initialAgentId: agent.id,
    });
    return {
      rootId: snap.hubId || snap.rootWorkspaceId,
      mode: "hub",
      autoEnabled: true,
      autoEnabledMode: "workspace_default",
      hubTitle: snap.title,
    };
  }

  // 同工作区已存在其他独立工作项但当前对话未加入时，为当前对话新建独立工作项避免串味污染
  const snap = await service.createHub(paseo, {
    title: agent.title?.trim() || "待办事项",
    homeWorkspaceId: workspaceId,
    initialAgentId: agent.id,
  });
  return {
    rootId: snap.hubId || snap.rootWorkspaceId,
    mode: "hub",
    autoEnabled: true,
    autoEnabledMode: "dedicated_work_item",
    hubTitle: snap.title,
    otherWorkspaceHubs: sameWorkspaceHubs.map((h) => ({ hubId: h.hubId, title: h.title })),
  };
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
}): Promise<{ message: string; updatedTaskId: string }> {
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
  return { message: `已更新任务 [${taskCode}] 并同步版本号。`, updatedTaskId: taskId };
}

function formatDanglingInProgressHint(
  tasks: ReadonlyArray<{
    id: string;
    code: string;
    title: string;
    status: TaskStatus;
    hasRunningAgent: boolean;
    agent: { id: string } | null;
  }>,
  callerAgentId: string,
  excludeTaskId: string | undefined,
): string | null {
  const dangling = tasks.filter(
    (t) =>
      t.id !== excludeTaskId &&
      t.status === "in_progress" &&
      !t.hasRunningAgent &&
      (!t.agent || t.agent.id === callerAgentId),
  );
  if (dangling.length === 0) return null;
  const preview = dangling
    .slice(0, 6)
    .map((t) => `[${t.code}] ${t.title.length > 20 ? `${t.title.slice(0, 19)}…` : t.title}`)
    .join("、");
  const extra = dangling.length > 6 ? ` 等 ${dangling.length} 项` : "";
  return `提示：当前工作项还有无子对话运行但仍为「进行中」的任务：${preview}${extra}。若本轮已收口、已转交他人或只需等放量/评审/外部后复查，请顺手调用 hub_update_task 更新为 done / watching / blocked。`;
}

async function applyToolTaskUpdate(
  service: WorkspaceHubService,
  paseo: PaseoApi,
  rootId: string,
  agent: { id: string; workspaceId: string | null; title?: string | null },
  author: string,
  input: ToolTaskUpdateInput,
): Promise<{ isError?: boolean; text?: string; message?: string; updatedTaskId?: string }> {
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
  return { message: `已创建并同步任务 [${created.code}]。`, updatedTaskId: created.taskId };
}

interface HubEnableInput {
  hubId?: string;
  createNew?: boolean;
  leave?: boolean;
  enabled?: boolean;
  workspaceId?: string;
  title?: string;
  goal?: string;
  prefix?: string;
  setCurrentAsCoordinator?: boolean;
}

async function executeHubEnableToggle(
  service: WorkspaceHubService,
  paseo: PaseoApi,
  agent: { id: string; workspaceId: string | null },
  input: HubEnableInput,
): Promise<{ text: string; isError?: boolean }> {
  const targetWorkspaceId = input.workspaceId?.trim() || agent.workspaceId;
  if (!targetWorkspaceId) {
    return {
      text: "当前对话未绑定任何工作空间，请显式传入 workspaceId 或 hubId。",
      isError: true,
    };
  }
  const enabled = input.enabled ?? true;
  const snapshot = await service.setHubEnabled(paseo, {
    workspaceId: targetWorkspaceId,
    ...(input.hubId?.trim() ? { hubId: input.hubId.trim() } : {}),
    enabled,
    ...(input.title !== undefined ? { title: input.title } : {}),
    ...(input.goal !== undefined ? { goal: input.goal } : {}),
    ...(input.prefix !== undefined ? { prefix: input.prefix } : {}),
    ...(enabled ? { initialAgentId: agent.id } : {}),
    ...(enabled && input.setCurrentAsCoordinator ? { coordinatorAgentId: agent.id } : {}),
  });
  if (!enabled) {
    return { text: `已暂停工作项「${snapshot.title}」（已有任务已保留在本地）。` };
  }
  const coordNote = snapshot.coordinatorAgentId === agent.id ? "，并已将当前对话设为主对话" : "";
  const summary = snapshot.summary.compactLabel || "暂无任务";
  return {
    text: `已开启工作项「${snapshot.title}」${coordNote}（${summary}）。当前会话可直接调用 hub_get_tasks / hub_create_task / hub_update_task / hub_propose_tasks。\n\n${formatTasksForTool(snapshot, agent.id)}`,
  };
}

async function applyHubLevelMetadataUpdates(params: {
  service: WorkspaceHubService;
  paseo: PaseoApi;
  rootId: string;
  mode: "todo" | "hub";
  agentId: string;
  author: string;
  input: {
    addConstraint?: string;
    workspaceSummary?: string;
    linkAgent?: string;
    unlinkAgent?: string;
  };
}): Promise<{ messages: string[]; errorText?: string }> {
  const { service, paseo, rootId, mode, agentId, author, input } = params;
  const messages: string[] = [];

  if (input.addConstraint?.trim()) {
    if (mode === "todo") {
      return {
        messages,
        errorText:
          "当前为单对话待办模式，不支持工作区置顶约束；如需多对话共享约束，请先调用 hub_enable 开启工作项。",
      };
    }
    await service.addConstraint(
      paseo,
      { workspaceId: rootId, text: input.addConstraint.trim(), author },
      agentId,
    );
    messages.push("已新增工作空间置顶约束。");
  }

  if (input.workspaceSummary?.trim()) {
    if (mode === "todo") {
      return { messages, errorText: "当前为单对话待办模式，无需维护工作区概览。" };
    }
    await service.updateBrief(
      paseo,
      { workspaceId: rootId, goal: input.workspaceSummary.trim() },
      agentId,
    );
    messages.push("已更新工作区概览。");
  }

  if (input.linkAgent?.trim()) {
    if (mode === "todo") {
      return {
        messages,
        errorText: "当前为单对话待办模式，跨区拉入对话请先调用 hub_enable 开启工作项。",
      };
    }
    const linked = await service.linkAgent(paseo, rootId, input.linkAgent.trim(), agentId);
    messages.push(
      `已将跨区对话「${linked.agent.title?.trim() || linked.agent.id.slice(0, 8)}」拉入当前任务组统筹。`,
    );
  }

  if (input.unlinkAgent?.trim()) {
    if (mode === "todo") {
      return { messages, errorText: "当前为单对话待办模式，无跨区关联对话可移出。" };
    }
    await service.unlinkAgent(paseo, rootId, input.unlinkAgent.trim(), agentId);
    messages.push("已移出指定的跨区关联对话。");
  }

  return { messages };
}

export function createHubAgentTools(service: WorkspaceHubService): AgentToolDefinition[] {
  const hubListHubs = defineAgentTool({
    name: "hub_list_hubs",
    title: "Workspace Hub: List active work items",
    description:
      "List all active independent work items (工作项) across workspaces, including their hubId, title, overview, and task counts, so this conversation can join or switch to an existing work item via hub_enable.",
    input: z.object({}),
    async execute(_input, { agent, paseo }) {
      const hubs = await service.listHubs();
      const current = (await resolveAgentHubRoot(service, paseo, agent, { includeTodo: false }))
        ?.rootId;
      if (hubs.length === 0) {
        return { text: "当前没有任何已开启的工作项。可调用 hub_enable 创建一个新工作项。" };
      }
      const lines = hubs.map((h) => {
        const mark = h.hubId === current ? "（当前所属）" : "";
        const goal = h.goal ? ` — ${h.goal.replace(/\s+/g, " ").slice(0, 80)}` : "";
        return `- [${h.hubId}] ${h.title}${mark} · ${h.summary.compactLabel || "暂无任务"}${goal}`;
      });
      return { text: `当前活跃工作项（${hubs.length} 个）：\n${lines.join("\n")}` };
    },
  });

  const hubEnable = defineAgentTool({
    name: "hub_enable",
    title: "Workspace Hub: Create, join, switch, or pause work item",
    description:
      "Create a new independent work item (createNew=true), join/switch this conversation into an existing work item (hubId), detach this conversation (leave=true), or enable/pause the workspace's default work item. All hub_* tools work immediately in the same turn.",
    input: z.object({
      hubId: z
        .string()
        .optional()
        .describe("Existing work item hubId to join/switch this conversation into."),
      createNew: z
        .boolean()
        .optional()
        .describe(
          "Set true to create a brand-new independent work item (useful when one workspace hosts multiple unrelated work items).",
        ),
      leave: z
        .boolean()
        .optional()
        .describe("Set true to detach this conversation from its current work item."),
      enabled: z
        .boolean()
        .optional()
        .describe("Set true to enable (default: true), or false to pause the work item."),
      workspaceId: z
        .string()
        .optional()
        .describe("Optional anchor workspaceId; defaults to the current conversation's workspace."),
      title: z.string().optional().describe("Work item title (required when createNew=true)."),
      goal: z.string().optional().describe("Optional concise multi-line work item overview."),
      prefix: z.string().optional().describe("Optional short task code prefix (e.g. T, E2E)."),
      setCurrentAsCoordinator: z
        .boolean()
        .optional()
        .describe("Designate the current conversation as the work item coordinator (主对话)."),
    }),
    async execute(input, { agent, paseo }) {
      if (input.leave) {
        const currentHub = await resolveAgentHubRoot(service, paseo, agent, { includeTodo: false });
        if (!currentHub) return { text: "当前对话未归属任何多对话工作项。" };
        await service.leaveHub(paseo, {
          hubId: currentHub.rootId,
          agentId: agent.id,
          workspaceId: agent.workspaceId ?? undefined,
        });
        return { text: "已将当前对话移出所属工作项。" };
      }

      if (input.hubId?.trim() && input.enabled !== false) {
        const snapshot = await service.joinHub(paseo, {
          hubId: input.hubId.trim(),
          agentId: agent.id,
          workspaceId: agent.workspaceId ?? undefined,
        });
        if (input.setCurrentAsCoordinator) {
          await service.setCoordinator(paseo, {
            workspaceId: snapshot.hubId || snapshot.rootWorkspaceId,
            agentId: agent.id,
          });
        }
        return {
          text: `已将当前对话加入工作项「${snapshot.title}」（${snapshot.summary.compactLabel || "暂无任务"}）。\n\n${formatTasksForTool(snapshot, agent.id)}`,
        };
      }

      if (input.createNew) {
        const title = input.title?.trim();
        if (!title) {
          return { text: "创建独立工作项（createNew=true）时请提供 title。", isError: true };
        }
        const snapshot = await service.createHub(paseo, {
          title,
          homeWorkspaceId: input.workspaceId?.trim() || agent.workspaceId,
          goal: input.goal,
          prefix: input.prefix,
          initialAgentId: agent.id,
          setAsCoordinator: input.setCurrentAsCoordinator,
        });
        const coordNote =
          snapshot.coordinatorAgentId === agent.id ? "，并已将当前对话设为主对话" : "";
        return {
          text: `已创建独立工作项「${snapshot.title}」（${snapshot.hubId}）${coordNote}。\n\n${formatTasksForTool(snapshot, agent.id)}`,
        };
      }

      return executeHubEnableToggle(service, paseo, agent, input);
    },
  });

  const hubGetTasks = defineAgentTool({
    name: "hub_get_tasks",
    title: "Workspace Hub: List tasks",
    description:
      "Read the current workspace's goal, pinned shared constraints, coordinator conclusion, all tasks (codes, statuses, blockedBy dependencies, branches, latest updates), and overlapping dirty files.",
    input: z.object({}),
    async execute(_input, { agent, paseo }) {
      const resolved = await resolveAgentHubRoot(service, paseo, agent);
      if (!resolved) {
        return {
          text: "当前对话暂无待办，也未加入任何工作项。可直接调用 hub_create_task / hub_propose_tasks 记录当前对话待办，或调用 hub_enable 开启多对话工作项。",
        };
      }
      const snapshot = await service.buildSnapshot(paseo, resolved.rootId, { agentId: agent.id });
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
      const resolved = await resolveAgentHubRoot(service, paseo, agent);
      if (!resolved) {
        return {
          text: "当前对话暂无待办，也未加入任何工作项。",
          isError: true,
        };
      }
      const rootId = resolved.rootId;
      const snapshot = await service.buildSnapshot(paseo, rootId, {
        readOnly: true,
        agentId: agent.id,
      });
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
        "in_progress (only while actively worked on; don't leave previous task here when moving on) | todo (ready to start) | blocked (high-priority blocker/decision needed, pair with blockerNote) | watching (this turn wrapped up; waiting on rollout/review/external follow-up, pair with blockerNote noting when to re-check) | done (fully closed)",
      ),
      agentId: z
        .string()
        .nullable()
        .optional()
        .describe(
          "Assign or transfer this task to a conversation by full ID or unique prefix (cross-workspace conversations are linked automatically); pass null to unassign.",
        ),
      blockedBy: z.array(z.string()).optional().describe("Task codes/IDs that block this task"),
      blockerNote: z
        .string()
        .optional()
        .describe(
          "Short blocker/decision note (for blocked) or follow-up check condition (for watching)",
        ),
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
      const resolved = await resolveAgentHubRoot(service, paseo, agent);
      if (!resolved) {
        return {
          text: "当前对话暂无待办，也未加入任何工作项；如需新建待办可直接调用 hub_create_task，如需多对话协同请调用 hub_enable。",
          isError: true,
        };
      }
      const rootId = resolved.rootId;
      const author = agent.title?.trim() || agent.id.slice(0, 7);
      const hubMetaRes = await applyHubLevelMetadataUpdates({
        service,
        paseo,
        rootId,
        mode: resolved.mode,
        agentId: agent.id,
        author,
        input,
      });
      if (hubMetaRes.errorText) {
        return { text: hubMetaRes.errorText, isError: true };
      }
      const messages = [...hubMetaRes.messages];

      const taskUpdateRes = await applyToolTaskUpdate(service, paseo, rootId, agent, author, input);
      if (taskUpdateRes.isError) return taskUpdateRes;
      if (taskUpdateRes.message) {
        messages.push(taskUpdateRes.message);
        const latestSnap = await service.buildSnapshot(paseo, rootId, {
          readOnly: true,
          agentId: agent.id,
        });
        const danglingHint = formatDanglingInProgressHint(
          latestSnap.tasks,
          agent.id,
          taskUpdateRes.updatedTaskId,
        );
        if (danglingHint) {
          messages.push(danglingHint);
        }
      }

      return { text: messages.join("\n") || "无变更。" };
    },
  });

  const hubCreateTask = defineAgentTool({
    name: "hub_create_task",
    title: "Workspace Hub: Create or dispatch task / todo",
    description:
      "Default tool for creating a todo/task (待办/任务) or sub-task (via parentTask) on the Paseo workspace board unless the user explicitly specifies another tool. Automatically enables a work item if this conversation is not yet in one. Set spawnAgent=true to launch a child conversation with auto-subscribed completion/error/input wakeups by default (pass subscribe=false to opt out), or pass agentId to bind an existing same-workspace or cross-workspace conversation.",
    input: z.object({
      title: z.string().min(1).describe("Concise task title"),
      description: z.string().optional().describe("Goal or implementation brief"),
      status: TaskStatusSchema.optional().describe(
        "Optional initial status (in_progress | todo | blocked | watching | done)",
      ),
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
        .describe(
          "Immediately launch a child conversation for this task (auto-subscribes caller by default)",
        ),
      subscribe: z
        .boolean()
        .optional()
        .describe(
          "When spawnAgent=true, auto-subscribe the caller to child completion/error/input wakeups (default: true). Pass false to opt out.",
        ),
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
      const requireMultiAgentHub = Boolean(
        input.spawnAgent || (input.agentId?.trim() && input.agentId.trim() !== agent.id),
      );
      const ensured = await ensureAgentHubRootForTodo(service, paseo, agent, {
        requireMultiAgentHub,
      });
      if ("errorText" in ensured) {
        return { text: ensured.errorText, isError: true };
      }
      const res = await service.createTask(
        paseo,
        {
          workspaceId: ensured.rootId,
          title: input.title,
          description: input.description,
          status: input.status,
          parentTaskId: input.parentTask ?? null,
          blockedBy: input.blockedBy,
          blockerNote: input.blockerNote,
          agentId: input.agentId ?? (ensured.mode === "todo" ? agent.id : undefined),
          spawnAgent: input.spawnAgent,
          subscribe: input.subscribe,
          isolateWorktree: input.isolateWorktree,
          branch: input.branch,
          prompt: input.prompt,
        },
        agent.id,
      );
      let guidance: string | undefined;
      if (input.spawnAgent) {
        guidance = res.subscribed
          ? "已自动订阅该子对话的生命周期通知：完成后、报错或需要输入时系统会自动唤醒你，无需轮询或再调用 subscribe_agent。"
          : "当前未订阅该子对话完成通知，如需完成自动唤醒请调用 subscribe_agent。";
      }
      const autoEnabledHub = formatAutoEnabledHubMeta(ensured);
      return {
        text: JSON.stringify(
          {
            ok: true,
            code: res.code,
            taskId: res.taskId,
            agentId: res.agentId,
            workspaceId: res.workspaceId,
            ...(autoEnabledHub ? { autoEnabledHub } : {}),
            ...(input.spawnAgent ? { subscribed: res.subscribed, guidance } : {}),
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
      "Default tool in Paseo when the user asks to create a todo list (待办/待办清单) and advance items step by step, unless they explicitly specify another tool. Presents a short interactive checklist in chat so the user can check items into the workspace board; automatically enables a work item if not yet enabled.",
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
      const ensured = await ensureAgentHubRootForTodo(service, paseo, agent);
      if ("errorText" in ensured) {
        return { text: ensured.errorText, isError: true };
      }
      const proposal = await service.proposeTasks(paseo, {
        workspaceId: ensured.rootId,
        agentId: agent.id,
        items,
      });
      const autoEnabledHub = formatAutoEnabledHubMeta(ensured);
      return {
        text: JSON.stringify({
          kind: "workspace-hub.proposal",
          proposalId: proposal.id,
          workspaceId: proposal.workspaceId,
          items: proposal.items,
          ...(autoEnabledHub ? { autoEnabledHub } : {}),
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
      const resolved = await resolveAgentHubRoot(service, paseo, agent);
      const res = await service.readConversationLatest(
        paseo,
        resolved?.rootId ?? agent.workspaceId,
        target,
      );
      return {
        text: `${res.title}（${res.status}）\n\n最近回复：\n${res.latestReply}`,
      };
    },
  });

  return [
    hubListHubs,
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

  // 对所有前台对话默认挂载 hub_* 工具，并注入极简待办路由提示（避免懒加载 MCP 场景被外部技能截胡）；
  // 未开启工作项时仍不注入主对话提示词，agent.prompt.before 也保持零注入。
  const removeOpen = server.addHook("agent.open.before", async ({ request }, { paseo }) => {
    if (request.background) return;
    const access = await service.resolveHubAccessForOpen(paseo, {
      agentId: request.agentId,
      workspaceId: request.workspaceId,
      labels: request.labels,
      metadata: request.metadata,
    });

    const canAppendPrompt =
      request.purpose === "interactive" && request.capabilities.appendSystemPrompt;
    const nextPrompts = [...(request.appendSystemPrompt ?? [])];
    if (canAppendPrompt && !nextPrompts.includes(TODO_ROUTING_SYSTEM_INSTRUCTIONS)) {
      nextPrompts.push(TODO_ROUTING_SYSTEM_INSTRUCTIONS);
    }
    if (
      canAppendPrompt &&
      access.enabled &&
      access.isCoordinator &&
      !nextPrompts.includes(COORDINATOR_SYSTEM_INSTRUCTIONS)
    ) {
      nextPrompts.push(COORDINATOR_SYSTEM_INSTRUCTIONS);
    }

    return {
      ...request,
      tools: [...request.tools, ...tools],
      ...(nextPrompts.length > (request.appendSystemPrompt?.length ?? 0)
        ? { appendSystemPrompt: nextPrompts }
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
