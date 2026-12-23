import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import {
  DecisionBoardSnapshotSchema,
  DecisionSelectionInputSchema,
  DecisionWorkspaceSummarySnapshotSchema,
  DismissDecisionsResultSchema,
  SubmitDecisionsResultSchema,
} from "./schema.js";

export const getDecisionBoardRpc = defineRpc({
  name: "decision.get_board",
  input: z.object({
    agentId: z.string().min(1),
  }),
  output: DecisionBoardSnapshotSchema,
});

export const submitDecisionsRpc = defineRpc({
  name: "decision.submit",
  input: z.object({
    agentId: z.string().min(1),
    selections: z.array(DecisionSelectionInputSchema).min(1).max(50),
  }),
  output: SubmitDecisionsResultSchema,
});

export const dismissDecisionsRpc = defineRpc({
  name: "decision.dismiss",
  input: z.object({
    agentId: z.string().min(1),
    ids: z.array(z.string().trim().min(1).max(80)).min(1).max(50),
  }),
  output: DismissDecisionsResultSchema,
});

export const watchDecisionBoardSubscription = defineSubscription({
  name: "decision.watch",
  input: z.object({
    agentId: z.string().min(1),
  }),
  event: DecisionBoardSnapshotSchema,
});

export const getWorkspaceDecisionsRpc = defineRpc({
  name: "decision.get_workspace_summaries",
  input: z.object({}),
  output: DecisionWorkspaceSummarySnapshotSchema,
});

export const watchWorkspaceDecisionsSubscription = defineSubscription({
  name: "decision.watch_workspaces",
  input: z.object({}),
  event: DecisionWorkspaceSummarySnapshotSchema,
});
