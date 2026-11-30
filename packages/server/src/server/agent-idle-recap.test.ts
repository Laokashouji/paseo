import { mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createTestLogger } from "../test-utils/test-logger.js";
import { AgentManager } from "./agent/agent-manager.js";
import { buildStoredAgentPayload } from "./agent/agent-projections.js";
import type { AgentTimelineItem } from "./agent/agent-sdk-types.js";
import { AgentStorage, type StoredAgentRecord } from "./agent/agent-storage.js";
import { InMemoryAgentTimelineStore } from "./agent/agent-timeline-store.js";
import type {
  AgentTimelineFetchOptions,
  AgentTimelineFetchResult,
  AgentTimelineRow,
  AgentTimelineStore,
} from "./agent/agent-timeline-store-types.js";
import { createAgentIdleRecap } from "./agent-idle-recap.js";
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
  }) {
    const dir = mkdtempSync(path.join(os.tmpdir(), "paseo-idle-recap-test-"));
    dirs.push(dir);
    const logger = createTestLogger();
    const storage = new AgentStorage(dir, logger);
    const durableTimelineStore = new TestDurableTimelineStore();
    const manager = new AgentManager({
      registry: storage,
      durableTimelineStore,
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
      sweepIntervalMs: 0,
      now: () => options?.nowMs ?? NOW_MS,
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
});
