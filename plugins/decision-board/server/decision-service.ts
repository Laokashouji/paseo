import type { PluginHandlerContext, PluginTurnOutcome } from "@getpaseo/plugin/server";
import {
  DECISION_CUSTOM_OPTION_VALUE,
  MAX_DECISIONS_PER_AGENT,
  buildDecisionSnapshot,
  isSafeDecisionUrl,
  type DecisionBoardSnapshot,
  type DecisionItem,
  type DecisionLink,
  type DecisionOption,
  type DecisionPriority,
  type DecisionSelectionInput,
  type DecisionWorkspaceSummarySnapshot,
  type StoredDecisionBoard,
  type SubmitDecisionsResult,
  type WorkspaceDecisionSummary,
} from "../shared/schema.js";
import {
  createEmptyStoredBoard,
  getDecisionBoardFileName,
  listStoredBoardFileNames,
  readStoredBoard,
  withAgentBoardLock,
  writeStoredBoard,
} from "./store.js";

type PaseoApi = PluginHandlerContext["paseo"];
type BoardChangeListener = (agentId: string) => void;
type WorkspaceSummaryChangeListener = () => void;

export interface UpsertDecisionInput {
  id: string;
  title: string;
  summary: string;
  detail?: string;
  links?: readonly DecisionLink[];
  priority?: DecisionPriority;
  options: readonly DecisionOption[];
  allowCustom?: boolean;
}

export interface UpsertDecisionResult {
  created: boolean;
  changed: boolean;
  item: DecisionItem;
  snapshot: DecisionBoardSnapshot;
}

export interface RemoveDecisionsResult {
  removedIds: string[];
  snapshot: DecisionBoardSnapshot;
}

/**
 * 前台对话通用的极简决策卡路由提示：避免 Antigravity 等懒加载 MCP 环境下，
 * 模型看不到 decision_* 工具描述而被原生 ask_question 或纯文本选项截胡。
 */
export const DECISION_CARD_ROUTING_SYSTEM_INSTRUCTIONS =
  "在 Paseo 环境中，当需要用户拍板、审批或在多个方案/执行路线中做选择（尤其是长任务、多决策项或需要对比依据的确认）时，优先调用 decision_upsert 写入底部常驻决策卡（传稳定语义 id、精炼 summary、完整依据 detail 与清晰 options，勿手动加“其他”选项），替代一次性 ask_question 或纯文本列选项；执行完成、外部已解决或用户口头拍板后调用 decision_remove 消项。仅需一句话简单澄清的提问可直接回复。";

interface NormalizedSelection {
  item: DecisionItem;
  optionValue: string;
  chosenLabel: string;
  note: string;
}

interface InFlightSubmission {
  promptText: string;
  revisions: Map<string, number>;
  delivered: boolean;
  completedBeforePersist: boolean;
}

interface QueuedSubmission {
  promptText: string;
  revisions: Map<string, number>;
}

export interface AutoSettleTurnResult {
  settledIds: string[];
  snapshot: DecisionBoardSnapshot | null;
}

function normalizeOptions(options: readonly DecisionOption[]): DecisionOption[] {
  const seen = new Set<string>();
  const result: DecisionOption[] = [];
  for (const raw of options) {
    const value = raw.value.trim();
    const label = raw.label.trim();
    if (!value || !label) {
      throw new Error("每个选项都必须提供非空的 value 和 label。");
    }
    if (value === DECISION_CUSTOM_OPTION_VALUE) {
      throw new Error(
        `选项值 "${DECISION_CUSTOM_OPTION_VALUE}" 为内置自定义指令保留值，请换用其他值。`,
      );
    }
    if (seen.has(value)) {
      throw new Error(`选项值 "${value}" 重复，请确保每条决策的选项 value 唯一。`);
    }
    seen.add(value);
    const description = raw.description?.trim();
    result.push({
      value,
      label,
      ...(description ? { description } : {}),
      ...(raw.recommended ? { recommended: true } : {}),
    });
  }
  if (result.length === 0) {
    throw new Error("至少需要提供一个可选项。");
  }
  return result;
}

function normalizeLinks(links: readonly DecisionLink[] | undefined): DecisionLink[] {
  if (!links || links.length === 0) return [];
  const seen = new Set<string>();
  const result: DecisionLink[] = [];
  for (const link of links) {
    const label = link.label.trim();
    const url = link.url.trim();
    if (!label || !isSafeDecisionUrl(url)) continue;
    const key = `${label}\0${url}`;
    if (seen.has(key)) continue;
    seen.add(key);
    result.push({ label, url });
  }
  return result;
}

function decisionContentFingerprint(item: {
  title: string;
  summary: string;
  detail: string;
  links: readonly DecisionLink[];
  priority: DecisionPriority;
  options: readonly DecisionOption[];
  allowCustom: boolean;
}): string {
  return JSON.stringify({
    title: item.title,
    summary: item.summary,
    detail: item.detail,
    links: item.links,
    priority: item.priority,
    options: item.options,
    allowCustom: item.allowCustom,
  });
}

export function formatSubmittedDecisionsPrompt(selections: readonly NormalizedSelection[]): string {
  const header =
    selections.length === 1
      ? "已通过决策卡提交 1 项决定："
      : `已通过决策卡提交 ${selections.length} 项决定：`;
  const lines = selections.map((entry, idx) => {
    const optionPart =
      entry.optionValue === DECISION_CUSTOM_OPTION_VALUE
        ? `自定义指令：${entry.chosenLabel}`
        : `${entry.chosenLabel}（选项：${entry.optionValue}）`;
    const notePart = entry.note ? `；补充备注：${entry.note}` : "";
    return `${idx + 1}. [${entry.item.id}] ${entry.item.title} → ${optionPart}${notePart}`;
  });
  return [
    header,
    ...lines,
    "",
    "请按以上决定执行对应操作；每项执行完成后调用 decision_remove 将其从待决策卡片中移除。",
  ].join("\n");
}

export function formatBoardForTool(snapshot: DecisionBoardSnapshot): string {
  if (snapshot.items.length === 0) {
    return "当前对话没有待决策或执行中的决策项。";
  }
  const lines: string[] = [
    `当前决策卡（rev ${snapshot.revision}，待拍板 ${snapshot.pendingCount} 项，执行中 ${snapshot.submittedCount} 项）：`,
  ];
  for (const item of snapshot.items) {
    const statusLabel = item.status === "pending" ? "待拍板" : "已提交执行中";
    const priorityTag = item.priority === "urgent" ? " [紧急]" : "";
    const choiceInfo = item.submittedChoice ? ` → 已选：${item.submittedChoice}` : "";
    const noteInfo = item.submittedNote ? `（备注：${item.submittedNote}）` : "";
    lines.push(
      `- [${item.id}] (v${item.revision} · ${statusLabel}${priorityTag}) ${item.title}${choiceInfo}${noteInfo}`,
    );
    lines.push(`  摘要：${item.summary}`);
    if (item.status === "pending") {
      const opts = item.options
        .map((opt) => `${opt.value}:${opt.label}${opt.recommended ? "(推荐)" : ""}`)
        .join(" | ");
      lines.push(`  选项：${opts}`);
    }
  }
  return lines.join("\n");
}

export class DecisionBoardService {
  private readonly listeners = new Set<BoardChangeListener>();
  private readonly workspaceSummaryListeners = new Set<WorkspaceSummaryChangeListener>();
  /** 正在 send() 过程中的提交，用来在 agent.prompt.before / agent.turn.after 竞态时衔接轮次归属 */
  private readonly inFlightSubmissions = new Map<string, InFlightSubmission[]>();
  /** 提交时对话正忙而被排入下一轮的决策，直到真正进入目标轮次前不会因上一轮结束被误清 */
  private readonly queuedSubmissions = new Map<string, QueuedSubmission[]>();
  /** 已经进入当前活跃轮次的 submitted 条目（itemId -> revision），本轮正常完成后自动收口 */
  private readonly armedForTurn = new Map<string, Map<string, number>>();

  private addInFlightSubmission(agentId: string, entry: InFlightSubmission): void {
    let list = this.inFlightSubmissions.get(agentId);
    if (!list) {
      list = [];
      this.inFlightSubmissions.set(agentId, list);
    }
    list.push(entry);
  }

  private removeInFlightSubmission(agentId: string, entry: InFlightSubmission): void {
    const list = this.inFlightSubmissions.get(agentId);
    if (!list) return;
    const idx = list.indexOf(entry);
    if (idx !== -1) list.splice(idx, 1);
    if (list.length === 0) {
      this.inFlightSubmissions.delete(agentId);
    }
  }

  private armItemsForTurn(agentId: string, revisions: ReadonlyMap<string, number>): void {
    if (revisions.size === 0) return;
    let map = this.armedForTurn.get(agentId);
    if (!map) {
      map = new Map();
      this.armedForTurn.set(agentId, map);
    }
    for (const [itemId, rev] of revisions) {
      map.set(itemId, rev);
    }
  }

  private enqueueSubmittedItems(agentId: string, entry: QueuedSubmission): void {
    if (entry.revisions.size === 0) return;
    let list = this.queuedSubmissions.get(agentId);
    if (!list) {
      list = [];
      this.queuedSubmissions.set(agentId, list);
    }
    list.push(entry);
  }

  private untrackItemIds(agentId: string, ids: Iterable<string>): void {
    const idSet = new Set(ids);
    if (idSet.size === 0) return;

    const armed = this.armedForTurn.get(agentId);
    if (armed) {
      for (const id of idSet) armed.delete(id);
      if (armed.size === 0) this.armedForTurn.delete(agentId);
    }

    const queued = this.queuedSubmissions.get(agentId);
    if (queued) {
      for (let i = queued.length - 1; i >= 0; i -= 1) {
        const entry = queued[i]!;
        for (const id of idSet) entry.revisions.delete(id);
        if (entry.revisions.size === 0) queued.splice(i, 1);
      }
      if (queued.length === 0) this.queuedSubmissions.delete(agentId);
    }
  }

  clearAgentTracking(agentId: string): void {
    this.inFlightSubmissions.delete(agentId);
    this.queuedSubmissions.delete(agentId);
    this.armedForTurn.delete(agentId);
  }

  onChange(listener: BoardChangeListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  onWorkspaceSummaryChange(listener: WorkspaceSummaryChangeListener): () => void {
    this.workspaceSummaryListeners.add(listener);
    return () => {
      this.workspaceSummaryListeners.delete(listener);
    };
  }

  notifyWorkspaceSummariesChanged(): void {
    for (const listener of this.workspaceSummaryListeners) {
      try {
        listener();
      } catch {
        // 忽略单个订阅方异常，避免影响其他观察者
      }
    }
  }

  private notifyChanged(agentId: string): void {
    for (const listener of this.listeners) {
      try {
        listener(agentId);
      } catch {
        // 忽略单个订阅方异常，避免影响其他观察者
      }
    }
    this.notifyWorkspaceSummariesChanged();
  }

  async getSnapshot(agentId: string): Promise<DecisionBoardSnapshot> {
    const board = (await readStoredBoard(agentId)) ?? createEmptyStoredBoard(agentId);
    return buildDecisionSnapshot(board);
  }

  /**
   * 汇总所有活跃前台对话的待决策与执行中数量，按 workspaceId 聚合供左侧目录徽标展示。
   * 已归档对话、后台子 Agent 与空决策卡会自动排除，零决策文件时不触发对话列表查询。
   */
  async getWorkspaceSummaries(paseo: PaseoApi): Promise<DecisionWorkspaceSummarySnapshot> {
    const storedFiles = await listStoredBoardFileNames();
    if (storedFiles.size === 0) {
      return {
        workspaces: {},
        updatedAt: new Date().toISOString(),
      };
    }

    const { entries } = await paseo.agents.list({ scope: "active" });
    const candidates: Array<{ agentId: string; workspaceId: string }> = [];
    for (const entry of entries) {
      const agent = entry.agent;
      if (agent.background || !agent.workspaceId) continue;
      if (!storedFiles.has(getDecisionBoardFileName(agent.id))) continue;
      candidates.push({ agentId: agent.id, workspaceId: agent.workspaceId });
    }

    if (candidates.length === 0) {
      return {
        workspaces: {},
        updatedAt: new Date().toISOString(),
      };
    }

    const boards = await Promise.all(
      candidates.map(async (candidate) => ({
        workspaceId: candidate.workspaceId,
        board: await readStoredBoard(candidate.agentId),
      })),
    );

    const workspaces: Record<string, WorkspaceDecisionSummary> = {};
    let latestUpdatedAt = "";

    for (const { workspaceId, board } of boards) {
      if (!board || board.items.length === 0) continue;
      const snap = buildDecisionSnapshot(board);
      if (snap.pendingCount === 0 && snap.submittedCount === 0) continue;

      const existing = workspaces[workspaceId];
      if (!existing) {
        workspaces[workspaceId] = {
          workspaceId,
          pendingCount: snap.pendingCount,
          urgentCount: snap.urgentCount,
          submittedCount: snap.submittedCount,
          activeAgentCount: 1,
          updatedAt: snap.updatedAt,
        };
      } else {
        existing.pendingCount += snap.pendingCount;
        existing.urgentCount += snap.urgentCount;
        existing.submittedCount += snap.submittedCount;
        existing.activeAgentCount += 1;
        if (snap.updatedAt > existing.updatedAt) {
          existing.updatedAt = snap.updatedAt;
        }
      }

      if (snap.updatedAt > latestUpdatedAt) {
        latestUpdatedAt = snap.updatedAt;
      }
    }

    return {
      workspaces,
      updatedAt: latestUpdatedAt || new Date().toISOString(),
    };
  }

  async upsertDecision(agentId: string, input: UpsertDecisionInput): Promise<UpsertDecisionResult> {
    const id = input.id.trim();
    const title = input.title.trim();
    const summary = input.summary.trim();
    const detail = (input.detail ?? "").trim();
    if (!id) throw new Error("决策项 id 不能为空。");
    if (!title) throw new Error("决策项 title 不能为空。");
    if (!summary) throw new Error("决策项 summary 不能为空。");

    const options = normalizeOptions(input.options);
    const links = normalizeLinks(input.links);
    const priority: DecisionPriority = input.priority ?? "normal";
    const allowCustom = input.allowCustom ?? true;

    const result = await withAgentBoardLock(agentId, async () => {
      const current: StoredDecisionBoard =
        (await readStoredBoard(agentId)) ?? createEmptyStoredBoard(agentId);
      const existingIndex = current.items.findIndex((item) => item.id === id);
      const now = new Date().toISOString();

      if (existingIndex === -1) {
        if (current.items.length >= MAX_DECISIONS_PER_AGENT) {
          throw new Error(
            `当前对话待决策项已达上限（${MAX_DECISIONS_PER_AGENT} 条），请先用 decision_remove 清理已失效条目。`,
          );
        }
        const createdItem: DecisionItem = {
          id,
          revision: 1,
          title,
          summary,
          detail,
          links,
          priority,
          options,
          allowCustom,
          status: "pending",
          createdAt: now,
          updatedAt: now,
        };
        const saved = await writeStoredBoard({
          ...current,
          revision: current.revision + 1,
          items: [...current.items, createdItem],
          updatedAt: now,
        });
        return {
          created: true,
          changed: true,
          item: createdItem,
          snapshot: buildDecisionSnapshot(saved),
        };
      }

      const existing = current.items[existingIndex]!;
      const nextPayload = {
        title,
        summary,
        detail,
        links,
        priority,
        options,
        allowCustom,
      };
      const sameContent =
        decisionContentFingerprint(existing) === decisionContentFingerprint(nextPayload);

      if (sameContent && existing.status === "pending") {
        return {
          created: false,
          changed: false,
          item: existing,
          snapshot: buildDecisionSnapshot(current),
        };
      }

      const updatedItem: DecisionItem = {
        id: existing.id,
        revision: existing.revision + 1,
        ...nextPayload,
        status: "pending",
        createdAt: existing.createdAt,
        updatedAt: now,
      };
      const nextItems = [...current.items];
      nextItems[existingIndex] = updatedItem;

      const saved = await writeStoredBoard({
        ...current,
        revision: current.revision + 1,
        items: nextItems,
        updatedAt: now,
      });
      // 条目被重新修订/重开为待拍板，取消其旧轮次自动收口标记
      this.untrackItemIds(agentId, [existing.id]);
      return {
        created: false,
        changed: true,
        item: updatedItem,
        snapshot: buildDecisionSnapshot(saved),
      };
    });

    if (result.changed) {
      this.notifyChanged(agentId);
    }
    return result;
  }

  async removeDecisions(agentId: string, ids: readonly string[]): Promise<RemoveDecisionsResult> {
    const targetIds = new Set(ids.map((id) => id.trim()).filter((id) => id.length > 0));
    if (targetIds.size === 0) {
      return { removedIds: [], snapshot: await this.getSnapshot(agentId) };
    }

    const result = await withAgentBoardLock(agentId, async () => {
      const current = await readStoredBoard(agentId);
      if (!current || current.items.length === 0) {
        return {
          removedIds: [] as string[],
          snapshot: buildDecisionSnapshot(current ?? createEmptyStoredBoard(agentId)),
        };
      }
      const removedIds: string[] = [];
      const kept: DecisionItem[] = [];
      for (const item of current.items) {
        if (targetIds.has(item.id)) {
          removedIds.push(item.id);
        } else {
          kept.push(item);
        }
      }
      if (removedIds.length === 0) {
        return { removedIds, snapshot: buildDecisionSnapshot(current) };
      }
      const saved = await writeStoredBoard({
        ...current,
        revision: current.revision + 1,
        items: kept,
        updatedAt: new Date().toISOString(),
      });
      this.untrackItemIds(agentId, removedIds);
      return { removedIds, snapshot: buildDecisionSnapshot(saved) };
    });

    if (result.removedIds.length > 0) {
      this.notifyChanged(agentId);
    }
    return result;
  }

  async submitDecisions(
    paseo: PaseoApi,
    input: { agentId: string; selections: readonly DecisionSelectionInput[] },
  ): Promise<SubmitDecisionsResult> {
    const { agentId, selections } = input;

    // 1. 先在锁内校验所有选中项的版本与合法性，避免向 Agent 发送过期或非法选项
    const validation = await withAgentBoardLock(agentId, async () => {
      const current = (await readStoredBoard(agentId)) ?? createEmptyStoredBoard(agentId);
      const byId = new Map(current.items.map((item) => [item.id, item]));
      const seen = new Set<string>();
      const staleIds: string[] = [];
      const missingIds: string[] = [];
      const valid: NormalizedSelection[] = [];

      for (const sel of selections) {
        const itemId = sel.itemId.trim();
        if (seen.has(itemId)) continue;
        seen.add(itemId);

        const item = byId.get(itemId);
        if (!item || item.status !== "pending") {
          missingIds.push(itemId);
          continue;
        }
        if (item.revision !== sel.expectedRevision) {
          staleIds.push(itemId);
          continue;
        }

        const optionValue = sel.optionValue.trim();
        const note = (sel.note ?? "").trim();
        if (optionValue === DECISION_CUSTOM_OPTION_VALUE) {
          if (!item.allowCustom) {
            return {
              kind: "error" as const,
              error: `「${item.title}」不支持自定义指令，请从给定选项中选择。`,
              snapshot: buildDecisionSnapshot(current),
            };
          }
          const customText = (sel.customText ?? "").trim();
          if (!customText) {
            return {
              kind: "error" as const,
              error: `请为「${item.title}」填写自定义指令内容。`,
              snapshot: buildDecisionSnapshot(current),
            };
          }
          valid.push({ item, optionValue, chosenLabel: customText, note });
        } else {
          const matched = item.options.find((opt) => opt.value === optionValue);
          if (!matched) {
            staleIds.push(itemId);
            continue;
          }
          valid.push({ item, optionValue: matched.value, chosenLabel: matched.label, note });
        }
      }

      const snapshot = buildDecisionSnapshot(current);
      if (staleIds.length > 0) {
        return {
          kind: "stale" as const,
          staleIds,
          missingIds,
          snapshot,
        };
      }
      if (valid.length === 0) {
        return {
          kind: "empty" as const,
          missingIds,
          snapshot,
        };
      }
      return {
        kind: "ready" as const,
        valid,
        missingIds,
        snapshot,
      };
    });

    if (validation.kind === "error") {
      return {
        ok: false,
        snapshot: validation.snapshot,
        submittedIds: [],
        staleIds: [],
        missingIds: [],
        error: validation.error,
      };
    }
    if (validation.kind === "stale") {
      return {
        ok: false,
        snapshot: validation.snapshot,
        submittedIds: [],
        staleIds: validation.staleIds,
        missingIds: validation.missingIds,
        error: "部分待决策项已被 Agent 更新，请重新核对后再提交。",
      };
    }
    if (validation.kind === "empty") {
      return {
        ok: false,
        snapshot: validation.snapshot,
        submittedIds: [],
        staleIds: [],
        missingIds: validation.missingIds,
        error: "所选条目已处理或已移除。",
      };
    }

    // 2. 先把结构化决策真正发给 Agent；发送失败时不锁死卡片状态，允许用户安全重试
    const promptText = formatSubmittedDecisionsPrompt(validation.valid);
    const inFlight: InFlightSubmission = {
      promptText,
      revisions: new Map(validation.valid.map((entry) => [entry.item.id, entry.item.revision])),
      delivered: false,
      completedBeforePersist: false,
    };
    this.addInFlightSubmission(agentId, inFlight);
    try {
      await paseo.agents.ref(agentId).send(promptText);
    } catch (err) {
      this.removeInFlightSubmission(agentId, inFlight);
      const message = err instanceof Error ? err.message : String(err);
      return {
        ok: false,
        snapshot: await this.getSnapshot(agentId),
        submittedIds: [],
        staleIds: [],
        missingIds: validation.missingIds,
        error: `发送给对话失败：${message}`,
      };
    }

    // 3. 发送成功后再落盘为 submitted（若该轮在 send() 返回前已正常收口则直接移除），并通知所有订阅端刷新
    const deliveredById = new Map(validation.valid.map((entry) => [entry.item.id, entry]));
    const updated = await withAgentBoardLock(agentId, async () => {
      this.removeInFlightSubmission(agentId, inFlight);
      const current = (await readStoredBoard(agentId)) ?? createEmptyStoredBoard(agentId);
      const now = new Date().toISOString();
      const submittedIds: string[] = [];
      const persistedRevisions = new Map<string, number>();
      let changed = false;

      const nextItems: DecisionItem[] = [];
      for (const item of current.items) {
        const entry = deliveredById.get(item.id);
        if (!entry || item.status !== "pending" || item.revision !== entry.item.revision) {
          nextItems.push(item);
          continue;
        }
        changed = true;
        submittedIds.push(item.id);
        if (inFlight.completedBeforePersist) {
          // 极快轮次在落盘前已正常完成，直接收口避免残留为执行中
          continue;
        }
        persistedRevisions.set(item.id, item.revision);
        nextItems.push({
          ...item,
          status: "submitted" as const,
          submittedChoice: entry.chosenLabel,
          submittedOptionValue: entry.optionValue,
          ...(entry.note ? { submittedNote: entry.note } : {}),
          submittedAt: now,
          updatedAt: now,
        });
      }

      if (!changed) {
        return { submittedIds, snapshot: buildDecisionSnapshot(current) };
      }

      const saved = await writeStoredBoard({
        ...current,
        revision: current.revision + 1,
        items: nextItems,
        updatedAt: now,
      });

      if (!inFlight.completedBeforePersist && persistedRevisions.size > 0) {
        if (inFlight.delivered) {
          this.armItemsForTurn(agentId, persistedRevisions);
        } else {
          this.enqueueSubmittedItems(agentId, {
            promptText,
            revisions: persistedRevisions,
          });
        }
      }

      return { submittedIds, snapshot: buildDecisionSnapshot(saved) };
    });

    if (updated.submittedIds.length > 0) {
      this.notifyChanged(agentId);
    }

    return {
      ok: true,
      snapshot: updated.snapshot,
      submittedIds: updated.submittedIds,
      staleIds: [],
      missingIds: validation.missingIds,
    };
  }

  /**
   * 在 agent.prompt.before 时调用：登记哪些已提交决策真正进入了当前轮次，并按需生成隐藏提醒。
   * 正在由本轮提交消息直接递送的条目不会重复以「待拍板」形式注入隐藏提醒。
   */
  async prepareTurnPromptReminder(agentId: string, userText: string): Promise<string | null> {
    const trimmed = userText.trim();
    const excludeIds = new Set<string>();

    const inFlights = this.inFlightSubmissions.get(agentId);
    if (inFlights) {
      for (const entry of inFlights) {
        if (!entry.delivered && entry.promptText.trim() === trimmed) {
          entry.delivered = true;
          for (const id of entry.revisions.keys()) {
            excludeIds.add(id);
          }
          break;
        }
      }
    }

    const queued = this.queuedSubmissions.get(agentId);
    if (queued) {
      for (let i = 0; i < queued.length; i += 1) {
        const entry = queued[i]!;
        if (entry.promptText.trim() === trimmed) {
          this.armItemsForTurn(agentId, entry.revisions);
          queued.splice(i, 1);
          if (queued.length === 0) {
            this.queuedSubmissions.delete(agentId);
          }
          break;
        }
      }
    }

    const board = await readStoredBoard(agentId);
    if (!board || board.items.length === 0) return null;

    // 兜底：若存在上次失败/取消或服务重启前遗留的 submitted 项（且不在后续队列中），随本轮纳入自动收口
    const stillQueuedIds = new Set<string>();
    for (const entry of this.queuedSubmissions.get(agentId) ?? []) {
      for (const id of entry.revisions.keys()) {
        stillQueuedIds.add(id);
      }
    }
    const persistedSubmitted = new Map<string, number>();
    for (const item of board.items) {
      if (item.status === "submitted" && !stillQueuedIds.has(item.id)) {
        persistedSubmitted.set(item.id, item.revision);
      }
    }
    if (persistedSubmitted.size > 0) {
      this.armItemsForTurn(agentId, persistedSubmitted);
    }

    return this.formatPromptReminder(board, excludeIds);
  }

  /**
   * 在 agent.turn.after 时调用：仅当轮次正常完成（completed）时，自动移除已进入本轮且仍停留在 submitted 的条目；
   * 中途失败（failed）或被用户打断（canceled）的轮次保留条目以便重试或手动移除。
   */
  async handleTurnAfter(
    agentId: string,
    outcome: PluginTurnOutcome,
  ): Promise<AutoSettleTurnResult> {
    const result = await withAgentBoardLock(agentId, async () => {
      const armed = this.armedForTurn.get(agentId);
      this.armedForTurn.delete(agentId);

      if (outcome.kind !== "completed") {
        return { settledIds: [] as string[], snapshot: null as DecisionBoardSnapshot | null };
      }

      const inFlights = this.inFlightSubmissions.get(agentId);
      if (inFlights) {
        for (const entry of inFlights) {
          if (entry.delivered) {
            entry.completedBeforePersist = true;
          }
        }
      }

      if (!armed || armed.size === 0) {
        return { settledIds: [] as string[], snapshot: null as DecisionBoardSnapshot | null };
      }

      const current = await readStoredBoard(agentId);
      if (!current || current.items.length === 0) {
        return { settledIds: [] as string[], snapshot: null as DecisionBoardSnapshot | null };
      }

      const settledIds: string[] = [];
      const kept: DecisionItem[] = [];
      for (const item of current.items) {
        if (item.status === "submitted" && armed.get(item.id) === item.revision) {
          settledIds.push(item.id);
        } else {
          kept.push(item);
        }
      }

      if (settledIds.length === 0) {
        return { settledIds, snapshot: null as DecisionBoardSnapshot | null };
      }

      const saved = await writeStoredBoard({
        ...current,
        revision: current.revision + 1,
        items: kept,
        updatedAt: new Date().toISOString(),
      });
      return { settledIds, snapshot: buildDecisionSnapshot(saved) };
    });

    if (result.settledIds.length > 0) {
      this.notifyChanged(agentId);
    }
    return result;
  }

  /**
   * 仅当当前对话存在活跃决策项时注入隐藏提醒；空决策板零注入、零额外 Token 成本。
   */
  async buildPromptReminder(agentId: string): Promise<string | null> {
    const board = await readStoredBoard(agentId);
    if (!board || board.items.length === 0) return null;
    return this.formatPromptReminder(board);
  }

  private formatPromptReminder(
    board: StoredDecisionBoard,
    excludeIds?: ReadonlySet<string>,
  ): string | null {
    const visibleItems =
      excludeIds && excludeIds.size > 0
        ? board.items.filter((item) => !excludeIds.has(item.id))
        : board.items;
    if (visibleItems.length === 0) return null;

    const snapshot = buildDecisionSnapshot({
      ...board,
      items: visibleItems,
    });
    const lines: string[] = [
      "<system-reminder>",
      `[待决策卡同步 · rev ${snapshot.revision} · 待拍板 ${snapshot.pendingCount} 项 · 执行中 ${snapshot.submittedCount} 项]`,
    ];
    for (const item of snapshot.items) {
      if (item.status === "pending") {
        const urgent = item.priority === "urgent" ? "紧急 · " : "";
        lines.push(`- [${item.id}] (${urgent}待拍板 · v${item.revision}) ${item.title}`);
      } else {
        const choice = item.submittedChoice ? ` → ${item.submittedChoice}` : "";
        const note = item.submittedNote ? `（备注：${item.submittedNote}）` : "";
        lines.push(`- [${item.id}] (已提交执行中) ${item.title}${choice}${note}`);
      }
    }
    lines.push(
      "协作要求：以上为宿主维护的决策卡实时状态，请勿在回复中复读本标签。若本轮进展使某项完成执行、已被外部解决或用户在消息中直接拍板，请调用 decision_remove 移除；若背景或选项有变化，请用同一 id 调用 decision_upsert 原地更新；若出现新的需用户拍板事项，请调用 decision_upsert 写入（写清 summary、detail 完整依据与 options）。",
      "</system-reminder>",
    );
    return lines.join("\n");
  }
}
