import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import type { PluginLayoutTab } from "@getpaseo/plugin/client";
import { compilePlugin } from "../../../server/src/server/plugins/compiler";
import {
  classifyClientArtifactKind,
  injectAntigravityThemeVars,
  parseAgentEmbedSegments,
} from "../../../../plugins/antigravity-provider/client/artifact-html";
import { isMarkdownArtifact } from "../../../../plugins/antigravity-provider/client/artifacts-panel";
import {
  formatArtifactsPillLabel,
  formatSwarmPillLabel,
} from "../../../../plugins/antigravity-provider/client/composer-pills";
import { transformAntigravityEmbedMessage } from "../../../../plugins/antigravity-provider/client/embed-timeline-card";
import {
  buildPostDisplayModel,
  detectPostStatusTag,
  formatPostClock,
  stripLeadingHeaderTokens,
} from "../../../../plugins/antigravity-provider/client/swarm-format";
import { buildNarratorCustomHtmlDocument } from "../../../../plugins/antigravity-provider/client/swarm-overview";
import { transformAntigravitySwarmToolCall } from "../../../../plugins/antigravity-provider/client/swarm-timeline-card";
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
  it("is trusted by default and registers Swarm/Artifacts panels, composer pills, Alt+S shortcut, and timeline cards without StatusLine items", async () => {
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
    expect(evaluated.composerStatusItems).toEqual([]);
    expect(evaluated.composerPillItems.map((item) => item.id)).toEqual([
      "antigravity-swarm",
      "antigravity-artifacts",
    ]);
    expect(evaluated.actions.map((action) => action.id)).toEqual(["swarm.open", "artifacts.open"]);
    expect(evaluated.keybindings).toEqual([
      { id: "swarm.open", action: "swarm.open", combo: "Alt+S" },
    ]);
    expect(evaluated.commandCenterItems.map((item) => item.id)).toEqual([
      "open-swarm",
      "open-artifacts",
    ]);
    expect(evaluated.clientSlashCommands).toEqual([]);
    expect(evaluated.timelineTransformers.map((item) => item.id)).toEqual([
      "antigravity-artifact-card",
      "antigravity-swarm-card",
      "antigravity-embed-card",
    ]);
    expect(evaluated.timelineRenderers.map((item) => item.kind)).toEqual([
      "antigravity-artifact",
      "antigravity-swarm",
      "antigravity-embed",
    ]);

    await evaluated.cleanup();
    expect(evaluated.workspacePanels).toEqual([]);
    expect(evaluated.composerPillItems).toEqual([]);
    expect(evaluated.actions).toEqual([]);
    expect(evaluated.keybindings).toEqual([]);
    expect(evaluated.commandCenterItems).toEqual([]);
  });

  it("formats Swarm and Artifacts composer pills and transforms only swarm title launches", () => {
    expect(
      formatSwarmPillLabel({
        agentId: "a1",
        conversationId: "c1",
        active: true,
        title: "OnePage",
        plan: null,
        members: [
          {
            name: "coordinator",
            conversationId: "c1",
            model: null,
            role: "coordinator",
            state: "waiting",
            waitSince: "#5",
            lastPostSeq: 1,
            lastPostPreview: null,
            taskSummary: null,
          },
          {
            name: "ui-proto",
            conversationId: "c2",
            model: null,
            role: "worker",
            state: "working",
            waitSince: "#5",
            lastPostSeq: 2,
            lastPostPreview: null,
            taskSummary: null,
          },
          {
            name: "monitor",
            conversationId: "c3",
            model: null,
            role: "worker",
            state: "waiting",
            waitSince: "#5",
            lastPostSeq: null,
            lastPostPreview: null,
            taskSummary: null,
            isSupportRole: true,
          },
        ],
        posts: [],
        edges: [],
        totalPosts: 6,
        updatedAt: null,
      }),
    ).toBe("Swarm · 1/2 运行中");

    expect(
      formatArtifactsPillLabel({
        agentId: "a1",
        conversationId: "c1",
        artifacts: [
          {
            fileName: "plan.md",
            path: "/brain/c1/plan.md",
            summary: "Plan",
            userFacing: true,
            requestFeedback: true,
            updatedAt: null,
            sizeBytes: 42,
          },
        ],
        pendingFeedbackCount: 1,
        teamworkDir: null,
        updatedAt: null,
      }),
    ).toBe("Artifacts · 1 待确认");

    const titleCard = transformAntigravitySwarmToolCall({
      item: {
        type: "tool_call",
        callId: "t1",
        name: "swarm",
        status: "completed",
        error: null,
        detail: { type: "unknown", input: null, output: null },
        metadata: { antigravitySwarm: { action: "title", title: "OnePage Swarm" } },
      },
      phase: "complete",
    });
    expect(titleCard?.items).toEqual([
      {
        type: "plugin",
        kind: "antigravity-swarm",
        version: 1,
        data: { action: "title", title: "OnePage Swarm" },
      },
    ]);

    expect(
      transformAntigravitySwarmToolCall({
        item: {
          type: "tool_call",
          callId: "t2",
          name: "swarm",
          status: "completed",
          error: null,
          detail: { type: "unknown", input: null, output: null },
          metadata: { antigravitySwarm: { action: "status" } },
        },
        phase: "complete",
      }),
    ).toBeUndefined();
  });

  it("formats Swarm posts with folded briefs, stripped leading mentions, status badges, and clock", () => {
    expect(detectPostStatusTag("@coordinator [done] finished build")).toBe("done");
    expect(detectPostStatusTag("@coordinator [stall] blocked on quota")).toBe("stall");
    expect(stripLeadingHeaderTokens("@coordinator [done] @logic-verify 完成交付", true)).toBe(
      "完成交付",
    );
    expect(formatPostClock("2026-12-16 15:00:22")).toBe("15:00");

    const briefModel = buildPostDisplayModel({
      seq: 1,
      agent: "coordinator",
      mentions: ["ui-proto"],
      text: `@ui-proto **任务说明**\n${"详细需求与规范内容\n".repeat(20)}`,
      time: "2026-12-16 15:00:22",
      kind: "brief",
    });
    expect(briefModel.isBrief).toBe(true);
    expect(briefModel.collapsible).toBe(true);
    expect(briefModel.previewText).toContain("任务说明");
    expect(briefModel.previewText).not.toContain("**");
    expect(briefModel.bodyMarkdown.startsWith("@ui-proto")).toBe(false);

    const shortPost = buildPostDisplayModel({
      seq: 12,
      agent: "logic-verify",
      mentions: ["ui-proto"],
      text: "@ui-proto 原型复核通过，无阻塞项。",
      time: "2026-12-16 15:14:00",
      kind: null,
    });
    expect(shortPost.collapsible).toBe(false);
    expect(shortPost.bodyMarkdown).toBe("原型复核通过，无阻塞项。");
  });

  it("detects markdown artifacts by file extension so ArtifactsPanel renders rich Markdown by default", () => {
    expect(isMarkdownArtifact("kmp-ai-infra-tokenplan-migration.md")).toBe(true);
    expect(isMarkdownArtifact("PLAN.MD")).toBe(true);
    expect(isMarkdownArtifact("notes.markdown")).toBe(true);
    expect(isMarkdownArtifact("guide.mdx")).toBe(true);
    expect(isMarkdownArtifact("kmp-ai-infra-tokenplan-migration.md.metadata.json")).toBe(false);
    expect(isMarkdownArtifact("report.txt")).toBe(false);
    expect(isMarkdownArtifact("Makefile")).toBe(false);
    expect(classifyClientArtifactKind("chart.html")).toBe("html");
    expect(classifyClientArtifactKind("widget.HTM")).toBe("html");
    expect(classifyClientArtifactKind("preview.png")).toBe("image");
    expect(classifyClientArtifactKind("diagram.svg")).toBe("image");
    expect(classifyClientArtifactKind("notes.md")).toBe("markdown");
    expect(classifyClientArtifactKind("raw.log")).toBe("text");
  });

  it("parses <agent-embed> segments outside fenced code blocks and transforms assistant messages", () => {
    const fencedOnly =
      'Example syntax:\n```html\n<agent-embed src="file:///brain/c1/demo.html"></agent-embed>\n```';
    expect(parseAgentEmbedSegments(fencedOnly)).toBeNull();
    expect(
      transformAntigravityEmbedMessage({
        item: { type: "assistant_message", messageId: "m1", text: fencedOnly },
        phase: "complete",
      }),
    ).toBeUndefined();

    const mixed = [
      "Here is the interactive calculator:",
      '<agent-embed src="file:///brain/c1/calc.html"></agent-embed>',
      "And a self-closing screenshot:",
      '<agent-embed src="file:///brain/c1/screen.png" />',
    ].join("\n\n");
    const segments = parseAgentEmbedSegments(mixed);
    expect(segments).toEqual([
      { type: "markdown", text: "Here is the interactive calculator:" },
      {
        type: "embed",
        src: "file:///brain/c1/calc.html",
        fileName: "calc.html",
        kind: "html",
      },
      { type: "markdown", text: "And a self-closing screenshot:" },
      {
        type: "embed",
        src: "file:///brain/c1/screen.png",
        fileName: "screen.png",
        kind: "image",
      },
    ]);

    const transformed = transformAntigravityEmbedMessage({
      item: { type: "assistant_message", messageId: "m2", text: mixed },
      phase: "complete",
    });
    expect(transformed?.items).toEqual([
      {
        type: "plugin",
        kind: "antigravity-embed",
        version: 1,
        data: { segments },
      },
    ]);
  });

  it("injects Paseo theme tokens into generative_ui HTML and Narrator custom view documents", () => {
    const fakeTheme = {
      colors: {
        surface0: "#111111",
        surface1: "#1b1b1b",
        surface2: "#262626",
        foreground: "#f4f4f4",
        foregroundMuted: "#9a9a9a",
        border: "#333333",
        accent: "#5b8def",
        accentForeground: "#ffffff",
        statusSuccess: "#34c759",
        statusWarning: "#f5a623",
        statusDanger: "#ff453a",
      },
    } as never;

    const styled = injectAntigravityThemeVars(
      "<!doctype html><html><head><title>T</title></head><body>ok</body></html>",
      fakeTheme,
    );
    expect(styled).toContain("--background:#111111;");
    expect(styled).toContain("--card:#1b1b1b;");
    expect(styled).toContain("color-scheme:dark;");

    const narratorDoc = buildNarratorCustomHtmlDocument(
      "<html><head></head><body><script>window.narrator.onData(()=>{})</script></body></html>",
      {
        asOfSeq: 5,
        updatedAt: null,
        phase: { label: "Active", index: 1, total: 2 },
        headline: "Check </script> escaping",
        runningSummary: null,
        goal: null,
        attention: [],
        workstreams: [],
        threads: [],
        milestones: [],
        risks: [],
        feedbackAck: null,
        reel: [],
        now: {},
        hasCustomViewHtml: true,
      },
      fakeTheme,
    );
    expect(narratorDoc).toContain("window.narrator=");
    expect(narratorDoc).toContain("\\u003c/script>");
    expect(narratorDoc).not.toContain("Check </script>");
  });

  it("strips leading @#channel mentions from Swarm post body when channelMentions are present", () => {
    const channelPost = buildPostDisplayModel({
      seq: 7,
      agent: "coordinator",
      mentions: ["ui-proto"],
      channel: "design",
      channelMentions: ["design"],
      text: "@ui-proto @#design 请复核最新配色方案。",
      time: "2026-12-22 11:20:00",
      kind: null,
    });
    expect(channelPost.bodyMarkdown).toBe("请复核最新配色方案。");
  });
});
