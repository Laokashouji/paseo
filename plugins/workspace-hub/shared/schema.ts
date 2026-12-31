import { z } from "zod";

export const HUB_META_ROOT_KEY = "workspace-hub.rootWorkspaceId";
export const HUB_META_LEGACY_ROOT_KEY = "workspaceHub.rootWorkspaceId";
export const HUB_META_ENABLED_KEY = "workspace-hub.enabled";
export const HUB_META_LEGACY_ENABLED_KEY = "workspaceHub.enabled";
export const AGENT_META_ROLE_KEY = "workspace-hub.role";
export const AGENT_META_LEGACY_ROLE_KEY = "workspaceHub.role";
export const AGENT_META_TASK_ID_KEY = "workspace-hub.taskId";
export const PARENT_AGENT_ID_LABEL = "paseo.parent-agent-id";

export const HubModeSchema = z.enum(["todo", "hub"]);
export type HubMode = z.infer<typeof HubModeSchema>;

export const TaskStatusSchema = z.enum(["in_progress", "todo", "blocked", "watching", "done"]);
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

export const TASK_STATUS_ORDER: readonly TaskStatus[] = [
  "in_progress",
  "todo",
  "blocked",
  "watching",
  "done",
];

export const TASK_STATUS_LABEL: Record<TaskStatus, string> = {
  in_progress: "进行中",
  todo: "待推进",
  blocked: "阻塞中",
  watching: "观察中",
  done: "已完成",
};

export const IntegrationReadinessSchema = z.enum([
  "root",
  "ready",
  "dirty_worktree",
  "blocked_by_root_dirty",
  "conflict",
  "dirty_and_conflict",
  "up_to_date",
  "non_git",
]);
export type IntegrationReadiness = z.infer<typeof IntegrationReadinessSchema>;

export const TaskUpdateEntrySchema = z.object({
  id: z.string(),
  author: z.string(),
  text: z.string(),
  createdAt: z.string(),
  source: z.enum(["manual", "agent"]).default("manual"),
});
export type TaskUpdateEntry = z.infer<typeof TaskUpdateEntrySchema>;

export const PinnedConstraintSchema = z.object({
  id: z.string(),
  text: z.string(),
  author: z.string(),
  createdAt: z.string(),
});
export type PinnedConstraint = z.infer<typeof PinnedConstraintSchema>;

export const ProposedTaskItemSchema = z.object({
  id: z.string(),
  title: z.string(),
  note: z.string().default(""),
});
export type ProposedTaskItem = z.infer<typeof ProposedTaskItemSchema>;

export const StoredTaskProposalSchema = z.object({
  id: z.string(),
  workspaceId: z.string(),
  agentId: z.string(),
  items: z.array(ProposedTaskItemSchema),
  acceptedItemIds: z.array(z.string()).default([]),
  createdTaskCodes: z.record(z.string(), z.string()).default({}),
  createdAt: z.string(),
});
export type StoredTaskProposal = z.infer<typeof StoredTaskProposalSchema>;

export const StoredTaskSchema = z.object({
  id: z.string(),
  code: z.string(),
  parentTaskId: z.string().nullable().default(null),
  title: z.string(),
  titleLocked: z.boolean().default(false),
  description: z.string().default(""),
  status: TaskStatusSchema.default("todo"),
  blockedBy: z.array(z.string()).default([]),
  blockerNote: z.string().default(""),
  agentId: z.string().nullable().default(null),
  workspaceId: z.string().nullable().default(null),
  branch: z.string().nullable().default(null),
  deliverables: z.array(z.string()).default([]),
  updates: z.array(TaskUpdateEntrySchema).default([]),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type StoredTask = z.infer<typeof StoredTaskSchema>;

export const StoredHubStateSchema = z.object({
  version: z.literal(5).default(5),
  id: z.string(),
  mode: HubModeSchema.default("hub"),
  ownerAgentId: z.string().nullable().default(null),
  homeWorkspaceId: z.string().nullable().default(null),
  /** @deprecated 兼容旧字段别名，与 id 保持一致 */
  rootWorkspaceId: z.string(),
  enabled: z.boolean().default(false),
  revision: z.number().int().nonnegative().default(1),
  title: z.string().optional(),
  prefix: z.string().default("T"),
  goal: z.string().default(""),
  summaryUpdatedAt: z.string().nullable().default(null),
  summarySourceRevision: z.number().int().nonnegative().default(0),
  summaryStale: z.boolean().optional(),
  integrationBranch: z.string().nullable().default(null),
  pinnedConstraints: z.array(PinnedConstraintSchema).default([]),
  coordinatorAgentId: z.string().nullable().default(null),
  tasks: z.array(StoredTaskSchema).default([]),
  proposals: z.array(StoredTaskProposalSchema).default([]),
  nextTaskNumber: z.number().int().positive().default(1),
  memberAgentIds: z.array(z.string()).default([]),
  dismissedAgentIds: z.array(z.string()).default([]),
  lastInjectedRevisionByAgent: z.record(z.string(), z.number().int().nonnegative()).default({}),
  updatedAt: z.string(),
});
export type StoredHubState = z.infer<typeof StoredHubStateSchema>;

export const FileOverlapSchema = z.object({
  file: z.string(),
  workspaces: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      branch: z.string().nullable(),
    }),
  ),
});
export type FileOverlap = z.infer<typeof FileOverlapSchema>;

export const HubWorkspaceMemberSchema = z.object({
  id: z.string(),
  title: z.string(),
  cwd: z.string(),
  isRoot: z.boolean(),
  membership: z.enum(["root", "child", "attached"]),
  branch: z.string().nullable(),
  lastCommit: z.string().nullable(),
  dirtyFiles: z.array(z.string()),
  aheadOfIntegration: z.number().int().nonnegative(),
  behindIntegration: z.number().int().nonnegative(),
  conflictFiles: z.array(z.string()),
  readiness: IntegrationReadinessSchema,
  readinessLabel: z.string(),
  activeAgentCount: z.number().int().nonnegative(),
});
export type HubWorkspaceMember = z.infer<typeof HubWorkspaceMemberSchema>;

export const LinkedAgentInfoSchema = z.object({
  id: z.string(),
  title: z.string(),
  workspaceId: z.string(),
  workspaceTitle: z.string().nullable().default(null),
  isExternal: z.boolean().default(false),
  parentAgentId: z.string().nullable().default(null),
  status: z.string(),
  provider: z.string(),
  model: z.string().nullable(),
  branch: z.string().nullable(),
  updatedAt: z.string(),
  isCoordinator: z.boolean(),
  lastInjectedRevision: z.number().int().nonnegative(),
});
export type LinkedAgentInfo = z.infer<typeof LinkedAgentInfoSchema>;

export const HubTaskItemSchema = z.object({
  id: z.string(),
  code: z.string(),
  parentTaskId: z.string().nullable(),
  parentCode: z.string().nullable(),
  title: z.string(),
  description: z.string(),
  status: TaskStatusSchema,
  statusLabel: z.string(),
  blockedBy: z.array(z.string()),
  blockedByCodes: z.array(z.string()),
  blockerNote: z.string(),
  agent: LinkedAgentInfoSchema.nullable(),
  workspaceId: z.string().nullable(),
  branch: z.string().nullable(),
  aheadOfIntegration: z.number().int().nonnegative(),
  conflictCount: z.number().int().nonnegative(),
  dirtyCount: z.number().int().nonnegative(),
  readiness: IntegrationReadinessSchema.nullable(),
  readinessLabel: z.string().nullable(),
  deliverables: z.array(z.string()),
  latestUpdate: z.string(),
  updates: z.array(TaskUpdateEntrySchema),
  hasRunningAgent: z.boolean(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type HubTaskItem = z.infer<typeof HubTaskItemSchema>;

export const HubSummaryBadgeSchema = z.object({
  enabled: z.boolean(),
  mode: HubModeSchema.default("hub"),
  hubId: z.string().default(""),
  hubTitle: z.string().default(""),
  badgeKind: z.enum(["home", "member", "multi", "todo", "none"]).default("home"),
  revision: z.number().int().nonnegative(),
  inProgressCount: z.number().int().nonnegative(),
  blockedCount: z.number().int().nonnegative(),
  todoCount: z.number().int().nonnegative(),
  watchingCount: z.number().int().nonnegative().default(0),
  doneCount: z.number().int().nonnegative(),
  activeTotal: z.number().int().nonnegative(),
  unassignedCount: z.number().int().nonnegative(),
  constraintCount: z.number().int().nonnegative(),
  compactLabel: z.string(),
  tone: z.enum(["muted", "accent", "warning", "danger", "success"]),
});
export type HubSummaryBadge = z.infer<typeof HubSummaryBadgeSchema>;

export const HubListItemSchema = z.object({
  hubId: z.string(),
  title: z.string(),
  goal: z.string(),
  homeWorkspaceId: z.string().nullable(),
  summary: HubSummaryBadgeSchema,
  memberCount: z.number().int().nonnegative(),
  updatedAt: z.string(),
});
export type HubListItem = z.infer<typeof HubListItemSchema>;

export const HubSnapshotSchema = z.object({
  enabled: z.boolean(),
  mode: HubModeSchema.default("hub"),
  ownerAgentId: z.string().nullable().default(null),
  hasSavedState: z.boolean(),
  hubId: z.string().default(""),
  homeWorkspaceId: z.string().nullable().default(null),
  currentAgentInHub: z.boolean().default(false),
  availableHubs: z.array(HubListItemSchema).default([]),
  revision: z.number().int().nonnegative(),
  rootWorkspaceId: z.string(),
  currentWorkspaceId: z.string(),
  projectId: z.string().nullable(),
  title: z.string(),
  prefix: z.string(),
  goal: z.string(),
  summaryUpdatedAt: z.string().nullable().default(null),
  summaryGenerating: z.boolean().default(false),
  summaryStale: z.boolean().optional(),
  integrationBranch: z.string().nullable(),
  pinnedConstraints: z.array(PinnedConstraintSchema),
  coordinatorAgentId: z.string().nullable(),
  coordinatorTitle: z.string().nullable(),
  coordinatorStatus: z.string().nullable(),
  tasks: z.array(HubTaskItemSchema),
  proposals: z.array(StoredTaskProposalSchema),
  activeAgents: z.array(LinkedAgentInfoSchema),
  unassignedAgents: z.array(LinkedAgentInfoSchema),
  workspaces: z.array(HubWorkspaceMemberSchema),
  overlaps: z.array(FileOverlapSchema),
  summary: HubSummaryBadgeSchema,
  promptInjectionEnabled: z.boolean(),
  stateFilePath: z.string(),
  updatedAt: z.string(),
});
export type HubSnapshot = z.infer<typeof HubSnapshotSchema>;

export const LinkableWorkspaceSchema = z.object({
  id: z.string(),
  title: z.string(),
  cwd: z.string(),
  branch: z.string().nullable(),
  dirtyCount: z.number().int().nonnegative(),
  aheadOfIntegration: z.number().int().nonnegative(),
});
export type LinkableWorkspace = z.infer<typeof LinkableWorkspaceSchema>;

export const LinkableAgentSchema = z.object({
  id: z.string(),
  title: z.string(),
  workspaceId: z.string(),
  workspaceTitle: z.string(),
  projectId: z.string().nullable(),
  status: z.string(),
  provider: z.string(),
  model: z.string().nullable(),
  updatedAt: z.string(),
});
export type LinkableAgent = z.infer<typeof LinkableAgentSchema>;

export const SummaryModelOptionSchema = z.object({
  value: z.string(),
  label: z.string(),
});
export type SummaryModelOption = z.infer<typeof SummaryModelOptionSchema>;
