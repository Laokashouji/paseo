import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import type { PluginLayoutTab } from "@getpaseo/plugin/client";
import { compilePlugin } from "../../../server/src/server/plugins/compiler";
import { isMarkdownArtifact } from "../../../../plugins/antigravity-provider/client/artifacts-panel";
import { DEFAULT_TRUSTED_PLUGIN_IDS } from "./execution-approval/defaults";
import { runPluginClientBundle, type PluginClientRuntime } from "./evaluate";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../../..");

function createRuntime(tabsByWorkspace: Record<string, PluginLayoutTab[]> = {}) {
  const closedTabs: Array<{ workspaceId: string; tabId: string }> = [];
  const subscriptions: Array<{
    name: string;
    onEvent: (event: unknown) => void;
    unsubscribed: boolean;
  }> = [];
  const runtime = {
    paseo: {},
    async rpc() {},
    openSettings() {},
    openScreen() {},
    openSurface() {},
    openPanel() {},
    workspaceLayout(workspaceId: string) {
      return {
        workspaceId,
        get() {
          const tabs = tabsByWorkspace[workspaceId] ?? [];
          return {
            panes: [],
            tabs,
            focusedPaneId: null,
            focusedTabId: null,
            explorer: { visible: false },
          };
        },
        close(tabId: string) {
          closedTabs.push({ workspaceId, tabId });
        },
      };
    },
    subscribe(contract: { name: string }, _input: unknown, onEvent: (event: unknown) => void) {
      const entry = { name: contract.name, onEvent, unsubscribed: false };
      subscriptions.push(entry);
      const stop = () => {
        entry.unsubscribed = true;
      };
      return Object.assign(stop, {
        ready: Promise.resolve(),
        release: async () => {
          entry.unsubscribed = true;
        },
      });
    },
    addHeaderButton() {
      return { update() {}, remove() {} };
    },
    addComposerPill() {
      return { update() {}, remove() {} };
    },
  } as unknown as PluginClientRuntime;
  return { runtime, closedTabs, subscriptions };
}

function makeTab(
  id: string,
  panelId: string,
  params: Record<string, string | number>,
): PluginLayoutTab {
  return {
    id,
    paneId: "pane-1",
    panelId,
    params,
    locations: ["workspace"],
    title: id,
    modified: false,
  };
}

describe("session-archive builtin client bundle", () => {
  it("registers action button, settings screen, command center item, and closes matching tabs via workspaceLayout", async () => {
    const pluginDir = path.join(repoRoot, "plugins", "session-archive");
    const bundles = await compilePlugin({
      server: path.join(pluginDir, "index.server.ts"),
      client: path.join(pluginDir, "index.client.tsx"),
    });
    expect(bundles.clientBundle).toBeTruthy();

    const { runtime, closedTabs, subscriptions } = createRuntime({
      "wks-1": [
        makeTab("tab-target-agent", "paseo/agent", { agentId: "agent-target" }),
        makeTab("tab-target-plugin", "example/panel", { agentId: "agent-target" }),
        makeTab("tab-sibling-agent", "paseo/agent", { agentId: "agent-sibling" }),
      ],
    });
    const evaluated = runPluginClientBundle(
      { serverId: "host", pluginId: "session-archive" },
      bundles.clientBundle!,
      runtime,
    );

    expect(evaluated.composerActionItems.map((item) => item.id)).toEqual(["archive"]);
    expect(evaluated.settingsScreens.map((screen) => screen.id)).toEqual(["general"]);
    expect(evaluated.commandCenterItems.map((item) => item.id)).toEqual(["open-settings"]);

    const openSettings = vi.fn();
    const settingsCommand = evaluated.commandCenterItems[0]!;
    if ("context" in settingsCommand && settingsCommand.context === "global") {
      await settingsCommand.onSelect({ openSettings } as never);
    }
    expect(openSettings).toHaveBeenCalledWith("general");

    const archiveSub = subscriptions.find((entry) => entry.name === "session.archive.completed");
    expect(archiveSub).toBeDefined();
    archiveSub?.onEvent({
      agentId: "agent-target",
      workspaceId: "wks-1",
      archivedAt: "2026-11-22T12:00:00.000Z",
      summary: "清理完成",
    });

    expect(closedTabs).toEqual([
      { workspaceId: "wks-1", tabId: "tab-target-agent" },
      { workspaceId: "wks-1", tabId: "tab-target-plugin" },
    ]);

    // Missing workspaceId or unknown workspace is a safe no-op.
    expect(() =>
      archiveSub?.onEvent({
        agentId: "agent-target",
        workspaceId: null,
        archivedAt: "2026-11-22T12:01:00.000Z",
        summary: null,
      }),
    ).not.toThrow();

    await evaluated.cleanup();
    expect(archiveSub?.unsubscribed).toBe(true);
    expect(evaluated.composerActionItems).toEqual([]);
    expect(evaluated.settingsScreens).toEqual([]);
    expect(evaluated.commandCenterItems).toEqual([]);
  });
});

describe("antigravity-provider builtin client bundle", () => {
  it("is trusted by default and registers Swarm/Artifacts panels, status items, and timeline card without extra slash commands", async () => {
    expect(DEFAULT_TRUSTED_PLUGIN_IDS.has("antigravity-provider")).toBe(true);

    const pluginDir = path.join(repoRoot, "plugins", "antigravity-provider");
    const bundles = await compilePlugin({
      server: path.join(pluginDir, "index.server.ts"),
      client: path.join(pluginDir, "index.client.tsx"),
    });
    expect(bundles.serverBundle).toBeTruthy();
    expect(bundles.clientBundle).toBeTruthy();

    const { runtime } = createRuntime();
    const evaluated = runPluginClientBundle(
      { serverId: "host", pluginId: "antigravity-provider" },
      bundles.clientBundle!,
      runtime,
    );

    expect(evaluated.workspacePanels.map((panel) => panel.id)).toEqual(["swarm", "artifacts"]);
    expect(evaluated.composerStatusItems.map((item) => item.id)).toEqual([
      "antigravity-swarm",
      "antigravity-artifacts",
    ]);
    expect(evaluated.clientSlashCommands).toEqual([]);
    expect(evaluated.timelineTransformers.map((item) => item.id)).toEqual([
      "antigravity-artifact-card",
    ]);
    expect(evaluated.timelineRenderers.map((item) => item.kind)).toEqual(["antigravity-artifact"]);

    await evaluated.cleanup();
    expect(evaluated.workspacePanels).toEqual([]);
    expect(evaluated.composerStatusItems).toEqual([]);
  });

  it("detects markdown artifacts by file extension so ArtifactsPanel renders rich Markdown by default", () => {
    expect(isMarkdownArtifact("kmp-ai-infra-tokenplan-migration.md")).toBe(true);
    expect(isMarkdownArtifact("PLAN.MD")).toBe(true);
    expect(isMarkdownArtifact("notes.markdown")).toBe(true);
    expect(isMarkdownArtifact("guide.mdx")).toBe(true);
    expect(isMarkdownArtifact("kmp-ai-infra-tokenplan-migration.md.metadata.json")).toBe(false);
    expect(isMarkdownArtifact("report.txt")).toBe(false);
    expect(isMarkdownArtifact("Makefile")).toBe(false);
  });
});
