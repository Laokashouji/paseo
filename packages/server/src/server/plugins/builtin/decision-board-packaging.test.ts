import { cp } from "node:fs/promises";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { createTempDir } from "../../../test-utils/temp-dir.js";
import type { AgentPromptInput } from "../../agent/agent-sdk-types.js";
import { DaemonClient } from "../../test-utils/daemon-client.js";
import { createTestAgentClients } from "../../test-utils/fake-agent-client.js";
import { createTestPaseoDaemon } from "../../test-utils/paseo-daemon.js";
import { compilePlugin } from "../compiler.js";
import { BuiltinPluginLoader, resolveBuiltinPluginsRoot } from "./index.js";

async function copyIsolatedDecisionBoardPlugin(): Promise<{
  builtinRoot: string;
  pluginDir: string;
}> {
  const sourceDir = path.join(resolveBuiltinPluginsRoot(), "decision-board");
  const isolatedRoot = await createTempDir("paseo-packaged-decision-board-");

  const builtinRoot = path.join(isolatedRoot, "builtin-plugins");
  const pluginDir = path.join(builtinRoot, "decision-board");

  await cp(sourceDir, pluginDir, {
    recursive: true,
    filter: (source) =>
      !source.split(path.sep).some((segment) => segment === "node_modules" || segment === "test") &&
      !/\.(test|spec)\.[cm]?[jt]sx?$/.test(source) &&
      !source.endsWith(".tsbuildinfo"),
  });

  return { builtinRoot, pluginDir };
}

function promptToStrings(prompt: AgentPromptInput): string[] {
  if (typeof prompt === "string") return [prompt];
  return prompt.filter((b) => b.type === "text").map((b) => b.text);
}

test("decision-board compiles outside the monorepo without ancestor node_modules (packaged desktop layout)", async () => {
  const { pluginDir } = await copyIsolatedDecisionBoardPlugin();

  const bundles = await compilePlugin({
    server: path.join(pluginDir, "index.server.ts"),
    client: path.join(pluginDir, "index.client.tsx"),
  });

  expect(bundles.serverBundle).toBeTruthy();
  expect(bundles.clientBundle).toBeTruthy();
});

test("decision-board registers MCP tools, skips reminder when empty, injects hidden reminder when active, and delivers submitted choices", async () => {
  const { builtinRoot } = await copyIsolatedDecisionBoardPlugin();
  const stateDir = await createTempDir("paseo-decision-e2e-state-");
  const workDir = await createTempDir("paseo-decision-e2e-cwd-");

  const prevStateDir = process.env.PASEO_DECISION_BOARD_DIR;
  process.env.PASEO_DECISION_BOARD_DIR = stateDir;

  const receivedPrompts: AgentPromptInput[] = [];
  const receivedSystemPrompts: Array<string | undefined> = [];
  let releaseSubmittedTurn: (() => void) | null = null;
  const submittedTurnGate = new Promise<void>((resolve) => {
    releaseSubmittedTurn = resolve;
  });
  const daemon = await createTestPaseoDaemon({
    daemonVersion: "0.21.510",
    pluginsEnabled: false,
    builtinPlugins: new BuiltinPluginLoader(builtinRoot, ["decision-board"]),
    agentClients: createTestAgentClients({
      onStartTurn(prompt, config) {
        if (config.title === "decision-board-e2e-agent") {
          receivedPrompts.push(prompt);
          receivedSystemPrompts.push(config.pluginAppendSystemPrompt?.join("\n"));
        }
      },
      async beforeTurnComplete(prompt) {
        if (promptToStrings(prompt).join("\n").includes("已通过决策卡提交")) {
          await submittedTurnGate;
        }
      },
    }),
  });
  const client = new DaemonClient({
    url: `ws://127.0.0.1:${daemon.port}/ws`,
    appVersion: "0.21.510",
  });

  try {
    await client.connect();
    await client.fetchAgents({ subscribe: {} });

    const catalog = await client.getPluginCatalog();
    const plugin = catalog.find((entry) => entry.id === "decision-board");
    expect(plugin?.clientBundle).toBeTruthy();

    const createdWs = await client.createWorkspace({
      source: { kind: "directory", path: workDir },
      title: "决策卡验收",
    });
    const agent = await client.createAgent({
      provider: "claude",
      cwd: workDir,
      workspaceId: createdWs.workspace!.id,
      title: "decision-board-e2e-agent",
    });

    // 1. 决策卡为空时零轮次 reminder 注入，但系统提示词已携带决策卡默认路由指引
    await client.sendMessage(agent.id, "空卡片普通对话");
    await client.waitForFinish(agent.id, 10_000);
    expect(receivedPrompts).toHaveLength(1);
    expect(promptToStrings(receivedPrompts[0]!).join("\n")).not.toContain("<system-reminder>");
    expect(receivedSystemPrompts[0]).toContain("decision_upsert");
    expect(receivedSystemPrompts[0]).toContain("decision_remove");
    expect(receivedSystemPrompts[0]).toContain("底部常驻决策卡");

    // 2. 通过 Agent 工具路径写入待决策项（模拟真实 Agent 调用 decision_upsert）
    const { DecisionBoardService } =
      await import("../../../../../../plugins/decision-board/server/decision-service.js");
    const helperService = new DecisionBoardService();
    await helperService.upsertDecision(agent.id, {
      id: "release-foundation",
      title: "公共底座预发发版",
      summary: "4 个 PR 已在 staging 自检通过",
      priority: "urgent",
      options: [
        { value: "ship", label: "立即发版", recommended: true },
        { value: "defer", label: "暂缓" },
      ],
    });

    // 3. 通过插件 RPC 读取单对话快照与工作区汇总，并订阅工作区实时汇总流
    const wsId = createdWs.workspace!.id;
    const snap = (await client.invokePluginRpc("decision-board", "decision.get_board", {
      agentId: agent.id,
    })) as { pendingCount: number; items: Array<{ id: string; revision: number }> };
    expect(snap.pendingCount).toBe(1);
    expect(snap.items[0]?.id).toBe("release-foundation");

    const wsSummaryRpc = (await client.invokePluginRpc(
      "decision-board",
      "decision.get_workspace_summaries",
      {},
    )) as {
      workspaces: Record<
        string,
        {
          workspaceId: string;
          pendingCount: number;
          urgentCount: number;
          submittedCount: number;
          activeAgentCount: number;
        }
      >;
    };
    expect(wsSummaryRpc.workspaces[wsId]).toMatchObject({
      workspaceId: wsId,
      pendingCount: 1,
      urgentCount: 1,
      submittedCount: 0,
      activeAgentCount: 1,
    });

    const watchedSummaries: Array<typeof wsSummaryRpc> = [];
    const wsSub = client.observePluginRpc("decision-board", "decision.watch_workspaces", {});
    wsSub.subscribe({
      snapshot: () => undefined,
      update: (message) => {
        if (message.type === "plugin.rpc.event") {
          watchedSummaries.push(message.payload.event as typeof wsSummaryRpc);
        }
      },
    });
    await wsSub.ready;
    await vi.waitFor(() => {
      expect(watchedSummaries.at(-1)?.workspaces[wsId]?.pendingCount).toBe(1);
    });

    // 4. 活跃决策项存在时，下一轮发消息模型收到隐藏提醒，人类时间线无泄露
    await client.sendMessage(agent.id, "查一下当前状态");
    await client.waitForFinish(agent.id, 10_000);
    expect(receivedPrompts).toHaveLength(2);
    const secondPrompt = promptToStrings(receivedPrompts[1]!).join("\n");
    expect(secondPrompt).toContain("<system-reminder>");
    expect(secondPrompt).toContain("[release-foundation]");

    // 5. 通过 decision.submit RPC 提交决策，真实把消息发给 Agent 并将条目标记为 submitted，同时实时推送工作区汇总
    const submitRes = (await client.invokePluginRpc("decision-board", "decision.submit", {
      agentId: agent.id,
      selections: [
        {
          itemId: "release-foundation",
          expectedRevision: 1,
          optionValue: "ship",
        },
      ],
    })) as {
      ok: boolean;
      submittedIds: string[];
      snapshot: { pendingCount: number; submittedCount: number };
    };
    expect(submitRes.ok).toBe(true);
    expect(submitRes.submittedIds).toEqual(["release-foundation"]);
    expect(submitRes.snapshot.pendingCount).toBe(0);
    expect(submitRes.snapshot.submittedCount).toBe(1);

    await vi.waitFor(() => {
      expect(watchedSummaries.at(-1)?.workspaces[wsId]).toMatchObject({
        workspaceId: wsId,
        pendingCount: 0,
        urgentCount: 0,
        submittedCount: 1,
        activeAgentCount: 1,
      });
    });

    // 放行本轮回复，agent.turn.after(completed) 应自动清除已提交项并清空侧边栏汇总
    releaseSubmittedTurn!();
    await client.waitForFinish(agent.id, 10_000);
    expect(receivedPrompts).toHaveLength(3);
    expect(promptToStrings(receivedPrompts[2]!).join("\n")).toContain(
      "[release-foundation] 公共底座预发发版 → 立即发版",
    );

    await vi.waitFor(async () => {
      const settledBoard = (await client.invokePluginRpc("decision-board", "decision.get_board", {
        agentId: agent.id,
      })) as { pendingCount: number; submittedCount: number; items: unknown[] };
      expect(settledBoard.pendingCount).toBe(0);
      expect(settledBoard.submittedCount).toBe(0);
      expect(settledBoard.items).toHaveLength(0);
      expect(watchedSummaries.at(-1)?.workspaces[wsId]).toBeUndefined();
    });

    const timeline = await client.fetchAgentTimeline(agent.id, { direction: "tail", limit: 20 });
    const userMessages = timeline.entries
      .filter((entry) => entry.item.type === "user_message")
      .map((entry) => (entry.item.type === "user_message" ? entry.item.text : ""));
    expect(userMessages.some((text) => text.includes("<system-reminder>"))).toBe(false);
    expect(userMessages.some((text) => text.includes("[release-foundation]"))).toBe(true);

    // 6. 验证 decision.dismiss 手动移除 RPC 可直接清理卡片与工作区汇总
    await helperService.upsertDecision(agent.id, {
      id: "manual-cleanup",
      title: "手动移除校验",
      summary: "验证用户手动移除按钮对应 RPC",
      options: [{ value: "ok", label: "确认" }],
    });
    const dismissRes = (await client.invokePluginRpc("decision-board", "decision.dismiss", {
      agentId: agent.id,
      ids: ["manual-cleanup"],
    })) as { ok: boolean; removedIds: string[]; snapshot: { items: unknown[] } };
    expect(dismissRes.ok).toBe(true);
    expect(dismissRes.removedIds).toEqual(["manual-cleanup"]);
    expect(dismissRes.snapshot.items).toHaveLength(0);

    // 7. 归档该对话后，agent.archive.after 自动触发侧边栏汇总清零
    await helperService.upsertDecision(agent.id, {
      id: "archive-cleanup",
      title: "归档清理校验",
      summary: "验证归档后侧边栏汇总归零",
      options: [{ value: "ok", label: "确认" }],
    });
    await client.archiveAgent(agent.id);
    await vi.waitFor(() => {
      expect(watchedSummaries.at(-1)?.workspaces[wsId]).toBeUndefined();
    });
    await wsSub.release();
  } finally {
    await client.close();
    await daemon.close();
    if (prevStateDir === undefined) {
      delete process.env.PASEO_DECISION_BOARD_DIR;
    } else {
      process.env.PASEO_DECISION_BOARD_DIR = prevStateDir;
    }
  }
}, 90_000);
