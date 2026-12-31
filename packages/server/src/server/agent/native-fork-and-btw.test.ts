import { readAllTimelineRows } from "./test-utils/read-timeline.js";
import { AgentProjector } from "./agent-projections.js";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { createTempDirSync } from "../../test-utils/temp-dir.js";
import {
  FORK_MODE_LABEL,
  FORK_ROOT_AGENT_ID_LABEL,
  FORKED_FROM_AGENT_ID_LABEL,
} from "@getpaseo/protocol/agent-labels";
import { createTestLogger } from "../../test-utils/test-logger.js";
import { createStoredAgentTimeline } from "./timeline/index.js";
import { openTestTimelineDatabase } from "./timeline/testing.js";
import { AgentManager } from "./agent-manager.js";
import { TestAgentStorage as AgentStorage } from "../test-utils/agent-storage.js";
import type {
  AgentCapabilityFlags,
  AgentClient,
  AgentPersistenceHandle,
  AgentSession,
  AgentSessionConfig,
  AgentStreamEvent,
} from "./agent-sdk-types.js";

function createFakeSession(input: {
  id: string;
  config: AgentSessionConfig;
  capabilities: AgentCapabilityFlags;
  history?: AgentStreamEvent[];
  onFork?: AgentSession["forkSession"];
  onSideQuestion?: AgentSession["askSideQuestion"];
}): AgentSession {
  const subscribers = new Set<(event: AgentStreamEvent) => void>();
  return {
    provider: input.config.provider,
    id: input.id,
    capabilities: input.capabilities,
    async run() {
      return { sessionId: input.id, finalText: "", timeline: [] };
    },
    async startTurn() {
      return { turnId: "turn-1" };
    },
    subscribe(cb) {
      subscribers.add(cb);
      return () => subscribers.delete(cb);
    },
    async *streamHistory() {
      for (const event of input.history ?? []) {
        yield event;
      }
    },
    async getRuntimeInfo() {
      return {
        provider: input.config.provider,
        sessionId: input.id,
        model: input.config.model ?? null,
        modeId: input.config.modeId ?? null,
        thinkingOptionId: input.config.thinkingOptionId ?? null,
      };
    },
    async getAvailableModes() {
      return [{ id: "default", label: "Default", description: "Default" }];
    },
    async getCurrentMode() {
      return input.config.modeId ?? "default";
    },
    async setMode() {},
    getPendingPermissions() {
      return [];
    },
    async respondToPermission() {},
    describePersistence(): AgentPersistenceHandle {
      return {
        provider: input.config.provider,
        sessionId: input.id,
        nativeHandle: input.id,
        metadata: { cwd: input.config.cwd },
      };
    },
    async interrupt() {},
    async close() {},
    forkSession: input.onFork,
    askSideQuestion: input.onSideQuestion,
  };
}

describe("AgentManager native forkAgent and askSideQuestion", () => {
  it("natively forks a session, sets lineage labels, hydrates provider history, and forwards /btw without polluting timeline", async () => {
    const dir = createTempDirSync("paseo-native-fork-btw-");

    const storage = new AgentStorage(path.join(dir, "agents.json"), createTestLogger());

    const forkSessionSpy = vi.fn<NonNullable<AgentSession["forkSession"]>>(async (forkInput) => ({
      provider: "claude",
      sessionId: "claude-forked-session",
      nativeHandle: "claude-forked-session",
      metadata: { cwd: forkInput.targetCwd ?? dir },
    }));
    const askSideQuestionSpy = vi.fn<NonNullable<AgentSession["askSideQuestion"]>>(
      async (sideInput) => ({
        response: `Cached answer for: ${sideInput.question}`,
        synthetic: false,
        model: "claude-opus-4-6",
      }),
    );

    const caps: AgentCapabilityFlags = {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
      supportsNativeFork: true,
      supportsSideQuestion: true,
    };

    const resumedHistory: AgentStreamEvent[] = [
      {
        type: "timeline",
        provider: "claude",
        item: { type: "user_message", messageId: "u-1", text: "Read main.ts" },
      },
      {
        type: "timeline",
        provider: "claude",
        item: {
          type: "tool_call",
          callId: "call-1",
          name: "Read",
          status: "completed",
          detail: { type: "read", filePath: "main.ts", content: "full lossless file content" },
          error: null,
        },
      },
      {
        type: "timeline",
        provider: "claude",
        item: { type: "assistant_message", messageId: "a-1", text: "Done reading." },
      },
    ];

    const client: AgentClient = {
      provider: "claude",
      capabilities: caps,
      async createSession(config) {
        return createFakeSession({
          id: "claude-root-session",
          config,
          capabilities: caps,
          onFork: forkSessionSpy,
          onSideQuestion: askSideQuestionSpy,
        });
      },
      async resumeSession(handle, overrides) {
        return createFakeSession({
          id: handle.sessionId,
          config: {
            provider: "claude",
            cwd: overrides?.cwd ?? dir,
            model: overrides?.model,
            modeId: overrides?.modeId,
            title: overrides?.title,
          },
          capabilities: caps,
          history: resumedHistory,
          onFork: forkSessionSpy,
          onSideQuestion: askSideQuestionSpy,
        });
      },
      async fetchCatalog() {
        return { models: [], modes: [] };
      },
      async isAvailable() {
        return true;
      },
    };

    const manager = new AgentManager({
      logger: createTestLogger(),
      clients: { claude: client },
      registry: storage,
    });

    const source = await manager.createAgent(
      {
        provider: "claude",
        cwd: dir,
        model: "claude-opus-4-6",
        modeId: "default",
        title: "Root Task",
      },
      undefined,
      { workspaceId: "ws-1" },
    );

    const forked = await manager.forkAgent({
      sourceAgentId: source.id,
      workspaceId: "ws-1",
      title: "方案 B",
    });

    expect(forkSessionSpy).toHaveBeenCalledWith({
      targetCwd: dir,
      title: "方案 B",
    });
    expect(forked.id).not.toBe(source.id);
    expect(forked.workspaceId).toBe("ws-1");
    expect(forked.labels).toMatchObject({
      [FORKED_FROM_AGENT_ID_LABEL]: source.id,
      [FORK_ROOT_AGENT_ID_LABEL]: source.id,
      [FORK_MODE_LABEL]: "native",
    });

    const forkedTimeline = await manager.fetchTimeline(forked.id, { direction: "tail", limit: 0 });
    expect(forkedTimeline.rows.map((row) => row.item.type)).toEqual([
      "user_message",
      "tool_call",
      "assistant_message",
    ]);

    const timelineBeforeBtw = forkedTimeline.rows.length;
    const sideAnswer = await manager.askSideQuestion(forked.id, {
      question: "What was inside main.ts?",
      history: [{ question: "Earlier?", response: "Yes." }],
    });
    expect(askSideQuestionSpy).toHaveBeenCalledWith({
      question: "What was inside main.ts?",
      history: [{ question: "Earlier?", response: "Yes." }],
    });
    expect(sideAnswer).toEqual({
      response: "Cached answer for: What was inside main.ts?",
      synthetic: false,
      model: "claude-opus-4-6",
    });
    const timelineAfterBtw = await manager.fetchTimeline(forked.id, {
      direction: "tail",
      limit: 0,
    });
    expect(timelineAfterBtw.rows.length).toBe(timelineBeforeBtw);
  });

  it("forks only in the active provider segment and keeps the visible prefix across database opens", async () => {
    const dir = createTempDirSync("paseo-switched-fork-");

    const dbPath = path.join(dir, "daemon.sqlite");
    const timeline = createStoredAgentTimeline(openTestTimelineDatabase(dbPath));
    const storage = new AgentStorage(path.join(dir, "agents.json"), createTestLogger());
    let forkCount = 0;
    const forkSession = vi.fn<NonNullable<AgentSession["forkSession"]>>(async () => ({
      provider: "codex",
      sessionId: "fork-" + ++forkCount,
    }));
    function providerClient(provider: "codex" | "claude"): AgentClient {
      const capabilities: AgentCapabilityFlags = {
        supportsStreaming: true,
        supportsSessionPersistence: true,
        supportsDynamicModes: true,
        supportsMcpServers: true,
        supportsReasoningStream: true,
        supportsToolInvocations: true,
        supportsNativeFork: true,
      };
      return {
        provider,
        capabilities,
        async createSession(config) {
          return createFakeSession({
            id: provider + "-original",
            config,
            capabilities,
            onFork: forkSession,
          });
        },
        async resumeSession(handle, overrides) {
          return createFakeSession({
            id: handle.sessionId,
            config: { ...overrides, provider, cwd: dir },
            capabilities,
          });
        },
        async fetchCatalog() {
          return { models: [], modes: [] };
        },
        async isAvailable() {
          return true;
        },
      };
    }
    const manager = new AgentManager({
      timeline,
      logger: createTestLogger(),
      registry: storage,
      clients: { claude: providerClient("claude"), codex: providerClient("codex") },
    });
    const source = await manager.createAgent({ provider: "claude", cwd: dir }, undefined, {
      workspaceId: "ws",
    });
    await manager.appendTimelineItem(source.id, {
      type: "user_message",
      messageId: "old-user",
      text: "Before switch",
    });
    const old = await manager.appendTimelineItem(source.id, {
      type: "assistant_message",
      messageId: "old-answer",
      text: "Claude answer",
    });
    for (let index = 0; index < 40; index++) {
      await manager.appendTimelineItem(source.id, {
        type: "notification",
        level: "info",
        message: `Before switch ${index}`,
      });
    }
    const switched = await manager.switchAgentProvider(source.id, {
      toProvider: "codex",
    });
    expect(switched.provider).toBe("codex");
    const { activeSegmentStartSeq: markerSeq } = await manager.describeTimeline(source.id);
    expect(markerSeq).toBeGreaterThan(old.seq);
    await manager.appendTimelineItem(source.id, {
      type: "user_message",
      messageId: "u1",
      text: "First Codex prompt",
    });
    const first = await manager.appendTimelineItem(source.id, {
      type: "assistant_message",
      messageId: "a1",
      text: "First answer",
    });
    await manager.appendTimelineItem(source.id, {
      type: "user_message",
      messageId: "u2",
      text: "Second Codex prompt",
    });
    await manager.appendTimelineItem(source.id, {
      type: "assistant_message",
      messageId: "a2",
      text: "Second answer",
    });
    for (const boundary of [{ boundaryCursor: old }, { boundaryMessageId: "old-answer" }]) {
      await expect(manager.forkAgent({ sourceAgentId: source.id, ...boundary })).rejects.toThrow(
        "before the latest provider switch",
      );
    }
    expect(forkSession).not.toHaveBeenCalled();
    const partial = await manager.forkAgent({ sourceAgentId: source.id, boundaryCursor: first });
    expect(forkSession).toHaveBeenLastCalledWith(
      expect.objectContaining({
        nextUserMessageId: "u2",
        currentTurnUserMessageId: "u1",
        boundaryAssistantMessageId: "a1",
      }),
    );
    const full = await manager.forkAgent({ sourceAgentId: source.id });
    const reopened = createStoredAgentTimeline(openTestTimelineDatabase(dbPath));
    const sourceRows = await readAllTimelineRows(reopened, { agentId: source.id });
    expect(sourceRows.find((row) => row.seq === markerSeq)?.item.type).toBe("provider_switch");
    for (const [child, expected] of [
      [partial, sourceRows.filter((row) => row.seq <= first.seq)],
      [full, sourceRows],
    ] as const) {
      expect(await readAllTimelineRows(reopened, { agentId: child.id })).toEqual(expected);
      expect(await reopened.describe({ agentId: child.id })).toMatchObject({
        activeSegmentStartSeq: markerSeq,
      });
    }
  });

  it("rejects askSideQuestion cleanly when provider does not support native /btw", async () => {
    const dir = createTempDirSync("paseo-btw-unsupported-");

    const caps: AgentCapabilityFlags = {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: false,
      supportsReasoningStream: false,
      supportsToolInvocations: true,
    };
    const client: AgentClient = {
      provider: "codex",
      capabilities: caps,
      async createSession(config) {
        return createFakeSession({ id: "codex-1", config, capabilities: caps });
      },
      async resumeSession(handle, overrides) {
        return createFakeSession({
          id: handle.sessionId,
          config: { provider: "codex", cwd: overrides?.cwd ?? dir },
          capabilities: caps,
        });
      },
      async fetchCatalog() {
        return { models: [], modes: [] };
      },
      async isAvailable() {
        return true;
      },
    };
    const manager = new AgentManager({
      logger: createTestLogger(),
      clients: { codex: client },
    });
    const agent = await manager.createAgent({ provider: "codex", cwd: dir }, undefined, {
      workspaceId: "ws-1",
    });
    await expect(manager.askSideQuestion(agent.id, { question: "Quick check" })).rejects.toThrow(
      "Provider 'codex' does not support native /btw side questions",
    );
  });

  it("preserves supportsNativeFork and supportsSideQuestion on closed stored agent state updates", async () => {
    const dir = createTempDirSync("paseo-stored-caps-");

    const registry = new AgentStorage(path.join(dir, "agents"), createTestLogger());
    await registry.initialize();

    const caps: AgentCapabilityFlags = {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: false,
      supportsReasoningStream: false,
      supportsToolInvocations: true,
      supportsNativeFork: true,
      supportsSideQuestion: true,
    };

    const client: AgentClient = {
      provider: "claude",
      capabilities: caps,
      async createSession(config) {
        return createFakeSession({ id: "claude-stored-1", config, capabilities: caps });
      },
      async resumeSession(handle, overrides) {
        return createFakeSession({
          id: handle.sessionId,
          config: { provider: "claude", cwd: overrides?.cwd ?? dir },
          capabilities: caps,
        });
      },
      async fetchCatalog() {
        return { models: [], modes: [] };
      },
      async isAvailable() {
        return true;
      },
    };

    const manager = new AgentManager({
      logger: createTestLogger(),
      clients: { claude: client },
      registry,
    });

    const created = await manager.createAgent({ provider: "claude", cwd: dir }, undefined, {
      workspaceId: "ws-1",
    });
    await manager.closeAgent(created.id);

    const saved = await registry.get(created.id);
    expect(saved?.lastCapabilities).toEqual(caps);
    expect(manager.resolveStoredProviderCapabilities("claude", undefined)).toMatchObject({
      supportsNativeFork: true,
      supportsSideQuestion: true,
    });

    const projector = new AgentProjector({
      agentManager: manager,
      providerSnapshotManager: {
        listRegisteredProviderIds: () => ["claude"],
        peek: () => ({ modes: [] }),
      },
    });
    const dispatched: Array<{ lifecycle: string; capabilities: AgentCapabilityFlags }> = [];
    const unsubscribe = manager.subscribe(
      (event) => {
        if (event.type === "stored_agent_updated") {
          const payload = projector.projectStored(event.record);
          dispatched.push({
            lifecycle: payload.status,
            capabilities: payload.capabilities,
          });
        }
      },
      { agentId: created.id, replayState: false },
    );
    try {
      await manager.markAgentUnread(created.id);
      expect(dispatched.at(-1)).toMatchObject({
        lifecycle: "closed",
        capabilities: {
          supportsNativeFork: true,
          supportsSideQuestion: true,
        },
      });

      await manager.archiveAgent(created.id);
      expect(dispatched.at(-1)?.capabilities.supportsNativeFork).toBe(true);
      expect(dispatched.at(-1)?.capabilities.supportsSideQuestion).toBeUndefined();
    } finally {
      unsubscribe();
    }
  });
});
