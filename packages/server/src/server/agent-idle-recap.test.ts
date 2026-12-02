import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createTestLogger } from "../test-utils/test-logger.js";
import { AgentManager } from "./agent/agent-manager.js";
import { buildStoredAgentPayload } from "./agent/agent-projections.js";
import type {
  AgentClient,
  AgentSession,
  AgentStreamEvent,
  AgentTimelineItem,
} from "./agent/agent-sdk-types.js";
import { AgentStorage, type StoredAgentRecord } from "./agent/agent-storage.js";
import { InMemoryAgentTimelineStore } from "./agent/agent-timeline-store.js";
import type {
  AgentTimelineFetchOptions,
  AgentTimelineFetchResult,
  AgentTimelineRow,
  AgentTimelineStore,
} from "./agent/agent-timeline-store-types.js";
import { createAgentIdleRecap, type IdleRecapTimers } from "./agent-idle-recap.js";
import type { AutoAgentTitleConfig, IdleRecapConfig } from "./config.js";

class TestDurableTimelineStore implements AgentTimelineStore {
  private readonly memory = new InMemoryAgentTimelineStore();

  seed(agentId: string, items: readonly AgentTimelineItem[], timestamp: string): void {
    this.memory.initialize(agentId);
    for (const item of items) {
      this.memory.append(agentId, item, { timestamp });
    }
  }

  async appendCommitted(
    agentId: string,
    item: AgentTimelineItem,
    options?: { timestamp?: string; turnId?: string },
  ): Promise<AgentTimelineRow> {
    if (!this.memory.has(agentId)) this.memory.initialize(agentId);
    return this.memory.append(agentId, item, options);
  }

  async fetchCommitted(
    agentId: string,
    options?: AgentTimelineFetchOptions,
  ): Promise<AgentTimelineFetchResult> {
    if (!this.memory.has(agentId)) this.memory.initialize(agentId);
    return this.memory.fetch(agentId, options);
  }

  async getLatestCommittedSeq(agentId: string): Promise<number> {
    return this.memory.has(agentId) ? (this.memory.getRows(agentId).at(-1)?.seq ?? 0) : 0;
  }

  async getCommittedRows(agentId: string): Promise<AgentTimelineRow[]> {
    return this.memory.has(agentId) ? this.memory.getRows(agentId) : [];
  }

  async getLastItem(agentId: string): Promise<AgentTimelineItem | null> {
    return this.memory.has(agentId) ? this.memory.getLastItem(agentId) : null;
  }

  async getLastAssistantMessage(agentId: string): Promise<string | null> {
    return this.memory.has(agentId) ? this.memory.getLastAssistantMessage(agentId) : null;
  }

  async deleteAgent(agentId: string): Promise<void> {
    this.memory.delete(agentId);
  }

  async bulkInsert(agentId: string, rows: readonly AgentTimelineRow[]): Promise<void> {
    if (!this.memory.has(agentId)) this.memory.initialize(agentId);
    for (const row of rows) {
      this.memory.append(agentId, row.item, {
        timestamp: row.timestamp,
        turnId: row.turnId,
      });
    }
  }

  async updateCommittedRow(agentId: string, row: AgentTimelineRow): Promise<void> {
    if (!this.memory.has(agentId)) this.memory.initialize(agentId);
    const rows = this.memory.getRows(agentId);
    const idx = rows.findIndex((candidate) => candidate.seq === row.seq);
    if (idx >= 0) {
      rows[idx] = row;
      this.memory.initialize(agentId, { rows });
    }
  }
}

const DEFAULT_IDLE_CONFIG: IdleRecapConfig = {
  enabled: true,
  idleHours: 4,
  includeAgentCreated: false,
};

const DEFAULT_TITLE_CONFIG: AutoAgentTitleConfig = {
  enabled: true,
  renameOnIdleRecap: true,
  allowOverwriteManualTitle: false,
  includeAgentCreated: false,
};

const NOW_MS = Date.parse("2026-11-30T12:00:00.000Z");
const FIVE_HOURS_AGO = "2026-11-30T07:00:00.000Z";
const ONE_HOUR_AGO = "2026-11-30T11:00:00.000Z";

function makeStoredRecord(overrides: Partial<StoredAgentRecord> = {}): StoredAgentRecord {
  return {
    id: "human-idle-1",
    provider: "claude",
    cwd: "/tmp/repo",
    createdAt: FIVE_HOURS_AGO,
    updatedAt: FIVE_HOURS_AGO,
    lastActivityAt: FIVE_HOURS_AGO,
    lastUserMessageAt: FIVE_HOURS_AGO,
    title: "帮我看一下这个配置怎么改",
    labels: {},
    metadata: {},
    lastStatus: "closed",
    config: { modeId: "default", model: "sonnet" },
    persistence: { provider: "claude", sessionId: "sess-1" },
    createdBy: "human",
    autoTitle: {
      state: "pending",
      initialTitle: "帮我看一下这个配置怎么改",
      updatedAt: FIVE_HOURS_AGO,
    },
    ...overrides,
  };
}

class FakeIdleRecapTimers implements IdleRecapTimers {
  currentMs: number;
  scheduled: Array<{
    id: number;
    delayMs: number;
    fireAtMs: number;
    run: () => void;
    canceled: boolean;
  }> = [];
  private nextId = 1;

  constructor(initialMs: number) {
    this.currentMs = initialMs;
  }

  now(): number {
    return this.currentMs;
  }

  schedule(run: () => void, delayMs: number): () => void {
    const entry = {
      id: this.nextId++,
      delayMs,
      fireAtMs: this.currentMs + delayMs,
      run,
      canceled: false,
    };
    this.scheduled.push(entry);
    return () => {
      entry.canceled = true;
    };
  }

  activeTimers() {
    return this.scheduled.filter((entry) => !entry.canceled);
  }

  fireNext(): number | null {
    const active = this.activeTimers().sort((a, b) => a.fireAtMs - b.fireAtMs);
    const next = active[0];
    if (!next) return null;
    next.canceled = true;
    this.currentMs = Math.max(this.currentMs, next.fireAtMs);
    next.run();
    return next.delayMs;
  }
}

function createFakeHistoryClient(
  provider: string,
  historiesBySessionId: ReadonlyMap<string, readonly AgentTimelineItem[]>,
) {
  const resumeCalls: Array<{ sessionId: string; purpose?: string }> = [];
  const closedSessionIds: string[] = [];
  const client: AgentClient = {
    provider,
    capabilities: {
      supportsStreaming: false,
      supportsSessionPersistence: true,
      supportsDynamicModes: false,
      supportsMcpServers: false,
      supportsReasoningStream: false,
      supportsToolInvocations: true,
      supportsRewindConversation: false,
      supportsRewindFiles: false,
      supportsRewindBoth: false,
    },
    async isAvailable() {
      return true;
    },
    async fetchCatalog() {
      return { models: [], modes: [] };
    },
    async createSession() {
      throw new Error("createSession should not be called during history read");
    },
    async resumeSession(handle, _overrides, _launchContext, options) {
      resumeCalls.push({ sessionId: handle.sessionId, purpose: options?.purpose });
      const items = historiesBySessionId.get(handle.sessionId) ?? [];
      const session: AgentSession = {
        provider,
        capabilities: client.capabilities,
        async run() {
          throw new Error("run should not be called on history session");
        },
        async startTurn() {
          throw new Error("startTurn should not be called on history session");
        },
        subscribe() {
          return () => undefined;
        },
        async *streamHistory(): AsyncGenerator<AgentStreamEvent> {
          for (const item of items) {
            yield { type: "timeline", provider, item };
          }
        },
        async getRuntimeInfo() {
          return { provider, sessionId: handle.sessionId, model: null, modeId: null };
        },
        async getAvailableModes() {
          return [];
        },
        async getCurrentMode() {
          return null;
        },
        async setMode() {},
        getPendingPermissions() {
          return [];
        },
        async respondToPermission() {},
        describePersistence() {
          return handle;
        },
        async interrupt() {},
        async close() {
          closedSessionIds.push(handle.sessionId);
        },
      };
      return session;
    },
  };
  return { client, resumeCalls, closedSessionIds };
}

async function flushAsyncWork(ticks = 6): Promise<void> {
  for (let i = 0; i < ticks; i++) {
    await Promise.resolve();
  }
  await new Promise((resolve) => setTimeout(resolve, 10));
}

describe("createAgentIdleRecap", () => {
  const dirs: string[] = [];

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  function setupHarness(options?: {
    idleRecapConfig?: Partial<IdleRecapConfig>;
    autoTitleConfig?: Partial<AutoAgentTitleConfig>;
    nowMs?: number;
    useDurableTimelineStore?: boolean;
    clients?: Record<string, AgentClient>;
    autoSchedule?: boolean;
    timers?: FakeIdleRecapTimers;
    batchCooldownMs?: number;
    retryDelayMs?: number;
  }) {
    const dir = mkdtempSync(path.join(os.tmpdir(), "paseo-idle-recap-test-"));
    dirs.push(dir);
    const logger = createTestLogger();
    const storage = new AgentStorage(dir, logger);
    const durableTimelineStore =
      options?.useDurableTimelineStore === false ? undefined : new TestDurableTimelineStore();
    const manager = new AgentManager({
      registry: storage,
      ...(durableTimelineStore ? { durableTimelineStore } : {}),
      ...(options?.clients ? { clients: options.clients } : {}),
      logger,
    });
    const generateStub = vi.fn();
    const emittedEvents: Array<{ type: string; agent?: unknown }> = [];
    manager.subscribe((event) => emittedEvents.push(event as { type: string; agent?: unknown }), {
      replayState: false,
    });

    const controller = createAgentIdleRecap({
      idleRecapConfig: { ...DEFAULT_IDLE_CONFIG, ...options?.idleRecapConfig },
      autoTitleConfig: { ...DEFAULT_TITLE_CONFIG, ...options?.autoTitleConfig },
      agentManager: manager,
      agentStorage: storage,
      providerSnapshotManager: {
        listProviders: vi.fn().mockResolvedValue([
          {
            provider: "antigravity",
            status: "ready" as const,
            enabled: true,
            models: [
              {
                provider: "antigravity",
                id: "gemini-3.8-flash",
                label: "Gemini 3.8 Flash",
                isDefault: true,
                thinkingOptions: [{ id: "low", label: "Low" }],
              },
            ],
          },
        ]),
      },
      readDaemonConfig: () => ({
        metadataGeneration: {
          providers: [
            { provider: "antigravity", model: "gemini-3.8-flash", thinkingOptionId: "low" },
          ],
        },
      }),
      logger,
      autoSchedule: options?.autoSchedule ?? false,
      batchCooldownMs: options?.batchCooldownMs,
      retryDelayMs: options?.retryDelayMs,
      timers: options?.timers,
      now: options?.timers ? undefined : () => options?.nowMs ?? NOW_MS,
      deps: {
        generateStructuredAgentResponseWithFallback: generateStub,
      },
    });

    return {
      storage,
      durableTimelineStore,
      manager,
      generateStub,
      emittedEvents,
      controller,
    };
  }

  test("summarizes closed idle human sessions without waking runtimes, updates title, and preserves updatedAt", async () => {
    const h = setupHarness();
    const record = makeStoredRecord();
    await h.storage.upsert(record);
    h.durableTimelineStore.seed(
      record.id,
      [
        { type: "user_message", text: "帮我看一下这个配置怎么改" },
        {
          type: "assistant_message",
          text: "已经定位到 config.json 中的 metadataGeneration 配置项。",
        },
      ],
      FIVE_HOURS_AGO,
    );

    h.generateStub.mockResolvedValueOnce({
      summary: "已排查 metadataGeneration 配置结构，准备切换默认模型并补充闲置总结开关。",
      nextSteps: ["修改配置字段并重启验证"],
      shouldUpdateTitle: true,
      title: "元数据配置调整",
    });

    await h.controller.sweepNow();

    expect(h.generateStub).toHaveBeenCalledTimes(1);
    const updated = await h.storage.get(record.id);
    expect(updated?.title).toBe("元数据配置调整");
    expect(updated?.updatedAt).toBe(FIVE_HOURS_AGO);
    expect(updated?.lastActivityAt).toBe(FIVE_HOURS_AGO);
    expect(updated?.idleRecap).toEqual({
      summary: "已排查 metadataGeneration 配置结构，准备切换默认模型并补充闲置总结开关。",
      nextSteps: ["修改配置字段并重启验证"],
      generatedAt: "2026-11-30T12:00:00.000Z",
      basedOnActivityAt: FIVE_HOURS_AGO,
    });

    const projected = buildStoredAgentPayload(
      updated!,
      new Set(["claude"]),
      (_provider, own) => own ?? {},
    );
    expect(projected.idleRecap).toEqual({
      summary: "已排查 metadataGeneration 配置结构，准备切换默认模型并补充闲置总结开关。",
      nextSteps: ["修改配置字段并重启验证"],
      generatedAt: "2026-11-30T12:00:00.000Z",
      basedOnActivityAt: FIVE_HOURS_AGO,
    });

    // Idempotent on second sweep for the same idle activity timestamp.
    await h.controller.sweepNow();
    expect(h.generateStub).toHaveBeenCalledTimes(1);

    // Dismiss removes recap from projection without changing updatedAt or regenerating for same window.
    await h.manager.dismissIdleRecap(record.id);
    const afterDismiss = await h.storage.get(record.id);
    expect(afterDismiss?.updatedAt).toBe(FIVE_HOURS_AGO);
    const projectedAfterDismiss = buildStoredAgentPayload(
      afterDismiss!,
      new Set(["claude"]),
      (_provider, own) => own ?? {},
    );
    expect("idleRecap" in projectedAfterDismiss).toBe(false);

    await h.controller.sweepNow();
    expect(h.generateStub).toHaveBeenCalledTimes(1);
    h.controller.close();
  });

  test("skips manual rename when title is locked and allowOverwriteManualTitle is false", async () => {
    const h = setupHarness();
    const record = makeStoredRecord({
      title: "我手动改好的标题",
      autoTitle: { state: "locked", updatedAt: FIVE_HOURS_AGO },
    });
    await h.storage.upsert(record);
    h.durableTimelineStore.seed(
      record.id,
      [
        { type: "user_message", text: "排查打包脚本问题" },
        { type: "assistant_message", text: "修复了脚本路径。" },
      ],
      FIVE_HOURS_AGO,
    );

    h.generateStub.mockResolvedValueOnce({
      summary: "已修复构建脚本路径问题，等待回归验证。",
      nextSteps: [],
    });

    await h.controller.sweepNow();

    expect(h.generateStub).toHaveBeenCalledTimes(1);
    const schemaName = h.generateStub.mock.calls[0]?.[0]?.schemaName;
    expect(schemaName).toBe("AgentIdleRecap");
    const updated = await h.storage.get(record.id);
    expect(updated?.title).toBe("我手动改好的标题");
    expect(updated?.idleRecap?.summary).toBe("已修复构建脚本路径问题，等待回归验证。");
    h.controller.close();
  });

  test("skips agent-created, below-threshold, running, and >7d sessions by default", async () => {
    const h = setupHarness();
    const agentCreated = makeStoredRecord({
      id: "agent-created-1",
      createdBy: "agent",
      labels: { "paseo.parent-agent-id": "parent-1" },
    });
    const recentHuman = makeStoredRecord({
      id: "human-recent-1",
      updatedAt: ONE_HOUR_AGO,
      lastActivityAt: ONE_HOUR_AGO,
      lastUserMessageAt: ONE_HOUR_AGO,
    });
    const staleHuman = makeStoredRecord({
      id: "human-stale-1",
      updatedAt: "2026-11-20T00:00:00.000Z",
      lastActivityAt: "2026-11-20T00:00:00.000Z",
      lastUserMessageAt: "2026-11-20T00:00:00.000Z",
    });
    const runningHuman = makeStoredRecord({
      id: "human-running-1",
      lastStatus: "running",
    });

    for (const item of [agentCreated, recentHuman, staleHuman, runningHuman]) {
      await h.storage.upsert(item);
      h.durableTimelineStore.seed(
        item.id,
        [{ type: "user_message", text: "Task" }],
        item.updatedAt,
      );
    }

    await h.controller.sweepNow();
    expect(h.generateStub).not.toHaveBeenCalled();

    h.controller.updateConfig(
      { ...DEFAULT_IDLE_CONFIG, includeAgentCreated: true },
      DEFAULT_TITLE_CONFIG,
    );
    h.generateStub.mockResolvedValueOnce({
      summary: "子 Agent 已完成局部检查。",
      nextSteps: [],
      shouldUpdateTitle: false,
      title: null,
    });
    await h.controller.sweepNow();
    expect(h.generateStub).toHaveBeenCalledTimes(1);
    expect((await h.storage.get("agent-created-1"))?.idleRecap?.summary).toBe(
      "子 Agent 已完成局部检查。",
    );
    h.controller.close();
  });

  test("caps sweep to 3 newest idle candidates and stops retrying after 2 failures per activity window", async () => {
    const h = setupHarness();
    const timestamps = [
      "2026-11-30T03:00:00.000Z",
      "2026-11-30T04:00:00.000Z",
      "2026-11-30T05:00:00.000Z",
      "2026-11-30T06:00:00.000Z",
    ];
    for (const [idx, ts] of timestamps.entries()) {
      const id = `agent-${idx + 1}`;
      await h.storage.upsert(
        makeStoredRecord({
          id,
          updatedAt: ts,
          lastActivityAt: ts,
          lastUserMessageAt: ts,
        }),
      );
      h.durableTimelineStore.seed(
        id,
        [
          { type: "user_message", text: `Task ${idx + 1}` },
          { type: "assistant_message", text: `Done ${idx + 1}` },
        ],
        ts,
      );
    }

    h.generateStub.mockResolvedValue({
      summary: "已完成一轮处理。",
      nextSteps: [],
      shouldUpdateTitle: false,
      title: null,
    });

    await h.controller.sweepNow();
    // Should process newest 3 (agent-4, agent-3, agent-2) first, leaving agent-1 for next sweep.
    expect(h.generateStub).toHaveBeenCalledTimes(3);
    expect((await h.storage.get("agent-4"))?.idleRecap).toBeDefined();
    expect((await h.storage.get("agent-1"))?.idleRecap).toBeUndefined();

    // Force remaining candidate agent-1 to fail twice, then verify third sweep skips it.
    h.generateStub.mockRejectedValue(new Error("model failed"));
    await h.controller.sweepNow();
    await h.controller.sweepNow();
    await h.controller.sweepNow();
    expect(h.generateStub).toHaveBeenCalledTimes(5);
    h.controller.close();
  });

  test("generates recap without renaming when idleRecap.includeAgentCreated is true and autoAgentTitle.includeAgentCreated is false", async () => {
    const h = setupHarness({
      idleRecapConfig: { includeAgentCreated: true },
      autoTitleConfig: {
        enabled: true,
        renameOnIdleRecap: true,
        includeAgentCreated: false,
      },
    });
    const record = makeStoredRecord({
      id: "agent-created-recap-only",
      title: "原始子 Agent 提示词",
      createdBy: "agent",
      labels: { "paseo.parent-agent-id": "parent-1" },
      autoTitle: {
        state: "pending",
        initialTitle: "原始子 Agent 提示词",
        updatedAt: FIVE_HOURS_AGO,
      },
    });
    await h.storage.upsert(record);
    h.durableTimelineStore.seed(
      record.id,
      [
        { type: "user_message", text: "运行子任务检查脚本" },
        { type: "assistant_message", text: "脚本检查通过，无异常。" },
      ],
      FIVE_HOURS_AGO,
    );

    const renameSpy = vi.spyOn(h.manager, "applyAutoGeneratedTitle");
    h.generateStub.mockResolvedValueOnce({
      summary: "子任务检查脚本运行完成，未发现异常。",
      nextSteps: [],
    });

    await h.controller.sweepNow();

    expect(h.generateStub).toHaveBeenCalledTimes(1);
    expect(h.generateStub.mock.calls[0]?.[0]?.schemaName).toBe("AgentIdleRecap");
    expect(renameSpy).not.toHaveBeenCalled();
    const updated = await h.storage.get(record.id);
    expect(updated?.title).toBe("原始子 Agent 提示词");
    expect(updated?.idleRecap?.summary).toBe("子任务检查脚本运行完成，未发现异常。");
    h.controller.close();
  });

  test("reads persisted provider history transiently when no durable timeline store is configured", async () => {
    const fakeProvider = createFakeHistoryClient(
      "claude",
      new Map([
        [
          "sess-persisted-1",
          [
            { type: "user_message", text: "帮我排查重启后闲置总结不生效的问题" },
            { type: "assistant_message", text: "已确认重启后内存 timelineStore 为空。" },
          ],
        ],
      ]),
    );
    const h = setupHarness({
      useDurableTimelineStore: false,
      clients: { claude: fakeProvider.client },
    });
    const record = makeStoredRecord({
      id: "unloaded-after-restart",
      persistence: { provider: "claude", sessionId: "sess-persisted-1" },
    });
    await h.storage.upsert(record);

    h.generateStub.mockResolvedValueOnce({
      summary: "已定位 daemon 重启后内存时间线为空导致后台总结跳过的问题。",
      nextSteps: ["补齐持久化历史只读回退"],
      shouldUpdateTitle: false,
      title: null,
    });

    await h.controller.sweepNow();

    expect(fakeProvider.resumeCalls).toEqual([
      { sessionId: "sess-persisted-1", purpose: "history" },
    ]);
    expect(fakeProvider.closedSessionIds).toEqual(["sess-persisted-1"]);
    expect(h.manager.getAgent(record.id)).toBeNull();
    const updated = await h.storage.get(record.id);
    expect(updated?.updatedAt).toBe(FIVE_HOURS_AGO);
    expect(updated?.lastActivityAt).toBe(FIVE_HOURS_AGO);
    expect(updated?.idleRecap?.summary).toBe(
      "已定位 daemon 重启后内存时间线为空导致后台总结跳过的问题。",
    );
    h.controller.close();
  });

  test("skips empty-history sessions without blocking older valid candidates", async () => {
    const fakeProvider = createFakeHistoryClient(
      "claude",
      new Map([
        ["sess-empty-1", []],
        ["sess-empty-2", []],
        ["sess-empty-3", []],
        [
          "sess-valid-4",
          [
            { type: "user_message", text: "检查闲置总结队头阻塞问题" },
            { type: "assistant_message", text: "确认空时间线占用了批次名额。" },
          ],
        ],
      ]),
    );
    const h = setupHarness({
      useDurableTimelineStore: false,
      clients: { claude: fakeProvider.client },
    });
    const records = [
      makeStoredRecord({
        id: "empty-newest-1",
        updatedAt: "2026-11-30T07:30:00.000Z",
        lastActivityAt: "2026-11-30T07:30:00.000Z",
        lastUserMessageAt: "2026-11-30T07:30:00.000Z",
        persistence: { provider: "claude", sessionId: "sess-empty-1" },
      }),
      makeStoredRecord({
        id: "empty-newest-2",
        updatedAt: "2026-11-30T07:20:00.000Z",
        lastActivityAt: "2026-11-30T07:20:00.000Z",
        lastUserMessageAt: "2026-11-30T07:20:00.000Z",
        persistence: { provider: "claude", sessionId: "sess-empty-2" },
      }),
      makeStoredRecord({
        id: "empty-newest-3",
        updatedAt: "2026-11-30T07:10:00.000Z",
        lastActivityAt: "2026-11-30T07:10:00.000Z",
        lastUserMessageAt: "2026-11-30T07:10:00.000Z",
        persistence: { provider: "claude", sessionId: "sess-empty-3" },
      }),
      makeStoredRecord({
        id: "valid-older-4",
        updatedAt: "2026-11-30T06:00:00.000Z",
        lastActivityAt: "2026-11-30T06:00:00.000Z",
        lastUserMessageAt: "2026-11-30T06:00:00.000Z",
        persistence: { provider: "claude", sessionId: "sess-valid-4" },
      }),
    ];
    for (const record of records) {
      await h.storage.upsert(record);
    }

    h.generateStub.mockResolvedValueOnce({
      summary: "已确认空时间线不会再阻断后续对话生成总结。",
      nextSteps: [],
      shouldUpdateTitle: false,
      title: null,
    });

    await h.controller.sweepNow();

    expect(h.generateStub).toHaveBeenCalledTimes(1);
    expect((await h.storage.get("valid-older-4"))?.idleRecap?.summary).toBe(
      "已确认空时间线不会再阻断后续对话生成总结。",
    );

    // Subsequent sweep must not reopen the 3 empty sessions for the same activity timestamp.
    const callsAfterFirstSweep = fakeProvider.resumeCalls.length;
    await h.controller.sweepNow();
    expect(fakeProvider.resumeCalls.length).toBe(callsAfterFirstSweep);
    h.controller.close();
  });

  test("defers unloaded sessions until their provider registers and retries on notifyProvidersChanged", async () => {
    const timers = new FakeIdleRecapTimers(NOW_MS);
    const h = setupHarness({
      useDurableTimelineStore: false,
      clients: {},
      autoSchedule: true,
      timers,
    });
    const record = makeStoredRecord({
      id: "plugin-provider-agent",
      provider: "antigravity",
      persistence: { provider: "antigravity", sessionId: "sess-ag-1" },
    });
    await h.storage.upsert(record);

    await h.controller.start();
    expect(h.generateStub).not.toHaveBeenCalled();
    expect(timers.activeTimers()).toHaveLength(0);

    // Simulate plugin provider finishing registration later.
    const agProvider = createFakeHistoryClient(
      "antigravity",
      new Map([
        [
          "sess-ag-1",
          [
            { type: "user_message", text: "分析插件启动时序" },
            { type: "assistant_message", text: "插件 provider 注册晚于 bootstrap 初始化。" },
          ],
        ],
      ]),
    );
    h.manager.updateProviderRegistry({
      clients: { antigravity: agProvider.client },
      providerDefinitions: {},
    });
    h.generateStub.mockResolvedValueOnce({
      summary: "插件 provider 注册完成后自动恢复了闲置总结。",
      nextSteps: [],
      shouldUpdateTitle: false,
      title: null,
    });

    h.controller.notifyProvidersChanged();
    await flushAsyncWork();

    expect(h.generateStub).toHaveBeenCalledTimes(1);
    expect((await h.storage.get(record.id))?.idleRecap?.summary).toBe(
      "插件 provider 注册完成后自动恢复了闲置总结。",
    );
    expect(timers.activeTimers()).toHaveLength(0);
    h.controller.close();
  });

  test("schedules one exact deadline timer instead of minute polling and stops when idle", async () => {
    const timers = new FakeIdleRecapTimers(NOW_MS);
    const h = setupHarness({
      autoSchedule: true,
      timers,
    });
    const record = makeStoredRecord({
      id: "upcoming-agent",
      updatedAt: ONE_HOUR_AGO,
      lastActivityAt: ONE_HOUR_AGO,
      lastUserMessageAt: ONE_HOUR_AGO,
    });
    await h.storage.upsert(record);
    h.durableTimelineStore!.seed(
      record.id,
      [
        { type: "user_message", text: "优化调度器" },
        { type: "assistant_message", text: "改为事件驱动精确单次定时。" },
      ],
      ONE_HOUR_AGO,
    );

    await h.controller.start();
    // 1h idle with 4h threshold -> exactly one timer armed for 3 hours.
    expect(h.generateStub).not.toHaveBeenCalled();
    expect(timers.activeTimers()).toHaveLength(1);
    expect(timers.activeTimers()[0]?.delayMs).toBe(3 * 3_600_000);

    h.generateStub.mockResolvedValueOnce({
      summary: "已完成事件驱动单次定时调度改造。",
      nextSteps: [],
      shouldUpdateTitle: false,
      title: null,
    });

    const firedDelay = timers.fireNext();
    expect(firedDelay).toBe(3 * 3_600_000);
    await flushAsyncWork();

    expect(h.generateStub).toHaveBeenCalledTimes(1);
    expect((await h.storage.get(record.id))?.idleRecap?.summary).toBe(
      "已完成事件驱动单次定时调度改造。",
    );
    // No pending candidates remain -> zero timers armed.
    expect(timers.activeTimers()).toHaveLength(0);
    h.controller.close();
  });

  test("continues remaining due candidates via one-shot cooldown timer after hitting batch cap", async () => {
    const timers = new FakeIdleRecapTimers(NOW_MS);
    const h = setupHarness({
      autoSchedule: true,
      timers,
      batchCooldownMs: 15_000,
    });
    const timestamps = [
      "2026-11-30T03:00:00.000Z",
      "2026-11-30T04:00:00.000Z",
      "2026-11-30T05:00:00.000Z",
      "2026-11-30T06:00:00.000Z",
    ];
    for (const [idx, ts] of timestamps.entries()) {
      const id = `batch-agent-${idx + 1}`;
      await h.storage.upsert(
        makeStoredRecord({
          id,
          updatedAt: ts,
          lastActivityAt: ts,
          lastUserMessageAt: ts,
        }),
      );
      h.durableTimelineStore!.seed(
        id,
        [
          { type: "user_message", text: `Task ${idx + 1}` },
          { type: "assistant_message", text: `Done ${idx + 1}` },
        ],
        ts,
      );
    }

    h.generateStub.mockResolvedValue({
      summary: "批量到期总结完成。",
      nextSteps: [],
      shouldUpdateTitle: false,
      title: null,
    });

    await h.controller.start();
    expect(h.generateStub).toHaveBeenCalledTimes(3);
    expect(timers.activeTimers()).toHaveLength(1);
    expect(timers.activeTimers()[0]?.delayMs).toBe(15_000);

    timers.fireNext();
    await flushAsyncWork();

    expect(h.generateStub).toHaveBeenCalledTimes(4);
    expect((await h.storage.get("batch-agent-1"))?.idleRecap?.summary).toBe("批量到期总结完成。");
    expect(timers.activeTimers()).toHaveLength(0);
    h.controller.close();
  });

  test("catches up immediately on recheckDue after wall-clock jump (sleep wake-up)", async () => {
    const timers = new FakeIdleRecapTimers(NOW_MS);
    const h = setupHarness({
      autoSchedule: true,
      timers,
    });
    const record = makeStoredRecord({
      id: "sleep-wake-agent",
      updatedAt: ONE_HOUR_AGO,
      lastActivityAt: ONE_HOUR_AGO,
      lastUserMessageAt: ONE_HOUR_AGO,
    });
    await h.storage.upsert(record);
    h.durableTimelineStore!.seed(
      record.id,
      [
        { type: "user_message", text: "验证休眠唤醒补偿" },
        { type: "assistant_message", text: "挂钟前进后立即检查到期任务。" },
      ],
      ONE_HOUR_AGO,
    );

    await h.controller.start();
    expect(timers.activeTimers()).toHaveLength(1);
    expect(h.generateStub).not.toHaveBeenCalled();

    // Simulate OS sleep: wall clock advances 4 hours while monotonic timer did not fire.
    timers.currentMs += 4 * 3_600_000;
    h.generateStub.mockResolvedValueOnce({
      summary: "休眠唤醒后立即补发了到期总结。",
      nextSteps: [],
      shouldUpdateTitle: false,
      title: null,
    });

    h.controller.recheckDue();
    await flushAsyncWork();

    expect(h.generateStub).toHaveBeenCalledTimes(1);
    expect((await h.storage.get(record.id))?.idleRecap?.summary).toBe(
      "休眠唤醒后立即补发了到期总结。",
    );
    expect(timers.activeTimers()).toHaveLength(0);
    h.controller.close();
  });

  test("arms and cancels deadline timer reactively from agent_state lifecycle events without polling", async () => {
    const timers = new FakeIdleRecapTimers(NOW_MS);
    const subscribers = new Set<(event: unknown) => void>();
    const dir = mkdtempSync(path.join(os.tmpdir(), "paseo-idle-recap-events-"));
    dirs.push(dir);
    const logger = createTestLogger();
    const storage = new AgentStorage(dir, logger);
    const generateStub = vi.fn().mockResolvedValue({
      summary: "事件驱动生命周期验证通过。",
      nextSteps: [],
      shouldUpdateTitle: false,
      title: null,
    });

    const record = makeStoredRecord({
      id: "live-reactive-agent",
      updatedAt: new Date(NOW_MS).toISOString(),
      lastActivityAt: new Date(NOW_MS).toISOString(),
      lastUserMessageAt: new Date(NOW_MS).toISOString(),
      lastStatus: "idle",
    });

    const mockManager = {
      getAgent: vi.fn().mockReturnValue(null),
      readTimelineItemsForSummary: vi.fn().mockResolvedValue([]),
      readTimelineForSummary: vi.fn().mockResolvedValue({
        status: "ready" as const,
        items: [
          { type: "user_message" as const, text: "测试实时事件" },
          { type: "assistant_message" as const, text: "收到，准备验证定时器切换。" },
        ],
      }),
      applyIdleRecap: vi.fn(
        async (agentId: string, recap: NonNullable<StoredAgentRecord["idleRecap"]>) => {
          await storage.setIdleRecap(agentId, recap);
          return { applied: true };
        },
      ),
      applyAutoGeneratedTitle: vi.fn().mockResolvedValue({ applied: false }),
      subscribe(cb: (event: unknown) => void) {
        subscribers.add(cb);
        return () => subscribers.delete(cb);
      },
    };

    const controller = createAgentIdleRecap({
      idleRecapConfig: DEFAULT_IDLE_CONFIG,
      autoTitleConfig: DEFAULT_TITLE_CONFIG,
      agentManager: mockManager as never,
      agentStorage: storage,
      providerSnapshotManager: {
        listProviders: vi.fn().mockResolvedValue([
          {
            provider: "antigravity",
            status: "ready" as const,
            enabled: true,
            models: [
              {
                provider: "antigravity",
                id: "gemini-3.8-flash",
                label: "Gemini 3.8 Flash",
                isDefault: true,
                thinkingOptions: [{ id: "low", label: "Low" }],
              },
            ],
          },
        ]),
      },
      readDaemonConfig: () => ({
        metadataGeneration: {
          providers: [
            { provider: "antigravity", model: "gemini-3.8-flash", thinkingOptionId: "low" },
          ],
        },
      }),
      logger,
      autoSchedule: true,
      timers,
      deps: {
        generateStructuredAgentResponseWithFallback: generateStub,
      },
    });

    await controller.start();
    expect(timers.activeTimers()).toHaveLength(0);

    await storage.upsert(record);
    const emitState = (lifecycle: "idle" | "running", updatedAtMs: number) => {
      for (const cb of subscribers) {
        cb({
          type: "agent_state",
          agent: {
            id: record.id,
            provider: "claude",
            cwd: record.cwd,
            lifecycle,
            createdAt: new Date(NOW_MS),
            updatedAt: new Date(updatedAtMs),
            lastUserMessageAt: new Date(NOW_MS),
            labels: {},
            createdBy: "human",
            internal: false,
            background: false,
          },
        });
      }
    };

    // Turn finishes -> arms a single 4h timer immediately.
    emitState("idle", NOW_MS);
    expect(timers.activeTimers()).toHaveLength(1);
    expect(timers.activeTimers()[0]?.delayMs).toBe(4 * 3_600_000);

    // User sends a new message 1h later -> running cancels timer completely.
    timers.currentMs = NOW_MS + 3_600_000;
    emitState("running", timers.currentMs);
    expect(timers.activeTimers()).toHaveLength(0);

    // New turn finishes at +1h02m -> arms a single 4h timer from the new timestamp.
    const nextIdleMs = NOW_MS + 3_600_000 + 120_000;
    timers.currentMs = nextIdleMs;
    const nextIdleIso = new Date(nextIdleMs).toISOString();
    await storage.upsert({
      ...record,
      updatedAt: nextIdleIso,
      lastActivityAt: nextIdleIso,
      lastUserMessageAt: nextIdleIso,
    });
    emitState("idle", nextIdleMs);
    expect(timers.activeTimers()).toHaveLength(1);
    expect(timers.activeTimers()[0]?.delayMs).toBe(4 * 3_600_000);

    // Firing that single timer generates the recap once and leaves zero timers armed.
    timers.fireNext();
    await flushAsyncWork();
    expect(generateStub).toHaveBeenCalledTimes(1);
    expect((await storage.get(record.id))?.idleRecap?.basedOnActivityAt).toBe(nextIdleIso);
    expect(timers.activeTimers()).toHaveLength(0);
    controller.close();
  });
});
