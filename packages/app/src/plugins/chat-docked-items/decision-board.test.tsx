/**
 * @vitest-environment jsdom
 */
import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createPaseoApi } from "@getpaseo/client";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { PluginTranslationRuntime, type PluginSubscribe } from "@getpaseo/plugin/client/host";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSessionStore } from "@/stores/session-store";
import { DEFAULT_TRUSTED_PLUGIN_IDS } from "../execution-approval/defaults";
import { runPluginClientBundle, type PluginClientRuntime } from "../evaluate";
import type { InstalledPlugin } from "../types";

const { toastShowMock, toastErrorMock, installedPluginsMock } = vi.hoisted(() => ({
  toastShowMock: vi.fn(),
  toastErrorMock: vi.fn(),
  installedPluginsMock: { current: [] as InstalledPlugin[] },
}));

vi.mock("@/contexts/toast-api-context", () => ({
  ToastApiProvider: ({ children }: { children: React.ReactNode }) => children,
  useToast: () => ({
    show: toastShowMock,
    error: toastErrorMock,
  }),
}));

vi.mock("@/plugins/registry", () => ({
  useInstalledPlugins: () => installedPluginsMock.current,
}));

vi.mock("@/plugins/react-native/markdown", () => ({
  Markdown: ({ children }: { children: string }) => (
    <div data-testid="plugin-markdown">{children}</div>
  ),
}));

vi.mock("@/plugins/react-native/scroll-view", () => ({
  ScrollView: ({ children, style }: { children?: React.ReactNode; style?: unknown }) => (
    <div data-testid="plugin-scroll-view" style={style as React.CSSProperties}>
      {children}
    </div>
  ),
}));

vi.mock("@/plugins/react-native/text-input", () => ({
  TextInput: ({
    value,
    onChangeText,
    placeholder,
    testID,
  }: {
    value?: string;
    onChangeText?: (text: string) => void;
    placeholder?: string;
    testID?: string;
  }) => {
    const handleChange = React.useCallback(
      (e: React.ChangeEvent<HTMLInputElement>) => onChangeText?.(e.target.value),
      [onChangeText],
    );
    return (
      <input
        data-testid={testID}
        value={value ?? ""}
        placeholder={placeholder}
        onChange={handleChange}
      />
    );
  },
}));

vi.mock("@/runtime/host-runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/runtime/host-runtime")>();
  return {
    ...actual,
    useHosts: () => [{ serverId: "srv-decision-test", label: "Test Host" }],
  };
});

import {
  PluginWorkspaceRowBadgeItems,
  usePluginWorkspaceRowBadgeItems,
} from "../workspace-row-badge-items";
import { PluginChatDockedItems } from "./index";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../..");
const SERVER_ID = "srv-decision-test";
const AGENT_ID = "agent-decision-test";

function makeSnapshot(overrides: Record<string, unknown> = {}) {
  const now = "2026-12-16T08:37:00.000Z";
  return {
    agentId: AGENT_ID,
    revision: 1,
    pendingCount: 2,
    urgentCount: 1,
    submittedCount: 0,
    updatedAt: now,
    items: [
      {
        id: "release-foundation",
        revision: 1,
        title: "公共底座预发发版到正式主干",
        summary: "4 个 PR 已在 staging 自检通过",
        detail: "- 包含容器化 CI (#797)\n- 4 个镜像已自检通过",
        links: [{ label: "PR #797", url: "https://github.com/org/repo/pull/797" }],
        priority: "urgent",
        options: [
          {
            value: "ship",
            label: "立即启动正式发布",
            description: "先回复群里再发版",
            recommended: true,
          },
          { value: "defer", label: "暂缓发布" },
        ],
        allowCustom: true,
        status: "pending",
        createdAt: now,
        updatedAt: now,
      },
      {
        id: "pr-795",
        revision: 1,
        title: "通约移动端 PR #795 放行",
        summary: "仅余基线滞后误报",
        detail: "",
        links: [],
        priority: "normal",
        options: [
          { value: "ack", label: "授权代发 /review-ack", recommended: true },
          { value: "rebase", label: "拉基线重推" },
        ],
        allowCustom: true,
        status: "pending",
        createdAt: now,
        updatedAt: now,
      },
    ],
    ...overrides,
  };
}

function compilePluginClientBundle(pluginDir: string): string {
  const loaderUrl = pathToFileURL(
    path.join(repoRoot, "packages/server/src/terminal/terminal-ts-loader.mjs"),
  ).href;
  const compilerUrl = pathToFileURL(
    path.join(repoRoot, "packages/server/src/server/plugins/compiler-build.ts"),
  ).href;
  const script = [
    `import { compilePlugin } from ${JSON.stringify(compilerUrl)};`,
    `const res = await compilePlugin({`,
    `  server: ${JSON.stringify(path.join(pluginDir, "index.server.ts"))},`,
    `  client: ${JSON.stringify(path.join(pluginDir, "index.client.tsx"))},`,
    `});`,
    `process.stdout.write(JSON.stringify({ clientBundle: res.clientBundle }));`,
  ].join("\n");
  const raw = execFileSync(
    process.execPath,
    [
      "--experimental-strip-types",
      "--import",
      `data:text/javascript,${encodeURIComponent(
        `import { register } from "node:module"; import { pathToFileURL } from "node:url"; register(${JSON.stringify(loaderUrl)}, pathToFileURL("./"));`,
      )}`,
      "--input-type=module",
      "-e",
      script,
    ],
    {
      cwd: repoRoot,
      encoding: "utf8",
      maxBuffer: 10 * 1024 * 1024,
    },
  );
  const parsed = JSON.parse(raw) as { clientBundle: string };
  return parsed.clientBundle;
}

async function createDecisionBoardInstalledPlugin(
  invokeImpl: (method: string, input: unknown) => Promise<unknown>,
) {
  const pluginDir = path.join(repoRoot, "plugins", "decision-board");
  const clientBundle = compilePluginClientBundle(pluginDir);

  const watchObservers: Array<(payload: unknown) => void> = [];
  const workspaceWatchObservers: Array<(payload: unknown) => void> = [];
  const invoke = vi.fn(invokeImpl);

  const subscribeImpl: PluginSubscribe = (method, _input, observer) => {
    if (method === "decision.watch") {
      watchObservers.push((payload) => observer.event(payload));
    } else if (method === "decision.watch_workspaces") {
      workspaceWatchObservers.push((payload) => observer.event(payload));
    }
    return Object.assign(() => undefined, {
      ready: Promise.resolve(),
      release: async () => undefined,
    });
  };

  const runtime = {
    paseo: {},
    async rpc(method: string, input: unknown) {
      return invoke(method, input);
    },
    openSettings() {},
    openScreen() {},
    openSurface() {},
    openPanel() {},
    workspaceLayout() {
      return {
        workspaceId: "ws-1",
        get: () => ({
          panes: [],
          tabs: [],
          focusedPaneId: null,
          focusedTabId: null,
          explorer: { visible: false },
        }),
        close() {},
      };
    },
    subscribe(contract: { name: string }, _input: unknown, onEvent: (payload: unknown) => void) {
      if (contract.name === "decision.watch") {
        watchObservers.push(onEvent);
      } else if (contract.name === "decision.watch_workspaces") {
        workspaceWatchObservers.push(onEvent);
      }
      return Object.assign(() => undefined, {
        ready: Promise.resolve(),
        release: async () => undefined,
      });
    },
    addHeaderButton() {
      return { update() {}, remove() {} };
    },
    addComposerPill() {
      return { update() {}, remove() {} };
    },
  } as unknown as PluginClientRuntime;

  const evaluated = runPluginClientBundle(
    { serverId: SERVER_ID, pluginId: "decision-board" },
    clientBundle,
    runtime,
  );

  const installed: InstalledPlugin = {
    ...evaluated,
    serverId: SERVER_ID,
    clientBundle,
    lifetime: new AbortController(),
    locale: "zh-CN",
    i18n: new PluginTranslationRuntime({
      getLocale: () => "zh-CN",
      subscribe: () => () => {},
    }),
    paseo: createPaseoApi(
      new DaemonClient({
        url: "ws://127.0.0.1:1",
        clientId: "decision-board-bundle-test",
        reconnect: { enabled: false },
      }),
    ),
    invoke,
    subscribe: subscribeImpl,
    queryClient: new QueryClient(),
  };

  return {
    installed,
    invoke,
    watchObservers,
    workspaceWatchObservers,
    cleanupPlugin: evaluated.cleanup,
  };
}

describe("PluginChatDockedItems with compiled decision-board plugin", () => {
  let cleanupPlugin: (() => void | Promise<void>) | null = null;

  beforeEach(() => {
    toastShowMock.mockReset();
    toastErrorMock.mockReset();
  });

  afterEach(async () => {
    cleanup();
    installedPluginsMock.current = [];
    if (cleanupPlugin) {
      await cleanupPlugin();
      cleanupPlugin = null;
    }
    useSessionStore.setState({ sessions: {} });
  });

  it("renders collapsed by default, expands accordion, supports partial batch submit, and flags stale updates", async () => {
    expect(DEFAULT_TRUSTED_PLUGIN_IDS.has("decision-board")).toBe(true);
    const initial = makeSnapshot();
    const afterSubmit = makeSnapshot({
      revision: 2,
      pendingCount: 1,
      urgentCount: 0,
      submittedCount: 1,
      items: [
        initial.items[1]!,
        {
          ...initial.items[0]!,
          status: "submitted",
          submittedChoice: "立即启动正式发布",
          submittedOptionValue: "ship",
          submittedAt: "2026-12-16T08:40:00.000Z",
        },
      ],
    });

    const harness = await createDecisionBoardInstalledPlugin(async (method) => {
      if (method === "decision.submit") {
        return {
          ok: true,
          snapshot: afterSubmit,
          submittedIds: ["release-foundation"],
          staleIds: [],
          missingIds: [],
        };
      }
      return initial;
    });
    cleanupPlugin = harness.cleanupPlugin;
    installedPluginsMock.current = [harness.installed];

    const view = render(<PluginChatDockedItems serverId={SERVER_ID} agentId={AGENT_ID} />);

    // 1. 尚无快照时隐藏
    expect(view.queryByTestId("decision-board-collapsed")).toBeNull();
    expect(view.queryByTestId("decision-board-expanded")).toBeNull();

    // 2. 收到 2 条待决策项后默认折叠
    act(() => {
      for (const push of harness.watchObservers) push(initial);
    });
    expect(view.getByTestId("decision-board-collapsed")).toBeTruthy();
    expect(view.queryByTestId("decision-board-expanded")).toBeNull();
    expect(view.container.textContent).toContain("待决策");
    expect(view.container.textContent).toContain("1 紧急");

    // 3. 点击展开 -> 默认聚焦第 1 条
    fireEvent.click(view.getByTestId("decision-board-expand-btn"));
    expect(view.getByTestId("decision-board-expanded")).toBeTruthy();
    expect(view.getByTestId("decision-item-body-release-foundation")).toBeTruthy();

    // 4. 点选第 1 条推荐项并提交（仅提交第 1 条）
    fireEvent.click(view.getByTestId("decision-option-ship"));
    expect(view.getByTestId("decision-board-submit-btn").textContent).toContain("提交已选 (1)");

    fireEvent.click(view.getByTestId("decision-board-submit-btn"));
    await waitFor(() => {
      expect(harness.invoke).toHaveBeenCalledWith("decision.submit", {
        agentId: AGENT_ID,
        selections: [
          {
            itemId: "release-foundation",
            expectedRevision: 1,
            optionValue: "ship",
          },
        ],
      });
    });
    expect(toastShowMock).toHaveBeenCalledWith("已提交 1 项决策", { variant: "success" });
    expect(view.container.textContent).toContain("1 执行中");

    // 5. 选中第 2 条后，模拟 Agent 原地修订该条目 -> 清空草稿并提示重新确认
    fireEvent.click(view.getByTestId("decision-option-ack"));
    expect(view.getByTestId("decision-board-submit-btn").textContent).toContain("提交已选 (1)");

    act(() => {
      for (const push of harness.watchObservers) {
        push({
          ...afterSubmit,
          revision: 3,
          items: [
            {
              ...afterSubmit.items[0]!,
              revision: 2,
              summary: "刚检测到新的合并冲突",
            },
            afterSubmit.items[1]!,
          ],
        });
      }
    });

    expect(view.getByTestId("decision-stale-pr-795")).toBeTruthy();
    expect(view.getByTestId("decision-board-submit-btn").textContent).toBe("提交已选");

    // 6. 所有项被 Agent 移除后卡片彻底隐藏
    act(() => {
      for (const push of harness.watchObservers) {
        push({
          agentId: AGENT_ID,
          revision: 4,
          pendingCount: 0,
          urgentCount: 0,
          submittedCount: 0,
          updatedAt: "2026-12-16T08:45:00.000Z",
          items: [],
        });
      }
    });
    expect(view.queryByTestId("decision-board-collapsed")).toBeNull();
    expect(view.queryByTestId("decision-board-expanded")).toBeNull();
  });

  it("registers a workspace row badge and shares one host-level subscription across sidebar rows", async () => {
    const harness = await createDecisionBoardInstalledPlugin(async () => ({}));
    cleanupPlugin = harness.cleanupPlugin;
    installedPluginsMock.current = [harness.installed];

    expect(
      harness.installed.workspaceRowBadgeItems.map(({ id, title, icon }) => ({ id, title, icon })),
    ).toEqual([{ id: "decision-summary", title: "待决策提醒", icon: "CircleHelp" }]);

    function SidebarBadgeProbe({ workspaceId }: { workspaceId: string }) {
      const targets = usePluginWorkspaceRowBadgeItems(SERVER_ID);
      return (
        <div data-testid={`sidebar-row-${workspaceId}`}>
          <PluginWorkspaceRowBadgeItems targets={targets} workspaceId={workspaceId} />
        </div>
      );
    }

    const view = render(
      <QueryClientProvider client={harness.installed.queryClient}>
        <SidebarBadgeProbe workspaceId="ws-1" />
        <SidebarBadgeProbe workspaceId="ws-2" />
      </QueryClientProvider>,
    );

    // 多个侧边栏工作区行共享同一条 decision.watch_workspaces 订阅
    expect(harness.workspaceWatchObservers).toHaveLength(1);
    expect(view.getByTestId("sidebar-row-ws-1").textContent).toBe("");
    expect(view.getByTestId("sidebar-row-ws-2").textContent).toBe("");

    // 推送多工作区汇总：ws-1 紧急待决策，ws-2 普通待决策
    act(() => {
      for (const push of harness.workspaceWatchObservers) {
        push({
          updatedAt: "2026-12-22T08:00:00.000Z",
          workspaces: {
            "ws-1": {
              workspaceId: "ws-1",
              pendingCount: 2,
              urgentCount: 1,
              submittedCount: 0,
              activeAgentCount: 1,
              updatedAt: "2026-12-22T08:00:00.000Z",
            },
            "ws-2": {
              workspaceId: "ws-2",
              pendingCount: 1,
              urgentCount: 0,
              submittedCount: 0,
              activeAgentCount: 1,
              updatedAt: "2026-12-22T08:00:00.000Z",
            },
          },
        });
      }
    });

    expect(view.getByTestId("sidebar-row-ws-1").textContent).toContain("待决策 2 · 1 紧急");
    expect(view.getByTestId("sidebar-row-ws-2").textContent).toContain("待决策 1");

    // ws-1 转为已提交执行中，ws-2 全部清零
    act(() => {
      for (const push of harness.workspaceWatchObservers) {
        push({
          updatedAt: "2026-12-22T08:05:00.000Z",
          workspaces: {
            "ws-1": {
              workspaceId: "ws-1",
              pendingCount: 0,
              urgentCount: 0,
              submittedCount: 1,
              activeAgentCount: 1,
              updatedAt: "2026-12-22T08:05:00.000Z",
            },
          },
        });
      }
    });

    expect(view.getByTestId("sidebar-row-ws-1").textContent).toContain("决策执行中 1");
    expect(view.getByTestId("sidebar-row-ws-2").textContent).toBe("");

    // 全部清零后徽标彻底消失
    act(() => {
      for (const push of harness.workspaceWatchObservers) {
        push({
          updatedAt: "2026-12-22T08:10:00.000Z",
          workspaces: {},
        });
      }
    });

    expect(view.getByTestId("sidebar-row-ws-1").textContent).toBe("");
    expect(view.getByTestId("sidebar-row-ws-2").textContent).toBe("");
  });
});
