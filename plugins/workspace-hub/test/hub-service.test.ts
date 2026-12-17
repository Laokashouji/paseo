import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { execFileSync } from "node:child_process";

type PaseoApi = PluginHandlerContext["paseo"];
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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
import {
  createEmptyStoredHub,
  getHubStatePath,
  getHubTasksMarkdownPath,
  readStoredHub,
} from "../server/store.js";
import { resolveSummaryModelConfig } from "../server/summarizer.js";
import { attachHubHooks } from "../server/tools.js";
import { DEFAULT_HUB_SETTINGS } from "../shared/settings.js";

const tempDirs: string[] = [];
const activeServices: WorkspaceHubService[] = [];
const prevHubDir = process.env.PASEO_WORKSPACE_HUB_DIR;

function createService(): WorkspaceHubService {
  const svc = new WorkspaceHubService();
  activeServices.push(svc);
  return svc;
}

beforeEach(async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), "paseo-workspace-hub-test-"));
  tempDirs.push(dir);
  process.env.PASEO_WORKSPACE_HUB_DIR = dir;
});

afterEach(async () => {
  for (const svc of activeServices.splice(0)) {
    svc.dispose();
  }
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
  metadataGeneration?: {
    providers?: Array<{ provider: string; model?: string; thinkingOptionId?: string }>;
    instructions?: string;
  };
  backgroundSummaryReply?: string;
  onForkSend?: (agentId: string, prompt: string) => void;
  onCreateAgent?: (input: Record<string, unknown>) => void;
  onReloadAgent?: (agentId: string) => void;
  onBackgroundArchived?: (agentId: string) => void;
}): PaseoApi {
  const workspaces = [...initial.workspaces];
  const agents = [...initial.agents];
  const bgReplies = new Map<string, string>();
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
              const isBackground = options.background === true;
              agents.push({
                id: newId,
                workspaceId: id,
                provider: provider || "claude",
                status: isBackground ? "idle" : "running",
                model: model ?? null,
                title: (options.title as string | undefined) ?? "新对话",
                cwd: ws?.workspaceDirectory ?? "/tmp",
                background: isBackground,
                updatedAt: new Date().toISOString(),
                metadata: (options.metadata as Record<string, unknown> | undefined) ?? {},
              });
              if (isBackground && initial.backgroundSummaryReply) {
                bgReplies.set(newId, initial.backgroundSummaryReply);
              }
              return {
                id: newId,
                async waitForFinish() {
                  return { status: "idle" };
                },
                async archive() {
                  if (isBackground) initial.onBackgroundArchived?.(newId);
                  return { archivedAt: new Date().toISOString() };
                },
                async detach() {},
                timeline: {
                  async refetch() {
                    const reply = bgReplies.get(newId);
                    return {
                      entries: reply ? [{ item: { type: "assistant_message", text: reply } }] : [],
                    };
                  },
                },
              };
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
        return {
          providers: [
            { provider: "claude", available: true },
            { provider: "antigravity", available: true },
            { provider: "codex", available: true },
          ],
        };
      },
      async snapshot() {
        return { entries: [] };
      },
    },
    config: {
      async get() {
        return {
          requestId: "req_cfg",
          config: {
            metadataGeneration: initial.metadataGeneration ?? {},
          },
        };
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
      titleLocked: true,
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
          titleLocked: true,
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

    const service = createService();

    // Disabled by default -> zero reminder injection
    expect(
      await service.buildIncrementalPromptReminder(paseo, {
        workspaceId: "wks_main",
        agentId: "agent_b",
      }),
    ).toBeNull();

    // Enable hub -> auto-recognizes the 2 active non-coordinator conversations as PAY-1 / PAY-2
    const enabledSnap = await service.setHubEnabled(paseo, {
      workspaceId: "wks_main",
      enabled: true,
      prefix: "PAY",
      goal: "完成支付网关升级",
    });
    expect(enabledSnap.enabled).toBe(true);
    expect(enabledSnap.prefix).toBe("PAY");
    expect(enabledSnap.tasks.map((t) => t.title)).toEqual(["接口改造", "前端接入"]);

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
    expect(createdParent.code).toBe("PAY-3");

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
    expect(createdChild.code).toBe("PAY-3.1");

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
    expect(reminderB1).toContain("PAY-3");
    expect(reminderB1).toContain("PAY-3.1");
    expect(reminderB1).toContain("阻塞于 PAY-3");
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
        taskId: "PAY-3",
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
    expect(tasksMd).toContain("PAY-3");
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

    const service = createService();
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

    const service = createService();
    await service.setHubEnabled(paseoNative, { workspaceId: "wks_prop", enabled: true });

    // 空任务列表或已有自动识别对话时首次也能注入工具约定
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
    expect(firstAccept.createdCodes).toEqual(["T3", "T4", "T5"]);
    // T1/T2 来自原对话和另一个对话的自动识别（超过24h为空闲待办）+ T3/T4/T5 新增待办
    expect(
      firstAccept.snapshot.tasks
        .filter((t) => firstAccept.createdCodes.includes(t.code))
        .every((t) => t.agent?.id === "agent_1"),
    ).toBe(true);
    expect(firstAccept.snapshot.activeAgents).toHaveLength(2);

    // 重复提交已勾选条目不会重复创建
    const dupAccept = await service.acceptProposedTasks(paseoNative, {
      workspaceId: "wks_prop",
      proposalId: proposal.id,
      itemIds: [proposal.items[0]!.id],
    });
    expect(dupAccept.createdCodes).toEqual([]);
    expect(dupAccept.snapshot.tasks).toHaveLength(5);

    // 同一对话下手动新建待办不会剥离其他待办的归属
    const quickCreated = await service.createTask(paseoNative, {
      workspaceId: "wks_prop",
      title: "补充验证步骤",
      status: "todo",
      agentId: "agent_1",
    });
    expect(quickCreated.code).toBe("T6");

    // 极轻 getBadge 直接返回最新待办计数
    const badge = await service.getBadge(paseoNative, "wks_prop");
    expect(badge?.enabled).toBe(true);
    expect(badge?.todoCount).toBe(6);

    // 推进 T3：状态切为进行中、留在原对话、生成填入提示且不对本对话回声
    const t3Prop = quickCreated.snapshot.tasks.find((t) => t.code === "T3")!;
    const advanced = await service.advanceTask(paseoNative, {
      workspaceId: "wks_prop",
      taskId: t3Prop.id,
      agentId: "agent_1",
    });
    expect(advanced.promptText).toBe("开始推进 [T3] 优化胶囊交互（加上状态筛选与设置按钮）");
    expect(advanced.snapshot.tasks.find((t) => t.code === "T3")?.status).toBe("in_progress");
    expect(advanced.snapshot.tasks.find((t) => t.code === "T3")?.agent?.id).toBe("agent_1");
    expect(
      await service.buildIncrementalPromptReminder(paseoNative, {
        workspaceId: "wks_prop",
        agentId: "agent_1",
      }),
    ).toBeNull();

    // 原生 Fork 处理 T4：保留历史并切归属到新对话，启动 prompt，对新对话抑制重复回声
    const t4Prop = advanced.snapshot.tasks.find((t) => t.code === "T4")!;
    const nativeForked = await service.forkTaskToNewAgent(paseoNative, {
      workspaceId: "wks_prop",
      taskId: t4Prop.id,
      sourceAgentId: "agent_1",
    });
    expect(nativeForked.forkMode).toBe("native");
    expect(nativeSent).toHaveLength(1);
    expect(nativeSent[0]?.agentId).toBe(nativeForked.agentId);
    expect(nativeSent[0]?.prompt).toContain("[T4] 实现 Fork 处理");
    const updatedT4 = nativeForked.snapshot.tasks.find((t) => t.code === "T4");
    expect(updatedT4?.status).toBe("in_progress");
    expect(updatedT4?.agent?.id).toBe(nativeForked.agentId);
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
    const t6Prop = nativeForked.snapshot.tasks.find((t) => t.code === "T6")!;
    const contextForked = await service.forkTaskToNewAgent(paseoFallback, {
      workspaceId: "wks_prop",
      taskId: t6Prop.id,
      sourceAgentId: "agent_1",
    });
    expect(contextForked.forkMode).toBe("context");
    expect(createdContextAgents).toHaveLength(1);
    const createdOpts = createdContextAgents[0]!;
    expect((createdOpts.config as { provider?: string }).provider).toBe("claude/sonnet");
    expect(Array.isArray(createdOpts.attachments)).toBe(true);
    expect((createdOpts.attachments as Array<{ text: string }>)[0]?.text).toContain("agent_1");
    expect(contextForked.snapshot.tasks.find((t) => t.code === "T6")?.agent?.id).toBe(
      contextForked.agentId,
    );

    // 转交 T5 给 agent_2：归属变更并触发 agent_2 的增量提醒
    const t5Prop = contextForked.snapshot.tasks.find((t) => t.code === "T5")!;
    const transferred = await service.assignTaskAgent(paseoNative, {
      workspaceId: "wks_prop",
      taskId: t5Prop.id,
      agentId: "agent_2",
    });
    expect(transferred.tasks.find((t) => t.code === "T5")?.agent?.id).toBe("agent_2");
    const reminderForTarget = await service.buildIncrementalPromptReminder(paseoNative, {
      workspaceId: "wks_prop",
      agentId: "agent_2",
    });
    expect(reminderForTarget).toContain("[T5] 支持转交对话（待推进 · 当前对话）");

    // 解除 T3 归属不影响其他任务
    const afterUnassign = await service.assignTaskAgent(paseoNative, {
      workspaceId: "wks_prop",
      taskId: t3Prop.id,
      agentId: null,
    });
    expect(afterUnassign.tasks.find((t) => t.code === "T3")?.agent).toBeNull();
    expect(afterUnassign.tasks.find((t) => t.code === "T5")?.agent?.id).toBe("agent_2");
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

    const service = createService();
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

    // 用短前缀拉入单个跨区对话（idle 状态会安全 reload 以加载 hub_* 工具），且自动识别为任务、不混入同区其他对话
    const linkedRes = await service.linkAgent(paseo, "wks_e2e", "53104393");
    expect(reloaded).toEqual(["53104393-f107-40f6-ae34-0618a7bdc2f4"]);
    expect(
      linkedRes.snapshot.tasks.some((t) => t.agent?.id === "53104393-f107-40f6-ae34-0618a7bdc2f4"),
    ).toBe(true);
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

    const service = createService();
    await service.setHubEnabled(paseo, { workspaceId: "wks_main", enabled: true });

    // 原生 create_agent 派出的跨区子对话在 agent.open.before 即获得 hub_* 工具权限
    const childAccess = await service.resolveHubAccessForOpen(paseo, {
      agentId: "child_native_1",
      workspaceId: "wks_other",
      labels: { "paseo.parent-agent-id": "coord_1" },
      metadata: {},
    });
    expect(childAccess).toEqual({ enabled: true, isCoordinator: false, rootId: "wks_main" });

    // setHubEnabled 时已自动识别到 coord_1 的跨区原生子对话，再次触发 handleAgentCreateAfter 不会重复建任务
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

    // 归档对话自动将任务标记为已完成；手动删除任务后写入 dismissedAgentIds 不再重复自动创建
    await service.handleAgentArchiveAfter(paseo, {
      id: "child_native_1",
      workspaceId: "wks_other",
      background: false,
    });
    const snapDone = await service.buildSnapshot(paseo, "wks_main");
    expect(snapDone.tasks[0]?.status).toBe("done");

    const afterDelete = await service.deleteTask(paseo, {
      workspaceId: "wks_main",
      taskId: snapDone.tasks[0]!.id,
    });
    expect(afterDelete.tasks).toHaveLength(0);
    const snapAfterReconcile = await service.buildSnapshot(paseo, "wks_main");
    expect(snapAfterReconcile.tasks).toHaveLength(0);
  });

  test("upgrades legacy v3 state losslessly and auto-generates workspace overview using metadata model with custom override support", async () => {
    const dirFork = await mkdtemp(path.join(os.tmpdir(), "paseo-hub-v3-"));
    tempDirs.push(dirFork);

    // 写入一份真实 v3 格式状态文件（与 paseo fork 磁盘结构一致）
    const v3Path = getHubStatePath("wks_v3");
    await mkdir(path.dirname(v3Path), { recursive: true });
    await writeFile(
      v3Path,
      JSON.stringify({
        version: 3,
        rootWorkspaceId: "wks_v3",
        enabled: true,
        revision: 14,
        title: "paseo fork",
        prefix: "T",
        goal: "优化、扩展原生 paseo 体验",
        tasks: [
          {
            id: "tsk_legacy_1",
            code: "T1",
            parentTaskId: null,
            title: "多对话统筹插件",
            titleLocked: true,
            description: "",
            status: "done",
            blockedBy: [],
            blockerNote: "",
            agentIds: ["agent_legacy"],
            workspaceId: "wks_v3",
            branch: null,
            deliverables: [],
            updates: [
              {
                id: "u1",
                author: "归纳",
                text: "已完成热重载改造",
                createdAt: "2026-12-09T03:23:53.956Z",
                source: "ai",
              },
            ],
            createdAt: "2026-12-09T03:23:53.956Z",
            updatedAt: "2026-12-09T03:23:53.956Z",
          },
          {
            id: "tsk_legacy_decision",
            code: "T2",
            parentTaskId: null,
            title: "等待方案拍板",
            titleLocked: true,
            description: "",
            status: "needs_decision",
            blockedBy: [],
            blockerNote: "等待确认最终交互方案",
            agentIds: [],
            workspaceId: "wks_v3",
            branch: null,
            deliverables: [],
            updates: [],
            createdAt: "2026-12-09T04:00:00.000Z",
            updatedAt: "2026-12-09T04:00:00.000Z",
          },
        ],
        nextTaskNumber: 3,
        updatedAt: "2026-12-09T07:57:10.330Z",
      }),
      "utf8",
    );

    const createdBgConfigs: Array<Record<string, unknown>> = [];
    const archivedBgIds: string[] = [];
    const paseo = createMockPaseoApi({
      workspaces: [
        {
          id: "wks_v3",
          projectId: "proj_fork",
          projectDisplayName: "paseo-fork",
          workspaceDirectory: dirFork,
          title: "paseo fork",
          branch: null,
        },
      ],
      agents: [
        {
          id: "agent_legacy",
          workspaceId: "wks_v3",
          provider: "antigravity",
          status: "idle",
          model: "gemini-4-neon",
          title: "多对话统筹插件",
          cwd: dirFork,
          background: false,
          updatedAt: new Date().toISOString(),
        },
        {
          id: "agent_new",
          workspaceId: "wks_v3",
          provider: "antigravity",
          status: "running",
          model: "gemini-4-neon",
          title: "paseo适配agy能力实现",
          cwd: dirFork,
          background: false,
          updatedAt: new Date().toISOString(),
        },
      ],
      metadataGeneration: {
        providers: [
          {
            provider: "antigravity",
            model: "gemini-4-hydrogen",
            thinkingOptionId: "low",
          },
        ],
        instructions: "使用简体中文。简洁明了",
      },
      backgroundSummaryReply:
        "• 主线推进 paseo-fork 多对话统筹插件与 AGY 能力适配。\n• 已完成多对话统筹改造，当前正推进 AGY 能力适配。",
      onCreateAgent: (opts) => createdBgConfigs.push(opts),
      onBackgroundArchived: (id) => archivedBgIds.push(id),
    });

    // 验证元数据模型默认解析 + 手动指定模型覆盖
    const defaultModel = await resolveSummaryModelConfig(paseo, DEFAULT_HUB_SETTINGS);
    expect(defaultModel).toEqual({
      provider: "antigravity/gemini-4-hydrogen",
      thinkingOptionId: "low",
      hostInstructions: "使用简体中文。简洁明了",
    });
    const customModel = await resolveSummaryModelConfig(paseo, {
      ...DEFAULT_HUB_SETTINGS,
      summaryModel: "codex/gpt-6.2-sol",
    });
    expect(customModel?.provider).toBe("codex/gpt-6.2-sol");

    // v3 状态无损读取（旧 needs_decision 收口为 blocked），并自动识别新活跃对话 T3
    const service = createService();
    const snap = await service.buildSnapshot(paseo, "wks_v3");
    expect(snap.enabled).toBe(true);
    expect(snap.goal).toBe("优化、扩展原生 paseo 体验");
    expect(snap.tasks.map((t) => `${t.code}:${t.title}:${t.status}`)).toEqual([
      "T3:paseo适配agy能力实现:in_progress",
      "T2:等待方案拍板:blocked",
      "T1:多对话统筹插件:done",
    ]);
    expect(snap.summary.inProgressCount).toBe(1);
    expect(snap.summary.blockedCount).toBe(1);
    expect(snap.summary.todoCount).toBe(0);
    expect(snap.summary.doneCount).toBe(1);

    // 刷新工作区概览：走元数据模型后台会话，生成简洁多行概览后自动归档清理
    const refreshed = await service.refreshSummary(paseo, "wks_v3");
    expect(refreshed.goal).toContain("AGY 能力适配");
    expect(refreshed.summaryUpdatedAt).toBeTruthy();
    expect(createdBgConfigs).toHaveLength(1);
    const firstBg = createdBgConfigs[0];
    expect(firstBg?.background).toBe(true);
    expect((firstBg?.config as { provider?: string } | undefined)?.provider).toBe(
      "antigravity/gemini-4-hydrogen",
    );
    expect(archivedBgIds).toHaveLength(1);
  });

  test("mounts hub_* tools by default on foreground conversations so hub_enable works in the same turn without prompt overhead when disabled", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "paseo-hub-enable-"));
    tempDirs.push(dir);

    const paseo = createMockPaseoApi({
      workspaces: [
        {
          id: "wks_new",
          projectId: "proj_new",
          projectDisplayName: "demo",
          workspaceDirectory: dir,
          title: "质量治理",
          branch: null,
        },
      ],
      agents: [
        {
          id: "agent_lead",
          workspaceId: "wks_new",
          provider: "antigravity",
          status: "running",
          model: "gemini-4-neon",
          title: "质量摸底主对话",
          cwd: dir,
          background: false,
          updatedAt: new Date().toISOString(),
        },
        {
          id: "agent_sibling",
          workspaceId: "wks_new",
          provider: "codex",
          status: "idle",
          model: "gpt-6.3-astra",
          title: "补齐异常监控",
          cwd: dir,
          background: false,
          updatedAt: new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString(),
        },
      ],
    });

    const service = createService();
    const activations: Array<{ rootWorkspaceId: string; enabled: boolean }> = [];
    service.onActivation((ev) => activations.push(ev));

    const hooks = new Map<
      string,
      (payload: unknown, ctx: { paseo: PaseoApi }) => Promise<unknown>
    >();
    const mockServer = {
      addHook(name: string, fn: (payload: unknown, ctx: { paseo: PaseoApi }) => Promise<unknown>) {
        hooks.set(name, fn);
        return () => hooks.delete(name);
      },
    };
    attachHubHooks(mockServer as unknown as Parameters<typeof attachHubHooks>[0], service);

    const openHook = hooks.get("agent.open.before")!;
    const promptHook = hooks.get("agent.prompt.before")!;

    // 后台会话不挂载任何 hub_* 工具
    const bgRes = await openHook(
      {
        request: {
          agentId: "agent_bg",
          workspaceId: "wks_new",
          background: true,
          purpose: "interactive",
          capabilities: { appendSystemPrompt: true },
          labels: {},
          metadata: {},
          tools: [],
        },
      },
      { paseo },
    );
    expect(bgRes).toBeUndefined();

    // 未开启的工作空间：前台对话默认挂载全套工具（含 hub_enable），但零系统提示词和零轮次注入
    const openRes = (await openHook(
      {
        request: {
          agentId: "agent_lead",
          workspaceId: "wks_new",
          background: false,
          purpose: "interactive",
          capabilities: { appendSystemPrompt: true },
          labels: {},
          metadata: {},
          tools: [],
        },
      },
      { paseo },
    )) as {
      tools: Array<{
        name: string;
        execute: (
          input: unknown,
          ctx: { agent: { id: string; workspaceId: string; title: string }; paseo: PaseoApi },
        ) => Promise<{ text: string; isError?: boolean }>;
      }>;
      appendSystemPrompt?: string[];
    };
    const toolNames = openRes.tools.map((t) => t.name);
    expect(toolNames).toContain("hub_enable");
    expect(toolNames).toContain("hub_create_task");
    expect(openRes.appendSystemPrompt).toBeUndefined();

    const promptBeforeEnable = await promptHook(
      {
        request: {
          agentId: "agent_lead",
          workspaceId: "wks_new",
          background: false,
          userText: "帮我开启任务协同",
          injections: [],
        },
      },
      { paseo },
    );
    expect(promptBeforeEnable).toBeUndefined();

    const toolCtx = {
      agent: { id: "agent_lead", workspaceId: "wks_new", title: "质量摸底主对话" },
      paseo,
    };

    // 未开启前调 hub_get_tasks 会给出明确提示指向 hub_enable
    const getBefore = await openRes.tools
      .find((t) => t.name === "hub_get_tasks")!
      .execute({}, toolCtx);
    expect(getBefore.isError).toBe(true);
    expect(getBefore.text).toContain("hub_enable");

    // 同一轮直接调 hub_enable 开启并设为当前主对话：自动识别同区其他对话，不给主对话重复建任务
    const enableRes = await openRes.tools
      .find((t) => t.name === "hub_enable")!
      .execute(
        {
          goal: "推进质量治理专项摸底与首批攻坚",
          setCurrentAsCoordinator: true,
        },
        toolCtx,
      );
    expect(enableRes.isError).toBeUndefined();
    expect(enableRes.text).toContain("质量治理");
    expect(enableRes.text).toContain("补齐异常监控");
    expect(enableRes.text).not.toContain("[T2]");
    expect(activations.some((ev) => ev.rootWorkspaceId === "wks_new" && ev.enabled)).toBe(true);

    // 无需重开会话，紧接着就能在同一轮调 hub_create_task 创建任务
    const createRes = await openRes.tools
      .find((t) => t.name === "hub_create_task")!
      .execute(
        {
          title: "梳理线上报警基线",
        },
        toolCtx,
      );
    expect(createRes.isError).toBeUndefined();
    expect(createRes.text).toContain("T2");
  });
});
