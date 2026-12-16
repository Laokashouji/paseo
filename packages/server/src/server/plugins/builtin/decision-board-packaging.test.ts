import { cp, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import type { AgentPromptInput } from "../../agent/agent-sdk-types.js";
import { DaemonClient } from "../../test-utils/daemon-client.js";
import { createTestAgentClients } from "../../test-utils/fake-agent-client.js";
import { createTestPaseoDaemon } from "../../test-utils/paseo-daemon.js";
import { compilePlugin } from "../compiler.js";
import { BuiltinPluginLoader, resolveBuiltinPluginsRoot } from "./index.js";

const tempRoots: string[] = [];

afterEach(async () => {
  await Promise.all(tempRoots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function copyIsolatedDecisionBoardPlugin(): Promise<{
  builtinRoot: string;
  pluginDir: string;
}> {
  const sourceDir = path.join(resolveBuiltinPluginsRoot(), "decision-board");
  const isolatedRoot = await mkdtemp(path.join(os.tmpdir(), "paseo-packaged-decision-board-"));
  tempRoots.push(isolatedRoot);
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
  const stateDir = await mkdtemp(path.join(os.tmpdir(), "paseo-decision-e2e-state-"));
  const workDir = await mkdtemp(path.join(os.tmpdir(), "paseo-decision-e2e-cwd-"));
  tempRoots.push(stateDir, workDir);

  const prevStateDir = process.env.PASEO_DECISION_BOARD_DIR;
  process.env.PASEO_DECISION_BOARD_DIR = stateDir;

  const receivedPrompts: AgentPromptInput[] = [];
  const daemon = await createTestPaseoDaemon({
    daemonVersion: "0.21.510",
    pluginsEnabled: false,
    builtinPlugins: new BuiltinPluginLoader(builtinRoot, ["decision-board"]),
    agentClients: createTestAgentClients({
      onStartTurn(prompt, config) {
        if (config.title === "decision-board-e2e-agent") {
          receivedPrompts.push(prompt);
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

    // 1. 决策卡为空时零注入
    await client.sendMessage(agent.id, "空卡片普通对话");
    await client.waitForFinish(agent.id, 10_000);
    expect(receivedPrompts).toHaveLength(1);
    expect(promptToStrings(receivedPrompts[0]!).join("\n")).not.toContain("<system-reminder>");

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

    // 3. 通过插件 RPC 读取快照
    const snap = (await client.invokePluginRpc("decision-board", "decision.get_board", {
      agentId: agent.id,
    })) as { pendingCount: number; items: Array<{ id: string; revision: number }> };
    expect(snap.pendingCount).toBe(1);
    expect(snap.items[0]?.id).toBe("release-foundation");

    // 4. 活跃决策项存在时，下一轮发消息模型收到隐藏提醒，人类时间线无泄露
    await client.sendMessage(agent.id, "查一下当前状态");
    await client.waitForFinish(agent.id, 10_000);
    expect(receivedPrompts).toHaveLength(2);
    const secondPrompt = promptToStrings(receivedPrompts[1]!).join("\n");
    expect(secondPrompt).toContain("<system-reminder>");
    expect(secondPrompt).toContain("[release-foundation]");

    // 5. 通过 decision.submit RPC 提交决策，真实把消息发给 Agent 并将条目标记为 submitted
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

    await client.waitForFinish(agent.id, 10_000);
    expect(receivedPrompts).toHaveLength(3);
    expect(promptToStrings(receivedPrompts[2]!).join("\n")).toContain(
      "[release-foundation] 公共底座预发发版 → 立即发版",
    );

    const timeline = await client.fetchAgentTimeline(agent.id, { direction: "tail", limit: 20 });
    const userMessages = timeline.entries
      .filter((entry) => entry.item.type === "user_message")
      .map((entry) => (entry.item.type === "user_message" ? entry.item.text : ""));
    expect(userMessages.some((text) => text.includes("<system-reminder>"))).toBe(false);
    expect(userMessages.some((text) => text.includes("[release-foundation]"))).toBe(true);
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
