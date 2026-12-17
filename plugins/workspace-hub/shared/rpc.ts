import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import {
  HubListItemSchema,
  HubSnapshotSchema,
  HubSummaryBadgeSchema,
  LinkableAgentSchema,
  LinkableWorkspaceSchema,
  SummaryModelOptionSchema,
  TaskStatusSchema,
} from "./schema.js";

export const setHubEnabledRpc = defineRpc({
  name: "hub.set_enabled",
  input: z.object({
    workspaceId: z.string().min(1),
    hubId: z.string().optional(),
    enabled: z.boolean(),
    title: z.string().optional(),
    goal: z.string().optional(),
    prefix: z.string().optional(),
    integrationBranch: z.string().nullable().optional(),
    initialAgentId: z.string().optional(),
    setAsCoordinator: z.boolean().optional(),
  }),
  output: HubSnapshotSchema,
});

export const listHubsRpc = defineRpc({
  name: "hub.list_hubs",
  input: z.object({}),
  output: z.object({
    hubs: z.array(HubListItemSchema),
  }),
});

export const createHubRpc = defineRpc({
  name: "hub.create_hub",
  input: z.object({
    title: z.string().min(1),
    homeWorkspaceId: z.string().nullable().optional(),
    goal: z.string().optional(),
    prefix: z.string().optional(),
    initialAgentId: z.string().optional(),
    setAsCoordinator: z.boolean().optional(),
  }),
  output: HubSnapshotSchema,
});

export const joinHubRpc = defineRpc({
  name: "hub.join_hub",
  input: z.object({
    hubId: z.string().min(1),
    agentId: z.string().min(1),
    workspaceId: z.string().optional(),
  }),
  output: HubSnapshotSchema,
});

export const leaveHubRpc = defineRpc({
  name: "hub.leave_hub",
  input: z.object({
    hubId: z.string().min(1),
    agentId: z.string().min(1),
    workspaceId: z.string().optional(),
  }),
  output: HubSnapshotSchema,
});

export const getHubSnapshotRpc = defineRpc({
  name: "hub.get_snapshot",
  input: z.object({
    workspaceId: z.string().min(1),
    agentId: z.string().optional(),
    hubId: z.string().optional(),
  }),
  output: HubSnapshotSchema,
});

export const getHubBadgeRpc = defineRpc({
  name: "hub.get_badge",
  input: z.object({
    workspaceId: z.string().min(1),
    agentId: z.string().optional(),
  }),
  output: HubSummaryBadgeSchema.nullable(),
});

export const updateBriefRpc = defineRpc({
  name: "hub.update_brief",
  input: z.object({
    workspaceId: z.string().min(1),
    title: z.string().optional(),
    prefix: z.string().optional(),
    goal: z.string().optional(),
    integrationBranch: z.string().nullable().optional(),
  }),
  output: HubSnapshotSchema,
});

export const addConstraintRpc = defineRpc({
  name: "hub.add_constraint",
  input: z.object({
    workspaceId: z.string().min(1),
    text: z.string().min(1),
    author: z.string().optional(),
  }),
  output: HubSnapshotSchema,
});

export const removeConstraintRpc = defineRpc({
  name: "hub.remove_constraint",
  input: z.object({
    workspaceId: z.string().min(1),
    constraintId: z.string().min(1),
  }),
  output: HubSnapshotSchema,
});

export const createTaskRpc = defineRpc({
  name: "hub.create_task",
  input: z.object({
    workspaceId: z.string().min(1),
    title: z.string().min(1),
    description: z.string().optional(),
    status: TaskStatusSchema.optional(),
    parentTaskId: z.string().nullable().optional(),
    blockedBy: z.array(z.string()).optional(),
    blockerNote: z.string().optional(),
    agentId: z.string().optional(),
    spawnAgent: z.boolean().optional(),
    isolateWorktree: z.boolean().optional(),
    branch: z.string().optional(),
    prompt: z.string().optional(),
  }),
  output: z.object({
    taskId: z.string(),
    code: z.string(),
    agentId: z.string().nullable(),
    workspaceId: z.string().nullable(),
    snapshot: HubSnapshotSchema,
  }),
});

export const acceptProposedTasksRpc = defineRpc({
  name: "hub.accept_proposed_tasks",
  input: z.object({
    workspaceId: z.string().min(1),
    proposalId: z.string().min(1),
    itemIds: z.array(z.string().min(1)).min(1),
    agentId: z.string().optional(),
  }),
  output: z.object({
    createdCodes: z.array(z.string()),
    snapshot: HubSnapshotSchema,
  }),
});

export const advanceTaskRpc = defineRpc({
  name: "hub.advance_task",
  input: z.object({
    workspaceId: z.string().min(1),
    taskId: z.string().min(1),
    agentId: z.string().min(1),
  }),
  output: z.object({
    promptText: z.string(),
    snapshot: HubSnapshotSchema,
  }),
});

export const forkTaskToNewAgentRpc = defineRpc({
  name: "hub.fork_task_to_new_agent",
  input: z.object({
    workspaceId: z.string().min(1),
    taskId: z.string().min(1),
    sourceAgentId: z.string().min(1),
  }),
  output: z.object({
    agentId: z.string(),
    workspaceId: z.string(),
    forkMode: z.enum(["native", "context"]),
    promptText: z.string(),
    snapshot: HubSnapshotSchema,
  }),
});

export const assignTaskAgentRpc = defineRpc({
  name: "hub.assign_task_agent",
  input: z.object({
    workspaceId: z.string().min(1),
    taskId: z.string().min(1),
    agentId: z.string().nullable(),
  }),
  output: HubSnapshotSchema,
});

export const updateTaskRpc = defineRpc({
  name: "hub.update_task",
  input: z.object({
    workspaceId: z.string().min(1),
    taskId: z.string().min(1),
    title: z.string().optional(),
    description: z.string().optional(),
    status: TaskStatusSchema.optional(),
    parentTaskId: z.string().nullable().optional(),
    blockedBy: z.array(z.string()).optional(),
    blockerNote: z.string().optional(),
    branch: z.string().nullable().optional(),
    deliverables: z.array(z.string()).optional(),
    addUpdateText: z.string().optional(),
    updateAuthor: z.string().optional(),
  }),
  output: HubSnapshotSchema,
});

export const deleteTaskRpc = defineRpc({
  name: "hub.delete_task",
  input: z.object({
    workspaceId: z.string().min(1),
    taskId: z.string().min(1),
  }),
  output: HubSnapshotSchema,
});

export const spawnTaskAgentRpc = defineRpc({
  name: "hub.spawn_task_agent",
  input: z.object({
    workspaceId: z.string().min(1),
    taskId: z.string().min(1),
    isolateWorktree: z.boolean().optional(),
    branch: z.string().optional(),
    prompt: z.string().optional(),
  }),
  output: z.object({
    agentId: z.string(),
    workspaceId: z.string(),
    branch: z.string().nullable(),
    snapshot: HubSnapshotSchema,
  }),
});

export const openOrCreateCoordinatorRpc = defineRpc({
  name: "hub.open_or_create_coordinator",
  input: z.object({
    workspaceId: z.string().min(1),
    initialPrompt: z.string().optional(),
  }),
  output: z.object({
    agentId: z.string(),
    created: z.boolean(),
    snapshot: HubSnapshotSchema,
  }),
});

export const setCoordinatorRpc = defineRpc({
  name: "hub.set_coordinator",
  input: z.object({
    workspaceId: z.string().min(1),
    agentId: z.string().min(1),
  }),
  output: HubSnapshotSchema,
});

export const listLinkableWorkspacesRpc = defineRpc({
  name: "hub.list_linkable_workspaces",
  input: z.object({
    rootWorkspaceId: z.string().min(1),
  }),
  output: z.object({
    workspaces: z.array(LinkableWorkspaceSchema),
  }),
});

export const attachWorkspaceRpc = defineRpc({
  name: "hub.attach_workspace",
  input: z.object({
    rootWorkspaceId: z.string().min(1),
    targetWorkspaceId: z.string().min(1),
  }),
  output: HubSnapshotSchema,
});

export const detachWorkspaceRpc = defineRpc({
  name: "hub.detach_workspace",
  input: z.object({
    rootWorkspaceId: z.string().min(1),
    targetWorkspaceId: z.string().min(1),
    force: z.boolean().optional(),
  }),
  output: HubSnapshotSchema,
});

export const listLinkableAgentsRpc = defineRpc({
  name: "hub.list_linkable_agents",
  input: z.object({
    rootWorkspaceId: z.string().min(1),
    query: z.string().optional(),
  }),
  output: z.object({
    agents: z.array(LinkableAgentSchema),
  }),
});

export const linkAgentRpc = defineRpc({
  name: "hub.link_agent",
  input: z.object({
    rootWorkspaceId: z.string().min(1),
    agentId: z.string().min(1),
  }),
  output: HubSnapshotSchema,
});

export const unlinkAgentRpc = defineRpc({
  name: "hub.unlink_agent",
  input: z.object({
    rootWorkspaceId: z.string().min(1),
    agentId: z.string().min(1),
  }),
  output: HubSnapshotSchema,
});

export const refreshSummaryRpc = defineRpc({
  name: "hub.refresh_summary",
  input: z.object({
    workspaceId: z.string().min(1),
  }),
  output: HubSnapshotSchema,
});

export const getSummaryModelOptionsRpc = defineRpc({
  name: "hub.get_summary_model_options",
  input: z.object({}),
  output: z.object({
    metadataModelLabel: z.string(),
    options: z.array(SummaryModelOptionSchema),
  }),
});

export const commitWorkspaceRpc = defineRpc({
  name: "hub.commit_workspace",
  input: z.object({
    rootWorkspaceId: z.string().min(1),
    targetWorkspaceId: z.string().min(1),
    message: z.string().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    message: z.string(),
    commitHash: z.string().nullable(),
    snapshot: HubSnapshotSchema,
  }),
});

export const integrateBranchRpc = defineRpc({
  name: "hub.integrate_branch",
  input: z.object({
    rootWorkspaceId: z.string().min(1),
    sourceWorkspaceId: z.string().min(1),
    archiveAfterMerge: z.boolean().optional(),
  }),
  output: z.object({
    ok: z.boolean(),
    message: z.string(),
    snapshot: HubSnapshotSchema,
  }),
});

export const watchHubSubscription = defineSubscription({
  name: "hub.watch",
  input: z.object({
    workspaceId: z.string().min(1),
    agentId: z.string().optional(),
    hubId: z.string().optional(),
  }),
  event: HubSnapshotSchema,
});

export const watchHubActivationSubscription = defineSubscription({
  name: "hub.watch_activation",
  input: z.object({}),
  event: z.object({
    hubId: z.string(),
    rootWorkspaceId: z.string(),
    affectedWorkspaceIds: z.array(z.string()),
    affectedAgentIds: z.array(z.string()),
    enabled: z.boolean(),
  }),
});
