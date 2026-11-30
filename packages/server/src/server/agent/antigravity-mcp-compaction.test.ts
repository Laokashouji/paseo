import type { Tool } from "@modelcontextprotocol/server";
import { describe, expect, it } from "vitest";

import {
  ANTIGRAVITY_MCP_TOOLS_BUDGET_BYTES,
  compactToolsForAntigravity,
  measureAntigravityToolBytes,
} from "./antigravity-mcp-compaction.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getPropertySchema(tool: Tool, propertyName: string): Record<string, unknown> {
  const properties = tool.inputSchema.properties;
  if (!isRecord(properties)) {
    throw new Error(`Expected object properties on ${tool.name}`);
  }
  const propertySchema = properties[propertyName];
  if (!isRecord(propertySchema)) {
    throw new Error(`Expected property schema ${propertyName} on ${tool.name}`);
  }
  return propertySchema;
}

function createVerboseTool(index: number, name = `tool_${index}`): Tool {
  const inputSchema: Tool["inputSchema"] = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    additionalProperties: {},
    properties: {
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
    },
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
  it("strips redundant JSON Schema keywords while preserving property names that match keyword names", () => {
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
      },
      required: ["default"],
    });
  });

  it("compacts a large 85-tool catalog under the Antigravity eager MCP budget without dropping any tools", () => {
    const tools: Tool[] = [
      createVerboseTool(0, "create_agent"),
      createVerboseTool(1, "progress_question_ask"),
      ...Array.from({ length: 83 }, (_, index) => createVerboseTool(index + 2)),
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
    const properties = createAgent.inputSchema.properties;
    expect(isRecord(properties)).toBe(true);
    if (isRecord(properties)) {
      expect(Object.keys(properties)).toEqual(["title", "mode", "notifyOnFinish", "settings"]);
    }
    expect(getPropertySchema(createAgent, "mode").enum).toEqual(["fast", "thorough"]);
  });

  it("handles extreme overflow by stripping parameter descriptions from largest tools first", () => {
    const tools = Array.from({ length: 85 }, (_, index) => createVerboseTool(index));
    const compacted = compactToolsForAntigravity(tools, { budgetBytes: 30_500 });
    const afterBytes = compacted.reduce((sum, tool) => sum + measureAntigravityToolBytes(tool), 0);

    expect(compacted).toHaveLength(85);
    expect(afterBytes).toBeLessThanOrEqual(30_500);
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
