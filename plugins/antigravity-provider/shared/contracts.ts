import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const ANTIGRAVITY_PLUGIN_ID = "antigravity-provider";
export const SWARM_PANEL_ID = "swarm";
export const ARTIFACTS_PANEL_ID = "artifacts";
export const ARTIFACT_TIMELINE_KIND = "antigravity-artifact";
export const SWARM_TIMELINE_KIND = "antigravity-swarm";

export const SwarmMemberStateSchema = z.enum(["working", "waiting", "killed", "stopped"]);
export type SwarmMemberState = z.infer<typeof SwarmMemberStateSchema>;

export const SwarmMemberSchema = z.object({
  name: z.string(),
  conversationId: z.string().nullable(),
  model: z.string().nullable(),
  role: z.string().nullable(),
  state: SwarmMemberStateSchema,
  waitSince: z.string().nullable(),
  lastPostSeq: z.number().int().nonnegative().nullable(),
  lastPostPreview: z.string().nullable(),
  taskSummary: z.string().nullable(),
  stepCount: z.number().int().nonnegative().nullable().optional(),
  activity: z.string().nullable().optional(),
  unreadCount: z.number().int().nonnegative().optional(),
  isSupportRole: z.boolean().optional(),
});
export type SwarmMember = z.infer<typeof SwarmMemberSchema>;

export const SwarmPostSchema = z.object({
  seq: z.number().int().nonnegative(),
  agent: z.string(),
  mentions: z.array(z.string()),
  text: z.string(),
  time: z.string().nullable(),
  kind: z.string().nullable().optional(),
});
export type SwarmPost = z.infer<typeof SwarmPostSchema>;

export const SwarmPlanSchema = z.object({
  goalTitle: z.string().nullable(),
  goalLine: z.string().nullable(),
  tasks: z.record(z.string(), z.string()),
  threads: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      goal: z.string().nullable(),
      tasks: z.array(z.string()),
    }),
  ),
});
export type SwarmPlan = z.infer<typeof SwarmPlanSchema>;

export const SwarmEdgeSchema = z.object({
  from: z.string(),
  to: z.string(),
  count: z.number().int().positive(),
});
export type SwarmEdge = z.infer<typeof SwarmEdgeSchema>;

export const SwarmSnapshotSchema = z.object({
  agentId: z.string(),
  conversationId: z.string().nullable(),
  active: z.boolean(),
  title: z.string().nullable(),
  plan: SwarmPlanSchema.nullable(),
  members: z.array(SwarmMemberSchema),
  posts: z.array(SwarmPostSchema),
  edges: z.array(SwarmEdgeSchema),
  totalPosts: z.number().int().nonnegative(),
  updatedAt: z.string().nullable(),
});
export type SwarmSnapshot = z.infer<typeof SwarmSnapshotSchema>;

export const WorkerTranscriptStepSchema = z.object({
  stepIndex: z.number().int().nonnegative(),
  kind: z.enum(["user", "assistant", "tool", "system"]),
  status: z.string().nullable(),
  title: z.string(),
  summary: z.string(),
  createdAt: z.string().nullable(),
});
export type WorkerTranscriptStep = z.infer<typeof WorkerTranscriptStepSchema>;

export const ArtifactSummarySchema = z.object({
  fileName: z.string(),
  path: z.string(),
  summary: z.string(),
  userFacing: z.boolean(),
  requestFeedback: z.boolean(),
  updatedAt: z.string().nullable(),
  sizeBytes: z.number().int().nonnegative(),
});
export type ArtifactSummary = z.infer<typeof ArtifactSummarySchema>;

export const ArtifactsSnapshotSchema = z.object({
  agentId: z.string(),
  conversationId: z.string().nullable(),
  artifacts: z.array(ArtifactSummarySchema),
  pendingFeedbackCount: z.number().int().nonnegative(),
  teamworkDir: z.string().nullable(),
  updatedAt: z.string().nullable(),
});
export type ArtifactsSnapshot = z.infer<typeof ArtifactsSnapshotSchema>;

export const ArtifactCardDataSchema = z.object({
  path: z.string(),
  fileName: z.string(),
  summary: z.string(),
  userFacing: z.boolean(),
  requestFeedback: z.boolean(),
  toolName: z.enum(["write_file", "edit_file"]),
});
export type ArtifactCardData = z.infer<typeof ArtifactCardDataSchema>;

export const SwarmCardDataSchema = z.object({
  action: z.string(),
  title: z.string().nullable(),
});
export type SwarmCardData = z.infer<typeof SwarmCardDataSchema>;

export const watchSwarmStateSubscription = defineSubscription({
  name: "antigravity.swarm.watch",
  input: z.object({ agentId: z.string().min(1) }),
  event: SwarmSnapshotSchema,
});

export const readWorkerTranscriptRpc = defineRpc({
  name: "antigravity.swarm.worker_transcript",
  input: z.object({
    agentId: z.string().min(1),
    workerConversationId: z.string().min(1),
    limit: z.number().int().min(1).max(100).optional(),
  }),
  output: z.object({
    workerConversationId: z.string(),
    steps: z.array(WorkerTranscriptStepSchema),
    totalSteps: z.number().int().nonnegative(),
  }),
});

export const watchArtifactsSubscription = defineSubscription({
  name: "antigravity.artifacts.watch",
  input: z.object({ agentId: z.string().min(1) }),
  event: ArtifactsSnapshotSchema,
});

export const readArtifactContentRpc = defineRpc({
  name: "antigravity.artifacts.read",
  input: z.object({
    agentId: z.string().min(1),
    path: z.string().min(1),
  }),
  output: z.object({
    path: z.string(),
    fileName: z.string(),
    content: z.string(),
    truncated: z.boolean(),
    summary: z.string(),
    requestFeedback: z.boolean(),
    updatedAt: z.string().nullable(),
  }),
});

export const submitArtifactFeedbackRpc = defineRpc({
  name: "antigravity.artifacts.feedback",
  input: z.object({
    agentId: z.string().min(1),
    fileName: z.string().min(1),
    decision: z.enum(["approve", "revise"]),
    comment: z.string().max(4000).optional(),
  }),
  output: z.object({
    sent: z.boolean(),
    message: z.string(),
  }),
});
