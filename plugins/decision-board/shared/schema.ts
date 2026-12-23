import { z } from "zod";

export const DECISION_BOARD_PLUGIN_ID = "decision-board" as const;
export const DECISION_CUSTOM_OPTION_VALUE = "__custom__" as const;
export const MAX_DECISIONS_PER_AGENT = 50;

export const DecisionPrioritySchema = z.enum(["urgent", "normal"]);
export type DecisionPriority = z.infer<typeof DecisionPrioritySchema>;

export const DecisionItemStatusSchema = z.enum(["pending", "submitted"]);
export type DecisionItemStatus = z.infer<typeof DecisionItemStatusSchema>;

export const DecisionOptionSchema = z.object({
  value: z.string().trim().min(1).max(120),
  label: z.string().trim().min(1).max(160),
  description: z.string().trim().max(320).optional(),
  recommended: z.boolean().optional(),
});
export type DecisionOption = z.infer<typeof DecisionOptionSchema>;

export const DecisionLinkSchema = z.object({
  label: z.string().trim().min(1).max(120),
  url: z.string().trim().min(1).max(2_000),
});
export type DecisionLink = z.infer<typeof DecisionLinkSchema>;

export const DecisionItemSchema = z.object({
  id: z.string().trim().min(1).max(80),
  revision: z.number().int().positive().default(1),
  title: z.string().trim().min(1).max(160),
  summary: z.string().trim().min(1).max(400),
  detail: z.string().max(6_000).default(""),
  links: z.array(DecisionLinkSchema).max(12).default([]),
  priority: DecisionPrioritySchema.default("normal"),
  options: z.array(DecisionOptionSchema).min(1).max(12),
  allowCustom: z.boolean().default(true),
  status: DecisionItemStatusSchema.default("pending"),
  submittedChoice: z.string().max(1_000).optional(),
  submittedOptionValue: z.string().max(120).optional(),
  submittedNote: z.string().max(1_000).optional(),
  submittedAt: z.string().optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type DecisionItem = z.infer<typeof DecisionItemSchema>;

export const StoredDecisionBoardSchema = z.object({
  version: z.literal(1).default(1),
  agentId: z.string().min(1),
  revision: z.number().int().nonnegative().default(0),
  items: z.array(DecisionItemSchema).default([]),
  updatedAt: z.string(),
});
export type StoredDecisionBoard = z.infer<typeof StoredDecisionBoardSchema>;

export const DecisionBoardSnapshotSchema = z.object({
  agentId: z.string(),
  revision: z.number().int().nonnegative(),
  items: z.array(DecisionItemSchema),
  pendingCount: z.number().int().nonnegative(),
  urgentCount: z.number().int().nonnegative(),
  submittedCount: z.number().int().nonnegative(),
  updatedAt: z.string(),
});
export type DecisionBoardSnapshot = z.infer<typeof DecisionBoardSnapshotSchema>;

export const WorkspaceDecisionSummarySchema = z.object({
  workspaceId: z.string(),
  pendingCount: z.number().int().nonnegative(),
  urgentCount: z.number().int().nonnegative(),
  submittedCount: z.number().int().nonnegative(),
  activeAgentCount: z.number().int().nonnegative(),
  updatedAt: z.string(),
});
export type WorkspaceDecisionSummary = z.infer<typeof WorkspaceDecisionSummarySchema>;

export const DecisionWorkspaceSummarySnapshotSchema = z.object({
  workspaces: z.record(z.string(), WorkspaceDecisionSummarySchema),
  updatedAt: z.string(),
});
export type DecisionWorkspaceSummarySnapshot = z.infer<
  typeof DecisionWorkspaceSummarySnapshotSchema
>;

export const DecisionSelectionInputSchema = z.object({
  itemId: z.string().trim().min(1).max(80),
  expectedRevision: z.number().int().positive(),
  optionValue: z.string().trim().min(1).max(120),
  customText: z.string().max(1_000).optional(),
  note: z.string().max(1_000).optional(),
});
export type DecisionSelectionInput = z.infer<typeof DecisionSelectionInputSchema>;

export const SubmitDecisionsResultSchema = z.object({
  ok: z.boolean(),
  snapshot: DecisionBoardSnapshotSchema,
  submittedIds: z.array(z.string()),
  staleIds: z.array(z.string()),
  missingIds: z.array(z.string()),
  error: z.string().optional(),
});
export type SubmitDecisionsResult = z.infer<typeof SubmitDecisionsResultSchema>;

export const DismissDecisionsResultSchema = z.object({
  ok: z.boolean(),
  snapshot: DecisionBoardSnapshotSchema,
  removedIds: z.array(z.string()),
});
export type DismissDecisionsResult = z.infer<typeof DismissDecisionsResultSchema>;

/** 仅允许安全协议的外部链接，防止注入非法 URL。 */
export function isSafeDecisionUrl(raw: string): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" || parsed.protocol === "http:";
  } catch {
    return false;
  }
}

/** 排序规则：待拍板置顶（紧急优先，按更新时间倒序），已提交执行中沉底。 */
export function sortDecisionItems(items: readonly DecisionItem[]): DecisionItem[] {
  return [...items].sort((a, b) => {
    const statusOrder = (item: DecisionItem) => (item.status === "pending" ? 0 : 1);
    const statusDiff = statusOrder(a) - statusOrder(b);
    if (statusDiff !== 0) return statusDiff;
    if (a.status === "pending") {
      const priorityOrder = (item: DecisionItem) => (item.priority === "urgent" ? 0 : 1);
      const priorityDiff = priorityOrder(a) - priorityOrder(b);
      if (priorityDiff !== 0) return priorityDiff;
      return b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id);
    }
    const aSub = a.submittedAt ?? a.updatedAt;
    const bSub = b.submittedAt ?? b.updatedAt;
    return bSub.localeCompare(aSub) || a.id.localeCompare(b.id);
  });
}

export function buildDecisionSnapshot(board: StoredDecisionBoard): DecisionBoardSnapshot {
  const ordered = sortDecisionItems(board.items);
  let pendingCount = 0;
  let urgentCount = 0;
  let submittedCount = 0;
  for (const item of ordered) {
    if (item.status === "pending") {
      pendingCount += 1;
      if (item.priority === "urgent") urgentCount += 1;
    } else {
      submittedCount += 1;
    }
  }
  return {
    agentId: board.agentId,
    revision: board.revision,
    items: ordered,
    pendingCount,
    urgentCount,
    submittedCount,
    updatedAt: board.updatedAt,
  };
}
