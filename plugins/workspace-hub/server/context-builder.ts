import {
  TASK_STATUS_LABEL,
  type HubSnapshot,
  type HubTaskItem,
  type StoredHubState,
  type StoredTask,
} from "../shared/schema.js";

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
 * 构建极简增量 <system-reminder> 文本（严格控制体积，避免淹没主对话或浪费 token）。
 * 仅在首次进入或任务板 revision 递增后随用户消息附带一次。
 */
export function buildWorkspacePromptReminder(input: {
  state: StoredHubState;
  agentId: string;
  workspaceTitle?: string;
}): string {
  const { state, agentId } = input;
  const title = state.title?.trim() || input.workspaceTitle?.trim() || state.rootWorkspaceId;
  const goal = state.goal.trim();
  const isCoordinator = state.coordinatorAgentId === agentId;
  const taskCodeById = new Map(state.tasks.map((t) => [t.id, t.code]));

  const lines: string[] = [
    "<system-reminder>",
    `[Workspace 任务板同步 · ${title} · rev ${state.revision}]`,
  ];

  if (goal) lines.push(`目标：${truncate(goal, 110)}`);
  if (state.integrationBranch) lines.push(`汇合分支：${state.integrationBranch}`);
  if (isCoordinator) {
    lines.push("当前身份：本工作空间主对话（负责统筹任务、维护依赖约束与派发子任务）");
  }

  if (state.pinnedConstraints.length > 0) {
    lines.push("当前共享约束（高优遵守）：");
    for (const c of state.pinnedConstraints.slice(-5)) {
      lines.push(`- ${truncate(c.text, 120)}`);
    }
  }

  const activeTasks = state.tasks.filter((t) => t.status !== "done");
  const doneCount = state.tasks.length - activeTasks.length;

  if (activeTasks.length > 0) {
    lines.push("活跃任务：");
    for (const t of activeTasks.slice(0, 12)) {
      lines.push(formatReminderTaskLine(t, agentId, taskCodeById));
    }
    if (activeTasks.length > 12) {
      lines.push(`- …其余 ${activeTasks.length - 12} 条活跃任务可调用 hub_get_tasks 查看`);
    }
  }
  if (doneCount > 0) {
    lines.push(`已完成任务：${doneCount} 条（需要历史背景时可调用 hub_get_tasks）`);
  }

  lines.push(
    "协作要求：以上为宿主按变更同步的客观任务板状态，请勿在回复中复读本标签。需要核对其他任务或对话细节时调用 hub_read_task / hub_read_conversation；当你列出多件待做事项让用户挑选进待办时调用 hub_propose_tasks；阶段完成或需用户拍板时调用 hub_update_task 同步状态与结论。",
    "</system-reminder>",
  );

  return lines.join("\n");
}

export function formatTasksForTool(snapshot: HubSnapshot, callerAgentId: string): string {
  if (!snapshot.enabled) {
    return "当前工作空间尚未开启 Workspace Hub 任务协同。";
  }

  const lines: string[] = [
    `工作空间：${snapshot.title}（rev ${snapshot.revision}）`,
    `目标：${snapshot.goal || "（尚未填写）"}`,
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
      const isSelf = t.agent?.id === callerAgentId;
      const indent = t.parentTaskId ? "  " : "";
      const meta: string[] = [t.statusLabel];
      if (isSelf) meta.push("当前对话");
      if (t.blockedByCodes.length > 0) meta.push(`阻塞于 ${t.blockedByCodes.join(", ")}`);
      if (t.blockerNote) meta.push(t.blockerNote);
      if (t.branch) meta.push(`分支:${t.branch}`);
      lines.push(`${indent}- [${t.code}] ${t.title}（${meta.join(" · ")}）`);
      if (t.latestUpdate) {
        lines.push(`${indent}  最新进展：${t.latestUpdate}`);
      }
    }
  }

  if (snapshot.unassignedAgents.length > 0) {
    lines.push("", "未归入任务的活跃对话：");
    for (const a of snapshot.unassignedAgents) {
      const selfMark = a.id === callerAgentId ? "（当前对话）" : "";
      lines.push(`- ${a.title}${selfMark} · ${a.status} · agentId=${a.id}`);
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
    ...(task.blockerNote ? [`阻塞/待确认说明：${task.blockerNote}`] : []),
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
