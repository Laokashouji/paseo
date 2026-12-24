import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type {
  AgentToolContext,
  PluginHandlerContext,
  PluginServerContext,
} from "@getpaseo/plugin/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatDecisionSidebarBadge } from "../client/sidebar-badge.js";
import {
  DECISION_CARD_ROUTING_SYSTEM_INSTRUCTIONS,
  DecisionBoardService,
  formatBoardForTool,
} from "../server/decision-service.js";
import { attachDecisionBoardHooks, createDecisionBoardTools } from "../server/tools.js";
import { DECISION_CUSTOM_OPTION_VALUE } from "../shared/schema.js";

let tempDir: string;
let prevStateDir: string | undefined;

beforeEach(async () => {
  tempDir = await mkdtemp(path.join(os.tmpdir(), "paseo-decision-board-test-"));
  prevStateDir = process.env.PASEO_DECISION_BOARD_DIR;
  process.env.PASEO_DECISION_BOARD_DIR = tempDir;
});

afterEach(async () => {
  if (prevStateDir === undefined) {
    delete process.env.PASEO_DECISION_BOARD_DIR;
  } else {
    process.env.PASEO_DECISION_BOARD_DIR = prevStateDir;
  }
  await rm(tempDir, { recursive: true, force: true });
});

function createMockPaseo(
  options?:
    | ((prompt: string) => Promise<void>)
    | {
        sendImpl?: (prompt: string) => Promise<void>;
        activeAgents?: Array<{
          id: string;
          workspaceId: string | null;
          background?: boolean;
        }>;
      },
): {
  paseo: PluginHandlerContext["paseo"];
  sendSpy: ReturnType<typeof vi.fn>;
  listSpy: ReturnType<typeof vi.fn>;
} {
  const sendImpl = typeof options === "function" ? options : options?.sendImpl;
  const activeAgents = typeof options === "function" ? [] : (options?.activeAgents ?? []);
  const sendSpy = vi.fn(sendImpl ?? (async () => {}));
  const listSpy = vi.fn(async () => ({
    entries: activeAgents.map((agent) => ({
      agent: {
        id: agent.id,
        workspaceId: agent.workspaceId,
        background: agent.background ?? false,
      },
    })),
  }));
  const paseo = {
    agents: {
      list: listSpy,
      ref: () => ({
        send: sendSpy,
      }),
    },
  } as unknown as PluginHandlerContext["paseo"];
  return { paseo, sendSpy, listSpy };
}

describe("DecisionBoardService", () => {
  it("opens one card for independent decisions, never for a single new question, and keeps the last pending item editable", async () => {
    const service = new DecisionBoardService();
    const agentId = "agent-batch";
    const tool = createDecisionBoardTools(service).find((t) => t.name === "decision_upsert")!;
    const context = { agent: { id: agentId } } as AgentToolContext;
    const upsert = (input: unknown) => tool.execute(tool.input.parse(input), context);
    const notify = vi.fn();
    service.onChange(notify);
    const rollout = {
      id: "rollout",
      title: "发布预览版？",
      summary: "构建已完成",
      options: [
        { value: "yes", label: "执行" },
        { value: "no", label: "不执行" },
      ],
    };
    const retention = {
      id: "retention",
      title: "日志保留多久？",
      summary: "当前为 30 天",
      options: ["7", "30", "90"].map((value) => ({ value, label: value + " 天" })),
    };

    for (const single of [rollout, retention]) {
      expect(await upsert(single)).toMatchObject({
        isError: true,
        text: expect.stringContaining("文字"),
      });
    }
    expect(
      (await upsert({ ...rollout, additionalItems: [{ ...rollout, id: " rollout " }] })).isError,
    ).toBe(true);
    expect(
      (await upsert({ ...rollout, additionalItems: [{ ...retention, title: " " }] })).isError,
    ).toBe(true);
    expect(notify).not.toHaveBeenCalled();
    expect(await service.buildPromptReminder(agentId)).toBeNull();

    const batch = { ...rollout, additionalItems: [retention] };
    expect((await upsert(batch)).isError).toBeFalsy();
    expect((await upsert(batch)).isError).toBeFalsy();
    expect(notify).toHaveBeenCalledTimes(1);
    expect(await service.getSnapshot(agentId)).toMatchObject({ revision: 1, pendingCount: 2 });

    const { paseo, sendSpy } = createMockPaseo();
    const submitted = await service.submitDecisions(paseo, {
      agentId,
      selections: [{ itemId: rollout.id, expectedRevision: 1, optionValue: "yes" }],
    });
    expect(submitted.ok).toBe(true);
    expect(sendSpy.mock.calls[0]![0]).not.toContain(retention.title);
    expect((await upsert(rollout)).isError).toBe(true);
    expect((await upsert({ ...rollout, id: "unrelated" })).isError).toBe(true);
    expect((await upsert({ ...retention, summary: "当前为 7 天" })).isError).toBeFalsy();
    expect((await service.getSnapshot(agentId)).items).toMatchObject([
      { id: retention.id, revision: 2, status: "pending" },
      { id: rollout.id, revision: 1, status: "submitted" },
    ]);
  });

  it("supports item-level upsert, in-place mutation, sorting, safe link filtering, and removal", async () => {
    const service = new DecisionBoardService();
    const changedAgents: string[] = [];
    const off = service.onChange((agentId) => changedAgents.push(agentId));

    const empty = await service.getSnapshot("agent-1");
    expect(empty.items).toEqual([]);
    expect(empty.pendingCount).toBe(0);
    expect(await service.buildPromptReminder("agent-1")).toBeNull();

    // 新增普通项 + 紧急项，验证紧急项排在首位且非法协议链接被过滤
    const first = await service.upsertDecision("agent-1", {
      id: "pr-795",
      title: "通约移动端 PR #795 放行",
      summary: "单测全绿，仅余埋点基线误报",
      detail: "- 后端 PR #799 已补齐 4 个 v2 埋点",
      links: [
        { label: "PR #795", url: "https://github.com/org/repo/pull/795" },
        { label: "Bad", url: "javascript:alert(1)" },
      ],
      options: [
        { value: "ack", label: "代发 /review-ack 合并", recommended: true },
        { value: "rebase", label: "拉最新基线重推" },
      ],
    });
    expect(first.created).toBe(true);
    expect(first.item.revision).toBe(1);
    expect(first.item.links).toEqual([
      { label: "PR #795", url: "https://github.com/org/repo/pull/795" },
    ]);

    // 幂等重复 upsert 不应递增版本也不触发广播
    const beforeCount = changedAgents.length;
    const same = await service.upsertDecision("agent-1", {
      id: "pr-795",
      title: "通约移动端 PR #795 放行",
      summary: "单测全绿，仅余埋点基线误报",
      detail: "- 后端 PR #799 已补齐 4 个 v2 埋点",
      links: [{ label: "PR #795", url: "https://github.com/org/repo/pull/795" }],
      options: [
        { value: "ack", label: "代发 /review-ack 合并", recommended: true },
        { value: "rebase", label: "拉最新基线重推" },
      ],
    });
    expect(same.changed).toBe(false);
    expect(same.item.revision).toBe(1);
    expect(changedAgents.length).toBe(beforeCount);

    // 新增紧急项，自动排在前面
    const urgent = await service.upsertDecision("agent-1", {
      id: "ops-disk",
      title: "运维机系统盘超 81%",
      summary: "可先清 7.13 GiB 零干扰缓存",
      priority: "urgent",
      options: [
        { value: "clean", label: "批准零干扰清理", recommended: true },
        { value: "wait", label: "暂不清理" },
      ],
    });
    expect(urgent.snapshot.items.map((i) => i.id)).toEqual(["ops-disk", "pr-795"]);
    expect(urgent.snapshot.urgentCount).toBe(1);

    // 原地修改 pr-795，revision 递增且不影响 ops-disk
    const updated = await service.upsertDecision("agent-1", {
      id: "pr-795",
      title: "通约移动端 PR #795 放行",
      summary: "最新发现 1 处合并冲突，需先 rebase",
      options: [
        { value: "fix", label: "让子 Agent 解冲突", recommended: true },
        { value: "hold", label: "挂起等待" },
      ],
    });
    expect(updated.created).toBe(false);
    expect(updated.changed).toBe(true);
    expect(updated.item.revision).toBe(2);
    expect(updated.snapshot.pendingCount).toBe(2);

    // 告警自愈自动移除 ops-disk
    const removed = await service.removeDecisions("agent-1", ["ops-disk"]);
    expect(removed.removedIds).toEqual(["ops-disk"]);
    expect(removed.snapshot.items.map((i) => i.id)).toEqual(["pr-795"]);
    expect(removed.snapshot.urgentCount).toBe(0);

    off();
  });

  it("supports partial batch submit, stale revision guard, custom input, and send failure rollback", async () => {
    const service = new DecisionBoardService();
    await service.upsertDecision("agent-2", {
      id: "item-a",
      title: "底座发版",
      summary: "4 个 PR 已在 staging 通过",
      priority: "urgent",
      options: [
        { value: "ship", label: "立即发版", recommended: true },
        { value: "defer", label: "暂缓" },
      ],
    });
    await service.upsertDecision("agent-2", {
      id: "item-b",
      title: "移动端 PR 放行",
      summary: "可走 /review-ack",
      options: [
        { value: "ack", label: "立即 ack", recommended: true },
        { value: "rebase", label: "重推" },
      ],
    });
    await service.upsertDecision("agent-2", {
      id: "item-c",
      title: "是否群里催一下",
      summary: "仅剩 API 权限未开",
      options: [{ value: "nudge", label: "群里提醒", recommended: true }],
    });

    // 1. 乐观并发保护：item-b 被原地更新后，用旧 expectedRevision=1 提交必须被拦截且不发送消息
    await service.upsertDecision("agent-2", {
      id: "item-b",
      title: "移动端 PR 放行",
      summary: "新发现 1 处冲突",
      options: [{ value: "fix", label: "先解冲突", recommended: true }],
    });
    const staleMock = createMockPaseo();
    const staleRes = await service.submitDecisions(staleMock.paseo, {
      agentId: "agent-2",
      selections: [
        { itemId: "item-a", expectedRevision: 1, optionValue: "ship" },
        { itemId: "item-b", expectedRevision: 1, optionValue: "ack" },
      ],
    });
    expect(staleRes.ok).toBe(false);
    expect(staleRes.staleIds).toEqual(["item-b"]);
    expect(staleMock.sendSpy).not.toHaveBeenCalled();

    // 2. 发送失败时不锁定状态，允许用户重试
    const failMock = createMockPaseo(async () => {
      throw new Error("daemon offline");
    });
    const failRes = await service.submitDecisions(failMock.paseo, {
      agentId: "agent-2",
      selections: [{ itemId: "item-a", expectedRevision: 1, optionValue: "ship" }],
    });
    expect(failRes.ok).toBe(false);
    expect(failRes.error).toContain("daemon offline");
    expect((await service.getSnapshot("agent-2")).pendingCount).toBe(3);

    // 3. 分批提交 item-a（标准项+备注）和 item-c（自定义指令），item-b 继续保留为待拍板置顶
    const okMock = createMockPaseo();
    const okRes = await service.submitDecisions(okMock.paseo, {
      agentId: "agent-2",
      selections: [
        { itemId: "item-a", expectedRevision: 1, optionValue: "ship", note: "发完顺手通知群里" },
        {
          itemId: "item-c",
          expectedRevision: 1,
          optionValue: DECISION_CUSTOM_OPTION_VALUE,
          customText: "我晚点私聊沟通",
        },
      ],
    });
    expect(okRes.ok).toBe(true);
    expect(okRes.submittedIds).toEqual(["item-a", "item-c"]);
    expect(okMock.sendSpy).toHaveBeenCalledTimes(1);
    const sentPrompt = okMock.sendSpy.mock.calls[0]![0] as string;
    expect(sentPrompt).toContain("[item-a]");
    expect(sentPrompt).toContain("发完顺手通知群里");
    expect(sentPrompt).toContain("[item-c]");
    expect(sentPrompt).toContain("自定义指令：我晚点私聊沟通");

    // 排序校验：未选的 item-b 置顶，已提交的 item-a / item-c 沉底
    expect(okRes.snapshot.pendingCount).toBe(1);
    expect(okRes.snapshot.submittedCount).toBe(2);
    expect(okRes.snapshot.items[0]!.id).toBe("item-b");
    expect(okRes.snapshot.items[0]!.status).toBe("pending");

    // 隐藏提醒与 tool 列表均清晰列出待拍板与执行中状态
    const reminder = await service.buildPromptReminder("agent-2");
    expect(reminder).toContain("[item-b]");
    expect(reminder).toContain("[item-a]");
    expect(reminder).toContain("已提交执行中");
    expect(formatBoardForTool(okRes.snapshot)).toContain("待拍板 1 项，执行中 2 项");

    // 对已 submitted 的 item-a 再次 upsert（进入新一轮决策）自动恢复为 pending
    const reopened = await service.upsertDecision("agent-2", {
      id: "item-a",
      title: "底座发版第 2 轮确认",
      summary: "新合并了 1 个 hotfix",
      options: [{ value: "ship_v2", label: "继续发版", recommended: true }],
    });
    expect(reopened.item.status).toBe("pending");
    expect(reopened.item.revision).toBe(2);
    expect(reopened.snapshot.pendingCount).toBe(2);
    expect(reopened.snapshot.submittedCount).toBe(1);
  });

  it("rejects duplicate or reserved option values", async () => {
    const service = new DecisionBoardService();
    await expect(
      service.upsertDecision("agent-3", {
        id: "dup",
        title: "重复选项",
        summary: "测试校验",
        options: [
          { value: "a", label: "一" },
          { value: "a", label: "二" },
        ],
      }),
    ).rejects.toThrow("重复");

    await expect(
      service.upsertDecision("agent-3", {
        id: "reserved",
        title: "保留值",
        summary: "测试校验",
        options: [{ value: DECISION_CUSTOM_OPTION_VALUE, label: "其他" }],
      }),
    ).rejects.toThrow("保留值");
  });

  it("aggregates active foreground workspace summaries and excludes archived, background, and empty boards", async () => {
    const service = new DecisionBoardService();
    let workspaceSummarySignals = 0;
    const offSummary = service.onWorkspaceSummaryChange(() => {
      workspaceSummarySignals += 1;
    });

    // 零落盘文件时短路返回，不触发 agents.list
    const emptyMock = createMockPaseo({
      activeAgents: [{ id: "agent-a1", workspaceId: "ws-a" }],
    });
    const emptySummary = await service.getWorkspaceSummaries(emptyMock.paseo);
    expect(emptySummary.workspaces).toEqual({});
    expect(emptyMock.listSpy).not.toHaveBeenCalled();

    // ws-a 下有 2 个活跃对话，ws-b 下有 1 个仅执行中对话，另有后台对话、已归档对话与已清空对话
    await service.upsertDecision("agent-a1", {
      id: "urgent-1",
      title: "紧急发版确认",
      summary: "等待确认是否发布",
      priority: "urgent",
      options: [{ value: "ship", label: "发版", recommended: true }],
    });
    await service.upsertDecision("agent-a1", {
      id: "normal-1",
      title: "文案调整",
      summary: "确认按钮文案",
      options: [{ value: "ok", label: "确认" }],
    });
    await service.upsertDecision("agent-a2", {
      id: "normal-2",
      title: "依赖升级",
      summary: "是否升级补丁版",
      options: [{ value: "yes", label: "升级" }],
    });
    await service.upsertDecision("agent-a2", {
      id: "submitted-a2",
      title: "已提交项",
      summary: "提交给 Agent 执行",
      options: [{ value: "go", label: "执行" }],
    });
    const submitMock = createMockPaseo();
    await service.submitDecisions(submitMock.paseo, {
      agentId: "agent-a2",
      selections: [{ itemId: "submitted-a2", expectedRevision: 1, optionValue: "go" }],
    });

    await service.upsertDecision("agent-b1", {
      id: "submitted-b1",
      title: "仅执行中",
      summary: "已提交等待收口",
      options: [{ value: "run", label: "执行" }],
    });
    await service.submitDecisions(submitMock.paseo, {
      agentId: "agent-b1",
      selections: [{ itemId: "submitted-b1", expectedRevision: 1, optionValue: "run" }],
    });

    await service.upsertDecision("agent-bg", {
      id: "bg-item",
      title: "后台子对话",
      summary: "不应统计到侧边栏",
      options: [{ value: "x", label: "忽略" }],
    });
    await service.upsertDecision("agent-archived", {
      id: "arch-item",
      title: "已归档对话",
      summary: "不应统计到侧边栏",
      options: [{ value: "x", label: "忽略" }],
    });
    await service.upsertDecision("agent-empty", {
      id: "temp-item",
      title: "已清空",
      summary: "会被移除",
      options: [{ value: "x", label: "忽略" }],
    });
    await service.removeDecisions("agent-empty", ["temp-item"]);

    expect(workspaceSummarySignals).toBeGreaterThanOrEqual(8);

    const activeMock = createMockPaseo({
      activeAgents: [
        { id: "agent-a1", workspaceId: "ws-a" },
        { id: "agent-a2", workspaceId: "ws-a" },
        { id: "agent-b1", workspaceId: "ws-b" },
        { id: "agent-bg", workspaceId: "ws-a", background: true },
        { id: "agent-empty", workspaceId: "ws-c" },
        { id: "agent-no-board", workspaceId: "ws-d" },
      ],
    });

    const summary = await service.getWorkspaceSummaries(activeMock.paseo);
    expect(activeMock.listSpy).toHaveBeenCalledWith({ scope: "active" });
    expect(Object.keys(summary.workspaces).sort()).toEqual(["ws-a", "ws-b"]);
    expect(summary.workspaces["ws-a"]).toMatchObject({
      workspaceId: "ws-a",
      pendingCount: 3,
      urgentCount: 1,
      submittedCount: 1,
      activeAgentCount: 2,
    });
    expect(summary.workspaces["ws-b"]).toMatchObject({
      workspaceId: "ws-b",
      pendingCount: 0,
      urgentCount: 0,
      submittedCount: 1,
      activeAgentCount: 1,
    });

    offSummary();
  });

  it("formats sidebar badges cleanly across urgent, normal, submitted-only, and empty states", () => {
    expect(formatDecisionSidebarBadge(null)).toBeNull();
    expect(
      formatDecisionSidebarBadge({
        workspaceId: "ws-0",
        pendingCount: 0,
        urgentCount: 0,
        submittedCount: 0,
        activeAgentCount: 0,
        updatedAt: "2026-12-22T00:00:00.000Z",
      }),
    ).toBeNull();

    expect(
      formatDecisionSidebarBadge({
        workspaceId: "ws-1",
        pendingCount: 2,
        urgentCount: 2,
        submittedCount: 0,
        activeAgentCount: 1,
        updatedAt: "2026-12-22T00:00:00.000Z",
      }),
    ).toEqual({
      icon: "CircleAlert",
      label: "待决策 2 · 紧急",
      tone: "danger",
      accessibilityLabel: "待决策 2 项，其中 2 项紧急",
    });

    expect(
      formatDecisionSidebarBadge({
        workspaceId: "ws-2",
        pendingCount: 3,
        urgentCount: 1,
        submittedCount: 1,
        activeAgentCount: 2,
        updatedAt: "2026-12-22T00:00:00.000Z",
      }),
    ).toEqual({
      icon: "CircleAlert",
      label: "待决策 3 · 1 紧急",
      tone: "danger",
      accessibilityLabel: "待决策 3 项，其中 1 项紧急，另有 1 项执行中",
    });

    expect(
      formatDecisionSidebarBadge({
        workspaceId: "ws-3",
        pendingCount: 2,
        urgentCount: 0,
        submittedCount: 0,
        activeAgentCount: 1,
        updatedAt: "2026-12-22T00:00:00.000Z",
      }),
    ).toEqual({
      icon: "CircleHelp",
      label: "待决策 2",
      tone: "warning",
      accessibilityLabel: "待决策 2 项",
    });

    expect(
      formatDecisionSidebarBadge({
        workspaceId: "ws-4",
        pendingCount: 0,
        urgentCount: 0,
        submittedCount: 1,
        activeAgentCount: 1,
        updatedAt: "2026-12-22T00:00:00.000Z",
      }),
    ).toEqual({
      icon: "Clock",
      label: "决策执行中 1",
      tone: "info",
      accessibilityLabel: "决策执行中 1 项",
    });
  });

  it("auto-settles submitted items after a completed turn while preserving failed, canceled, queued, and reopened items", async () => {
    const service = new DecisionBoardService();
    const changedAgents: string[] = [];
    const off = service.onChange((agentId) => changedAgents.push(agentId));

    // 1. 正常提交并在 send() 中触发 agent.prompt.before -> 本轮正常完成自动收口，未提交项保留
    await service.upsertDecision("agent-turn", {
      id: "d1",
      title: "方案拍板",
      summary: "选定实现方向",
      options: [{ value: "a", label: "方案 A", recommended: true }],
    });
    await service.upsertDecision("agent-turn", {
      id: "d2",
      title: "延后确认项",
      summary: "暂未选择",
      options: [{ value: "b", label: "稍后处理" }],
    });

    let reminderDuringSubmit: string | null = null;
    const idleSendMock = createMockPaseo(async (prompt) => {
      reminderDuringSubmit = await service.prepareTurnPromptReminder("agent-turn", prompt);
    });
    const submit1 = await service.submitDecisions(idleSendMock.paseo, {
      agentId: "agent-turn",
      selections: [{ itemId: "d1", expectedRevision: 1, optionValue: "a" }],
    });
    expect(submit1.ok).toBe(true);
    expect(submit1.snapshot.submittedCount).toBe(1);
    expect(submit1.snapshot.pendingCount).toBe(1);
    // 正在通过本轮提交消息发送的 d1 不重复作为「待拍板」注入，未选中的 d2 仍正常注入
    expect(reminderDuringSubmit).toContain("[d2]");
    expect(reminderDuringSubmit).not.toContain("[d1]");

    const settled1 = await service.handleTurnAfter("agent-turn", { kind: "completed" });
    expect(settled1.settledIds).toEqual(["d1"]);
    expect(settled1.snapshot?.submittedCount).toBe(0);
    expect(settled1.snapshot?.pendingCount).toBe(1);
    expect(settled1.snapshot?.items.map((i) => i.id)).toEqual(["d2"]);

    // 2. 轮次被取消或失败时不误清；后续重新发一轮并正常完成后自动收口
    const cancelMock = createMockPaseo(async (prompt) => {
      await service.prepareTurnPromptReminder("agent-turn", prompt);
    });
    await service.submitDecisions(cancelMock.paseo, {
      agentId: "agent-turn",
      selections: [{ itemId: "d2", expectedRevision: 1, optionValue: "b" }],
    });
    const canceled = await service.handleTurnAfter("agent-turn", {
      kind: "canceled",
      reason: "user_canceled",
    });
    expect(canceled.settledIds).toEqual([]);
    expect((await service.getSnapshot("agent-turn")).submittedCount).toBe(1);

    const failed = await service.handleTurnAfter("agent-turn", {
      kind: "failed",
      error: { message: "network timeout" },
    });
    expect(failed.settledIds).toEqual([]);
    expect((await service.getSnapshot("agent-turn")).submittedCount).toBe(1);

    // 模拟重启后新建 service 实例，下一轮正常完成仍会兜底收口磁盘上遗留的 submitted 项
    const restartedService = new DecisionBoardService();
    const followUpReminder = await restartedService.prepareTurnPromptReminder(
      "agent-turn",
      "继续完成刚才的决定",
    );
    expect(followUpReminder).toContain("[d2]");
    expect(followUpReminder).toContain("已提交执行中");
    const settledAfterRestart = await restartedService.handleTurnAfter("agent-turn", {
      kind: "completed",
    });
    expect(settledAfterRestart.settledIds).toEqual(["d2"]);
    expect((await restartedService.getSnapshot("agent-turn")).items).toEqual([]);

    // 3. 提交时若上一轮仍在运行（send 只是入队，尚未触发 prompt.before），上一轮结束不得误清，下一轮真正处理完才收口
    await service.upsertDecision("agent-queue", {
      id: "q1",
      title: "排队中的决策",
      summary: "将在下一轮处理",
      options: [{ value: "go", label: "继续" }],
    });
    let queuedPrompt = "";
    const queueSendMock = createMockPaseo(async (prompt) => {
      queuedPrompt = prompt;
      // 注意：此处不触发 prepareTurnPromptReminder，模拟消息被排入下一轮队列
    });
    const qSubmit = await service.submitDecisions(queueSendMock.paseo, {
      agentId: "agent-queue",
      selections: [{ itemId: "q1", expectedRevision: 1, optionValue: "go" }],
    });
    expect(qSubmit.snapshot.submittedCount).toBe(1);

    // 上一轮结束 -> q1 仍未被处理，必须保留
    const prevTurnEnd = await service.handleTurnAfter("agent-queue", { kind: "completed" });
    expect(prevTurnEnd.settledIds).toEqual([]);
    expect((await service.getSnapshot("agent-queue")).submittedCount).toBe(1);

    // 下一轮真正消费该队列消息并正常完成 -> 自动收口
    await service.prepareTurnPromptReminder("agent-queue", queuedPrompt);
    const nextTurnEnd = await service.handleTurnAfter("agent-queue", { kind: "completed" });
    expect(nextTurnEnd.settledIds).toEqual(["q1"]);
    expect((await service.getSnapshot("agent-queue")).items).toEqual([]);

    // 4. 极快轮次在 send() 返回前就已正常完成 -> 不应把条目重新写回 submitted 导致卡住
    await service.upsertDecision("agent-fast", {
      id: "f1",
      title: "瞬间完成的决策",
      summary: "测试 send 与 turn.after 竞态",
      options: [{ value: "ok", label: "确定" }],
    });
    const fastMock = createMockPaseo(async (prompt) => {
      await service.prepareTurnPromptReminder("agent-fast", prompt);
      await service.handleTurnAfter("agent-fast", { kind: "completed" });
    });
    const fastSubmit = await service.submitDecisions(fastMock.paseo, {
      agentId: "agent-fast",
      selections: [{ itemId: "f1", expectedRevision: 1, optionValue: "ok" }],
    });
    expect(fastSubmit.ok).toBe(true);
    expect(fastSubmit.submittedIds).toEqual(["f1"]);
    expect(fastSubmit.snapshot.items).toEqual([]);

    // 5. 若 Agent 在本轮中用同一 id 重新 upsert（发起新一轮待拍板），本轮结束不得误清新的待拍板项
    await service.upsertDecision("agent-reopen", {
      id: "r1",
      title: "第一轮确认",
      summary: "初始方案",
      options: [{ value: "v1", label: "先跑一版" }],
    });
    const reopenMock = createMockPaseo(async (prompt) => {
      await service.prepareTurnPromptReminder("agent-reopen", prompt);
    });
    await service.submitDecisions(reopenMock.paseo, {
      agentId: "agent-reopen",
      selections: [{ itemId: "r1", expectedRevision: 1, optionValue: "v1" }],
    });
    await service.upsertDecision("agent-reopen", {
      id: "r1",
      title: "第二轮追问",
      summary: "执行后发现需要再次拍板",
      options: [{ value: "v2", label: "继续推进" }],
    });
    const afterReopen = await service.handleTurnAfter("agent-reopen", { kind: "completed" });
    expect(afterReopen.settledIds).toEqual([]);
    const reopenSnap = await service.getSnapshot("agent-reopen");
    expect(reopenSnap.pendingCount).toBe(1);
    expect(reopenSnap.items[0]?.status).toBe("pending");
    expect(reopenSnap.items[0]?.revision).toBe(2);

    expect(changedAgents.length).toBeGreaterThan(0);
    off();
  });

  it("injects concise decision-card routing system prompt on interactive foreground open and keeps tool descriptions self-describing under compaction", async () => {
    const service = new DecisionBoardService();
    const hooks = new Map<string, (payload: unknown) => Promise<unknown>>();
    const mockServer = {
      addHook(name: string, handler: (payload: unknown) => Promise<unknown>) {
        hooks.set(name, handler);
        return () => hooks.delete(name);
      },
    } as unknown as PluginServerContext;

    const stop = attachDecisionBoardHooks(mockServer, service);
    const openHook = hooks.get("agent.open.before");
    expect(openHook).toBeDefined();

    // 1. 前台交互对话且支持 appendSystemPrompt：挂载 3 个工具并注入路由提示
    const interactiveRes = (await openHook!({
      request: {
        background: false,
        purpose: "interactive",
        reason: "create",
        capabilities: { appendSystemPrompt: true },
        tools: [],
        appendSystemPrompt: [],
      },
    })) as { tools: Array<{ name: string }>; appendSystemPrompt?: string[] };
    expect(interactiveRes.tools.map((t) => t.name)).toEqual([
      "decision_upsert",
      "decision_remove",
      "decision_list",
    ]);
    expect(interactiveRes.appendSystemPrompt).toEqual([DECISION_CARD_ROUTING_SYSTEM_INSTRUCTIONS]);

    // 2. 幂等去重：已包含同文案时不重复追加
    const dedupRes = (await openHook!({
      request: {
        background: false,
        purpose: "interactive",
        reason: "resume",
        capabilities: { appendSystemPrompt: true },
        tools: [],
        appendSystemPrompt: [DECISION_CARD_ROUTING_SYSTEM_INSTRUCTIONS],
      },
    })) as { appendSystemPrompt?: string[] };
    expect(dedupRes.appendSystemPrompt).toEqual([DECISION_CARD_ROUTING_SYSTEM_INSTRUCTIONS]);

    // 3. 不支持 appendSystemPrompt 或非交互场景：仍挂载工具但不追加系统提示
    const noCapRes = (await openHook!({
      request: {
        background: false,
        purpose: "interactive",
        reason: "create",
        capabilities: { appendSystemPrompt: false },
        tools: [],
        appendSystemPrompt: [],
      },
    })) as { tools: Array<{ name: string }>; appendSystemPrompt?: string[] };
    expect(noCapRes.tools).toHaveLength(3);
    expect(noCapRes.appendSystemPrompt).toEqual([]);

    const historyRes = (await openHook!({
      request: {
        background: false,
        purpose: "history",
        reason: "resume",
        capabilities: { appendSystemPrompt: true },
        tools: [],
        appendSystemPrompt: [],
      },
    })) as { tools: Array<{ name: string }>; appendSystemPrompt?: string[] };
    expect(historyRes.tools).toHaveLength(3);
    expect(historyRes.appendSystemPrompt).toEqual([]);

    // 4. 后台子 Agent：完全跳过
    const bgRes = await openHook!({
      request: {
        background: true,
        purpose: "interactive",
        reason: "create",
        capabilities: { appendSystemPrompt: true },
        tools: [],
        appendSystemPrompt: [],
      },
    });
    expect(bgRes).toBeUndefined();

    // 5. 工具首句在 72 字符内保持完整 Decision Card 语义，防止 Antigravity 32KB 压缩截断语义
    for (const tool of createDecisionBoardTools(service)) {
      const firstSentence = tool.description.split(". ")[0]!;
      expect(firstSentence.length).toBeLessThanOrEqual(72);
      expect(firstSentence).toContain("Decision Card");
      if (tool.name === "decision_upsert") {
        expect(tool.description.slice(0, 40)).toContain("2+ questions only.");
        expect(tool.description.slice(0, 72)).toContain("independent ones at wrap-up.");
      }
    }

    stop();
  });
});
