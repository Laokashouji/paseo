import { cp, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { expect, test } from "vitest";
import { createTempDir } from "../../../test-utils/temp-dir.js";
import type { AgentPromptInput } from "../../agent/agent-sdk-types.js";
import { DaemonClient } from "../../test-utils/daemon-client.js";
import { createTestAgentClients } from "../../test-utils/fake-agent-client.js";
import { createTestPaseoDaemon } from "../../test-utils/paseo-daemon.js";
import { compilePlugin } from "../compiler.js";
import { BuiltinPluginLoader, resolveBuiltinPluginsRoot } from "./index.js";

async function copyIsolatedWorkspaceHubPlugin(): Promise<{
  builtinRoot: string;
  pluginDir: string;
}> {
  const sourceDir = path.join(resolveBuiltinPluginsRoot(), "workspace-hub");
  const isolatedRoot = await createTempDir("paseo-packaged-workspace-hub-");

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
  const stateDir = await createTempDir("paseo-hub-e2e-state-");
  const workDir = await createTempDir("paseo-hub-e2e-cwd-");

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

    // 5. 让测试 Provider 以正常结束的助手消息返回额度告警，验证打包插件的刷新和注入路径。
    await client.invokePluginRpc("workspace-hub", "hub.update_brief", {
      workspaceId,
      goal: "旧版概览\nrespond with exactly: ⚠ Individual quota reached. Resets in 134h22m39s.",
    });
    const refreshed = await client.invokePluginRpc("workspace-hub", "hub.refresh_summary", {
      workspaceId,
    });
    expect(refreshed).toMatchObject({ summaryStale: true, goal: "", summaryGenerating: false });

    // 更新任务后 revision 递增 -> 下一轮只注入最新任务，不夹带过期概览或模型报错。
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
    expect(fourthJoined).not.toMatch(/概览：|旧版概览|Individual quota reached/);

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
  const stateDir = await createTempDir("paseo-hub-reload-state-");
  const workDir = await createTempDir("paseo-hub-reload-cwd-");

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

test("session agent creation with subscribeParent wakes the parent agent on child completion", async () => {
  const { builtinRoot } = await copyIsolatedWorkspaceHubPlugin();
  const workDir = await createTempDir("paseo-hub-subparent-cwd-");

  const parentPrompts: string[] = [];
  const childFinishGate = Promise.withResolvers<void>();
  let childStarted = false;

  const daemon = await createTestPaseoDaemon({
    daemonVersion: "0.21.514",
    pluginsEnabled: false,
    builtinPlugins: new BuiltinPluginLoader(builtinRoot, ["workspace-hub"]),
    agentClients: createTestAgentClients({
      onStartTurn(prompt, config) {
        if (config.title === "hub-sub-parent") {
          parentPrompts.push(promptToStrings(prompt).join("\n"));
        }
        if (config.title === "hub-sub-child") {
          childStarted = true;
        }
      },
      beforeTurnComplete(config) {
        if (config.title === "hub-sub-child") {
          return childFinishGate.promise;
        }
        return Promise.resolve();
      },
    }),
  });
  const client = new DaemonClient({
    url: `ws://127.0.0.1:${daemon.port}/ws`,
    appVersion: "0.21.514",
  });

  try {
    await client.connect();
    await client.fetchAgents({ subscribe: {} });

    const createdWs = await client.createWorkspace({
      source: { kind: "directory", path: workDir },
      title: "父对话自动订阅验收",
    });
    const workspaceId = createdWs.workspace!.id;

    const parent = await client.createAgent({
      provider: "claude",
      cwd: workDir,
      workspaceId,
      title: "hub-sub-parent",
    });
    // 让父对话至少完成一轮，进入已建立会话的 idle 状态
    await client.sendMessage(parent.id, "准备派发后台子任务");
    await client.waitForFinish(parent.id, 10_000);
    expect(parentPrompts).toHaveLength(1);

    // 1. 不传 subscribeParent 的普通子对话结束后不会唤醒父对话
    const unsubscribedChild = await client.createAgent({
      provider: "claude",
      cwd: workDir,
      workspaceId,
      callerAgentId: parent.id,
      title: "hub-unsub-child",
      initialPrompt: "执行不订阅的子任务",
    });
    await client.waitForFinish(unsubscribedChild.id, 10_000);
    await new Promise((r) => setTimeout(r, 150));
    expect(parentPrompts).toHaveLength(1);

    // 2. 传入 subscribeParent: true（与 hub_create_task(spawnAgent=true) 相同）-> 子任务完成后自动唤醒父对话
    const subscribedChild = await client.createAgent({
      provider: "claude",
      cwd: workDir,
      workspaceId,
      callerAgentId: parent.id,
      subscribeParent: true,
      title: "hub-sub-child",
      initialPrompt: "执行需要汇报的子任务",
    });

    await expect.poll(() => childStarted, { timeout: 10_000 }).toBe(true);
    childFinishGate.resolve();
    await client.waitForFinish(subscribedChild.id, 10_000);

    await expect.poll(() => parentPrompts.length, { timeout: 10_000 }).toBe(2);
    expect(parentPrompts[1]).toContain(subscribedChild.id);
  } finally {
    childFinishGate.resolve();
    await client.close();
    await daemon.close();
  }
}, 90_000);

test("workspace-hub supports standalone single-conversation todos without enabling a multi-agent hub", async () => {
  const { builtinRoot } = await copyIsolatedWorkspaceHubPlugin();
  const stateDir = await createTempDir("paseo-hub-solo-todo-state-");
  const workDir = await createTempDir("paseo-hub-solo-todo-cwd-");

  const prevHubDir = process.env.PASEO_WORKSPACE_HUB_DIR;
  process.env.PASEO_WORKSPACE_HUB_DIR = stateDir;

  const receivedByTitle = new Map<string, AgentPromptInput[]>();
  const daemon = await createTestPaseoDaemon({
    daemonVersion: "0.22.509",
    pluginsEnabled: false,
    builtinPlugins: new BuiltinPluginLoader(builtinRoot, ["workspace-hub"]),
    agentClients: createTestAgentClients({
      onStartTurn(prompt, config) {
        const key = config.title ?? "unknown";
        const list = receivedByTitle.get(key) ?? [];
        list.push(prompt);
        receivedByTitle.set(key, list);
      },
    }),
  });
  const client = new DaemonClient({
    url: `ws://127.0.0.1:${daemon.port}/ws`,
    appVersion: "0.22.509",
  });

  try {
    await client.connect();
    await client.fetchAgents({ subscribe: {} });

    const createdWs = await client.createWorkspace({
      source: { kind: "directory", path: workDir },
      title: "单对话待办验收",
    });
    const workspaceId = createdWs.workspace!.id;

    const owner = await client.createAgent({
      provider: "claude",
      cwd: workDir,
      workspaceId,
      title: "solo-todo-owner",
    });
    const sibling = await client.createAgent({
      provider: "claude",
      cwd: workDir,
      workspaceId,
      title: "solo-todo-sibling",
    });

    // 1. 不开启多对话工作项，直接对普通对话新建一条个人待办
    const created = (await client.invokePluginRpc("workspace-hub", "hub.create_task", {
      workspaceId,
      title: "检查单对话待办隔离",
      status: "todo",
      agentId: owner.id,
    })) as { code: string; snapshot: { mode: string; enabled: boolean; hubId: string } };
    expect(created.code).toBe("T1");
    expect(created.snapshot.enabled).toBe(true);
    expect(created.snapshot.mode).toBe("todo");

    const hubs = (await client.invokePluginRpc("workspace-hub", "hub.list_hubs", {})) as {
      hubs: unknown[];
    };
    expect(hubs.hubs).toEqual([]);

    const wsBadge = (await client.invokePluginRpc("workspace-hub", "hub.get_badge", {
      workspaceId,
    })) as { mode: string; badgeKind: string; todoCount: number } | null;
    expect(wsBadge?.mode).toBe("todo");
    expect(wsBadge?.badgeKind).toBe("todo");
    expect(wsBadge?.todoCount).toBe(1);

    // 2. 仅归属对话收到极简单对话待办注入，同工作区旁路对话零注入
    await client.sendMessage(owner.id, "开始推进待办");
    await client.waitForFinish(owner.id, 10_000);
    await client.sendMessage(sibling.id, "普通答疑消息");
    await client.waitForFinish(sibling.id, 10_000);

    const ownerJoined = promptToStrings(receivedByTitle.get("solo-todo-owner")![0]!).join("\n");
    const siblingJoined = promptToStrings(receivedByTitle.get("solo-todo-sibling")![0]!).join("\n");
    expect(ownerJoined).toContain("[当前对话待办 · rev");
    expect(ownerJoined).toContain("检查单对话待办隔离");
    expect(siblingJoined).not.toContain("<system-reminder>");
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
