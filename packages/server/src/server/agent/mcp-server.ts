import { McpServer } from "@modelcontextprotocol/server";
import type {
  CallToolResult,
  ServerContext,
  StandardSchemaWithJSON,
  Tool,
} from "@modelcontextprotocol/server";

import type { AgentProvider } from "./agent-sdk-types.js";
import {
  ANTIGRAVITY_MCP_CLIENT_NAME,
  compactToolsForAntigravity,
} from "./antigravity-mcp-compaction.js";
import {
  addModelVisibleStructuredContent,
  serializePaseoToolInputParameters,
} from "./tools/paseo-tool-serialization.js";
import { createPaseoToolCatalog, type PaseoToolHostDependencies } from "./tools/paseo-tools.js";
import type { PaseoToolDefinition, PaseoToolResult } from "./tools/types.js";

export interface AgentMcpServerOptions extends PaseoToolHostDependencies {
  callerProviderAdapter?: AgentProvider;
}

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

function resolveCallerProviderAdapter(options: AgentMcpServerOptions): AgentProvider | undefined {
  if (options.callerProviderAdapter) {
    return options.callerProviderAdapter;
  }
  if (!options.callerAgentId) {
    return undefined;
  }
  const manager = options.agentManager;
  if (typeof manager.getAgentProviderAdapter === "function") {
    const adapter = manager.getAgentProviderAdapter(options.callerAgentId);
    if (adapter) {
      return adapter;
    }
  }
  const agent = manager.getAgent(options.callerAgentId);
  return agent?.provider;
}

export async function createAgentMcpServer(options: AgentMcpServerOptions): Promise<McpServer> {
  const catalog = await createPaseoToolCatalog(options);
  const server = new McpServer({
    name: "agent-mcp",
    version: "2.0.0",
  });

  const callerProviderAdapter = resolveCallerProviderAdapter(options);
  const isKnownNonAntigravityAgent =
    options.callerAgentId !== undefined &&
    callerProviderAdapter !== undefined &&
    callerProviderAdapter !== "antigravity";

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
          await catalog.executeTool(tool.name, args, { signal: context?.mcpReq?.signal }),
        ),
    );
  }

  if (!isKnownNonAntigravityAgent && registeredTools.length > 0) {
    // COMPAT(antigravityMcpBudget): added in v0.18.502, remove after 2027-06-01. Override
    // tools/list after McpServer initializes its tool handlers so Antigravity callers stay
    // under agy's ~40 KiB global eager MCP cap.
    server.server.setRequestHandler("tools/list", () => {
      const wireTools = registeredTools.map(toWireTool);
      const clientName = server.server.getClientVersion()?.name;
      const shouldCompact =
        callerProviderAdapter === "antigravity" || clientName === ANTIGRAVITY_MCP_CLIENT_NAME;
      if (shouldCompact) {
        return { tools: compactToolsForAntigravity(wireTools) };
      }
      return { tools: wireTools };
    });
  }

  return server;
}
