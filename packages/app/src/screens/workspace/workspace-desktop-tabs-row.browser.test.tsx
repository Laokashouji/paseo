import { workspaceRef } from "@/workspace/ref";
import { PortalProvider } from "@gorhom/portal";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import { useAgentDescriptor } from "@/agent-presentation";
import { ToastProvider } from "@/contexts/toast-context";
import { APP_SETTINGS_QUERY_KEY, DEFAULT_CLIENT_SETTINGS } from "@/hooks/use-settings/storage";
import { i18n } from "@/i18n/i18next";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { definePanel, registerPanel } from "@/panels/panel-registry";
import { useSessionStore, type Agent } from "@/stores/session-store";
import { NewTabLauncherProvider, type NewTabLauncher } from "@/workspace-tabs/launcher";
import {
  WorkspaceDesktopTabsRow,
  WorkspaceTabMeasurementScope,
  type WorkspaceDesktopTabRowItem,
} from "@/screens/workspace/workspace-desktop-tabs-row";

void i18n;
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const SERVER_ID = "srv-tabs-browser-test";
const WORKSPACE_ID = "wks-tabs-browser-test";

function createTestAgent(id: string, title: string): Agent {
  return {
    serverId: SERVER_ID,
    id,
    provider: "claude",
    status: "idle",
    turn: { phase: "idle", cancellationRequestId: null },
    createdAt: new Date("2026-12-01T00:00:00.000Z"),
    updatedAt: new Date("2026-12-01T00:01:00.000Z"),
    lastUserMessageAt: null,
    lastActivityAt: new Date("2026-12-01T00:01:00.000Z"),
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    currentModeId: "default",
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title,
    cwd: "/repo/test",
    workspaceId: WORKSPACE_ID,
    model: "claude-sonnet-4-6",
    thinkingOptionId: null,
    requiresAttention: false,
    attentionReason: null,
    parentAgentId: null,
    labels: {},
    metadata: {},
  };
}

function buildAgentTabItem(agentId: string): WorkspaceDesktopTabRowItem {
  return {
    tab: {
      key: `agent:${agentId}`,
      tabId: `tab-${agentId}`,
      kind: "agent",
      target: { kind: "agent", agentId },
    },
    isActive: true,
    isCloseHovered: false,
    isClosingTab: false,
  };
}

const noop = () => undefined;

const testLauncher: NewTabLauncher = {
  showChanges: false,
  showPullRequest: false,
  showBrowser: false,
  terminalDisabled: false,
  launch: noop,
};

describe("WorkspaceDesktopTabsRow adaptive width and tooltip wrapping", () => {
  let root: Root;
  let host: HTMLDivElement;
  let queryClient: QueryClient;

  beforeAll(async () => {
    await page.viewport(1280, 800);
    const stubIcon = () => null;
    const stubPresentation = (label: string) => ({
      label: () => label,
      subtitle: () => label,
      tooltip: () => label,
      icon: stubIcon,
    });
    registerPanel(
      definePanel("agent", {
        component: () => null,
        useDescriptor: useAgentDescriptor,
      }),
    );
    registerPanel(
      definePanel("changes_tree", {
        component: () => null,
        presentation: stubPresentation("Changes"),
      }),
    );
    registerPanel(
      definePanel("working_diff", {
        component: () => null,
        presentation: stubPresentation("Diff"),
      }),
    );
    registerPanel(
      definePanel("files", {
        component: () => null,
        presentation: stubPresentation("Files"),
      }),
    );
    registerPanel(
      definePanel("pull_request", {
        component: () => null,
        presentation: stubPresentation("PR"),
      }),
    );
  });

  beforeEach(() => {
    host = document.createElement("div");
    host.style.width = "900px";
    host.style.position = "relative";
    document.body.appendChild(host);
    root = createRoot(host);
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(APP_SETTINGS_QUERY_KEY, {
      ...DEFAULT_CLIENT_SETTINGS,
      uiBaseFontSize: 14,
    });
    useSessionStore.getState().clearSession(SERVER_ID);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    host.remove();
    useSessionStore.getState().clearSession(SERVER_ID);
    queryClient.clear();
  });

  function renderTabsRow(agents: Agent[]) {
    const store = useSessionStore.getState();
    store.initializeSession(SERVER_ID, null);
    store.setAgents(SERVER_ID, new Map(agents.map((agent) => [agent.id, agent])));
    const tabs = agents.map((agent) => buildAgentTabItem(agent.id));
    act(() => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <PortalProvider>
            <ToastProvider>
              <CoreRegistriesProvider>
                <NewTabLauncherProvider value={testLauncher}>
                  <WorkspaceTabMeasurementScope>
                    <WorkspaceDesktopTabsRow
                      availableWidth={host.clientWidth}
                      isFocused
                      tabs={tabs}
                      workspace={workspaceRef(SERVER_ID, WORKSPACE_ID)}
                      setHoveredCloseTabKey={noop}
                      onNavigateTab={noop}
                      onCloseTab={noop}
                      onCopyResumeCommand={noop}
                      onCopyAgentId={noop}
                      onCopyTerminalId={noop}
                      onReloadAgent={noop}
                      onRenameTab={noop}
                      onCloseTabsToLeft={noop}
                      onCloseTabsToRight={noop}
                      onCloseOtherTabs={noop}
                      onCreateNewTab={noop}
                      onReorderTabs={noop}
                      focusModeEnabled={false}
                      onExitFocusMode={noop}
                    />
                  </WorkspaceTabMeasurementScope>
                </NewTabLauncherProvider>
              </CoreRegistriesProvider>
            </ToastProvider>
          </PortalProvider>
        </QueryClientProvider>,
      );
    });
  }

  it("expands a single long Chinese tab past the old 160px cap without truncating or clipping the add button", async () => {
    const title = "子代理任务轨道未展示完整路径排查";
    renderTabsRow([createTestAgent("agt-long-cn-1", title)]);

    const tabLocator = page.getByTestId("workspace-tab-agent_agt-long-cn-1");
    await expect.element(tabLocator).toBeVisible();

    await vi.waitFor(() => {
      const tabEl = document.querySelector<HTMLElement>(
        '[data-testid="workspace-tab-agent_agt-long-cn-1"]',
      );
      expect(tabEl).not.toBeNull();
      expect(tabEl!.getBoundingClientRect().width).toBeGreaterThan(220);
    });

    const tabEl = document.querySelector<HTMLElement>(
      '[data-testid="workspace-tab-agent_agt-long-cn-1"]',
    )!;
    const rowEl = document.querySelector<HTMLElement>('[data-testid="workspace-tabs-row"]')!;
    const addBtnEl = document.querySelector<HTMLElement>(
      '[data-testid="workspace-new-tab-button"]',
    )!;

    const tabRect = tabEl.getBoundingClientRect();
    const rowRect = rowEl.getBoundingClientRect();
    const addRect = addBtnEl.getBoundingClientRect();

    expect(tabRect.width).toBeGreaterThan(220);
    expect(tabRect.width).toBeLessThanOrEqual(400);
    expect(addRect.right).toBeLessThanOrEqual(rowRect.right + 1);

    const labelEl = Array.from(tabEl.querySelectorAll<HTMLElement>("div, span")).find(
      (node) => node.textContent === title && node.childElementCount === 0,
    );
    expect(labelEl).toBeDefined();
    expect(labelEl!.scrollWidth).toBeLessThanOrEqual(labelEl!.clientWidth + 1);
  });

  it("distributes remaining row space across multiple long tabs while keeping the add button inside the row", async () => {
    renderTabsRow([
      createTestAgent("agt-multi-1", "子代理任务轨道未展示完整路径排查"),
      createTestAgent("agt-multi-2", "修复桌面端工作区顶部标签宽度截断"),
      createTestAgent("agt-multi-3", "短标题"),
    ]);

    await expect.element(page.getByTestId("workspace-tab-agent_agt-multi-1")).toBeVisible();
    await expect.element(page.getByTestId("workspace-tab-agent_agt-multi-2")).toBeVisible();
    await expect.element(page.getByTestId("workspace-tab-agent_agt-multi-3")).toBeVisible();

    await vi.waitFor(() => {
      const first = document.querySelector<HTMLElement>(
        '[data-testid="workspace-tab-agent_agt-multi-1"]',
      );
      const second = document.querySelector<HTMLElement>(
        '[data-testid="workspace-tab-agent_agt-multi-2"]',
      );
      expect(first?.getBoundingClientRect().width ?? 0).toBeGreaterThan(220);
      expect(second?.getBoundingClientRect().width ?? 0).toBeGreaterThan(220);
    });

    const rowRect = document
      .querySelector<HTMLElement>('[data-testid="workspace-tabs-row"]')!
      .getBoundingClientRect();
    const addRect = document
      .querySelector<HTMLElement>('[data-testid="workspace-new-tab-button"]')!
      .getBoundingClientRect();
    expect(addRect.right).toBeLessThanOrEqual(rowRect.right + 1);
  });

  it("wraps long agent titles in the hover tooltip across multiple lines", async () => {
    const longTitle =
      "这是一段用于验证桌面端对话顶部标签悬停提示自动换行展示完整标题而不会被单行截断的长对话名称测试";
    renderTabsRow([createTestAgent("agt-tooltip-wrap", longTitle)]);

    const tabLocator = page.getByTestId("workspace-tab-agent_agt-tooltip-wrap");
    await expect.element(tabLocator).toBeVisible();
    await tabLocator.hover();

    const tooltipLocator = page.getByTestId("workspace-tab-tooltip-agent_agt-tooltip-wrap");
    await expect.element(tooltipLocator, { timeout: 5_000 }).toBeVisible();

    const tooltipEl = document.querySelector<HTMLElement>(
      '[data-testid="workspace-tab-tooltip-agent_agt-tooltip-wrap"]',
    )!;
    const titleEl = Array.from(tooltipEl.querySelectorAll<HTMLElement>("div, span")).find(
      (node) =>
        node.childElementCount === 0 &&
        Boolean(node.textContent?.startsWith("这是一段用于验证桌面端对话顶部标签")),
    );
    const idEl = Array.from(tooltipEl.querySelectorAll<HTMLElement>("div, span")).find(
      (node) => node.childElementCount === 0 && node.textContent === "agt-too",
    );

    expect(titleEl).toBeDefined();
    expect(idEl).toBeDefined();
    // 14px 字号单行约 20px，换行后高度应显著大于单行
    expect(titleEl!.getBoundingClientRect().height).toBeGreaterThan(28);
    expect(titleEl!.getBoundingClientRect().bottom).toBeLessThanOrEqual(
      idEl!.getBoundingClientRect().top + 2,
    );
  });
});
