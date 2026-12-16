import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { execFileSync } from "node:child_process";

type PaseoApi = PluginHandlerContext["paseo"];
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  allocateTaskCode,
  buildWorkspacePromptReminder,
  normalizePrefix,
  shouldInjectReminderForState,
} from "../server/context-builder.js";
import { WorkspaceHubService } from "../server/hub-service.js";
import { createEmptyStoredHub, getHubTasksMarkdownPath, readStoredHub } from "../server/store.js";

const tempDirs: string[] = [];
const prevHubDir = process.env.PASEO_WORKSPACE_HUB_DIR;

beforeEach(async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "paseo-workspace-hub-test-"));
  tempDirs.push(dir);
  process.env.PASEO_WORKSPACE_HUB_DIR = dir;
});

afterEach(async () => {
  if (prevHubDir === undefined) {
    delete process.env.PASEO_WORKSPACE_HUB_DIR;
  } else {
    process.env.PASEO_WORKSPACE_HUB_DIR = prevHubDir;
  }
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

interface MockWorkspace {
  id: string;
  projectId: string;
  projectDisplayName: string;
  workspaceDirectory: string;
  title: string | null;
  branch: string | null;
  background?: boolean;
  metadata?: Record<string, unknown>;
}

interface MockAgent {
  id: string;
  workspaceId: string;
  provider: string;
  status: string;
  model: string | null;
  title: string | null;
  cwd: string;
  background: boolean;
  updatedAt: string;
  labels?: Record<string, string>;
  metadata?: Record<string, unknown>;
}

function createMockPaseoApi(initial: {
  workspaces: MockWorkspace[];
  agents: MockAgent[];
  nativeForkSupported?: boolean;
  onForkSend?: (agentId: string, prompt: string) => void;
  onCreateAgent?: (input: Record<string, unknown>) => void;
  onReloadAgent?: (agentId: string) => void;
}): PaseoApi {
  const workspaces = [...initial.workspaces];
  const agents = [...initial.agents];
  let createdSeq = 1;

  return {
    workspaces: {
      async list() {
        return {
          entries: workspaces.map((ws) => ({
            ...ws,
            metadata: ws.metadata ?? {},
          })),
        };
      },
      ref(id: string) {
        return {
          async setMetadata(patch: Record<string, unknown>) {
            const ws = workspaces.find((item) => item.id === id);
            if (!ws) return;
            ws.metadata = { ...ws.metadata };
            for (const [key, value] of Object.entries(patch)) {
              if (value === null) delete ws.metadata[key];
              else ws.metadata[key] = value;
            }
          },
          async archive() {
            const idx = workspaces.findIndex((item) => item.id === id);
            if (idx >= 0) workspaces.splice(idx, 1);
            return { workspaceId: id, archivedAt: new Date().toISOString(), error: null };
          },
          agents: {
            async create(options: Record<string, unknown>) {
              initial.onCreateAgent?.(options);
              const newId = `agent_created_${createdSeq}`;
              createdSeq += 1;
              const ws = workspaces.find((item) => item.id === id);
              const cfg =
                (options.config as { provider?: string } | undefined)?.provider ?? "claude";
              const [provider, model] = cfg.split("/");
              agents.push({
                id: newId,
                workspaceId: id,
                provider: provider || "claude",
                status: "running",
                model: model ?? null,
                title: (options.title as string | undefined) ?? "新对话",
                cwd: ws?.workspaceDirectory ?? "/tmp",
                background: false,
                updatedAt: new Date().toISOString(),
                metadata: (options.metadata as Record<string, unknown> | undefined) ?? {},
              });
              return { id: newId };
            },
          },
        };
      },
    },
    agents: {
      async list() {
        return {
          entries: agents.map((agent) => ({
            agent: {
              ...agent,
              labels: agent.labels ?? {},
              metadata: agent.metadata ?? {},
            },
          })),
        };
      },
      ref(id: string) {
        return {
          async reload() {
            initial.onReloadAgent?.(id);
          },
          async setMetadata(patch: Record<string, unknown>) {
            const ag = agents.find((item) => item.id === id);
            if (!ag) return;
            ag.metadata = { ...ag.metadata };
            for (const [key, value] of Object.entries(patch)) {
              if (value === null) delete ag.metadata[key];
              else ag.metadata[key] = value;
            }
          },
          async fork(options?: { workspaceId?: string; title?: string }) {
            if (!initial.nativeForkSupported) {
              throw new Error("Provider does not support native session fork");
            }
            const source = agents.find((item) => item.id === id);
            const newId = `agent_forked_${createdSeq}`;
            createdSeq += 1;
            agents.push({
              id: newId,
              workspaceId: options?.workspaceId ?? source?.workspaceId ?? workspaces[0]!.id,
              provider: source?.provider ?? "claude",
              status: "idle",
              model: source?.model ?? null,
              title: options?.title ?? `${source?.title ?? "对话"} (fork)`,
              cwd: source?.cwd ?? "/tmp",
              background: false,
              updatedAt: new Date().toISOString(),
            });
            return {
              id: newId,
              async send(text: string) {
                initial.onForkSend?.(newId, text);
              },
            };
          },
          async buildForkContext() {
            return {
              requestId: "req_fork_ctx",
              agentId: id,
              attachment: {
                type: "text" as const,
                mimeType: "text/plain" as const,
                contextKind: "chat_history",
                title: "对话历史上下文",
                text: `来自 ${id} 的完整上下文记录`,
              },
              itemCount: 4,
              boundaryMessageId: null,
              error: null,
            };
          },
          timeline: {
            async refetch() {
              return { entries: [] };
            },
          },
        };
      },
    },
    providers: {
      async listAvailable() {
        return { providers: [{ provider: "claude", available: true }] };
      },
      async snapshot() {
        return { providers: [] };
      },
    },
  } as unknown as PaseoApi;
}

describe("context-builder helpers", () => {
  test("normalizes prefixes and allocates top-level and 1-layer sub-task codes", () => {
    expect(normalizePrefix(" e2e-1 ")).toBe("E2E1");
    expect(normalizePrefix("!!!")).toBe("T");

    const state = {
      ...createEmptyStoredHub("wks_1"),
      enabled: true,
      prefix: "E2E",
    };

    const first = allocateTaskCode(state, null);
    expect(first).toEqual({ code: "E2E-1", nextTaskNumber: 2 });

    state.tasks.push({
      id: "tsk_1",
      code: first.code,
      parentTaskId: null,
      title: "父任务",
      description: "",
      status: "in_progress",
      blockedBy: [],
      blockerNote: "",
      agentId: null,
      workspaceId: null,
      branch: null,
      deliverables: [],
      updates: [],
      createdAt: "2026-04-10T00:00:00.000Z",
      updatedAt: "2026-04-10T00:00:00.000Z",
    });
    state.nextTaskNumber = first.nextTaskNumber;

    const sub = allocateTaskCode(state, "tsk_1");
    expect(sub).toEqual({ code: "E2E-1.1", nextTaskNumber: 2 });
  });

  test("only requests prompt injection when enabled and revision advanced", () => {
    const state = {
      ...createEmptyStoredHub("wks_1"),
      enabled: true,
      revision: 3,
      goal: "推进需求交付",
      pinnedConstraints: [
        {
          id: "c1",
          text: "不改服务端线上字段",
          author: "user",
          createdAt: "2026-04-10T00:00:00.000Z",
        },
      ],
      coordinatorAgentId: "agent_m",
      lastInjectedRevisionByAgent: { agent_a: 3, agent_b: 1 },
      tasks: [
        {
          id: "tsk_1",
          code: "T1",
          parentTaskId: null,
          title: "实现契约层",
          description: "",
          status: "in_progress" as const,
          blockedBy: [],
          blockerNote: "",
          agentId: "agent_a",
          workspaceId: "wks_1",
          branch: null,
          deliverables: [],
          updates: [],
          createdAt: "2026-04-10T00:00:00.000Z",
          updatedAt: "2026-04-10T00:00:00.000Z",
        },
      ],
    };

    expect(shouldInjectReminderForState(state, "agent_a")).toBe(false);
    expect(shouldInjectReminderForState(state, "agent_b")).toBe(true);

    const reminder = buildWorkspacePromptReminder({
      state,
      agentId: "agent_b",
      workspaceTitle: "测试项目",
    });
    expect(reminder).toContain("<system-reminder>");
    expect(reminder).toContain("rev 3");
    expect(reminder).toContain("不改服务端线上字段");
    expect(reminder).toContain("[T1] 实现契约层");
    expect(reminder).toContain("</system-reminder>");
  });
});

describe("WorkspaceHubService task CRUD, incremental reminder and real git integration", () => {
  test("manages tasks, suppresses self-echo on caller agent, and injects only on revision bumps", async () => {
    const workDir = await mkdtemp(path.join(os.tmpdir(), "paseo-hub-nongit-"));
    tempDirs.push(workDir);

    const paseo = createMockPaseoApi({
      workspaces: [
        {
          id: "wks_main",
          projectId: "proj_1",
          projectDisplayName: "Demo",
          workspaceDirectory: workDir,
          title: "支付重构",
          branch: null,
        },
      ],
      agents: [
        {
          id: "agent_a",
          workspaceId: "wks_main",
          provider: "claude",
          status: "idle",
          model: "sonnet",
          title: "接口改造",
          cwd: workDir,
          background: false,
          updatedAt: "2026-04-10T10:00:00.000Z",
        },
        {
          id: "agent_b",
          workspaceId: "wks_main",
          provider: "codex",
          status: "idle",
          model: "gpt-5",
          title: "前端接入",
          cwd: workDir,
          background: false,
          updatedAt: "2026-04-10T10:01:00.000Z",
        },
      ],
    });

    const service = new WorkspaceHubService();

    // Disabled by default -> zero reminder injection
    expect(
      await service.buildIncrementalPromptReminder(paseo, {
        workspaceId: "wks_main",
        agentId: "agent_b",
      }),
    ).toBeNull();

    // Enable hub
    const enabledSnap = await service.setHubEnabled(paseo, {
      workspaceId: "wks_main",
      enabled: true,
      prefix: "PAY",
      goal: "完成支付网关升级",
    });
    expect(enabledSnap.enabled).toBe(true);
    expect(enabledSnap.prefix).toBe("PAY");

    // Agent A creates parent task & sub-task, and adds a constraint
    const createdParent = await service.createTask(
      paseo,
      {
        workspaceId: "wks_main",
        title: "升级服务端协议",
        status: "in_progress",
        agentId: "agent_a",
      },
      "agent_a",
    );
    expect(createdParent.code).toBe("PAY-1");

    const createdChild = await service.createTask(
      paseo,
      {
        workspaceId: "wks_main",
        title: "补齐错误码映射",
        parentTaskId: createdParent.taskId,
        blockedBy: [createdParent.taskId],
        agentId: "agent_b",
      },
      "agent_a",
    );
    expect(createdChild.code).toBe("PAY-1.1");

    await service.addConstraint(
      paseo,
      {
        workspaceId: "wks_main",
        text: "严禁修改老版本回调签名逻辑",
        author: "agent_a",
      },
      "agent_a",
    );

    // Self-echo suppression: Agent A initiated the last mutation, so Agent A should NOT be re-injected
    expect(
      await service.buildIncrementalPromptReminder(paseo, {
        workspaceId: "wks_main",
        agentId: "agent_a",
      }),
    ).toBeNull();

    // Sibling Agent B has NOT seen this revision -> receives compact <system-reminder>
    const reminderB1 = await service.buildIncrementalPromptReminder(paseo, {
      workspaceId: "wks_main",
      agentId: "agent_b",
    });
    expect(reminderB1).toContain("<system-reminder>");
    expect(reminderB1).toContain("PAY-1");
    expect(reminderB1).toContain("PAY-1.1");
    expect(reminderB1).toContain("阻塞于 PAY-1");
    expect(reminderB1).toContain("严禁修改老版本回调签名逻辑");

    // Second prompt from Agent B with NO changes -> null (zero redundant injection)
    expect(
      await service.buildIncrementalPromptReminder(paseo, {
        workspaceId: "wks_main",
        agentId: "agent_b",
      }),
    ).toBeNull();

    // Agent A updates progress -> revision bumps -> Agent B gets reminder again, Agent A still suppressed
    await service.updateTask(
      paseo,
      {
        workspaceId: "wks_main",
        taskId: "PAY-1",
        status: "done",
        addUpdateText: "服务端新协议已自测通过",
      },
      "agent_a",
    );

    expect(
      await service.buildIncrementalPromptReminder(paseo, {
        workspaceId: "wks_main",
        agentId: "agent_a",
      }),
    ).toBeNull();

    const reminderB2 = await service.buildIncrementalPromptReminder(paseo, {
      workspaceId: "wks_main",
      agentId: "agent_b",
    });
    expect(reminderB2).toContain("已完成任务：1 条");

    // Verify TASKS.md projection was written
    const tasksMd = await readFile(getHubTasksMarkdownPath("wks_main"), "utf8");
    expect(tasksMd).toContain("PAY-1");
    expect(tasksMd).toContain("严禁修改老版本回调签名逻辑");

    const stored = await readStoredHub("wks_main");
    expect(stored?.lastInjectedRevisionByAgent.agent_b).toBe(stored?.revision);
  });

  test("detects real git worktree readiness and merges cleanly into root integration branch", async () => {
    const repoRoot = await mkdtemp(path.join(os.tmpdir(), "paseo-hub-git-root-"));
    const childWorktree = path.join(repoRoot, "..", `paseo-hub-git-child-${Date.now()}`);
    tempDirs.push(repoRoot, childWorktree);

    const git = (cwd: string, args: string[]) =>
      execFileSync("git", ["-C", cwd, ...args], {
        encoding: "utf8",
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: "Paseo Test",
          GIT_AUTHOR_EMAIL: "test@paseo.local",
          GIT_COMMITTER_NAME: "Paseo Test",
          GIT_COMMITTER_EMAIL: "test@paseo.local",
        },
      });

    git(repoRoot, ["init", "-b", "main"]);
    await writeFile(path.join(repoRoot, "README.md"), "hello\n", "utf8");
    git(repoRoot, ["add", "."]);
    git(repoRoot, ["commit", "-m", "init"]);

    git(repoRoot, ["worktree", "add", "-b", "feat/child-task", childWorktree, "main"]);
    await writeFile(path.join(childWorktree, "feature.txt"), "child work\n", "utf8");
    git(childWorktree, ["add", "."]);
    git(childWorktree, ["commit", "-m", "feat: add feature"]);

    const paseo = createMockPaseoApi({
      workspaces: [
        {
          id: "wks_root",
          projectId: "proj_git",
          projectDisplayName: "GitRepo",
          workspaceDirectory: repoRoot,
          title: "GitRepo",
          branch: "main",
        },
        {
          id: "wks_child",
          projectId: "proj_git",
          projectDisplayName: "GitRepo",
          workspaceDirectory: childWorktree,
          title: "Child Task",
          branch: "feat/child-task",
        },
      ],
      agents: [],
    });

    const service = new WorkspaceHubService();
    await service.setHubEnabled(paseo, {
      workspaceId: "wks_root",
      enabled: true,
      integrationBranch: "main",
    });
    const attached = await service.attachWorkspace(paseo, "wks_root", "wks_child");

    const childMember = attached.workspaces.find((w) => w.id === "wks_child");
    expect(childMember?.readiness).toBe("ready");
    expect(childMember?.aheadOfIntegration).toBe(1);

    const merged = await service.integrateBranch(paseo, {
      rootWorkspaceId: "wks_root",
      sourceWorkspaceId: "wks_child",
    });
    expect(merged.ok).toBe(true);
    expect(await readFile(path.join(repoRoot, "feature.txt"), "utf8")).toBe("child work\n");
  });

  test("proposes candidate todos owned by proposing agent, supports advance, fork (native + fallback), and transfer", async () => {
    const workDir = await mkdtemp(path.join(os.tmpdir(), "paseo-hub-proposal-"));
    tempDirs.push(workDir);

    const nativeSent: Array<{ agentId: string; prompt: string }> = [];
    const createdContextAgents: Array<Record<string, unknown>> = [];

    const sharedAgents: MockAgent[] = [
      {
        id: "agent_1",
        workspaceId: "wks_prop",
        provider: "claude",
        status: "idle",
        model: "sonnet",
        title: "原对话",
        cwd: workDir,
        background: false,
        updatedAt: "2026-04-10T10:00:00.000Z",
      },
      {
        id: "agent_2",
        workspaceId: "wks_prop",
        provider: "codex",
        status: "idle",
        model: "gpt-5",
        title: "另一个对话",
        cwd: workDir,
        background: false,
        updatedAt: "2026-04-10T10:05:00.000Z",
      },
    ];
    const sharedWorkspaces: MockWorkspace[] = [
      {
        id: "wks_prop",
        projectId: "proj_prop",
        projectDisplayName: "Demo",
        workspaceDirectory: workDir,
        title: "协同改造",
        branch: null,
      },
    ];

    const paseoNative = createMockPaseoApi({
      workspaces: sharedWorkspaces,
      agents: sharedAgents,
      nativeForkSupported: true,
      onForkSend: (agentId, prompt) => nativeSent.push({ agentId, prompt }),
    });

    const service = new WorkspaceHubService();
    await service.setHubEnabled(paseoNative, { workspaceId: "wks_prop", enabled: true });

    // 空任务列表首次也能注入工具约定
    const firstTurn = await service.buildIncrementalPromptReminder(paseoNative, {
      workspaceId: "wks_prop",
      agentId: "agent_1",
    });
    expect(firstTurn).toContain("hub_propose_tasks");

    const proposal = await service.proposeTasks(paseoNative, {
      workspaceId: "wks_prop",
      agentId: "agent_1",
      items: [
        { title: "优化胶囊交互", note: "加上状态筛选与设置按钮" },
        { title: "实现 Fork 处理", note: "带上下文分叉执行" },
        { title: "支持转交对话" },
      ],
    });
    expect(proposal.items).toHaveLength(3);

    const firstAccept = await service.acceptProposedTasks(paseoNative, {
      workspaceId: "wks_prop",
      proposalId: proposal.id,
      itemIds: proposal.items.map((item) => item.id),
    });
    expect(firstAccept.createdCodes).toEqual(["T1", "T2", "T3"]);
    expect(firstAccept.snapshot.summary.todoCount).toBe(3);
    // 默认归属提出待办的对话 agent_1
    expect(firstAccept.snapshot.tasks.every((t) => t.agent?.id === "agent_1")).toBe(true);
    expect(firstAccept.snapshot.activeAgents).toHaveLength(2);

    // 重复提交已勾选条目不会重复创建
    const dupAccept = await service.acceptProposedTasks(paseoNative, {
      workspaceId: "wks_prop",
      proposalId: proposal.id,
      itemIds: [proposal.items[0]!.id],
    });
    expect(dupAccept.createdCodes).toEqual([]);
    expect(dupAccept.snapshot.tasks).toHaveLength(3);

    // 同一对话下手动新建待办不会剥离其他待办的归属
    const quickCreated = await service.createTask(paseoNative, {
      workspaceId: "wks_prop",
      title: "补充验证步骤",
      status: "todo",
      agentId: "agent_1",
    });
    expect(quickCreated.code).toBe("T4");
    expect(quickCreated.snapshot.tasks.every((t) => t.agent?.id === "agent_1")).toBe(true);

    // 极轻 getBadge 直接返回最新待办计数
    const badge = await service.getBadge(paseoNative, "wks_prop");
    expect(badge?.enabled).toBe(true);
    expect(badge?.todoCount).toBe(4);

    // 推进第一条待办：状态切为进行中、留在原对话、生成填入提示且不对本对话回声
    const t1 = quickCreated.snapshot.tasks.find((t) => t.code === "T1")!;
    const advanced = await service.advanceTask(paseoNative, {
      workspaceId: "wks_prop",
      taskId: t1.id,
      agentId: "agent_1",
    });
    expect(advanced.promptText).toBe("开始推进 [T1] 优化胶囊交互（加上状态筛选与设置按钮）");
    expect(advanced.snapshot.tasks.find((t) => t.code === "T1")?.status).toBe("in_progress");
    expect(advanced.snapshot.tasks.find((t) => t.code === "T1")?.agent?.id).toBe("agent_1");
    expect(
      await service.buildIncrementalPromptReminder(paseoNative, {
        workspaceId: "wks_prop",
        agentId: "agent_1",
      }),
    ).toBeNull();

    // 原生 Fork 处理 T2：保留历史并切归属到新对话，启动 prompt，对新对话抑制重复回声
    const t2 = advanced.snapshot.tasks.find((t) => t.code === "T2")!;
    const nativeForked = await service.forkTaskToNewAgent(paseoNative, {
      workspaceId: "wks_prop",
      taskId: t2.id,
      sourceAgentId: "agent_1",
    });
    expect(nativeForked.forkMode).toBe("native");
    expect(nativeSent).toHaveLength(1);
    expect(nativeSent[0]?.agentId).toBe(nativeForked.agentId);
    expect(nativeSent[0]?.prompt).toContain("[T2] 实现 Fork 处理");
    const updatedT2 = nativeForked.snapshot.tasks.find((t) => t.code === "T2");
    expect(updatedT2?.status).toBe("in_progress");
    expect(updatedT2?.agent?.id).toBe(nativeForked.agentId);
    expect(
      await service.buildIncrementalPromptReminder(paseoNative, {
        workspaceId: "wks_prop",
        agentId: nativeForked.agentId,
      }),
    ).toBeNull();

    // 非原生 Fork 回退路径：自动附带 buildForkContext 历史附件并复用原对话模型配置
    const paseoFallback = createMockPaseoApi({
      workspaces: sharedWorkspaces,
      agents: sharedAgents,
      nativeForkSupported: false,
      onCreateAgent: (opts) => createdContextAgents.push(opts),
    });
    const t4 = nativeForked.snapshot.tasks.find((t) => t.code === "T4")!;
    const contextForked = await service.forkTaskToNewAgent(paseoFallback, {
      workspaceId: "wks_prop",
      taskId: t4.id,
      sourceAgentId: "agent_1",
    });
    expect(contextForked.forkMode).toBe("context");
    expect(createdContextAgents).toHaveLength(1);
    const createdOpts = createdContextAgents[0]!;
    expect((createdOpts.config as { provider?: string }).provider).toBe("claude/sonnet");
    expect(Array.isArray(createdOpts.attachments)).toBe(true);
    expect((createdOpts.attachments as Array<{ text: string }>)[0]?.text).toContain("agent_1");
    expect(contextForked.snapshot.tasks.find((t) => t.code === "T4")?.agent?.id).toBe(
      contextForked.agentId,
    );

    // 转交 T3 给 agent_2：归属变更并触发 agent_2 的增量提醒
    const t3 = contextForked.snapshot.tasks.find((t) => t.code === "T3")!;
    const transferred = await service.assignTaskAgent(paseoNative, {
      workspaceId: "wks_prop",
      taskId: t3.id,
      agentId: "agent_2",
    });
    expect(transferred.tasks.find((t) => t.code === "T3")?.agent?.id).toBe("agent_2");
    const reminderForTarget = await service.buildIncrementalPromptReminder(paseoNative, {
      workspaceId: "wks_prop",
      agentId: "agent_2",
    });
    expect(reminderForTarget).toContain("[T3] 支持转交对话（待办 · 当前对话）");

    // 解除 T1 归属不影响其他任务
    const afterUnassign = await service.assignTaskAgent(paseoNative, {
      workspaceId: "wks_prop",
      taskId: t1.id,
      agentId: null,
    });
    expect(afterUnassign.tasks.find((t) => t.code === "T1")?.agent).toBeNull();
    expect(afterUnassign.tasks.find((t) => t.code === "T3")?.agent?.id).toBe("agent_2");
  });

  test("links cross-workspace conversations individually without attaching whole workspace, reloads only when idle, and syncs badge & reminders", async () => {
    const dirE2e = await mkdtemp(path.join(os.tmpdir(), "paseo-hub-e2e-"));
    const dirRel = await mkdtemp(path.join(os.tmpdir(), "paseo-hub-rel-"));
    tempDirs.push(dirE2e, dirRel);

    const reloaded: string[] = [];
    const paseo = createMockPaseoApi({
      workspaces: [
        {
          id: "wks_e2e",
          projectId: "proj_kmp",
          projectDisplayName: "Plaker KMP",
          workspaceDirectory: dirE2e,
          title: "【E2E】改进",
          branch: null,
        },
        {
          id: "wks_release",
          projectId: "proj_kmp",
          projectDisplayName: "Plaker KMP",
          workspaceDirectory: dirRel,
          title: "【团队】发版助手",
          branch: null,
        },
      ],
      agents: [
        {
          id: "3385e865-aa21-4e69-8e7b-e2ca4f47b01e",
          workspaceId: "wks_e2e",
          provider: "antigravity",
          status: "idle",
          model: "gemini-4-neon",
          title: "主对话 · 【E2E】改进",
          cwd: dirE2e,
          background: false,
          updatedAt: "2026-12-16T07:00:00.000Z",
          metadata: { "workspaceHub.role": "coordinator" },
        },
        {
          id: "53104393-f107-40f6-ae34-0618a7bdc2f4",
          workspaceId: "wks_release",
          provider: "codex",
          status: "idle",
          model: "gpt-6.3-astra",
          title: "1.3.5回归与优化待办盘点",
          cwd: dirRel,
          background: false,
          updatedAt: "2026-12-16T06:45:00.000Z",
        },
        {
          id: "99990000-0000-4000-8000-000000000001",
          workspaceId: "wks_release",
          provider: "codex",
          status: "running",
          model: "gpt-6.3-astra",
          title: "无关发版通知对话",
          cwd: dirRel,
          background: false,
          updatedAt: "2026-12-16T06:50:00.000Z",
        },
      ],
      onReloadAgent: (agentId) => reloaded.push(agentId),
    });

    const service = new WorkspaceHubService();
    await service.setHubEnabled(paseo, {
      workspaceId: "wks_e2e",
      enabled: true,
      goal: "打通 1.3.5 双端回归与自动化优化",
    });

    // 遗留 metadata（workspaceHub.role）自动自愈为 coordinatorAgentId，并收到偏紧版 A 主对话引导
    const coordReminder = await service.buildIncrementalPromptReminder(paseo, {
      workspaceId: "wks_e2e",
      agentId: "3385e865-aa21-4e69-8e7b-e2ca4f47b01e",
    });
    expect(coordReminder).toContain("默认拆派、轻活例外");
    expect(coordReminder).toContain("hub_create_task(spawnAgent=true)");
    const healedState = await readStoredHub("wks_e2e");
    expect(healedState?.coordinatorAgentId).toBe("3385e865-aa21-4e69-8e7b-e2ca4f47b01e");

    // 检索其他工作区可拉入对话
    const linkable = await service.listLinkableAgents(paseo, "wks_e2e", "1.3.5");
    expect(linkable).toHaveLength(1);
    expect(linkable[0]?.id).toBe("53104393-f107-40f6-ae34-0618a7bdc2f4");
    expect(linkable[0]?.workspaceTitle).toBe("【团队】发版助手");

    // 用短前缀拉入单个跨区对话（idle 状态会安全 reload 以加载 hub_* 工具），且不混入同区其他对话
    const linkedRes = await service.linkAgent(paseo, "wks_e2e", "53104393");
    expect(reloaded).toEqual(["53104393-f107-40f6-ae34-0618a7bdc2f4"]);
    const extInfo = linkedRes.snapshot.activeAgents.find(
      (a) => a.id === "53104393-f107-40f6-ae34-0618a7bdc2f4",
    );
    expect(extInfo?.isExternal).toBe(true);
    expect(extInfo?.workspaceTitle).toBe("【团队】发版助手");
    expect(
      linkedRes.snapshot.activeAgents.some((a) => a.id === "99990000-0000-4000-8000-000000000001"),
    ).toBe(false);

    // 被拉入的跨区对话拥有工具权限、能看到胶囊 badge 与增量同步；同区未拉入的无关对话不受影响
    const extAccess = await service.resolveHubAccessForOpen(paseo, {
      agentId: "53104393-f107-40f6-ae34-0618a7bdc2f4",
      workspaceId: "wks_release",
    });
    expect(extAccess).toEqual({ enabled: true, isCoordinator: false, rootId: "wks_e2e" });

    const unrelatedAccess = await service.resolveHubAccessForOpen(paseo, {
      agentId: "99990000-0000-4000-8000-000000000001",
      workspaceId: "wks_release",
    });
    expect(unrelatedAccess.enabled).toBe(false);

    const extBadge = await service.getBadge(
      paseo,
      "wks_release",
      "53104393-f107-40f6-ae34-0618a7bdc2f4",
    );
    expect(extBadge?.enabled).toBe(true);
    expect(
      await service.getBadge(paseo, "wks_release", "99990000-0000-4000-8000-000000000001"),
    ).toBeNull();

    const extReminder = await service.buildIncrementalPromptReminder(paseo, {
      workspaceId: "wks_release",
      agentId: "53104393-f107-40f6-ae34-0618a7bdc2f4",
    });
    expect(extReminder).toContain("【E2E】改进（跨区关联）");
    expect(extReminder).toContain("打通 1.3.5 双端回归与自动化优化");

    // 拉入正在运行中的对话绝不触发 reload，避免打断运行中轮次
    await service.linkAgent(paseo, "wks_e2e", "99990000");
    expect(reloaded).toEqual(["53104393-f107-40f6-ae34-0618a7bdc2f4"]);

    // 移出跨区对话后不再收到同步
    await service.unlinkAgent(paseo, "wks_e2e", "53104393");
    const afterUnlink = await service.resolveHubAccessForOpen(paseo, {
      agentId: "53104393-f107-40f6-ae34-0618a7bdc2f4",
      workspaceId: "wks_release",
    });
    expect(afterUnlink.enabled).toBe(false);
  });

  test("auto-captures native create_agent child conversations onto the task board without duplicating hub_create_task", async () => {
    const dirMain = await mkdtemp(path.join(os.tmpdir(), "paseo-hub-child-"));
    const dirOther = await mkdtemp(path.join(os.tmpdir(), "paseo-hub-other-"));
    tempDirs.push(dirMain, dirOther);

    const agents: MockAgent[] = [
      {
        id: "coord_1",
        workspaceId: "wks_main",
        provider: "antigravity",
        status: "idle",
        model: "gemini-4-neon",
        title: "主对话",
        cwd: dirMain,
        background: false,
        updatedAt: "2026-12-16T07:00:00.000Z",
        metadata: { "workspace-hub.role": "coordinator" },
      },
      {
        id: "child_native_1",
        workspaceId: "wks_other",
        provider: "codex",
        status: "running",
        model: "gpt-6.3-astra",
        title: "1.3.5 双端 PPE 百科驳回补测",
        cwd: dirOther,
        background: false,
        updatedAt: "2026-12-16T07:05:00.000Z",
        labels: { "paseo.parent-agent-id": "coord_1" },
      },
    ];

    const paseo = createMockPaseoApi({
      workspaces: [
        {
          id: "wks_main",
          projectId: "proj_1",
          projectDisplayName: "Demo",
          workspaceDirectory: dirMain,
          title: "【E2E】改进",
          branch: null,
        },
        {
          id: "wks_other",
          projectId: "proj_1",
          projectDisplayName: "Demo",
          workspaceDirectory: dirOther,
          title: "临时工作区",
          branch: null,
        },
      ],
      agents,
    });

    const service = new WorkspaceHubService();
    await service.setHubEnabled(paseo, { workspaceId: "wks_main", enabled: true });

    // 原生 create_agent 派出的跨区子对话在 agent.open.before 即获得 hub_* 工具权限
    const childAccess = await service.resolveHubAccessForOpen(paseo, {
      agentId: "child_native_1",
      workspaceId: "wks_other",
      labels: { "paseo.parent-agent-id": "coord_1" },
      metadata: {},
    });
    expect(childAccess).toEqual({ enabled: true, isCoordinator: false, rootId: "wks_main" });

    // agent.create.after 自动建任务并挂入任务板
    await service.handleAgentCreateAfter(paseo, {
      id: "child_native_1",
      workspaceId: "wks_other",
      parentAgentId: "coord_1",
      title: "1.3.5 双端 PPE 百科驳回补测",
      background: false,
      metadata: {},
    });

    const snap1 = await service.buildSnapshot(paseo, "wks_main");
    expect(snap1.tasks).toHaveLength(1);
    expect(snap1.tasks[0]?.code).toBe("T1");
    expect(snap1.tasks[0]?.status).toBe("in_progress");
    expect(snap1.tasks[0]?.agent?.id).toBe("child_native_1");
    expect(snap1.tasks[0]?.agent?.isExternal).toBe(true);

    // 已经由 hub_create_task 打标（workspace-hub.taskId）的子对话不会重复建任务
    await service.handleAgentCreateAfter(paseo, {
      id: "child_from_hub",
      workspaceId: "wks_main",
      parentAgentId: "coord_1",
      title: "已有任务的子对话",
      background: false,
      metadata: { "workspace-hub.taskId": "tsk_existing" },
    });
    const snap2 = await service.buildSnapshot(paseo, "wks_main");
    expect(snap2.tasks).toHaveLength(1);
  });
});
