import type { PluginHandlerContext } from "@getpaseo/plugin/server";
import { execFileSync } from "node:child_process";

type PaseoApi = PluginHandlerContext["paseo"];
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import {
  COORDINATOR_SYSTEM_INSTRUCTIONS,
  TODO_ROUTING_SYSTEM_INSTRUCTIONS,
  allocateTaskCode,
  buildWorkspacePromptReminder,
  formatTasksForTool,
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
import { isProviderError, resolveSummaryModelConfig } from "../server/summarizer.js";
import { summaryRefreshMessage } from "../client/theme.js";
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
  parentWorkspaceId?: string | null;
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
  backgroundSummaryReply?: string | string[];
  onBackgroundFinish?: () => Promise<{ status: string; error?: string }>;
  onForkSend?: (agentId: string, prompt: string) => void;
  onCreateAgent?: (input: Record<string, unknown>) => void;
  onReloadAgent?: (agentId: string) => void;
  onBackgroundArchived?: (agentId: string) => void;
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
              return {
                id: newId,
                async waitForFinish() {
                  if (isBackground && initial.onBackgroundFinish)
                    return initial.onBackgroundFinish();
                  return { status: "idle" };
                },
                async archive() {
                  if (isBackground) initial.onBackgroundArchived?.(newId);
                  return { archivedAt: new Date().toISOString() };
                },
                async detach() {},
                timeline: {
                  async refetch() {
                    const reply = isBackground && initial.backgroundSummaryReply;
                    if (!reply) return { entries: [] };
                    const messages = Array.isArray(reply) ? reply : [reply];
                    return {
                      entries: messages.map((text) => ({
                        item: { type: "assistant_message", text },
                      })),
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

describe("workspace overview failures", () => {
  const workspaceId = "wks_summary";
  const quotaError =
    "\n⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 134h22m39s.\n";
  const previous = "旧进展，仍待验证";
  const task = "验证已完成，等待发布";

  async function setup(goal = previous) {
    const service = createService();
    const prompts: string[] = [];
    const config: Parameters<typeof createMockPaseoApi>[0] = {
      workspaces: [
        {
          id: workspaceId,
          projectId: "proj",
          projectDisplayName: "Demo",
          workspaceDirectory: tempDirs[0]!,
          title: "Demo",
          branch: null,
        },
      ],
      agents: [],
      backgroundSummaryReply: ["正在归纳", quotaError],
      onCreateAgent: (options) => prompts.push(String(options.prompt)),
    };
    const paseo = createMockPaseoApi(config);
    await service.setHubEnabled(paseo, { workspaceId, enabled: true, goal });
    await service.createTask(paseo, { workspaceId, title: task });
    return { service, paseo, config, prompts };
  }

  test("hides stale text on all reads, then injects the recovered overview once", async () => {
    const { service, paseo, config, prompts } = await setup();
    const failed = await service.refreshSummary(paseo, workspaceId);
    expect(failed).toMatchObject({ goal: "", summaryStale: true, summaryUpdatedAt: null });
    expect(summaryRefreshMessage(failed)).toContain("概览未更新");
    expect(failed.tasks.map((t) => t.title)).toEqual([task]);
    expect(formatTasksForTool(failed, "agent")).not.toContain("目标：");
    expect(failed.availableHubs[0]?.goal).toBe("");
    const restarted = createService();
    expect((await restarted.listHubs())[0]?.goal).toBe("");
    const reminder = () =>
      restarted.buildIncrementalPromptReminder(paseo, { workspaceId, agentId: "agent" });
    const text = await reminder();
    expect(text).toContain(task);
    expect(text).not.toMatch(/概览：|Individual quota|旧进展|正在归纳/);
    expect(await reminder()).toBeNull();

    config.backgroundSummaryReply = "• 验证完成，等待发布。";
    const recovered = await restarted.refreshSummary(paseo, workspaceId);
    expect(prompts[1]).not.toMatch(/上一版概览|Individual quota|旧进展/);
    expect(recovered.summaryStale).toBe(false);
    expect(summaryRefreshMessage(recovered)).toBe("已更新工作项概览");
    expect(await reminder()).toContain("概览：• 验证完成");
    expect(await reminder()).toBeNull();
  });

  test("suppresses a quota message already saved before the fix, including in the next prompt", async () => {
    const { service, paseo, prompts } = await setup(quotaError);
    expect((await service.listHubs())[0]?.goal).toBe("");
    const state = await readStoredHub(workspaceId);
    expect(buildWorkspacePromptReminder({ state: state!, agentId: "agent" })).not.toContain(
      "概览：",
    );
    await service.refreshSummary(paseo, workspaceId);
    expect(prompts[0]).not.toContain("Individual quota");
    const edited = await service.updateBrief(paseo, { workspaceId, goal: "手动更新" });
    expect(edited).toMatchObject({ goal: "手动更新", summaryStale: false });
  });

  test.each(["timeout", "permission", "error", "throw", "empty"])(
    "rejects incomplete turns: %s",
    async (status) => {
      const { service, paseo, config } = await setup();
      config.backgroundSummaryReply = status === "empty" ? "" : "只生成了开头";
      config.onBackgroundFinish = async () => {
        if (status === "throw") throw new Error("provider unavailable");
        return { status: status === "empty" ? "idle" : status };
      };
      expect(await service.refreshSummary(paseo, workspaceId)).toMatchObject({
        goal: "",
        summaryStale: true,
        summaryGenerating: false,
      });
    },
  );

  test("a late failure does not hide a concurrent manual edit", async () => {
    const { service, paseo, config } = await setup();
    config.onBackgroundFinish = async () => {
      await service.updateBrief(paseo, { workspaceId, goal: "用户已更新" });
      return { status: "error" };
    };
    expect(await service.refreshSummary(paseo, workspaceId)).toMatchObject({
      goal: "用户已更新",
      summaryStale: false,
    });
  });

  test("does not publish a result for a task list that changed during generation", async () => {
    const { service, paseo, config } = await setup();
    config.backgroundSummaryReply = "当前只有一项任务";
    config.onBackgroundFinish = async () => {
      await service.createTask(paseo, { workspaceId, title: "新任务" });
      return { status: "idle" };
    };
    const result = await service.refreshSummary(paseo, workspaceId);
    expect(result.tasks).toHaveLength(2);
    expect(result).toMatchObject({ goal: "", summaryStale: true });
  });

  test("rejects provider diagnostics without hiding task summaries about quotas", () => {
    for (const text of [
      "⚠️ Rate limit exceeded",
      "HTTP 429 Too Many Requests",
      "[System Error] timeout",
      "You've hit your usage limit.",
    ]) {
      expect(isProviderError(text)).toBe(true);
    }
    expect(isProviderError("• 已修复 Individual quota reached 提示被当成概览的问题。")).toBe(false);
    expect(isProviderError("429 条用例已通过，待确认其余用例。")).toBe(false);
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
      agents: [
        {
          id: "agent_git_child",
          workspaceId: "wks_child",
          provider: "claude",
          status: "running",
          model: "sonnet",
          title: "子分支开发",
          cwd: childWorktree,
          background: false,
          updatedAt: new Date().toISOString(),
        },
      ],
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

    // 用短前缀拉入单个跨区对话（前台对话已默认挂载 hub_* 工具，绝不阻塞触发 agent.reload 重启会话），且自动识别为任务、不混入同区其他对话
    const linkedRes = await service.linkAgent(paseo, "wks_e2e", "53104393");
    expect(reloaded).toEqual([]);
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

    // 拉入正在运行中的对话同样不触发 reload
    await service.linkAgent(paseo, "wks_e2e", "99990000");
    expect(reloaded).toEqual([]);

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

    // 未开启的工作空间：前台对话默认挂载全套工具（含 hub_enable），仅注入极简待办路由提示，不注入主对话提示词且零轮次注入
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
    expect(openRes.appendSystemPrompt).toEqual([TODO_ROUTING_SYSTEM_INSTRUCTIONS]);
    expect(openRes.appendSystemPrompt).not.toContain(COORDINATOR_SYSTEM_INSTRUCTIONS);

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

    // 未开启工作项且 0 待办时调 hub_get_tasks 友好提示暂无待办并引导 hub_create_task / hub_enable
    const getBefore = await openRes.tools
      .find((t) => t.name === "hub_get_tasks")!
      .execute({}, toolCtx);
    expect(getBefore.isError).toBeUndefined();
    expect(getBefore.text).toContain("暂无待办");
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

  test("Plan B: decouples work items from workspaces — supports multiple work items in one workspace with isolated snapshots, reminders, and multi-hub sidebar badge", async () => {
    const dirShared = await mkdtemp(path.join(os.tmpdir(), "paseo-hub-shared-"));
    tempDirs.push(dirShared);

    const now = new Date().toISOString();
    const paseo = createMockPaseoApi({
      workspaces: [
        {
          id: "wks_shared",
          projectId: "proj_shared",
          projectDisplayName: "Plaker KMP",
          workspaceDirectory: dirShared,
          title: "Plaker KMP 主工作区",
          branch: "main",
        },
      ],
      agents: [
        {
          id: "agent_a",
          workspaceId: "wks_shared",
          provider: "antigravity",
          status: "running",
          model: "gemini-4-neon",
          title: "音频裁剪改造",
          cwd: dirShared,
          background: false,
          updatedAt: now,
        },
        {
          id: "agent_b",
          workspaceId: "wks_shared",
          provider: "codex",
          status: "running",
          model: "gpt-6.3-astra",
          title: "启动耗时治理",
          cwd: dirShared,
          background: false,
          updatedAt: now,
        },
        {
          id: "agent_casual",
          workspaceId: "wks_shared",
          provider: "claude",
          status: "idle",
          model: "sonnet",
          title: "临时答疑",
          cwd: dirShared,
          background: false,
          updatedAt: now,
        },
      ],
    });

    const service = createService();

    // 在同一工作区下创建两个独立工作项，分别归属 agent_a 与 agent_b
    const hubA = await service.createHub(paseo, {
      title: "音频裁剪专项",
      homeWorkspaceId: "wks_shared",
      initialAgentId: "agent_a",
      goal: "打通音频裁剪与导出",
    });
    const hubB = await service.createHub(paseo, {
      title: "启动性能治理",
      homeWorkspaceId: "wks_shared",
      initialAgentId: "agent_b",
      goal: "首帧启动压降 300ms",
    });

    expect(hubA.hubId).toMatch(/^hub_/);
    expect(hubB.hubId).toMatch(/^hub_/);
    expect(hubA.hubId).not.toBe(hubB.hubId);
    expect(hubA.tasks).toHaveLength(1);
    expect(hubB.tasks).toHaveLength(1);

    // 同工作区下按 agentId 拿到完全隔离的快照与可用工作项列表
    const snapA = await service.buildSnapshot(paseo, "wks_shared", { agentId: "agent_a" });
    const snapB = await service.buildSnapshot(paseo, "wks_shared", { agentId: "agent_b" });
    const snapCasual = await service.buildSnapshot(paseo, "wks_shared", {
      agentId: "agent_casual",
    });

    expect(snapA.hubId).toBe(hubA.hubId);
    expect(snapA.currentAgentInHub).toBe(true);
    expect(snapA.activeAgents.map((a) => a.id)).toEqual(["agent_a"]);
    expect(snapA.availableHubs).toHaveLength(2);

    expect(snapB.hubId).toBe(hubB.hubId);
    expect(snapB.currentAgentInHub).toBe(true);
    expect(snapB.activeAgents.map((a) => a.id)).toEqual(["agent_b"]);

    // 临时无关对话未被任何工作项吸入：胶囊 badge 为 null、增量提醒为 null（零注入）
    expect(snapCasual.currentAgentInHub).toBe(false);
    expect(await service.getBadge(paseo, "wks_shared", "agent_casual")).toBeNull();
    expect(
      await service.buildIncrementalPromptReminder(paseo, {
        workspaceId: "wks_shared",
        agentId: "agent_casual",
      }),
    ).toBeNull();

    // agent_a 与 agent_b 的增量提醒互相隔离
    const remA = await service.buildIncrementalPromptReminder(paseo, {
      workspaceId: "wks_shared",
      agentId: "agent_a",
    });
    const remB = await service.buildIncrementalPromptReminder(paseo, {
      workspaceId: "wks_shared",
      agentId: "agent_b",
    });
    expect(remA).toContain("音频裁剪专项");
    expect(remA).not.toContain("启动性能治理");
    expect(remB).toContain("启动性能治理");
    expect(remB).not.toContain("音频裁剪专项");

    // 侧边栏工作区徽标识别为 multi，仅统计本工作区自身任务
    const wsBadge = await service.getBadge(paseo, "wks_shared");
    expect(wsBadge?.badgeKind).toBe("multi");
    expect(wsBadge?.compactLabel).toBe("2 工作项 · 2 进行中");

    // agent_casual 加入 hubB 后立即切换归属，移出后再次回到零注入
    const joined = await service.joinHub(paseo, {
      hubId: hubB.hubId,
      agentId: "agent_casual",
      workspaceId: "wks_shared",
    });
    expect(joined.hubId).toBe(hubB.hubId);
    expect(joined.currentAgentInHub).toBe(true);
    expect((await service.getBadge(paseo, "wks_shared", "agent_casual"))?.hubId).toBe(hubB.hubId);

    await service.leaveHub(paseo, {
      hubId: hubB.hubId,
      agentId: "agent_casual",
      workspaceId: "wks_shared",
    });
    expect(await service.getBadge(paseo, "wks_shared", "agent_casual")).toBeNull();
  });

  test("Plan B: child git worktrees do not auto-merge or duplicate parent counts/task codes, and coordinator child registration never creates duplicate or mis-nested tasks", async () => {
    const dirProj = await mkdtemp(path.join(os.tmpdir(), "paseo-hub-proj-"));
    const dirChildWt = await mkdtemp(path.join(os.tmpdir(), "paseo-hub-wt-"));
    tempDirs.push(dirProj, dirChildWt);

    const now = new Date().toISOString();
    const agents: MockAgent[] = [
      {
        id: "coord_proj",
        workspaceId: "wks_proj",
        provider: "antigravity",
        status: "idle",
        model: "gemini-4-neon",
        title: "项目推进主对话",
        cwd: dirProj,
        background: false,
        updatedAt: now,
      },
      {
        id: "agent_wt_unrelated",
        workspaceId: "wks_child_wt",
        provider: "codex",
        status: "idle",
        model: "gpt-6.3-astra",
        title: "子 worktree 独立调研",
        cwd: dirChildWt,
        background: false,
        updatedAt: now,
      },
    ];

    const paseo = createMockPaseoApi({
      workspaces: [
        {
          id: "wks_proj",
          projectId: "proj_kmp",
          projectDisplayName: "Plaker KMP",
          workspaceDirectory: dirProj,
          title: "【个人】项目推进",
          branch: "main",
        },
        {
          id: "wks_child_wt",
          projectId: "proj_kmp",
          projectDisplayName: "Plaker KMP",
          workspaceDirectory: dirChildWt,
          title: "【质量】客户端业务码分流",
          branch: "feat/a1-a2",
          parentWorkspaceId: "wks_proj",
        },
      ],
      agents,
    });

    const service = createService();
    await service.setHubEnabled(paseo, {
      workspaceId: "wks_proj",
      enabled: true,
      title: "【个人】项目推进",
      coordinatorAgentId: "coord_proj",
    });
    // 主对话名下挂两条主线任务，验证后续派出子对话不会被错误嵌套到 T1 下面
    await service.createTask(
      paseo,
      {
        workspaceId: "wks_proj",
        title: "质量大盘对齐",
        status: "in_progress",
        agentId: "coord_proj",
      },
      "coord_proj",
    );
    await service.createTask(
      paseo,
      { workspaceId: "wks_proj", title: "实验放量核对", status: "todo" },
      "coord_proj",
    );

    // 仅存在 parentWorkspaceId 绝不自动并入父工作项
    expect(await service.getBadge(paseo, "wks_child_wt")).toBeNull();
    expect(await service.getBadge(paseo, "wks_child_wt", "agent_wt_unrelated")).toBeNull();

    // 主对话通过原生 create_agent 在子 worktree 派出子对话 -> 自动收拢为顶层任务（非 T1.1）
    const paseoWithChild = createMockPaseoApi({
      workspaces: [
        {
          id: "wks_proj",
          projectId: "proj_kmp",
          projectDisplayName: "Plaker KMP",
          workspaceDirectory: dirProj,
          title: "【个人】项目推进",
          branch: "main",
        },
        {
          id: "wks_child_wt",
          projectId: "proj_kmp",
          projectDisplayName: "Plaker KMP",
          workspaceDirectory: dirChildWt,
          title: "【质量】客户端业务码分流",
          branch: "feat/a1-a2",
          parentWorkspaceId: "wks_proj",
        },
      ],
      agents: [
        ...agents,
        {
          id: "agent_wt_child",
          workspaceId: "wks_child_wt",
          provider: "codex",
          status: "running",
          model: "gpt-6.3-astra",
          title: "客户端业务码分流（A1+A2）",
          cwd: dirChildWt,
          background: false,
          updatedAt: now,
          labels: { "paseo.parent-agent-id": "coord_proj" },
        },
      ],
    });
    await service.handleAgentCreateAfter(paseoWithChild, {
      id: "agent_wt_child",
      workspaceId: "wks_child_wt",
      parentAgentId: "coord_proj",
      title: "客户端业务码分流（A1+A2）",
      background: false,
      metadata: {},
    });

    // 主对话随后再调 hub_create_task(agentId: agent_wt_child) -> 原地升级合并，绝不产生重复任务
    const registered = await service.createTask(
      paseoWithChild,
      {
        workspaceId: "wks_proj",
        title: "A1+A2 客户端业务码分流与频控节流",
        status: "in_progress",
        agentId: "agent_wt_child",
      },
      "coord_proj",
    );
    const childTasks = registered.snapshot.tasks.filter((t) => t.agent?.id === "agent_wt_child");
    expect(childTasks).toHaveLength(1);
    expect(childTasks[0]?.parentTaskId).toBeNull();
    expect(childTasks[0]?.code).toBe("T3");
    expect(childTasks[0]?.title).toBe("A1+A2 客户端业务码分流与频控节流");

    // 侧边栏徽标核验：主工作区展示全局统计；子工作区仅显示「归属 · 【个人】项目推进」，绝不抄父总数或内部编号 T3
    const homeBadge = await service.getBadge(paseoWithChild, "wks_proj");
    expect(homeBadge?.badgeKind).toBe("home");
    expect(homeBadge?.compactLabel).toBe("2 进行中 · 1 待推进");

    const memberBadge = await service.getBadge(paseoWithChild, "wks_child_wt");
    expect(memberBadge?.badgeKind).toBe("member");
    expect(memberBadge?.compactLabel).toBe("归属 · 【个人】项目推进");
    expect(memberBadge?.compactLabel).not.toContain("进行中");
    expect(memberBadge?.compactLabel).not.toContain("T3");

    // 当子工作区自身任务进入阻塞态时，徽标才附加「阻塞中」提示
    await service.updateTask(paseoWithChild, {
      workspaceId: "wks_proj",
      taskId: childTasks[0]!.id,
      status: "blocked",
      blockerNote: "等待服务端下发白名单",
    });
    const blockedMemberBadge = await service.getBadge(paseoWithChild, "wks_child_wt");
    expect(blockedMemberBadge?.badgeKind).toBe("member");
    expect(blockedMemberBadge?.tone).toBe("danger");
    expect(blockedMemberBadge?.compactLabel).toBe("归属 · 【个人】项目推进 · 阻塞中");
  });

  test("Plan B: upgrades v4 state losslessly to v5 and supports hub_list_hubs + hub_enable(createNew/hubId/leave)", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "paseo-hub-v4-"));
    tempDirs.push(dir);

    const v4Path = getHubStatePath("wks_legacy_v4");
    await mkdir(path.dirname(v4Path), { recursive: true });
    await writeFile(
      v4Path,
      JSON.stringify({
        version: 4,
        rootWorkspaceId: "wks_legacy_v4",
        enabled: true,
        revision: 9,
        title: "历史 v4 工作项",
        prefix: "T",
        goal: "持续推进质量专项",
        coordinatorAgentId: "agent_coord_v4",
        linkedAgentIds: ["agent_ext_v4"],
        attachedWorkspaceIds: ["wks_old_attached"],
        detachedWorkspaceIds: [],
        tasks: [
          {
            id: "tsk_v4_1",
            code: "T1",
            parentTaskId: null,
            title: "治理崩溃",
            titleLocked: true,
            description: "",
            status: "in_progress",
            blockedBy: [],
            blockerNote: "",
            agentId: "agent_task_v4",
            workspaceId: null,
            branch: null,
            deliverables: [],
            updates: [],
            createdAt: "2026-12-10T00:00:00.000Z",
            updatedAt: "2026-12-10T00:00:00.000Z",
          },
        ],
        nextTaskNumber: 2,
        updatedAt: "2026-12-10T00:00:00.000Z",
      }),
      "utf8",
    );

    const upgraded = await readStoredHub("wks_legacy_v4");
    expect(upgraded?.version).toBe(5);
    expect(upgraded?.id).toBe("wks_legacy_v4");
    expect(upgraded?.homeWorkspaceId).toBe("wks_legacy_v4");
    expect(upgraded?.memberAgentIds).toEqual(
      expect.arrayContaining(["agent_coord_v4", "agent_ext_v4", "agent_task_v4"]),
    );

    const paseo = createMockPaseoApi({
      workspaces: [
        {
          id: "wks_legacy_v4",
          projectId: "proj_1",
          projectDisplayName: "Demo",
          workspaceDirectory: dir,
          title: "历史 v4 工作项",
          branch: null,
        },
      ],
      agents: [
        {
          id: "agent_tool_user",
          workspaceId: "wks_legacy_v4",
          provider: "antigravity",
          status: "running",
          model: "gemini-4-neon",
          title: "工具测试对话",
          cwd: dir,
          background: false,
          updatedAt: new Date().toISOString(),
        },
      ],
    });

    const service = createService();
    const hooks = new Map<
      string,
      (payload: unknown, ctx: { paseo: PaseoApi }) => Promise<unknown>
    >();
    attachHubHooks(
      {
        addHook(
          name: string,
          fn: (payload: unknown, ctx: { paseo: PaseoApi }) => Promise<unknown>,
        ) {
          hooks.set(name, fn);
          return () => hooks.delete(name);
        },
      } as unknown as Parameters<typeof attachHubHooks>[0],
      service,
    );

    const openRes = (await hooks.get("agent.open.before")!(
      {
        request: {
          agentId: "agent_tool_user",
          workspaceId: "wks_legacy_v4",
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
    };

    const toolCtx = {
      agent: { id: "agent_tool_user", workspaceId: "wks_legacy_v4", title: "工具测试对话" },
      paseo,
    };

    const listTool = openRes.tools.find((t) => t.name === "hub_list_hubs")!;
    const enableTool = openRes.tools.find((t) => t.name === "hub_enable")!;

    const listed1 = await listTool.execute({}, toolCtx);
    expect(listed1.text).toContain("历史 v4 工作项");

    const created = await enableTool.execute(
      { createNew: true, title: "独立新专项", setCurrentAsCoordinator: true },
      toolCtx,
    );
    expect(created.isError).toBeUndefined();
    expect(created.text).toContain("独立新专项");

    const listed2 = await listTool.execute({}, toolCtx);
    expect(listed2.text).toContain("独立新专项（当前所属）");

    // 切回历史工作项，然后移出
    const switched = await enableTool.execute({ hubId: "wks_legacy_v4" }, toolCtx);
    expect(switched.text).toContain("已将当前对话加入工作项「历史 v4 工作项」");

    const left = await enableTool.execute({ leave: true }, toolCtx);
    expect(left.text).toContain("已将当前对话移出所属工作项");
    expect(await service.getBadge(paseo, "wks_legacy_v4", "agent_tool_user")).toBeNull();
  });

  test("hub_create_task(spawnAgent=true) auto-subscribes caller via subscribeParent by default and supports opt-out", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "paseo-hub-spawn-sub-"));
    tempDirs.push(dir);

    const createdCalls: Array<Record<string, unknown>> = [];
    const paseo = createMockPaseoApi({
      workspaces: [
        {
          id: "wks_coord",
          projectId: "proj_coord",
          projectDisplayName: "Demo",
          workspaceDirectory: dir,
          title: "自动订阅验证",
          branch: null,
        },
      ],
      agents: [
        {
          id: "agent_coord",
          workspaceId: "wks_coord",
          provider: "antigravity",
          status: "idle",
          model: "gemini-4-neon",
          title: "主对话",
          cwd: dir,
          background: false,
          updatedAt: new Date().toISOString(),
        },
      ],
      onCreateAgent: (opts) => createdCalls.push(opts),
    });

    const service = createService();
    await service.setHubEnabled(paseo, {
      workspaceId: "wks_coord",
      enabled: true,
      coordinatorAgentId: "agent_coord",
    });

    const hooks = new Map<
      string,
      (payload: unknown, ctx: { paseo: PaseoApi }) => Promise<unknown>
    >();
    attachHubHooks(
      {
        addHook(
          name: string,
          fn: (payload: unknown, ctx: { paseo: PaseoApi }) => Promise<unknown>,
        ) {
          hooks.set(name, fn);
          return () => hooks.delete(name);
        },
      } as unknown as Parameters<typeof attachHubHooks>[0],
      service,
    );

    const openRes = (await hooks.get("agent.open.before")!(
      {
        request: {
          agentId: "agent_coord",
          workspaceId: "wks_coord",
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
    };

    const createTool = openRes.tools.find((t) => t.name === "hub_create_task")!;
    const toolCtx = {
      agent: { id: "agent_coord", workspaceId: "wks_coord", title: "主对话" },
      paseo,
    };

    // 1. 默认 spawnAgent=true -> 透传 parent + subscribeParent: true，并在返回中明确已自动订阅
    const defaultSpawn = await createTool.execute(
      { title: "后台执行任务 A", spawnAgent: true, isolateWorktree: false },
      toolCtx,
    );
    const defaultPayload = JSON.parse(defaultSpawn.text) as {
      subscribed?: boolean;
      guidance?: string;
    };
    expect(defaultPayload.subscribed).toBe(true);
    expect(defaultPayload.guidance).toContain("已自动订阅");
    expect(createdCalls[0]?.parent).toBe("agent_coord");
    expect(createdCalls[0]?.subscribeParent).toBe(true);

    // 2. 显式传入 subscribe=false -> 不开启 subscribeParent，提示如需唤醒需调 subscribe_agent
    const optOutSpawn = await createTool.execute(
      { title: "后台执行任务 B", spawnAgent: true, subscribe: false, isolateWorktree: false },
      toolCtx,
    );
    const optOutPayload = JSON.parse(optOutSpawn.text) as {
      subscribed?: boolean;
      guidance?: string;
    };
    expect(optOutPayload.subscribed).toBe(false);
    expect(optOutPayload.guidance).toContain("subscribe_agent");
    expect(createdCalls[1]?.parent).toBe("agent_coord");
    expect(createdCalls[1]?.subscribeParent).toBeUndefined();

    // 3. 人工在 UI 创建并开启对话（无 callerAgentId）-> 不自动唤醒空闲主对话
    const uiSpawn = await service.createTask(paseo, {
      workspaceId: "wks_coord",
      title: "UI 手动新建任务",
      spawnAgent: true,
      isolateWorktree: false,
    });
    expect(uiSpawn.subscribed).toBe(false);
    expect(createdCalls[2]?.subscribeParent).toBeUndefined();
  });

  test("supports low-disturbance watching status and echoes dangling in_progress tasks on hub_update_task", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "paseo-hub-watching-"));
    tempDirs.push(dir);

    const now = new Date().toISOString();
    const paseo = createMockPaseoApi({
      workspaces: [
        {
          id: "wks_ios",
          projectId: "proj_kmp",
          projectDisplayName: "Plaker KMP",
          workspaceDirectory: dir,
          title: "Plaker iOS 稳定性报警治理",
          branch: null,
        },
      ],
      agents: [
        {
          id: "agent_coord",
          workspaceId: "wks_ios",
          provider: "antigravity",
          status: "idle",
          model: "gemini-4-neon",
          title: "iOS 质量问题排查与修复",
          cwd: dir,
          background: false,
          updatedAt: now,
        },
        {
          id: "agent_sibling_running",
          workspaceId: "wks_ios",
          provider: "codex",
          status: "running",
          model: "gpt-6.3-astra",
          title: "修复Plaker启动首帧指标",
          cwd: dir,
          background: false,
          updatedAt: now,
        },
        {
          id: "agent_sibling_idle",
          workspaceId: "wks_ios",
          provider: "codex",
          status: "idle",
          model: "gpt-6.3-astra",
          title: "修复看板口径总结",
          cwd: dir,
          background: false,
          updatedAt: now,
        },
      ],
    });

    const service = createService();
    await service.setHubEnabled(paseo, {
      workspaceId: "wks_ios",
      enabled: true,
      prefix: "IOS",
      coordinatorAgentId: "agent_coord",
    });

    // 为两个兄弟对话绑定进行中任务，再由主对话串行创建 3 个未绑子对话的任务
    await service.createTask(
      paseo,
      {
        workspaceId: "wks_ios",
        title: "MR 8741529 待评审合入",
        status: "in_progress",
      },
      "agent_coord",
    );
    const knTask = await service.createTask(
      paseo,
      {
        workspaceId: "wks_ios",
        title: "K/N GC WatchDog 合并挂观察",
        status: "in_progress",
      },
      "agent_coord",
    );
    const verifyTask = await service.createTask(
      paseo,
      {
        workspaceId: "wks_ios",
        title: "1.3.5 放量验收",
        status: "todo",
      },
      "agent_coord",
    );

    const hooks = new Map<
      string,
      (payload: unknown, ctx: { paseo: PaseoApi }) => Promise<unknown>
    >();
    attachHubHooks(
      {
        addHook(
          name: string,
          fn: (payload: unknown, ctx: { paseo: PaseoApi }) => Promise<unknown>,
        ) {
          hooks.set(name, fn);
          return () => hooks.delete(name);
        },
      } as unknown as Parameters<typeof attachHubHooks>[0],
      service,
    );

    const openRes = (await hooks.get("agent.open.before")!(
      {
        request: {
          agentId: "agent_coord",
          workspaceId: "wks_ios",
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
    };

    const updateTool = openRes.tools.find((t) => t.name === "hub_update_task")!;
    const toolCtx = {
      agent: { id: "agent_coord", workspaceId: "wks_ios", title: "iOS 质量问题排查与修复" },
      paseo,
    };

    // 1. 切去做 verifyTask 时，返回顺带提醒未绑子对话的悬空 in_progress 任务，但绝不误报另两个兄弟对话的任务
    const startVerify = await updateTool.execute(
      { task: verifyTask.code, status: "in_progress", update: "开始核查 1.3.5 放量" },
      toolCtx,
    );
    expect(startVerify.text).toContain("还有无子对话运行但仍为「进行中」的任务");
    expect(startVerify.text).toContain("MR 8741529 待评审合入");
    expect(startVerify.text).toContain("K/N GC WatchDog");
    expect(startVerify.text).not.toContain("修复Plaker启动首帧指标");
    expect(startVerify.text).not.toContain("修复看板口径总结");

    // 2. 把前两项改入 watching（观察中）并写明回查条件；再收口 verifyTask 为 done，应不再有悬空提示
    const snapBeforeWatch = await service.buildSnapshot(paseo, "wks_ios", { readOnly: true });
    const mrTask = snapBeforeWatch.tasks.find((t) => t.title.includes("MR 8741529"))!;
    await updateTool.execute(
      {
        task: mrTask.code,
        status: "watching",
        blockerNote: "等 BITS 评审合入 release-1.4.0 后复查",
      },
      toolCtx,
    );
    await updateTool.execute(
      {
        task: knTask.code,
        status: "watching",
        blockerNote: "等 Compose 同学反馈后下版本压测 CMS",
      },
      toolCtx,
    );
    const finishVerify = await updateTool.execute(
      { task: verifyTask.code, status: "done", update: "1.3.5 放量验收零复现" },
      toolCtx,
    );
    expect(finishVerify.text).not.toContain("还有无子对话运行但仍为「进行中」的任务");

    // 3. 兄弟对话全部归档后，仅剩 watching + done：徽标应为低打扰 muted 且展示「2 观察中」，不计入 activeTotal
    await service.handleAgentArchiveAfter(paseo, {
      id: "agent_sibling_running",
      workspaceId: "wks_ios",
      background: false,
    });
    await service.handleAgentArchiveAfter(paseo, {
      id: "agent_sibling_idle",
      workspaceId: "wks_ios",
      background: false,
    });

    const snap = await service.buildSnapshot(paseo, "wks_ios");
    expect(snap.summary.watchingCount).toBe(2);
    expect(snap.summary.activeTotal).toBe(0);
    expect(snap.summary.compactLabel).toBe("2 观察中");
    expect(snap.summary.tone).toBe("muted");

    // 4. <system-reminder> 将观察中任务折叠成单行低打扰摘要，不混入「未完成任务」
    const reminder = await service.buildIncrementalPromptReminder(paseo, {
      workspaceId: "wks_ios",
      agentId: "agent_coord",
    });
    expect(reminder).toContain("观察中任务：2 条");
    expect(reminder).not.toContain("未完成任务：");
    expect(reminder).toContain("watching");

    // 5. 观察中任务点「复查」（advanceTask）恢复为 in_progress 并生成复查提示词
    const recheck = await service.advanceTask(paseo, {
      workspaceId: "wks_ios",
      taskId: knTask.taskId,
      agentId: "agent_coord",
    });
    expect(recheck.promptText).toContain("开始复查");
    expect(recheck.promptText).toContain("等 Compose 同学反馈后下版本压测 CMS");
    expect(recheck.snapshot.tasks.find((t) => t.id === knTask.taskId)?.status).toBe("in_progress");

    // 6. 对话归档不会把显式标为 watching 的任务强行覆盖为 done
    await service.updateTask(
      paseo,
      { workspaceId: "wks_ios", taskId: mrTask.id, status: "watching" },
      "agent_coord",
    );
    await service.assignTaskAgent(
      paseo,
      { workspaceId: "wks_ios", taskId: mrTask.id, agentId: "agent_sibling_idle" },
      "agent_coord",
    );
    await service.handleAgentArchiveAfter(paseo, {
      id: "agent_sibling_idle",
      workspaceId: "wks_ios",
      background: false,
    });
    const afterArchive = await service.buildSnapshot(paseo, "wks_ios", { readOnly: true });
    expect(afterArchive.tasks.find((t) => t.id === mrTask.id)?.status).toBe("watching");
  });

  test("injects concise todo routing prompt and lazily initializes personal todo board when calling hub_propose_tasks or hub_create_task directly", async () => {
    const dirA = await mkdtemp(path.join(os.tmpdir(), "paseo-hub-auto-todo-a-"));
    const dirB = await mkdtemp(path.join(os.tmpdir(), "paseo-hub-auto-todo-b-"));
    tempDirs.push(dirA, dirB);

    const now = new Date().toISOString();
    const paseo = createMockPaseoApi({
      workspaces: [
        {
          id: "wks_fresh",
          projectId: "proj_kmp",
          projectDisplayName: "Plaker KMP",
          workspaceDirectory: dirA,
          title: "fmkit E2E 调研",
          branch: null,
        },
        {
          id: "wks_multi",
          projectId: "proj_kmp",
          projectDisplayName: "Plaker KMP",
          workspaceDirectory: dirB,
          title: "多工作项共享区",
          branch: null,
        },
      ],
      agents: [
        {
          id: "agent_fresh",
          workspaceId: "wks_fresh",
          provider: "antigravity",
          status: "running",
          model: "gemini-4-neon",
          title: "fmkit端到端AI实践分享",
          cwd: dirA,
          background: false,
          updatedAt: now,
        },
        {
          id: "agent_other_hub",
          workspaceId: "wks_multi",
          provider: "codex",
          status: "idle",
          model: "gpt-6.3-astra",
          title: "质量专项主对话",
          cwd: dirB,
          background: false,
          updatedAt: now,
        },
        {
          id: "agent_independent",
          workspaceId: "wks_multi",
          provider: "antigravity",
          status: "running",
          model: "gemini-4-neon",
          title: "独立待办探索对话",
          cwd: dirB,
          background: false,
          updatedAt: now,
        },
      ],
    });

    const service = createService();
    const activations: Array<{ hubId: string; enabled: boolean }> = [];
    service.onActivation((ev) => activations.push({ hubId: ev.hubId, enabled: ev.enabled }));

    const hooks = new Map<
      string,
      (payload: unknown, ctx: { paseo: PaseoApi }) => Promise<unknown>
    >();
    attachHubHooks(
      {
        addHook(
          name: string,
          fn: (payload: unknown, ctx: { paseo: PaseoApi }) => Promise<unknown>,
        ) {
          hooks.set(name, fn);
          return () => hooks.delete(name);
        },
      } as unknown as Parameters<typeof attachHubHooks>[0],
      service,
    );

    const openHook = hooks.get("agent.open.before")!;
    const openRes = (await openHook(
      {
        request: {
          agentId: "agent_fresh",
          workspaceId: "wks_fresh",
          background: false,
          purpose: "interactive",
          capabilities: { appendSystemPrompt: true },
          labels: {},
          metadata: {},
          tools: [],
          appendSystemPrompt: [TODO_ROUTING_SYSTEM_INSTRUCTIONS],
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

    // 已存在时不重复追加，且路由口径遵循「除非用户明确指定了其他方式」
    expect(TODO_ROUTING_SYSTEM_INSTRUCTIONS).toContain("除非用户明确指定了其他方式");
    expect(openRes.appendSystemPrompt).toEqual([TODO_ROUTING_SYSTEM_INSTRUCTIONS]);

    const proposeTool = openRes.tools.find((t) => t.name === "hub_propose_tasks")!;
    const createTool = openRes.tools.find((t) => t.name === "hub_create_task")!;

    // 1. 普通对话直接调用 hub_propose_tasks：仅初始化该对话专属的单对话待办账本（mode="todo"），不开启多对话工作项
    const proposeRes = await proposeTool.execute(
      {
        items: [
          { title: "接入常驻长连接快采", note: "把控件树采集降到百毫秒内" },
          { title: "评估 AppBridge 白盒通道" },
        ],
      },
      {
        agent: { id: "agent_fresh", workspaceId: "wks_fresh", title: "fmkit端到端AI实践分享" },
        paseo,
      },
    );
    expect(proposeRes.isError).toBeUndefined();
    const proposePayload = JSON.parse(proposeRes.text) as {
      kind: string;
      proposalId: string;
      workspaceId: string;
      items: Array<{ title: string }>;
      autoEnabledHub?: { hubId: string; title: string; mode: string };
    };
    expect(proposePayload.kind).toBe("workspace-hub.proposal");
    expect(proposePayload.items).toHaveLength(2);
    expect(proposePayload.autoEnabledHub).toEqual({
      hubId: "todo_agent_fresh",
      title: "当前对话待办",
      mode: "agent_todo",
    });
    expect(await service.listHubs()).toEqual([]);

    // 2. 多工作项共享区已有独立工作项 hub_existing，另一无关对话直接调 hub_create_task 记普通待办：
    // 落到个人 todo_agent_independent，不开启新 Hub，也不污染已有「质量专项」
    const existingHub = await service.createHub(paseo, {
      title: "质量专项",
      homeWorkspaceId: "wks_multi",
      initialAgentId: "agent_other_hub",
      setAsCoordinator: true,
    });
    const directCreateRes = await createTool.execute(
      { title: "调研 AppBridge 接入成本", status: "todo" },
      {
        agent: { id: "agent_independent", workspaceId: "wks_multi", title: "独立待办探索对话" },
        paseo,
      },
    );
    expect(directCreateRes.isError).toBeUndefined();
    const createPayload = JSON.parse(directCreateRes.text) as {
      ok: boolean;
      code: string;
      autoEnabledHub?: {
        hubId: string;
        title: string;
        mode: string;
      };
    };
    expect(createPayload.ok).toBe(true);
    expect(createPayload.code).toBe("T1");
    expect(createPayload.autoEnabledHub).toEqual({
      hubId: "todo_agent_independent",
      title: "当前对话待办",
      mode: "agent_todo",
    });
    expect(activations.some((a) => a.hubId === "todo_agent_independent" && a.enabled)).toBe(true);

    // 确认已有「质量专项」未被污染，且 listHubs() 仍只包含多对话工作项「质量专项」
    const existingAfter = await service.buildSnapshot(paseo, "wks_multi", {
      hubId: existingHub.hubId,
      readOnly: true,
    });
    expect(existingAfter.tasks.some((t) => t.title.includes("AppBridge"))).toBe(false);
    expect((await service.listHubs()).map((h) => h.hubId)).toEqual([existingHub.hubId]);
  });

  test("decouples single-conversation personal todos from multi-conversation hubs with isolated prompts and sidebar badges", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "paseo-hub-personal-todo-"));
    tempDirs.push(dir);

    const now = new Date().toISOString();
    const paseo = createMockPaseoApi({
      workspaces: [
        {
          id: "wks_solo",
          projectId: "proj_solo",
          projectDisplayName: "Solo",
          workspaceDirectory: dir,
          title: "普通工作空间",
          branch: null,
        },
      ],
      agents: [
        {
          id: "agent_solo_a",
          workspaceId: "wks_solo",
          provider: "antigravity",
          status: "running",
          model: "gemini-4-neon",
          title: "排查首帧耗时",
          cwd: dir,
          background: false,
          updatedAt: now,
        },
        {
          id: "agent_solo_b",
          workspaceId: "wks_solo",
          provider: "codex",
          status: "idle",
          model: "gpt-6.3-astra",
          title: "同区无关答疑",
          cwd: dir,
          background: false,
          updatedAt: now,
        },
      ],
    });

    const service = createService();
    const hooks = new Map<
      string,
      (payload: unknown, ctx: { paseo: PaseoApi }) => Promise<unknown>
    >();
    attachHubHooks(
      {
        addHook(
          name: string,
          fn: (payload: unknown, ctx: { paseo: PaseoApi }) => Promise<unknown>,
        ) {
          hooks.set(name, fn);
          return () => hooks.delete(name);
        },
      } as unknown as Parameters<typeof attachHubHooks>[0],
      service,
    );

    // 1. 0 待办时：零落盘、零提示词注入、侧边栏与胶囊 badge 为 null，快照标明 mode="todo"
    const emptySnap = await service.buildSnapshot(paseo, "wks_solo", { agentId: "agent_solo_a" });
    expect(emptySnap.enabled).toBe(false);
    expect(emptySnap.mode).toBe("todo");
    expect(emptySnap.ownerAgentId).toBe("agent_solo_a");
    expect(await service.getBadge(paseo, "wks_solo", "agent_solo_a")).toBeNull();
    expect(await service.getBadge(paseo, "wks_solo")).toBeNull();
    expect(
      await service.buildIncrementalPromptReminder(paseo, {
        workspaceId: "wks_solo",
        agentId: "agent_solo_a",
      }),
    ).toBeNull();

    // 2. 通过 UI 快捷新建单对话待办（直接传 workspaceId + agentId）：自动创建 todo_agent_solo_a
    const created = await service.createTask(paseo, {
      workspaceId: "wks_solo",
      title: "补充首帧埋点耗时统计",
      status: "todo",
      agentId: "agent_solo_a",
    });
    expect(created.code).toBe("T1");
    expect(created.snapshot.enabled).toBe(true);
    expect(created.snapshot.mode).toBe("todo");
    expect(created.snapshot.ownerAgentId).toBe("agent_solo_a");
    expect(created.snapshot.tasks).toHaveLength(1);
    expect(await service.listHubs()).toEqual([]);

    // 3. 胶囊 badge 与左侧工作空间行 badge 均展示该待办，同区无关对话完全隔离
    const agentBadge = await service.getBadge(paseo, "wks_solo", "agent_solo_a");
    expect(agentBadge?.mode).toBe("todo");
    expect(agentBadge?.badgeKind).toBe("todo");
    expect(agentBadge?.todoCount).toBe(1);

    const sidebarBadge = await service.getBadge(paseo, "wks_solo");
    expect(sidebarBadge?.mode).toBe("todo");
    expect(sidebarBadge?.badgeKind).toBe("todo");
    expect(sidebarBadge?.todoCount).toBe(1);
    expect(sidebarBadge?.compactLabel).toContain("1 待推进");

    const siblingSnap = await service.buildSnapshot(paseo, "wks_solo", { agentId: "agent_solo_b" });
    expect(siblingSnap.enabled).toBe(false);
    expect(siblingSnap.tasks).toEqual([]);
    expect(await service.getBadge(paseo, "wks_solo", "agent_solo_b")).toBeNull();
    expect(
      await service.buildIncrementalPromptReminder(paseo, {
        workspaceId: "wks_solo",
        agentId: "agent_solo_b",
      }),
    ).toBeNull();

    // 4. 仅给归属对话注入极简 [当前对话待办] 提醒，不注入主对话指令与概览字段
    const reminder = await service.buildIncrementalPromptReminder(paseo, {
      workspaceId: "wks_solo",
      agentId: "agent_solo_a",
    });
    expect(reminder).toContain("[当前对话待办 · rev");
    expect(reminder).toContain("[T1] 补充首帧埋点耗时统计");
    expect(reminder).not.toContain("主对话");
    expect(reminder).not.toContain("概览：");

    const openRes = (await hooks.get("agent.open.before")!(
      {
        request: {
          agentId: "agent_solo_a",
          workspaceId: "wks_solo",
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
    expect(openRes.appendSystemPrompt).toEqual([TODO_ROUTING_SYSTEM_INSTRUCTIONS]);
    expect(openRes.appendSystemPrompt).not.toContain(COORDINATOR_SYSTEM_INSTRUCTIONS);

    // 5. todo 模式下调用仅限多对话工作项的 hub_update_task 字段会明确拒绝
    const updateTool = openRes.tools.find((t) => t.name === "hub_update_task")!;
    const badMeta = await updateTool.execute(
      { addConstraint: "禁止修改公共接口" },
      { agent: { id: "agent_solo_a", workspaceId: "wks_solo", title: "排查首帧耗时" }, paseo },
    );
    expect(badMeta.isError).toBe(true);
    expect(badMeta.text).toContain("hub_enable");

    // 6. 原生子对话不会被吸入单对话待办账本
    await service.handleAgentCreateAfter(paseo, {
      id: "agent_native_child",
      workspaceId: "wks_solo",
      background: false,
      title: "原生子对话",
      labels: { "paseo.parent_agent_id": "agent_solo_a" },
    });
    const afterChild = await service.buildSnapshot(paseo, "wks_solo", { agentId: "agent_solo_a" });
    expect(afterChild.tasks).toHaveLength(1);

    // 7. 全部完成后左侧边栏徽章清空；删除最后一条后不误标 dismissed，可立刻再新建
    await service.updateTask(paseo, {
      workspaceId: created.snapshot.hubId,
      taskId: created.taskId,
      status: "done",
    });
    expect(await service.getBadge(paseo, "wks_solo")).toBeNull();

    await service.deleteTask(paseo, {
      workspaceId: created.snapshot.hubId,
      taskId: created.taskId,
    });
    const recreated = await service.createTask(paseo, {
      workspaceId: "wks_solo",
      title: "补一条新的单对话待办",
      status: "in_progress",
      agentId: "agent_solo_a",
    });
    expect(recreated.snapshot.mode).toBe("todo");
    expect((await service.getBadge(paseo, "wks_solo"))?.inProgressCount).toBe(1);

    // 8. 归档该普通对话后，左侧边栏徽章自动清空
    const rawAgents = (await paseo.agents.list({ scope: "active" })).entries;
    const soloEntry = rawAgents.find((e) => e.agent.id === "agent_solo_a");
    if (soloEntry) {
      // 从模拟活跃列表移除模拟归档态
      const origAgentsList = paseo.agents.list;
      paseo.agents.list = async (opts) => {
        const res = await origAgentsList(opts);
        return {
          ...res,
          entries: res.entries.filter((e) => e.agent.id !== "agent_solo_a"),
        };
      };
    }
    await service.handleAgentArchiveAfter(paseo, {
      id: "agent_solo_a",
      workspaceId: "wks_solo",
      background: false,
    });
    expect(await service.getBadge(paseo, "wks_solo")).toBeNull();
  });

  test("migrates personal todos and proposals seamlessly into target Hub on joinHub/createHub/setHubEnabled without double counting", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "paseo-hub-migrate-todo-"));
    tempDirs.push(dir);

    const now = new Date().toISOString();
    const paseo = createMockPaseoApi({
      workspaces: [
        {
          id: "wks_mig",
          projectId: "proj_mig",
          projectDisplayName: "Migrate",
          workspaceDirectory: dir,
          title: "升级迁移工作空间",
          branch: null,
        },
      ],
      agents: [
        {
          id: "agent_hub_lead",
          workspaceId: "wks_mig",
          provider: "codex",
          status: "running",
          model: "gpt-6.3-astra",
          title: "已有工作项主对话",
          cwd: dir,
          background: false,
          updatedAt: now,
        },
        {
          id: "agent_todo_user",
          workspaceId: "wks_mig",
          provider: "antigravity",
          status: "running",
          model: "gemini-4-neon",
          title: "先记待办再升级",
          cwd: dir,
          background: false,
          updatedAt: now,
        },
        {
          id: "agent_solo_stay",
          workspaceId: "wks_mig",
          provider: "claude",
          status: "idle",
          model: "sonnet",
          title: "保持独立的普通对话",
          cwd: dir,
          background: false,
          updatedAt: now,
        },
      ],
    });

    const service = createService();

    // 1. 同工作区已存在一个独立工作项（已占 T1）
    const existingHub = await service.createHub(paseo, {
      title: "性能优化专项",
      homeWorkspaceId: "wks_mig",
      initialAgentId: "agent_hub_lead",
      setAsCoordinator: true,
    });
    await service.createTask(paseo, {
      workspaceId: existingHub.hubId,
      title: "已有任务一",
      status: "in_progress",
      agentId: "agent_hub_lead",
    });

    // 2. agent_todo_user 在未加入工作项时，创建父待办 T1、子待办 T1.1 及候选待办卡片
    const parentTodo = await service.createTask(paseo, {
      workspaceId: "wks_mig",
      title: "梳理慢查询列表",
      status: "todo",
      agentId: "agent_todo_user",
    });
    const subTodo = await service.createTask(paseo, {
      workspaceId: parentTodo.snapshot.hubId,
      title: "导出 Top10 SQL",
      parentTaskId: parentTodo.taskId,
      status: "todo",
      agentId: "agent_todo_user",
    });
    expect(subTodo.code).toBe("T1.1");

    const proposal = await service.proposeTasks(paseo, {
      workspaceId: parentTodo.snapshot.hubId,
      agentId: "agent_todo_user",
      items: [{ title: "补齐索引覆盖测试" }, { title: "观察线上回落趋势" }],
    });
    await service.acceptProposedTasks(paseo, {
      workspaceId: proposal.workspaceId,
      proposalId: proposal.id,
      itemIds: [proposal.items[0]!.id],
      agentId: "agent_todo_user",
    });

    // 3. agent_solo_stay 也在同一工作区记了一条独立待办（不应污染 existingHub）
    const stayTodo = await service.createTask(paseo, {
      workspaceId: "wks_mig",
      title: "临时核对配置项",
      status: "todo",
      agentId: "agent_solo_stay",
    });
    expect(stayTodo.snapshot.mode).toBe("todo");
    expect(stayTodo.snapshot.hubId).toBe("todo_agent_solo_stay");

    // 4. agent_todo_user 加入 existingHub：原有父子待办与候选卡片平滑迁移且重编号不冲突
    const joined = await service.joinHub(paseo, {
      hubId: existingHub.hubId,
      agentId: "agent_todo_user",
      workspaceId: "wks_mig",
    });
    expect(joined.mode).toBe("hub");
    const migratedParent = joined.tasks.find((t) => t.title === "梳理慢查询列表")!;
    const migratedSub = joined.tasks.find((t) => t.title === "导出 Top10 SQL")!;
    const migratedAccepted = joined.tasks.find((t) => t.title === "补齐索引覆盖测试")!;
    expect(migratedParent).toBeDefined();
    expect(migratedParent.code).not.toBe("T1");
    expect(migratedSub.parentTaskId).toBe(migratedParent.id);
    expect(migratedSub.code).toBe(`${migratedParent.code}.1`);
    expect(migratedAccepted).toBeDefined();

    // 旧的 todo_agent_todo_user 查询自动路由到已迁移的目标 Hub，且已接受编码同步重映射
    const legacyCardSnap = await service.buildSnapshot(paseo, proposal.workspaceId);
    expect(legacyCardSnap.hubId).toBe(existingHub.hubId);
    const migratedProposal = legacyCardSnap.proposals.find((p) => p.id === proposal.id)!;
    expect(migratedProposal.createdTaskCodes[proposal.items[0]!.id]).toBe(migratedAccepted.code);

    // 未勾选的第二项仍可通过原 proposal.workspaceId 正常加入目标 Hub
    const secondAccept = await service.acceptProposedTasks(paseo, {
      workspaceId: proposal.workspaceId,
      proposalId: proposal.id,
      itemIds: [proposal.items[1]!.id],
      agentId: "agent_todo_user",
    });
    expect(secondAccept.createdCodes).toHaveLength(1);
    expect(secondAccept.snapshot.hubId).toBe(existingHub.hubId);
    expect(secondAccept.snapshot.tasks.some((t) => t.title === "观察线上回落趋势")).toBe(true);

    // 5. 侧边栏徽章不重复计数：existingHub 含 1 进行中 + 4 待推进，agent_solo_stay 含 1 待推进 -> 共 1 进行中 + 5 待推进
    const sidebarAfterJoin = await service.getBadge(paseo, "wks_mig");
    expect(sidebarAfterJoin?.inProgressCount).toBe(1);
    expect(sidebarAfterJoin?.todoCount).toBe(5);

    // 6. agent_solo_stay 通过 createHub 升级为独立工作项：个人待办平滑带入且与 existingHub 隔离
    const upgraded = await service.createHub(paseo, {
      title: "配置治理专项",
      homeWorkspaceId: "wks_mig",
      initialAgentId: "agent_solo_stay",
    });
    expect(upgraded.mode).toBe("hub");
    expect(upgraded.tasks.some((t) => t.title === "临时核对配置项")).toBe(true);
    expect(upgraded.tasks.some((t) => t.title === "梳理慢查询列表")).toBe(false);
  });

  test("createTask, assignTaskAgent, and joinHub never reload idle agents and skip redundant leading snapshot", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "paseo-hub-fast-create-"));
    tempDirs.push(dir);

    const reloaded: string[] = [];
    const now = new Date().toISOString();
    const paseo = createMockPaseoApi({
      workspaces: [
        {
          id: "wks_fast",
          projectId: "proj_fast",
          projectDisplayName: "Fast",
          workspaceDirectory: dir,
          title: "快速创建验证",
          branch: null,
        },
      ],
      agents: [
        {
          id: "agent_idle_long",
          workspaceId: "wks_fast",
          provider: "antigravity",
          status: "idle",
          model: "gemini-4-neon",
          title: "长历史空闲对话",
          cwd: dir,
          background: false,
          updatedAt: now,
        },
      ],
      onReloadAgent: (id) => reloaded.push(id),
    });

    const service = createService();
    await service.setHubEnabled(paseo, {
      workspaceId: "wks_fast",
      enabled: true,
      initialAgentId: "agent_idle_long",
    });

    // 统计 createTask 过程中 workspaces.list() 调用次数（只应在最后构建返回快照时调用 1 次）
    let wsListCalls = 0;
    const origList = paseo.workspaces.list;
    paseo.workspaces.list = async () => {
      wsListCalls += 1;
      return origList();
    };

    const created = await service.createTask(paseo, {
      workspaceId: "wks_fast",
      title: "飞书文档想办法实时同步",
      status: "todo",
      agentId: "agent_idle_long",
    });

    expect(created.code).toBe("T2");
    expect(reloaded).toEqual([]);
    expect(wsListCalls).toBe(1);

    await service.assignTaskAgent(paseo, {
      workspaceId: "wks_fast",
      taskId: created.taskId,
      agentId: "agent_idle_long",
    });
    expect(reloaded).toEqual([]);

    await service.joinHub(paseo, {
      hubId: "wks_fast",
      agentId: "agent_idle_long",
      workspaceId: "wks_fast",
    });
    expect(reloaded).toEqual([]);
  });
});
