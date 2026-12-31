import {
  TASK_STATUS_LABEL,
  type HubSnapshot,
  type HubTaskItem,
  type StoredHubState,
  type StoredTask,
} from "../shared/schema.js";
import { readSummary } from "./summarizer.js";

function truncate(text: string, maxLen: number): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

export function normalizePrefix(raw: string | undefined): string {
  const cleaned = (raw ?? "T")
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 6);
  return cleaned || "T";
}

export function allocateTaskCode(
  state: StoredHubState,
  parentTaskId: string | null,
): {
  code: string;
  nextTaskNumber: number;
} {
  const prefix = normalizePrefix(state.prefix);
  const used = new Set(state.tasks.map((t) => t.code.toUpperCase()));

  if (parentTaskId) {
    const parent = state.tasks.find((t) => t.id === parentTaskId);
    if (parent) {
      let sub = 1;
      while (used.has(`${parent.code}.${sub}`.toUpperCase())) {
        sub += 1;
      }
      return { code: `${parent.code}.${sub}`, nextTaskNumber: state.nextTaskNumber };
    }
  }

  const sep = prefix.length > 1 ? "-" : "";
  let num = Math.max(1, state.nextTaskNumber);
  while (used.has(`${prefix}${sep}${num}`.toUpperCase())) {
    num += 1;
  }
  return { code: `${prefix}${sep}${num}`, nextTaskNumber: num + 1 };
}

export function findTaskByCodeOrId(
  tasks: readonly StoredTask[],
  target: string,
): StoredTask | null {
  const needle = target.trim().toLowerCase();
  if (!needle) return null;
  return (
    tasks.find((t) => t.id.toLowerCase() === needle) ??
    tasks.find((t) => t.code.toLowerCase() === needle) ??
    null
  );
}

/**
 * 判断该对话在发送本轮消息前是否需要接收增量任务板同步。
 * 已开启协同的工作空间中，只要当前 revision 大于该对话上次同步的版本就需要注入；
 * 即使任务列表暂为空，首轮也会注入极简工具约定（仅 1 次），确保主模型知道可主动读写任务和提议待办。
 */
export function shouldInjectReminderForState(
  state: StoredHubState | null,
  agentId: string,
): boolean {
  if (!state || !state.enabled) return false;
  if (state.mode === "todo" && state.tasks.length === 0) return false;
  const lastRev = state.lastInjectedRevisionByAgent[agentId] ?? 0;
  return lastRev < state.revision;
}

function formatReminderTaskLine(
  task: StoredTask,
  agentId: string,
  taskCodeById: Map<string, string>,
): string {
  const tags: string[] = [TASK_STATUS_LABEL[task.status]];
  if (task.agentId === agentId) tags.push("当前对话");
  const blockers = task.blockedBy
    .map((id) => taskCodeById.get(id))
    .filter((code): code is string => Boolean(code));
  if (blockers.length > 0) tags.push(`阻塞于 ${blockers.join(",")}`);
  if (task.blockerNote.trim()) tags.push(truncate(task.blockerNote, 48));
  const latest = task.updates[task.updates.length - 1]?.text ?? task.description;
  const suffix = latest ? ` — ${truncate(latest, 88)}` : "";
  return `- [${task.code}] ${truncate(task.title, 36)}（${tags.join(" · ")}）${suffix}`;
}

/**
 * 前台对话通用的极简待办路由提示：避免 Antigravity 等懒加载 MCP 环境下，
 * 模型看不到 hub_* 工具描述而被外部技能截胡「创建待办」意图。
 */
export const TODO_ROUTING_SYSTEM_INSTRUCTIONS =
  "在 Paseo 环境中，当用户要求创建/记录待办、列出待办清单或一步步推进多件事项时，默认使用 Paseo 待办工具（hub_propose_tasks 展示可勾选待办清单，或 hub_create_task 直接记录待办；普通对话会轻量记在当前对话待办里，无需开启多对话工作项），除非用户明确指定了其他方式。";

/**
 * 主对话的「偏紧版 A」分工约定：保留完整执行权限，但默认将耗时独立工作拆派出去，
 * 避免主对话上下文被命令日志塞爆或长时间阻塞并行协调。
 */
export const COORDINATOR_SYSTEM_INSTRUCTIONS = [
  "当前身份：本工作空间主对话（统筹者，默认拆派、轻活例外）。",
  "分工原则：",
  "- 涉及功能代码改动、真机/长时测试、批量文档改写等耗时独立执行时，即使我只说「你做吧」，也默认先拆任务派子对话（优先调 hub_create_task(spawnAgent=true)，默认自动订阅完成唤醒）或交给已拉入的跨区对话在后台推进，保持本对话上下文精炼、随时能响应并行事项；只有我明确要求「就在当前对话直接做」时才亲自下场。",
  "- 全局盘点、状态/日志排查、结果验收复核与几步能收尾的轻操作，直接在本对话完成。",
  "- 派发子对话或联动其他工作区对话时，用 hub_create_task / hub_update_task（支持传入 agentId / linkAgent）登记到任务板，确保各支线状态可见并同步。",
].join("\n");

/**
 * 构建极简增量 <system-reminder> 文本（严格控制体积，避免淹没主对话或浪费 token）。
 * 仅在首次进入或任务板 revision 递增后随用户消息附带一次。
 */
function buildTodoPromptReminder(
  state: StoredHubState,
  agentId: string,
  taskCodeById: Map<string, string>,
  activeTasks: readonly StoredTask[],
  watchingTasks: readonly StoredTask[],
  doneCount: number,
): string {
  const lines: string[] = ["<system-reminder>", `[当前对话待办 · rev ${state.revision}]`];
  if (activeTasks.length > 0) {
    lines.push("未完成待办：");
    for (const t of activeTasks.slice(0, 12)) {
      lines.push(formatReminderTaskLine(t, agentId, taskCodeById));
    }
    if (activeTasks.length > 12) {
      lines.push(`- …其余 ${activeTasks.length - 12} 条待办可调用 hub_get_tasks 查看`);
    }
  }
  if (watchingTasks.length > 0) {
    const preview = watchingTasks
      .slice(0, 5)
      .map((t) => `[${t.code}] ${truncate(t.title, 20)}`)
      .join("、");
    const extra = watchingTasks.length > 5 ? "等" : "";
    lines.push(
      `观察中待办：${watchingTasks.length} 条（${preview}${extra}；本轮已收口，待条件成熟或用户提及时再复查）`,
    );
  }
  if (doneCount > 0) {
    lines.push(`已完成待办：${doneCount} 条`);
  }
  lines.push(
    "协作要求：以上为当前对话的轻量待办清单，请勿在回复中复读本标签。推进、阻塞、挂观察或完成待办时调用 hub_update_task 更新状态（in_progress / blocked / watching / done）；列出多件待办让用户勾选时调用 hub_propose_tasks。",
    "</system-reminder>",
  );
  return lines.join("\n");
}

export function buildWorkspacePromptReminder(input: {
  state: StoredHubState;
  agentId: string;
  workspaceTitle?: string;
  isCoordinator?: boolean;
  isExternalAgent?: boolean;
}): string {
  const { state, agentId } = input;
  const taskCodeById = new Map(state.tasks.map((t) => [t.id, t.code]));
  const activeTasks = state.tasks.filter((t) => t.status !== "done" && t.status !== "watching");
  const watchingTasks = state.tasks.filter((t) => t.status === "watching");
  const doneCount = state.tasks.filter((t) => t.status === "done").length;

  if (state.mode === "todo") {
    return buildTodoPromptReminder(
      state,
      agentId,
      taskCodeById,
      activeTasks,
      watchingTasks,
      doneCount,
    );
  }

  const title = state.title?.trim() || input.workspaceTitle?.trim() || state.rootWorkspaceId;
  const { goal } = readSummary(state);
  const isCoordinator = input.isCoordinator ?? state.coordinatorAgentId === agentId;
  const headerTag = input.isExternalAgent ? `${title}（跨区关联）` : title;

  const lines: string[] = [
    "<system-reminder>",
    `[Workspace 任务板同步 · ${headerTag} · rev ${state.revision}]`,
  ];

  if (goal) lines.push(`概览：${truncate(goal, 220)}`);
  if (state.integrationBranch) lines.push(`汇合分支：${state.integrationBranch}`);
  if (isCoordinator) {
    lines.push(COORDINATOR_SYSTEM_INSTRUCTIONS);
  }

  if (state.pinnedConstraints.length > 0) {
    lines.push("当前共享约束（高优遵守）：");
    for (const c of state.pinnedConstraints.slice(-5)) {
      lines.push(`- ${truncate(c.text, 120)}`);
    }
  }

  if (activeTasks.length > 0) {
    lines.push("未完成任务：");
    for (const t of activeTasks.slice(0, 12)) {
      lines.push(formatReminderTaskLine(t, agentId, taskCodeById));
    }
    if (activeTasks.length > 12) {
      lines.push(`- …其余 ${activeTasks.length - 12} 条未完成任务可调用 hub_get_tasks 查看`);
    }
  }
  if (watchingTasks.length > 0) {
    const preview = watchingTasks
      .slice(0, 5)
      .map((t) => `[${t.code}] ${truncate(t.title, 20)}`)
      .join("、");
    const extra = watchingTasks.length > 5 ? "等" : "";
    lines.push(
      `观察中任务：${watchingTasks.length} 条（${preview}${extra}；本轮已收口，待条件成熟或用户提及时再复查）`,
    );
  }
  if (doneCount > 0) {
    lines.push(`已完成任务：${doneCount} 条（需要历史背景时可调用 hub_get_tasks）`);
  }

  lines.push(
    "协作要求：以上为宿主按变更同步的客观任务板状态，请勿在回复中复读本标签。需要核对其他任务或对话细节时调用 hub_read_task / hub_read_conversation；列出多件待做事项让用户勾选时调用 hub_propose_tasks；准备收尾当前任务、转交他人、挂观察或切向下一项前，先调 hub_update_task 同步状态（真在推进=in_progress，高优卡点=blocked，等放量/评审/外部后复查=watching，彻底闭环=done）。",
    "</system-reminder>",
  );

  return lines.join("\n");
}

function formatTaskLinesForTool(task: HubTaskItem, callerAgentId: string): string[] {
  const isSelf = task.agent?.id === callerAgentId;
  const indent = task.parentTaskId ? "  " : "";
  const meta: string[] = [task.statusLabel];
  if (isSelf) meta.push("当前对话");
  if (task.agent && !isSelf) {
    const ownerTag =
      task.agent.isExternal && task.agent.workspaceTitle
        ? `跨区:${task.agent.workspaceTitle}/${task.agent.title}`
        : `负责:${task.agent.title}`;
    meta.push(ownerTag);
  }
  if (task.blockedByCodes.length > 0) meta.push(`阻塞于 ${task.blockedByCodes.join(", ")}`);
  if (task.blockerNote) meta.push(task.blockerNote);
  if (task.branch) meta.push(`分支:${task.branch}`);
  const out = [`${indent}- [${task.code}] ${task.title}（${meta.join(" · ")}）`];
  if (task.latestUpdate) {
    out.push(`${indent}  最新进展：${task.latestUpdate}`);
  }
  return out;
}

function formatUnassignedAgentLine(
  agent: HubSnapshot["unassignedAgents"][number],
  callerAgentId: string,
): string {
  const tags: string[] = [];
  if (agent.id === callerAgentId) tags.push("当前对话");
  if (agent.isExternal && agent.workspaceTitle) tags.push(`跨区:${agent.workspaceTitle}`);
  if (agent.parentAgentId) tags.push("子对话");
  const tagSuffix = tags.length > 0 ? `（${tags.join(" · ")}）` : "";
  return `- ${agent.title}${tagSuffix} · ${agent.status} · agentId=${agent.id}`;
}

export function formatTasksForTool(snapshot: HubSnapshot, callerAgentId: string): string {
  if (snapshot.mode === "todo") {
    const lines: string[] = [`当前对话待办（rev ${snapshot.revision}）：`];
    if (snapshot.tasks.length === 0) {
      lines.push("（暂无待办）");
    } else {
      for (const t of snapshot.tasks) {
        lines.push(...formatTaskLinesForTool(t, callerAgentId));
      }
    }
    return lines.join("\n");
  }

  if (!snapshot.enabled) {
    return "当前工作空间尚未开启 Workspace Hub 任务协同。";
  }

  const lines: string[] = [
    `工作空间：${snapshot.title}（rev ${snapshot.revision}）`,
    ...(snapshot.summaryStale ? [] : [`目标：${snapshot.goal || "（尚未填写）"}`]),
    `汇合分支：${snapshot.integrationBranch ?? "（未指定）"}`,
  ];

  if (snapshot.pinnedConstraints.length > 0) {
    lines.push("", "置顶共享约束：");
    for (const c of snapshot.pinnedConstraints) {
      lines.push(`- (${c.id}) [${c.author}] ${c.text}`);
    }
  }

  lines.push("", "任务清单：");
  if (snapshot.tasks.length === 0) {
    lines.push("（暂无任务）");
  } else {
    for (const t of snapshot.tasks) {
      lines.push(...formatTaskLinesForTool(t, callerAgentId));
    }
  }

  if (snapshot.unassignedAgents.length > 0) {
    lines.push("", "未归入任务的活跃对话：");
    for (const a of snapshot.unassignedAgents) {
      lines.push(formatUnassignedAgentLine(a, callerAgentId));
    }
  }

  if (snapshot.overlaps.length > 0) {
    lines.push("", "跨 worktree 重叠未提交文件：");
    for (const o of snapshot.overlaps.slice(0, 8)) {
      lines.push(`- ${o.file}（${o.workspaces.map((w) => w.branch ?? w.title).join("、")}）`);
    }
  }

  return lines.join("\n");
}

export function formatSingleTaskDetail(
  task: HubTaskItem,
  latestReplies: Array<{ title: string; reply: string }>,
): string {
  const lines: string[] = [
    `[${task.code}] ${task.title}`,
    `状态：${task.statusLabel}`,
    ...(task.parentCode ? [`父任务：${task.parentCode}`] : []),
    ...(task.blockedByCodes.length > 0 ? [`阻塞于：${task.blockedByCodes.join(", ")}`] : []),
    ...(task.blockerNote
      ? [`${task.status === "watching" ? "观察条件" : "阻塞/待确认说明"}：${task.blockerNote}`]
      : []),
    ...(task.branch ? [`分支：${task.branch}`] : []),
    ...(task.deliverables.length > 0 ? [`产出物：${task.deliverables.join("；")}`] : []),
  ];

  if (task.description) {
    lines.push("", "目标与方案说明：", task.description);
  }

  if (task.updates.length > 0) {
    lines.push("", "进展记录（最近）：");
    for (const u of task.updates.slice(-6)) {
      lines.push(`- [${u.author}] ${u.text}`);
    }
  }

  if (latestReplies.length > 0) {
    lines.push("", "关联对话最近回复：");
    for (const r of latestReplies) {
      lines.push(`### ${r.title}`, r.reply, "");
    }
  }

  return lines.join("\n").trim();
}
