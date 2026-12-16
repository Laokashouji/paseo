import React, { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { Pressable, Text, View } from "react-native";
import { createPaseoApi } from "@getpaseo/client";
import { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { PortalProvider } from "@gorhom/portal";
import { router } from "expo-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { page } from "vitest/browser";
import type { PluginChatDockedItemProps } from "@getpaseo/plugin/client";
import { PluginTranslationRuntime } from "@getpaseo/plugin/client/host";
import type { ToastApi } from "@/components/toast-host";
import { FloatingPanelPortalHost } from "@/components/ui/floating-panel-portal";
import { ToastApiProvider } from "@/contexts/toast-api-context";
import { CoreRegistriesProvider } from "@/core-actions/testing";
import { useSessionStore } from "@/stores/session-store";
import { pluginRegistry } from "../registry";
import type { InstalledPlugin } from "../types";
import { PluginChatDockedItems } from "./index";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

beforeEach(() => vi.stubGlobal("React", React));

interface Mounted {
  root: Root;
  container: HTMLDivElement;
}

const mounted: Mounted[] = [];

function mount(node: ReactNode, toast: ToastApi): HTMLDivElement {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const queryClient = new QueryClient();
  act(() =>
    root.render(
      <QueryClientProvider client={queryClient}>
        <PortalProvider>
          <CoreRegistriesProvider>
            <ToastApiProvider api={toast}>
              {node}
              <FloatingPanelPortalHost />
            </ToastApiProvider>
          </CoreRegistriesProvider>
        </PortalProvider>
      </QueryClientProvider>,
    ),
  );
  mounted.push({ root, container });
  return container;
}

function makePlugin(
  id: string,
  serverId: string,
  chatDockedItems: InstalledPlugin["chatDockedItems"],
): InstalledPlugin {
  return {
    lifetime: new AbortController(),
    locale: "en",
    i18n: new PluginTranslationRuntime({ getLocale: () => "en", subscribe: () => () => {} }),
    id,
    serverId,
    clientBundle: "bundle",
    queryClient: new QueryClient(),
    paseo: createPaseoApi(
      new DaemonClient({
        url: "ws://127.0.0.1:1",
        clientId: `chat-docked-items-test-${id}`,
        reconnect: { enabled: false },
      }),
    ),
    invoke: async () => undefined,
    subscribe: () =>
      Object.assign(() => undefined, {
        ready: Promise.resolve(),
        release: async () => undefined,
      }),
    cleanup: () => undefined,
    settingsScreens: [],
    surfaces: [{ id: "details", title: "Details", Component: () => null }],
    sidebarViews: [],
    sidebarItems: { header: [], footer: [] },
    legacySidebarItems: [],
    workspaceRowBadgeItems: [],
    filePanels: [],
    composerItems: [],
    composerPillItems: [],
    newWorkspaceItems: [],
    workspacePanels: [],
    actions: [],
    keybindings: [],
    commandCenterItems: [],
    clientSlashCommands: [],
    attachmentSources: [],
    themes: [],
    chatFooterItems: [],
    chatDockedItems,
    composerActionItems: [],
    composerStatusItems: [],
    timelineTransformers: [],
    timelineRenderers: [],
    notificationOpenHandlers: [],
  };
}

function setInstalledPlugins(plugins: InstalledPlugin[]) {
  vi.spyOn(pluginRegistry, "getSnapshot").mockReturnValue(plugins);
  vi.spyOn(pluginRegistry, "subscribe").mockImplementation(() => () => {});
}

afterEach(() => {
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
  useSessionStore.setState({ sessions: {} });
  vi.restoreAllMocks();
});

describe("PluginChatDockedItems", () => {
  beforeEach(async () => {
    await page.viewport(1280, 860);
  });

  it("mounts only matching-host docked items, passes agentId + openScreen, and keeps 0px height when null", () => {
    const pushSpy = vi.spyOn(router, "push").mockImplementation(() => undefined);

    const hostA = makePlugin("plugin-a", "host-a", [
      {
        id: "docked-a",
        Component({ agentId, openScreen }: PluginChatDockedItemProps) {
          const handleOpen = React.useCallback(
            () => openScreen({ screenId: "details", params: { agentId } }),
            [agentId, openScreen],
          );
          return (
            <View testID="docked-a">
              <Pressable testID="docked-open-screen" onPress={handleOpen}>
                <Text>Docked {agentId}</Text>
              </Pressable>
            </View>
          );
        },
      },
      {
        id: "empty-a",
        Component() {
          return null;
        },
      },
    ]);
    const hostB = makePlugin("plugin-b", "host-b", [
      {
        id: "docked-b",
        Component() {
          return <Text testID="docked-b">Wrong host</Text>;
        },
      },
    ]);

    setInstalledPlugins([hostA, hostB]);
    const toast = { show: vi.fn(), error: vi.fn() } as unknown as ToastApi;
    const container = mount(<PluginChatDockedItems serverId="host-a" agentId="agent-1" />, toast);

    expect(container.querySelector('[data-testid="docked-a"]')?.textContent).toBe("Docked agent-1");
    expect(container.querySelector('[data-testid="docked-b"]')).toBeNull();

    const btn = container.querySelector('[data-testid="docked-open-screen"]') as HTMLElement;
    act(() => btn.click());
    expect(pushSpy).toHaveBeenCalledTimes(1);
  });

  it("occupies zero vertical height when all docked items return null", () => {
    const plugin = makePlugin("null-plugin", "host-a", [
      {
        id: "empty",
        Component() {
          return null;
        },
      },
    ]);
    setInstalledPlugins([plugin]);
    const toast = { show: vi.fn(), error: vi.fn() } as unknown as ToastApi;
    const container = mount(<PluginChatDockedItems serverId="host-a" agentId="agent-1" />, toast);
    const rail = container.querySelector('[data-testid="plugin-chat-docked-items"]') as HTMLElement;
    expect(rail.getBoundingClientRect().height).toBe(0);
  });
});
