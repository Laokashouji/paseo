import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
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

async function copyIsolatedWorkspaceHubPlugin(): Promise<{
  builtinRoot: string;
  pluginDir: string;
}> {
  const sourceDir = path.join(resolveBuiltinPluginsRoot(), "workspace-hub");
  const isolatedRoot = await mkdtemp(path.join(os.tmpdir(), "paseo-packaged-workspace-hub-"));
  tempRoots.push(isolatedRoot);
  const builtinRoot = path.join(isolatedRoot, "builtin-plugins");
  const pluginDir = path.join(builtinRoot, "workspace-hub");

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

test("workspace-hub compiles outside the monorepo without ancestor node_modules (packaged desktop layout)", async () => {
  const { pluginDir } = await copyIsolatedWorkspaceHubPlugin();

  const bundles = await compilePlugin({
    server: path.join(pluginDir, "index.server.ts"),
    client: path.join(pluginDir, "index.client.tsx"),
  });

  expect(bundles.serverBundle).toBeTruthy();
  expect(bundles.clientBundle).toBeTruthy();
});

test("workspace-hub injects incremental hidden reminders on revision changes and keeps human timeline clean", async () => {
  const { builtinRoot } = await copyIsolatedWorkspaceHubPlugin();
  const stateDir = await mkdtemp(path.join(os.tmpdir(), "paseo-hub-e2e-state-"));
  const workDir = await mkdtemp(path.join(os.tmpdir(), "paseo-hub-e2e-cwd-"));
  tempRoots.push(stateDir, workDir);

  const prevHubDir = process.env.PASEO_WORKSPACE_HUB_DIR;
  process.env.PASEO_WORKSPACE_HUB_DIR = stateDir;

  const receivedPrompts: AgentPromptInput[] = [];
  const daemon = await createTestPaseoDaemon({
    daemonVersion: "0.20.501",
    pluginsEnabled: false,
    builtinPlugins: new BuiltinPluginLoader(builtinRoot, ["workspace-hub"]),
    agentClients: createTestAgentClients({
      onStartTurn(prompt, config) {
        if (config.title === "workspace-hub-e2e-agent") {
          receivedPrompts.push(prompt);
        }
      },
    }),
  });
  const client = new DaemonClient({
    url: `ws://127.0.0.1:${daemon.port}/ws`,
    appVersion: "0.20.501",
  });

  try {
    await client.connect();
    await client.fetchAgents({ subscribe: {} });

    const catalog = await client.getPluginCatalog();
    const hubPlugin = catalog.find((entry) => entry.id === "workspace-hub");
    expect(hubPlugin?.clientBundle).toBeTruthy();

    const createdWs = await client.createWorkspace({
      source: { kind: "directory", path: workDir },
      title: "跨对话协同验收",
    });
    const workspaceId = createdWs.workspace!.id;

    const agent = await client.createAgent({
      provider: "claude",
      cwd: workDir,
      workspaceId,
      title: "workspace-hub-e2e-agent",
    });

    // 1. 未开启任务协同前，发送消息不注入任何隐藏提醒
    await client.sendMessage(agent.id, "开启前普通消息");
    await client.waitForFinish(agent.id, 10_000);
    expect(receivedPrompts).toHaveLength(1);
    expect(promptToStrings(receivedPrompts[0]!).join("\n")).not.toContain("<system-reminder>");

    // 2. 通过插件 RPC 开启任务协同、创建任务与共享约束
    await client.invokePluginRpc("workspace-hub", "hub.set_enabled", {
      workspaceId,
      enabled: true,
      prefix: "HUB",
      goal: "打通跨对话增量同步",
    });
    // 开启后已有活跃对话 workspace-hub-e2e-agent 自动收拢为 HUB-1，新建任务为 HUB-2
    const createdTask = (await client.invokePluginRpc("workspace-hub", "hub.create_task", {
      workspaceId,
      title: "验证增量注入机制",
      status: "in_progress",
    })) as { taskId: string; code: string };
    expect(createdTask.code).toBe("HUB-2");

    await client.invokePluginRpc("workspace-hub", "hub.add_constraint", {
      workspaceId,
      text: "隐藏上下文不能污染人类时间线",
    });

    // 3. 发送消息 -> 模型收到隐形 <system-reminder>，但用户时间线仅显示原始文本
    await client.sendMessage(agent.id, "请根据最新任务制定方案");
    await client.waitForFinish(agent.id, 10_000);
    expect(receivedPrompts).toHaveLength(2);
    const secondTexts = promptToStrings(receivedPrompts[1]!);
    expect(secondTexts.some((t) => t.includes("<system-reminder>"))).toBe(true);
    expect(secondTexts.some((t) => t.includes("HUB-1"))).toBe(true);
    expect(secondTexts.some((t) => t.includes("HUB-2"))).toBe(true);
    expect(secondTexts.some((t) => t.includes("隐藏上下文不能污染人类时间线"))).toBe(true);
    expect(secondTexts.some((t) => t.includes("请根据最新任务制定方案"))).toBe(true);

    // 4. 账本未变更时再次发消息 -> 不重复注入（零冗余、零缓存失效）
    await client.sendMessage(agent.id, "继续推进下一步");
    await client.waitForFinish(agent.id, 10_000);
    expect(receivedPrompts).toHaveLength(3);
    expect(promptToStrings(receivedPrompts[2]!).join("\n")).not.toContain("<system-reminder>");

    // 5. 更新任务后 revision 递增 -> 下一轮再次精准注入最新状态
    await client.invokePluginRpc("workspace-hub", "hub.update_task", {
      workspaceId,
      taskId: createdTask.taskId,
      status: "blocked",
      blockerNote: "待确认是否保留旧配置",
    });
    await client.sendMessage(agent.id, "现在卡在哪一步？");
    await client.waitForFinish(agent.id, 10_000);
    expect(receivedPrompts).toHaveLength(4);
    const fourthJoined = promptToStrings(receivedPrompts[3]!).join("\n");
    expect(fourthJoined).toContain("<system-reminder>");
    expect(fourthJoined).toContain("待确认是否保留旧配置");

    // 6. 校验人类时间线中没有任何 <system-reminder> 泄露
    const timeline = await client.fetchAgentTimeline(agent.id, { direction: "tail", limit: 20 });
    const userMessages = timeline.entries
      .filter((entry) => entry.item.type === "user_message")
      .map((entry) => (entry.item.type === "user_message" ? entry.item.text : ""));
    expect(userMessages).toContain("请根据最新任务制定方案");
    expect(userMessages).toContain("现在卡在哪一步？");
    expect(userMessages.some((text) => text.includes("<system-reminder>"))).toBe(false);
  } finally {
    await client.close();
    await daemon.close();
    if (prevHubDir === undefined) {
      delete process.env.PASEO_WORKSPACE_HUB_DIR;
    } else {
      process.env.PASEO_WORKSPACE_HUB_DIR = prevHubDir;
    }
  }
}, 90_000);

test("built-in workspace-hub hot reloads via reloadPlugin without restarting the daemon", async () => {
  const { builtinRoot, pluginDir } = await copyIsolatedWorkspaceHubPlugin();
  const stateDir = await mkdtemp(path.join(os.tmpdir(), "paseo-hub-reload-state-"));
  const workDir = await mkdtemp(path.join(os.tmpdir(), "paseo-hub-reload-cwd-"));
  tempRoots.push(stateDir, workDir);

  const prevHubDir = process.env.PASEO_WORKSPACE_HUB_DIR;
  process.env.PASEO_WORKSPACE_HUB_DIR = stateDir;

  const daemon = await createTestPaseoDaemon({
    daemonVersion: "0.20.501",
    pluginsEnabled: false,
    builtinPlugins: new BuiltinPluginLoader(builtinRoot, ["workspace-hub"]),
  });
  const client = new DaemonClient({
    url: `ws://127.0.0.1:${daemon.port}/ws`,
    appVersion: "0.20.501",
  });

  try {
    await client.connect();
    const before = (await client.getPluginCatalog()).find((entry) => entry.id === "workspace-hub");
    expect(before?.clientBundleHash).toBeTruthy();

    const clientEntryPath = path.join(pluginDir, "index.client.tsx");
    const originalClient = await readFile(clientEntryPath, "utf8");
    await writeFile(
      clientEntryPath,
      `${originalClient}\nexport const __hotReloadMarker = "builtin-reloaded-v2";\n`,
      "utf8",
    );

    const reloaded = await client.reloadPlugin("workspace-hub");
    expect(reloaded.id).toBe("workspace-hub");
    expect(reloaded.status).toBe("running");
    expect(reloaded.enabled).toBe(true);

    const after = (await client.getPluginCatalog()).find((entry) => entry.id === "workspace-hub");
    expect(after?.clientBundleHash).toBeTruthy();
    expect(after?.clientBundleHash).not.toBe(before?.clientBundleHash);
    expect(after?.clientBundle).toContain("builtin-reloaded-v2");

    const createdWs = await client.createWorkspace({
      source: { kind: "directory", path: workDir },
      title: "热重载验证工作空间",
    });
    const badge = await client.invokePluginRpc("workspace-hub", "hub.get_badge", {
      workspaceId: createdWs.workspace!.id,
    });
    expect(badge).toBeNull();
  } finally {
    await client.close();
    await daemon.close();
    if (prevHubDir === undefined) {
      delete process.env.PASEO_WORKSPACE_HUB_DIR;
    } else {
      process.env.PASEO_WORKSPACE_HUB_DIR = prevHubDir;
    }
  }
}, 90_000);
