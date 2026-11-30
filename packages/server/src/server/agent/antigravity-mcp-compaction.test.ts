import type { Tool } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";
import { z } from "zod";

import {
  ANTIGRAVITY_MCP_TOOLS_BUDGET_BYTES,
  compactToolsForAntigravity,
  measureAntigravityToolBytes,
} from "./antigravity-mcp-compaction.js";

const RecordSchema = z.record(z.string(), z.unknown());

function requireRecord(value: unknown, label: string): Record<string, unknown> {
  const parsed = RecordSchema.safeParse(value);
  if (!parsed.success) {
    throw new Error(`Expected object for ${label}`);
  }
  return parsed.data;
}

function getPropertySchema(tool: Tool, propertyName: string): Record<string, unknown> {
  const properties = requireRecord(tool.inputSchema.properties, `${tool.name}.properties`);
  return requireRecord(properties[propertyName], `${tool.name}.properties.${propertyName}`);
}

interface VerboseToolOptions {
  index: number;
  name?: string;
  includeLabels?: boolean;
}

function createVerboseTool(options: VerboseToolOptions): Tool {
  const name = options.name ?? `tool_${options.index}`;
  const properties: Record<string, unknown> = {
    title: {
      type: "string",
      minLength: 1,
      maxLength: 60,
      description:
        "Short descriptive title (<= 60 chars) summarizing the agent's focus across sessions.",
    },
    mode: {
      type: "string",
      enum: ["fast", "thorough"],
      description: "Execution mode selector with extra explanatory context for callers.",
    },
    ...(options.includeLabels
      ? {
          labels: {
            type: "object",
            propertyNames: { type: "string" },
            additionalProperties: { type: "string" },
            description: "Key-value labels attached to the agent.",
          },
        }
      : {}),
    notifyOnFinish: {
      type: "boolean",
      default: true,
      description: "Get notified when the created agent finishes, errors, or needs permission.",
    },
    settings: {
      type: "object",
      additionalProperties: false,
      description: "Initial runtime settings for the new agent.",
      properties: {
        features: {
          type: "object",
          additionalProperties: {},
          propertyNames: { type: "string" },
          description: "Provider-specific feature values for this target.",
        },
        modeId: {
          type: "string",
          description: "Session mode to configure before the first run.",
        },
      },
    },
  };
  const inputSchema: Tool["inputSchema"] = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    additionalProperties: {},
    properties,
    required: ["title"],
  };

  return {
    name,
    description:
      `Detailed description for ${name}. ` +
      "Explains behavior, constraints, defaults, and usage notes across multiple sentences to mimic real MCP tool metadata.",
    inputSchema,
  };
}

describe("compactToolsForAntigravity", () => {
  it("strips redundant keywords while preserving typed additionalProperties and keyword-named fields", () => {
    const inputSchema: Tool["inputSchema"] = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      additionalProperties: {},
      properties: {
        default: {
          type: "string",
          minLength: 1,
          default: "fallback",
          description: "A real parameter literally named default.",
        },
        maximum: {
          type: "integer",
          exclusiveMinimum: 0,
          maximum: 100,
          description: "A real parameter literally named maximum.",
        },
        labels: {
          type: "object",
          propertyNames: { type: "string" },
          additionalProperties: { type: "string" },
          description: "Typed string record.",
        },
      },
      required: ["default"],
    };
    const tool: Tool = {
      name: "custom_tool",
      description: "Runs a custom action.",
      inputSchema,
    };

    const [compacted] = compactToolsForAntigravity([tool]);
    expect(compacted.inputSchema).toEqual({
      type: "object",
      properties: {
        default: {
          type: "string",
          description: "A real parameter literally named default.",
        },
        maximum: {
          type: "integer",
          description: "A real parameter literally named maximum.",
        },
        labels: {
          type: "object",
          additionalProperties: { type: "string" },
          description: "Typed string record.",
        },
      },
      required: ["default"],
    });
  });

  it("compacts a large 85-tool catalog under the Antigravity eager MCP budget without dropping any tools", () => {
    const tools: Tool[] = [
      createVerboseTool({ index: 0, name: "create_agent", includeLabels: true }),
      createVerboseTool({ index: 1, name: "progress_question_ask" }),
      ...Array.from({ length: 83 }, (_, index) => createVerboseTool({ index: index + 2 })),
    ];

    const beforeBytes = tools.reduce((sum, tool) => sum + measureAntigravityToolBytes(tool), 0);
    expect(beforeBytes).toBeGreaterThan(ANTIGRAVITY_MCP_TOOLS_BUDGET_BYTES);

    const compacted = compactToolsForAntigravity(tools);
    const afterBytes = compacted.reduce((sum, tool) => sum + measureAntigravityToolBytes(tool), 0);

    expect(compacted).toHaveLength(tools.length);
    expect(compacted.map((tool) => tool.name)).toEqual(tools.map((tool) => tool.name));
    expect(afterBytes).toBeLessThanOrEqual(ANTIGRAVITY_MCP_TOOLS_BUDGET_BYTES);

    const createAgent = compacted.find((tool) => tool.name === "create_agent");
    expect(createAgent?.name).toBe("create_agent");
    if (!createAgent) {
      throw new Error("Expected create_agent in compacted list");
    }
    expect(createAgent.inputSchema.required).toEqual(["title"]);
    const properties = requireRecord(createAgent.inputSchema.properties, "create_agent.properties");
    expect(Object.keys(properties)).toEqual([
      "title",
      "mode",
      "labels",
      "notifyOnFinish",
      "settings",
    ]);
    expect(getPropertySchema(createAgent, "mode").enum).toEqual(["fast", "thorough"]);
    expect(getPropertySchema(createAgent, "labels").additionalProperties).toEqual({
      type: "string",
    });
  });

  it("handles extreme overflow by stripping parameter descriptions and shortening tool descriptions", () => {
    const tools = Array.from({ length: 75 }, (_, index) => createVerboseTool({ index }));
    const compacted = compactToolsForAntigravity(tools, { budgetBytes: 30_000 });
    const afterBytes = compacted.reduce((sum, tool) => sum + measureAntigravityToolBytes(tool), 0);

    expect(compacted).toHaveLength(75);
    expect(afterBytes).toBeLessThanOrEqual(30_000);
    let strippedTitleDescriptions = 0;
    for (const tool of compacted) {
      expect(tool.inputSchema.type).toBe("object");
      expect(tool.inputSchema.required).toEqual(["title"]);
      const titleSchema = getPropertySchema(tool, "title");
      expect(titleSchema.type).toBe("string");
      if (!("description" in titleSchema)) {
        strippedTitleDescriptions += 1;
      }
    }
    expect(strippedTitleDescriptions).toBeGreaterThan(0);
  });
});
