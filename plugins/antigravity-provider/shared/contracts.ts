import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";

export const ANTIGRAVITY_PLUGIN_ID = "antigravity-provider";
export const SWARM_PANEL_ID = "swarm";
export const ARTIFACTS_PANEL_ID = "artifacts";
export const ARTIFACT_TIMELINE_KIND = "antigravity-artifact";
export const SWARM_TIMELINE_KIND = "antigravity-swarm";
export const EMBED_TIMELINE_KIND = "antigravity-embed";

export const ArtifactContentKindSchema = z.enum(["text", "markdown", "html", "image"]);
export type ArtifactContentKind = z.infer<typeof ArtifactContentKindSchema>;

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
  narratorNow: z.string().nullable().optional(),
});
export type SwarmMember = z.infer<typeof SwarmMemberSchema>;

export const SwarmPostSchema = z.object({
  seq: z.number().int().nonnegative(),
  agent: z.string(),
  mentions: z.array(z.string()),
  text: z.string(),
  time: z.string().nullable(),
  kind: z.string().nullable().optional(),
  channel: z.string().optional(),
  channelMentions: z.array(z.string()).optional(),
  isControl: z.boolean().optional(),
});
export type SwarmPost = z.infer<typeof SwarmPostSchema>;

export const SwarmChannelSchema = z.object({
  name: z.string(),
  topic: z.string().nullable(),
  archived: z.boolean(),
  postCount: z.number().int().nonnegative(),
});
export type SwarmChannel = z.infer<typeof SwarmChannelSchema>;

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

export const SwarmNarratorRefSchema = z.object({
  seq: z.number().int().positive().optional(),
  member: z.string().optional(),
});
export type SwarmNarratorRef = z.infer<typeof SwarmNarratorRefSchema>;

export const SwarmNarratorActionSchema = z.object({
  type: z.enum(["open_conv", "board_post", "url", "file"]),
  target: z.union([z.string(), z.number()]),
  label: z.string(),
});
export type SwarmNarratorAction = z.infer<typeof SwarmNarratorActionSchema>;

export const SwarmNarratorShortCopySchema = z.object({
  title: z.string(),
  line: z.string(),
});

export const SwarmNarratorAttentionKindSchema = z.enum([
  "decision",
  "failure",
  "review",
  "stuck",
  "quota",
  "error",
  "fyi",
]);
export type SwarmNarratorAttentionKind = z.infer<typeof SwarmNarratorAttentionKindSchema>;

export const SwarmNarratorWorkstreamStateSchema = z.enum([
  "queued",
  "active",
  "blocked",
  "review",
  "done",
  "failed",
]);
export type SwarmNarratorWorkstreamState = z.infer<typeof SwarmNarratorWorkstreamStateSchema>;

export const SwarmNarratorAttentionSchema = z.object({
  id: z.string(),
  kind: SwarmNarratorAttentionKindSchema,
  severity: z.enum(["high", "med", "low"]),
  title: z.string(),
  why: z.string(),
  short: SwarmNarratorShortCopySchema.nullable(),
  refs: z.array(SwarmNarratorRefSchema),
  actions: z.array(SwarmNarratorActionSchema),
});
export type SwarmNarratorAttention = z.infer<typeof SwarmNarratorAttentionSchema>;

export const SwarmNarratorWorkstreamSchema = z.object({
  id: z.string(),
  title: z.string(),
  owners: z.array(z.string()),
  state: SwarmNarratorWorkstreamStateSchema,
  note: z.string(),
  short: SwarmNarratorShortCopySchema.nullable(),
  progress: z
    .object({
      done: z.number().int().nonnegative(),
      total: z.number().int().positive(),
    })
    .nullable(),
  refs: z.array(SwarmNarratorRefSchema),
});
export type SwarmNarratorWorkstream = z.infer<typeof SwarmNarratorWorkstreamSchema>;

export const SwarmNarratorThreadSchema = z.object({
  id: z.string(),
  title: z.string(),
  goal: z.string().nullable(),
  now: z.string().nullable(),
  workstreams: z.array(z.string()),
  attention: z.array(z.string()),
});
export type SwarmNarratorThread = z.infer<typeof SwarmNarratorThreadSchema>;

export const SwarmNarratorNoteItemSchema = z.object({
  id: z.string(),
  text: z.string(),
  refs: z.array(SwarmNarratorRefSchema),
});

export const SwarmNarratorReelFrameSchema = z.object({
  path: z.string(),
  seq: z.number().int().positive().nullable(),
  caption: z.string(),
});
export type SwarmNarratorReelFrame = z.infer<typeof SwarmNarratorReelFrameSchema>;

export const SwarmNarratorViewSchema = z.object({
  asOfSeq: z.number().int().nonnegative().nullable(),
  updatedAt: z.string().nullable(),
  headline: z.string().nullable(),
  runningSummary: z.string().nullable(),
  phase: z
    .object({
      label: z.string(),
      index: z.number().int().positive(),
      total: z.number().int().positive(),
    })
    .nullable(),
  goal: z
    .object({
      title: z.string(),
      line: z.string().nullable(),
    })
    .nullable(),
  now: z.record(z.string(), z.string()),
  attention: z.array(SwarmNarratorAttentionSchema),
  workstreams: z.array(SwarmNarratorWorkstreamSchema),
  threads: z.array(SwarmNarratorThreadSchema),
  milestones: z.array(SwarmNarratorNoteItemSchema),
  risks: z.array(SwarmNarratorNoteItemSchema),
  feedbackAck: z
    .object({
      throughSeq: z.number().int().nonnegative().nullable(),
      text: z.string(),
    })
    .nullable(),
  reel: z.array(SwarmNarratorReelFrameSchema),
  hasCustomViewHtml: z.boolean(),
});
export type SwarmNarratorView = z.infer<typeof SwarmNarratorViewSchema>;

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
  view: SwarmNarratorViewSchema.nullable().optional(),
  channels: z.array(SwarmChannelSchema).optional(),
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

export const EmbedSegmentSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("markdown"),
    text: z.string(),
  }),
  z.object({
    type: z.literal("embed"),
    src: z.string(),
    fileName: z.string(),
    kind: ArtifactContentKindSchema,
  }),
]);
export type EmbedSegment = z.infer<typeof EmbedSegmentSchema>;

export const EmbedCardDataSchema = z.object({
  segments: z.array(EmbedSegmentSchema),
});
export type EmbedCardData = z.infer<typeof EmbedCardDataSchema>;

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

export const readSwarmViewHtmlRpc = defineRpc({
  name: "antigravity.swarm.view_html",
  input: z.object({
    agentId: z.string().min(1),
  }),
  output: z.object({
    html: z.string().nullable(),
  }),
});

export const readSwarmMediaRpc = defineRpc({
  name: "antigravity.swarm.media",
  input: z.object({
    agentId: z.string().min(1),
    path: z.string().min(1),
  }),
  output: z.object({
    path: z.string(),
    fileName: z.string(),
    mimeType: z.string(),
    dataUri: z.string().nullable(),
    truncated: z.boolean(),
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
    kind: ArtifactContentKindSchema.optional(),
    mimeType: z.string().nullable().optional(),
    dataUri: z.string().nullable().optional(),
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
