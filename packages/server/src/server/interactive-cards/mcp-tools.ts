import { z } from "zod";
import {
  InteractiveLiveCardRecordSchema,
  InteractiveCardActionRecordSchema,
  INTERACTIVE_CARD_ERROR_PREFIXES,
  INTERACTIVE_CARD_TOOL_NAMES,
  isActionsOnlyCardView,
  validateInteractiveCardView,
  type InteractiveCardToolKind,
} from "@getpaseo/protocol/interactive-cards";
import type { ProviderPaseoToolsPolicy } from "@getpaseo/protocol/provider-config";
import type { AgentManager } from "../agent/agent-manager.js";
import { isPaseoToolEnabled } from "../agent/paseo-tool-policy.js";
import { ensureValidJson } from "../json-utils.js";
import type {
  PaseoToolConfig,
  PaseoToolExecutionContext,
  PaseoToolResult,
} from "../agent/tools/types.js";
import type { InteractiveCardsService } from "./service.js";

export interface RegisterInteractiveCardToolsOptions {
  registerTool: (
    name: InteractiveCardToolKind,
    config: PaseoToolConfig,
    handler: (
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- Tool inputs are validated by the catalog before execution.
      input: any,
      context: PaseoToolExecutionContext,
    ) => Promise<PaseoToolResult>,
  ) => void;
  agentManager: Pick<AgentManager, "getAgent">;
  interactiveCardsService?: InteractiveCardsService | null;
  callerAgentId?: string;
  scope: "agent" | "top-level";
  policy?: ProviderPaseoToolsPolicy;
}

const ViewObjectInputSchema = z.record(z.string(), z.unknown());

const CardVersionResult = InteractiveLiveCardRecordSchema.pick({ id: true, version: true }).extend({
  ok: z.literal(true),
});
const InvalidViewResult = z.object({ ok: z.literal(false), errors: z.array(z.string()) });

const ViewShowInputShape = {
  view: ViewObjectInputSchema.describe(
    'Declarative View JSON: { "version": 1, "title": "...", "fallback": "plain text summary", "sections": [{ "items": [...] }] }. Items: chart, table, checklist (steps), stat_grid, metric, progress, code, diff, image, file_tree, row, field (requires name, label, kind: choice/multichoice/toggle/text/number/date), segmented (requires name, options), button, text, markdown, divider. For workspace files/diffs/CSV/JSON/screenshots, pass `source: { kind: "file", path, fromLine?, toLine? }` or `source: { kind: "git_diff", ref?, path? }` instead of copying file contents. Checklist/table/row items support inline user annotations (`annotatable`). Never collect secrets or embed raw HTML.',
  ),
};

const ViewUpdateInputShape = {
  id: z
    .string()
    .min(1)
    .describe("The exact live card id returned by view_show (including its `view_` prefix)."),
  view: ViewObjectInputSchema.describe(
    "The complete replacement View object including required plain-text `fallback`.",
  ),
  version: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe(
      "Optional expected version from view_get/view_show; stale updates return a conflict instead of overwriting.",
    ),
};

const ViewGetInputShape = {
  id: z.string().min(1).describe("The exact live card id returned by view_show."),
};

function isBackgroundOrQuietSubagent(
  agent: ReturnType<Pick<AgentManager, "getAgent">["getAgent"]>,
): boolean {
  if (!agent) return false;
  if (agent.background === true) return true;
  if (agent.labels?.["paseo.background"] === "true") return true;
  return false;
}

export function registerInteractiveCardTools(options: RegisterInteractiveCardToolsOptions): void {
  const { interactiveCardsService, callerAgentId, scope, agentManager, policy, registerTool } =
    options;
  if (!interactiveCardsService || scope !== "agent" || !callerAgentId) return;

  const caller = agentManager.getAgent(callerAgentId);
  if (isBackgroundOrQuietSubagent(caller)) return;

  if (isPaseoToolEnabled(policy, INTERACTIVE_CARD_TOOL_NAMES.show)) {
    registerTool(
      INTERACTIVE_CARD_TOOL_NAMES.show,
      {
        title: "Show interactive live card",
        description:
          'Create a persistent live card that can update in place (`view_update`). Use plain text for one question, even with multiple options. For one-shot charts, tables, plans, or code/diff/image views, an inline ```paseo-view fence in your reply is usually simpler. Always include substantive context inside the card (not buttons alone) plus a plain-text `fallback`, and keep key conclusions in normal reply text. Minimal example: `{"version":1,"title":"Plan","fallback":"1. Step A","sections":[{"items":[{"type":"checklist","variant":"steps","items":[{"label":"Step A","status":"pending"}]}]}]}`. Never use cards for blocking permission approvals or secret inputs. Returns { id, version }.',
        inputSchema: ViewShowInputShape,
        outputSchema: z.discriminatedUnion("ok", [CardVersionResult, InvalidViewResult]),
      },
      async (input: { view: Record<string, unknown> }) => {
        const precheck = validateInteractiveCardView(input.view);
        if (precheck.ok && isActionsOnlyCardView(precheck.view)) {
          const errors = [
            "sections: a live card cannot contain only buttons; include context such as text, markdown, checklist, table, or field items explaining the options.",
          ];
          const text = `${INTERACTIVE_CARD_ERROR_PREFIXES.show}\n${errors.map((e) => `- ${e}`).join("\n")}`;
          return {
            isError: true,
            content: [{ type: "text", text }],
            structuredContent: ensureValidJson({ ok: false, errors }),
          };
        }
        const result = await interactiveCardsService.showLiveCard({
          agentId: callerAgentId,
          view: input.view,
        });
        if (!result.ok) {
          const text = `${INTERACTIVE_CARD_ERROR_PREFIXES.show}\n${result.errors.map((e) => `- ${e}`).join("\n")}`;
          return {
            isError: true,
            content: [{ type: "text", text }],
            structuredContent: ensureValidJson({ ok: false, errors: result.errors }),
          };
        }
        return {
          content: [
            {
              type: "text",
              text: `Created live card ${result.card.id} (version ${result.card.version}).`,
            },
          ],
          structuredContent: ensureValidJson({
            ok: true,
            id: result.card.id,
            version: result.card.version,
          }),
        };
      },
    );
  }

  if (isPaseoToolEnabled(policy, INTERACTIVE_CARD_TOOL_NAMES.update)) {
    registerTool(
      INTERACTIVE_CARD_TOOL_NAMES.update,
      {
        title: "Update interactive live card",
        description:
          "Replace a live card created by this conversation with a complete validated View. Stays anchored at its original timeline position; updates are coalesced to at most 1/s for connected clients. Supply `version` for optimistic concurrency control. Updating a card never clears an already-submitted user answer. Returns { id, version }.",
        inputSchema: ViewUpdateInputShape,
        outputSchema: z.discriminatedUnion("ok", [
          CardVersionResult,
          InvalidViewResult.extend({
            code: z.enum(["not_found", "forbidden", "version_conflict", "validation_failed"]),
            currentVersion: z.number().int().positive().optional(),
          }),
        ]),
      },
      async (input: { id: string; view: Record<string, unknown>; version?: number }) => {
        const result = await interactiveCardsService.updateLiveCard({
          agentId: callerAgentId,
          id: input.id,
          view: input.view,
          expectedVersion: input.version,
        });
        if (!result.ok) {
          const text = `${INTERACTIVE_CARD_ERROR_PREFIXES.update}${result.code}):\n${result.errors.map((e) => `- ${e}`).join("\n")}`;
          return {
            isError: true,
            content: [{ type: "text", text }],
            structuredContent: ensureValidJson({
              ok: false,
              code: result.code,
              errors: result.errors,
              ...(result.currentVersion !== undefined
                ? { currentVersion: result.currentVersion }
                : {}),
            }),
          };
        }
        return {
          content: [
            {
              type: "text",
              text: `Updated live card ${result.card.id} to version ${result.card.version}.`,
            },
          ],
          structuredContent: ensureValidJson({
            ok: true,
            id: result.card.id,
            version: result.card.version,
          }),
        };
      },
    );
  }

  if (isPaseoToolEnabled(policy, INTERACTIVE_CARD_TOOL_NAMES.get)) {
    registerTool(
      INTERACTIVE_CARD_TOOL_NAMES.get,
      {
        title: "Get interactive live card",
        description:
          "Read a live card created by this conversation, including its current `version`, full `view`, timestamps, and the user's committed `action` (selection, submitted field values, and pending/sent/failed delivery status).",
        inputSchema: ViewGetInputShape,
        outputSchema: z.discriminatedUnion("ok", [
          InteractiveLiveCardRecordSchema.omit({ agentId: true, callId: true }).extend({
            ok: z.literal(true),
            action: InteractiveCardActionRecordSchema.nullable(),
          }),
          z.object({
            ok: z.literal(false),
            code: z.enum(["not_found", "forbidden"]),
            error: z.string(),
          }),
        ]),
      },
      async (input: { id: string }) => {
        const result = await interactiveCardsService.getLiveCard({
          agentId: callerAgentId,
          id: input.id,
        });
        if (!result.ok) {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: `${INTERACTIVE_CARD_ERROR_PREFIXES.get}${result.code}): ${result.error}`,
              },
            ],
            structuredContent: ensureValidJson({
              ok: false,
              code: result.code,
              error: result.error,
            }),
          };
        }
        return {
          content: [
            {
              type: "text",
              text: `Live card ${result.card.id} (v${result.card.version}), answered=${Boolean(result.action)}.`,
            },
          ],
          structuredContent: ensureValidJson({
            ok: true,
            id: result.card.id,
            version: result.card.version,
            view: result.card.view,
            createdAt: result.card.createdAt,
            updatedAt: result.card.updatedAt,
            action: result.action,
          }),
        };
      },
    );
  }
}
