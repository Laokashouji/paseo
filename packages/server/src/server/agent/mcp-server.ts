import { INTERACTIVE_CARD_TOOL_NAMES } from "@getpaseo/protocol/interactive-cards";
import { McpServer } from "@modelcontextprotocol/server";
import type {
  CallToolResult,
  ServerContext,
  StandardSchemaWithJSON,
  Tool,
} from "@modelcontextprotocol/server";

import {
  ANTIGRAVITY_MCP_CLIENT_NAME,
  compactToolsForAntigravity,
} from "./antigravity-mcp-compaction.js";
import {
  addModelVisibleStructuredContent,
  serializePaseoToolInputParameters,
} from "./tools/paseo-tool-serialization.js";
import { createPaseoToolCatalog, type PaseoToolHostDependencies } from "./tools/paseo-tools.js";
import type { PaseoToolDefinition, PaseoToolCatalog, PaseoToolResult } from "./tools/types.js";

export type AgentMcpServerOptions = PaseoToolHostDependencies;

type McpToolContext = ServerContext;

function toMcpToolResult(result: PaseoToolResult): CallToolResult {
  const modelVisibleResult = addModelVisibleStructuredContent(result);
  return {
    content: modelVisibleResult.content as CallToolResult["content"],
    ...(modelVisibleResult.structuredContent !== undefined
      ? {
          structuredContent:
            modelVisibleResult.structuredContent as CallToolResult["structuredContent"],
        }
      : {}),
    ...(modelVisibleResult.isError !== undefined ? { isError: modelVisibleResult.isError } : {}),
  };
}

function toWireInputSchema(tool: PaseoToolDefinition): Tool["inputSchema"] {
  const serialized = serializePaseoToolInputParameters(tool);
  if (serialized.type !== "object") {
    return { type: "object", properties: {} };
  }
  return {
    ...serialized,
    type: "object",
  };
}

function toWireTool(tool: PaseoToolDefinition): Tool {
  const inputSchema = toWireInputSchema(tool);
  if (tool.title !== undefined) {
    return {
      name: tool.name,
      title: tool.title,
      description: tool.description,
      inputSchema,
    };
  }
  return {
    name: tool.name,
    description: tool.description,
    inputSchema,
  };
}

const INTERACTIVE_CARDS_MCP_INSTRUCTIONS =
  'In Paseo foreground chats, prefer a fenced ```paseo-view card (or live `view_show` when updating across turns) over raw Markdown tables or pasted dumps when presenting structured comparisons, charts, review/plan checklists (users can annotate items directly into their reply), multi-field forms, or workspace code/diff/CSV/JSON/screenshot views (use `source: { kind: "file" | "git_diff", ... }` instead of retyping file content). Read the `paseo-cards` skill for the concise schema.';

const SINGLE_DECISION_MCP_INSTRUCTIONS =
  "For a single question, use plain text regardless of option count, including go/no-go. Never split one question into several.";

const DECISION_BOARD_MCP_INSTRUCTIONS =
  "At wrap-up, use `decision_upsert` once for 2+ independent questions needing separate answers. Put the first at top level and the rest in `additionalItems`, with distinct stable ids. Do not duplicate the bottom Decision Card in your reply. Update a pending item by id and call `decision_remove` when resolved.";

function createProgressNotifier(context?: McpToolContext): (() => void) | undefined {
  const progressToken = context?.mcpReq?._meta?.progressToken;
  if (progressToken === undefined) {
    return undefined;
  }
  let progress = 0;
  return () => {
    progress += 1;
    void context!.mcpReq
      .notify({ method: "notifications/progress", params: { progressToken, progress } })
      .catch(() => {});
  };
}

export async function createAgentMcpServer(options: AgentMcpServerOptions): Promise<McpServer> {
  const catalog = await createPaseoToolCatalog(options);
  const callerProviderAdapter = options.callerAgentId
    ? options.agentManager.getAgentProviderAdapter(options.callerAgentId)
    : undefined;
  return createPaseoMcpServer(
    catalog,
    { name: "agent-mcp", version: "2.0.0" },
    {
      callerProviderAdapter,
      interceptListTools:
        callerProviderAdapter === "antigravity" || options.callerAgentId === undefined,
    },
  );
}

/** An MCP server that serves exactly the tools in `catalog`, even when it has none. */
export function createPaseoMcpServer(
  catalog: PaseoToolCatalog,
  info: { name: string; version: string },
  options?: { callerProviderAdapter?: string; interceptListTools: boolean },
): McpServer {
  const instructionParts: string[] = [];
  if (catalog.tools.has(INTERACTIVE_CARD_TOOL_NAMES.show)) {
    instructionParts.push(INTERACTIVE_CARDS_MCP_INSTRUCTIONS);
  }
  if (catalog.tools.has("decision_upsert")) {
    instructionParts.push(SINGLE_DECISION_MCP_INSTRUCTIONS, DECISION_BOARD_MCP_INSTRUCTIONS);
  } else if (catalog.tools.has(INTERACTIVE_CARD_TOOL_NAMES.show)) {
    instructionParts.push(
      SINGLE_DECISION_MCP_INSTRUCTIONS,
      "Use one decision form only for multiple independent questions at wrap-up.",
    );
  }
  const instructions = instructionParts.length > 0 ? instructionParts.join("\n\n") : undefined;

  const server = new McpServer(info, {
    capabilities: { tools: {} },
    ...(instructions ? { instructions } : {}),
  });
  const registeredTools: PaseoToolDefinition[] = [];
  for (const tool of catalog.tools.values()) {
    registeredTools.push(tool);
    server.registerTool(
      tool.name,
      {
        title: tool.title,
        description: tool.description,
        // Paseo declares tool schemas through the `zod` root entry; the SDK types
        // its input schema through the `zod/v4` core entry. Both are the same zod
        // runtime, but the two entry points carry distinct type identities, so a
        // single narrowing cast is required at this boundary.
        inputSchema: tool.inputSchema as StandardSchemaWithJSON,
      },
      async (args: unknown, context?: McpToolContext) =>
        toMcpToolResult(
          await catalog.executeTool(tool.name, args, {
            signal: context?.mcpReq?.signal,
            notifyProgress: createProgressNotifier(context),
          }),
        ),
    );
  }

  if (options?.interceptListTools && registeredTools.length > 0) {
    // COMPAT(antigravityMcpBudget): added in v0.18.502, remove after 2027-06-01. Override
    // tools/list after McpServer initializes its tool handlers so Antigravity callers stay
    // under agy's ~40 KiB global eager MCP cap.
    server.server.setRequestHandler("tools/list", () => {
      const wireTools = registeredTools.map(toWireTool);
      const clientName = server.server.getClientVersion()?.name;
      const isAntigravityRequest =
        options.callerProviderAdapter === "antigravity" ||
        clientName === ANTIGRAVITY_MCP_CLIENT_NAME;
      if (isAntigravityRequest) {
        return { tools: compactToolsForAntigravity(wireTools) };
      }
      return { tools: wireTools };
    });
  }

  return server;
}
