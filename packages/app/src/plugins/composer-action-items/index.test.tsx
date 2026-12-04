/**
 * @vitest-environment jsdom
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPaseoApi } from "@getpaseo/client";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { PluginTranslationRuntime, type PluginSubscribe } from "@getpaseo/plugin/client/host";
import { QueryClient } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useSessionStore } from "@/stores/session-store";
import { compilePlugin } from "../../../../server/src/server/plugins/compiler";
import { runPluginClientBundle, type PluginClientRuntime } from "../evaluate";
import type { InstalledPlugin } from "../types";

const { toastShowMock, toastErrorMock, installedPluginsMock } = vi.hoisted(() => ({
  toastShowMock: vi.fn(),
  toastErrorMock: vi.fn(),
  installedPluginsMock: { current: [] as InstalledPlugin[] },
}));

vi.mock("@/components/ui/tooltip", () => ({
  Tooltip: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  TooltipTrigger: ({
    children,
    onPress,
    disabled,
    accessibilityLabel,
    testID,
  }: {
    children:
      | React.ReactNode
      | ((state: { pressed: boolean; hovered: boolean }) => React.ReactNode);
    onPress?: () => void;
    disabled?: boolean;
    accessibilityLabel?: string;
    testID?: string;
  }) => (
    <button
      type="button"
      data-testid={testID}
      aria-label={accessibilityLabel}
      disabled={disabled}
      onClick={onPress}
    >
      {typeof children === "function" ? children({ pressed: false, hovered: false }) : children}
    </button>
  ),
  TooltipContent: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="composer-action-tooltip">{children}</div>
  ),
}));

vi.mock("@/composer/tracks", () => ({
  ComposerTrackMark: () => <span data-testid="composer-track-running" />,
}));

vi.mock("@/plugins/react-native/modal", () => {
  const ModalContext = React.createContext<{ open: boolean; title: string }>({
    open: false,
    title: "",
  });
  function ModalRoot({
    title,
    open,
    children,
  }: {
    title: string;
    open: boolean;
    children: React.ReactNode;
  }) {
    const value = React.useMemo(() => ({ open, title }), [open, title]);
    return <ModalContext.Provider value={value}>{children}</ModalContext.Provider>;
  }
  function ModalContent({ children }: { children: React.ReactNode }) {
    const ctx = React.useContext(ModalContext);
    if (!ctx.open) return null;
    return (
      <div data-testid="archive-cancel-modal">
        <h2>{ctx.title}</h2>
        {children}
      </div>
    );
  }
  return { Modal: Object.assign(ModalRoot, { Content: ModalContent }) };
});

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

vi.mock("@/runtime/host-runtime", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/runtime/host-runtime")>();
  return {
    ...actual,
    useHosts: () => [{ serverId: "srv-action-test", label: "Test Host" }],
  };
});

import { PluginComposerActionItems } from "./index";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../../..");
const SERVER_ID = "srv-action-test";
const WORKSPACE_ID = "ws-action-test";
const AGENT_ID = "agent-action-test";

function seedAgent(archivedAt: Date | null) {
  useSessionStore.setState((state) => ({
    sessions: {
      ...state.sessions,
      [SERVER_ID]: {
        agents: new Map([
          [
            AGENT_ID,
            {
              id: AGENT_ID,
              serverId: SERVER_ID,
              workspaceId: WORKSPACE_ID,
              archivedAt,
            },
          ],
        ]),
        agentDetails: new Map(),
      } as never,
    },
  }));
}

async function createSessionArchiveInstalledPlugin() {
  const pluginDir = path.join(repoRoot, "plugins", "session-archive");
  const bundles = await compilePlugin({
    server: path.join(pluginDir, "index.server.ts"),
    client: path.join(pluginDir, "index.client.tsx"),
  });

  const invoke = vi.fn(async (_method: string, input: unknown) => {
    const payload = input as { cancelQueue?: boolean };
    if (payload?.cancelQueue) {
      return { state: "idle", status: "canceled" };
    }
    return { state: "running", status: "sent" };
  });

  const stateWatchObservers: Array<(payload: unknown) => void> = [];
  const subscribe: PluginSubscribe = (method, _input, observer) => {
    if (method === "session.archive.state.watch") {
      stateWatchObservers.push((payload) => observer.event(payload));
    }
    return Object.assign(() => undefined, {
      ready: Promise.resolve(),
      release: async () => undefined,
    });
  };

  const runtime = {
    paseo: {},
    async rpc() {},
    openSettings() {},
    openScreen() {},
    openSurface() {},
    openPanel() {},
    workspaceLayout() {
      return {
        workspaceId: WORKSPACE_ID,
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
    subscribe() {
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
    { serverId: SERVER_ID, pluginId: "session-archive" },
    bundles.clientBundle!,
    runtime,
  );

  const i18n = new PluginTranslationRuntime({
    getLocale: () => "zh-CN",
    subscribe: () => () => {},
  });

  const installed: InstalledPlugin = {
    ...evaluated,
    serverId: SERVER_ID,
    clientBundle: bundles.clientBundle!,
    lifetime: new AbortController(),
    locale: "zh-CN",
    i18n,
    paseo: createPaseoApi(
      new DaemonClient({
        url: "ws://127.0.0.1:1",
        clientId: "action-items-test",
        reconnect: { enabled: false },
      }),
    ),
    invoke,
    subscribe,
    queryClient: new QueryClient(),
  };

  return { installed, invoke, stateWatchObservers, cleanupPlugin: evaluated.cleanup };
}

describe("PluginComposerActionItems with session-archive plugin", () => {
  let cleanupPlugin: (() => void | Promise<void>) | null = null;

  beforeEach(() => {
    toastShowMock.mockReset();
    toastErrorMock.mockReset();
    seedAgent(null);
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

  it("renders archive button, invokes trigger RPC without host settings, handles queued cancel modal, and hides when archived", async () => {
    const fixture = await createSessionArchiveInstalledPlugin();
    cleanupPlugin = fixture.cleanupPlugin;
    installedPluginsMock.current = [fixture.installed];

    const view = render(
      <PluginComposerActionItems
        serverId={SERVER_ID}
        workspaceId={WORKSPACE_ID}
        agentId={AGENT_ID}
      />,
    );

    const button = view.getByTestId("archive-conversation-button");
    expect(button.getAttribute("aria-label")).toBe("让AI归档当前对话");

    fireEvent.click(button);

    await waitFor(() => {
      expect(fixture.invoke).toHaveBeenCalledWith("session.archive.trigger", {
        agentId: AGENT_ID,
        workspaceId: WORKSPACE_ID,
      });
    });
    expect(toastShowMock).toHaveBeenCalledWith("已发送归档命令，等待 AI 清理完成", {
      variant: "success",
    });

    // Server transitions agent to queued state; clicking opens cancel confirmation modal.
    act(() => {
      for (const emit of fixture.stateWatchObservers) {
        emit({ agentId: AGENT_ID, state: "queued" });
      }
    });

    await waitFor(() => {
      expect(view.getByTestId("archive-conversation-button").getAttribute("aria-label")).toBe(
        "归档命令已排队 · 点击可取消",
      );
    });

    fireEvent.click(view.getByTestId("archive-conversation-button"));
    await waitFor(() => {
      expect(view.getByTestId("archive-cancel-modal")).toBeTruthy();
    });

    fireEvent.click(view.getByTestId("archive-cancel-queue-confirm"));
    await waitFor(() => {
      expect(fixture.invoke).toHaveBeenCalledWith("session.archive.trigger", {
        agentId: AGENT_ID,
        workspaceId: WORKSPACE_ID,
        cancelQueue: true,
      });
    });
    expect(toastShowMock).toHaveBeenCalledWith("已取消归档排队", { variant: "info" });

    // Archiving the agent hides the button.
    act(() => {
      seedAgent(new Date("2026-12-04T10:00:00.000Z"));
    });
    await waitFor(() => {
      expect(view.queryByTestId("archive-conversation-button")).toBeNull();
    });
  });
});
