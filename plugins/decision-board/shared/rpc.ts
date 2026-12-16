import { defineRpc, defineSubscription } from "@getpaseo/plugin";
import { z } from "zod";
import {
  DecisionBoardSnapshotSchema,
  DecisionSelectionInputSchema,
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

export const watchDecisionBoardSubscription = defineSubscription({
  name: "decision.watch",
  input: z.object({
    agentId: z.string().min(1),
  }),
  event: DecisionBoardSnapshotSchema,
});
