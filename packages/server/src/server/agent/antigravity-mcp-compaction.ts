import type { Tool } from "@modelcontextprotocol/server";

// COMPAT(antigravityMcpBudget): added in v0.18.502, remove after 2027-06-01 once agy CLI moves
// overflow ACP-injected MCP tools to Lazy instead of silently dropping the largest tools when
// global eager MCP declarations exceed ~40 KiB.
export const ANTIGRAVITY_MCP_CLIENT_NAME = "antigravity-client";

// Leave ~8-9 KiB below agy CLI 1.5.20's ~40 KiB global eager MCP cap so user-configured MCP
// servers (such as memory or design tools) fit alongside all Paseo tools without evictions.
export const ANTIGRAVITY_MCP_TOOLS_BUDGET_BYTES = 32_000;

const REDUNDANT_SCHEMA_KEYS = new Set([
  "$schema",
  "propertyNames",
  "minLength",
  "maxLength",
  "exclusiveMinimum",
  "maximum",
  "default",
]);

interface CompactionPass {
  maxToolDescriptionChars: number;
  maxPropertyDescriptionChars: number;
}

const COMPACTION_PASSES: readonly CompactionPass[] = [
  { maxToolDescriptionChars: 180, maxPropertyDescriptionChars: 90 },
  { maxToolDescriptionChars: 110, maxPropertyDescriptionChars: 55 },
  { maxToolDescriptionChars: 72, maxPropertyDescriptionChars: 32 },
];

const FALLBACK_TOOL_DESCRIPTION_CHARS = 40;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isRedundantAdditionalProperties(value: unknown): boolean {
  if (typeof value === "boolean") {
    return true;
  }
  return isPlainRecord(value) && Object.keys(value).length === 0;
}

function normalizeWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function truncateDescription(text: string, maxChars: number): string {
  if (maxChars <= 0) {
    return "";
  }
  const normalized = normalizeWhitespace(text);
  if (normalized.length <= maxChars) {
    return normalized;
  }

  const minSentenceCut = Math.floor(maxChars * 0.5);
  const window = normalized.slice(0, maxChars);
  const periodCut = Math.max(
    window.lastIndexOf(". "),
    window.lastIndexOf("; "),
    window.lastIndexOf("。"),
  );
  if (periodCut >= minSentenceCut) {
    return window.slice(0, periodCut + 1).trim();
  }

  const ellipsisLimit = Math.max(1, maxChars - 1);
  const slice = normalized.slice(0, ellipsisLimit);
  const lastSpace = slice.lastIndexOf(" ");
  let cut = slice;
  if (lastSpace >= Math.floor(maxChars * 0.4)) {
    cut = slice.slice(0, lastSpace);
  }
  return `${cut.replace(/[\s.,;:]+$/, "")}…`;
}

interface CompactSchemaOptions {
  maxDescriptionChars?: number;
  stripDescriptions?: boolean;
  stripAdditionalProperties?: boolean;
}

function compactPropertyMap(
  properties: Record<string, unknown>,
  options: CompactSchemaOptions,
): Record<string, unknown> {
  const compactedProperties: Record<string, unknown> = {};
  for (const [propertyName, propertySchema] of Object.entries(properties)) {
    compactedProperties[propertyName] = compactSchemaNode(propertySchema, options);
  }
  return compactedProperties;
}

function compactSchemaDescription(
  description: string,
  options: CompactSchemaOptions,
): string | undefined {
  if (options.stripDescriptions) {
    return undefined;
  }
  const trimmed = normalizeWhitespace(description);
  if (!trimmed) {
    return undefined;
  }
  if (options.maxDescriptionChars === undefined) {
    return trimmed;
  }
  return truncateDescription(trimmed, options.maxDescriptionChars);
}

function compactSchemaNode(node: unknown, options: CompactSchemaOptions): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => compactSchemaNode(item, options));
  }
  if (!isPlainRecord(node)) {
    return node;
  }

  const compacted: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node)) {
    if (REDUNDANT_SCHEMA_KEYS.has(key)) {
      continue;
    }
    if (
      key === "additionalProperties" &&
      (options.stripAdditionalProperties || isRedundantAdditionalProperties(value))
    ) {
      continue;
    }
    if (key === "properties" && isPlainRecord(value)) {
      compacted.properties = compactPropertyMap(value, options);
      continue;
    }
    if (key === "description" && typeof value === "string") {
      const nextDescription = compactSchemaDescription(value, options);
      if (nextDescription !== undefined) {
        compacted.description = nextDescription;
      }
      continue;
    }
    compacted[key] = compactSchemaNode(value, options);
  }
  return compacted;
}

export function measureAntigravityToolBytes(tool: Tool): number {
  return Buffer.byteLength(
    JSON.stringify({
      name: tool.name,
      description: tool.description ?? "",
      parameters: tool.inputSchema,
    }),
    "utf8",
  );
}

function measureToolsTotalBytes(tools: readonly Tool[]): number {
  let total = 0;
  for (const tool of tools) {
    total += measureAntigravityToolBytes(tool);
  }
  return total;
}

interface CompactToolOptions {
  maxToolDescriptionChars?: number;
  maxPropertyDescriptionChars?: number;
  stripPropertyDescriptions?: boolean;
  stripAdditionalProperties?: boolean;
}

function compactTool(tool: Tool, options: CompactToolOptions): Tool {
  const compactedSchema = compactSchemaNode(tool.inputSchema, {
    maxDescriptionChars: options.maxPropertyDescriptionChars,
    stripDescriptions: options.stripPropertyDescriptions,
    stripAdditionalProperties: options.stripAdditionalProperties,
  });
  let inputSchema: Tool["inputSchema"] = { type: "object", properties: {} };
  if (isPlainRecord(compactedSchema)) {
    inputSchema = { ...compactedSchema, type: "object" };
  }

  if (tool.description === undefined) {
    return { ...tool, inputSchema };
  }
  if (options.maxToolDescriptionChars === undefined) {
    return { ...tool, description: tool.description, inputSchema };
  }
  return {
    ...tool,
    description: truncateDescription(tool.description, options.maxToolDescriptionChars),
    inputSchema,
  };
}

interface CompactLargestToolsParams {
  tools: Tool[];
  budgetBytes: number;
  totalBytes: number;
  compactOptions: CompactToolOptions;
}

function compactLargestToolsWithinBudget(params: CompactLargestToolsParams): number {
  const indices = params.tools
    .map((tool, index) => ({ index, bytes: measureAntigravityToolBytes(tool) }))
    .sort((left, right) => right.bytes - left.bytes)
    .map((entry) => entry.index);

  let remainingBytes = params.totalBytes;
  for (const index of indices) {
    if (remainingBytes <= params.budgetBytes) {
      return remainingBytes;
    }
    const existing = params.tools[index];
    const before = measureAntigravityToolBytes(existing);
    const updated = compactTool(existing, params.compactOptions);
    params.tools[index] = updated;
    remainingBytes += measureAntigravityToolBytes(updated) - before;
  }
  return remainingBytes;
}

export function compactToolsForAntigravity(
  tools: readonly Tool[],
  options?: { budgetBytes?: number },
): Tool[] {
  const budgetBytes = options?.budgetBytes ?? ANTIGRAVITY_MCP_TOOLS_BUDGET_BYTES;

  // Stage 1: always strip JSON Schema keywords that agy discards during FunctionDeclaration
  // conversion anyway (server-side Zod still enforces all constraints on CallTool).
  let current = tools.map((tool) => compactTool(tool, {}));
  if (measureToolsTotalBytes(current) <= budgetBytes) {
    return current;
  }

  // Stage 2: progressively shorten descriptions while preserving every tool and parameter shape.
  for (const pass of COMPACTION_PASSES) {
    current = tools.map((tool) =>
      compactTool(tool, {
        maxToolDescriptionChars: pass.maxToolDescriptionChars,
        maxPropertyDescriptionChars: pass.maxPropertyDescriptionChars,
      }),
    );
    if (measureToolsTotalBytes(current) <= budgetBytes) {
      return current;
    }
  }

  // Stage 3: extreme tool counts — strip nested parameter descriptions, then shorten or clear
  // tool descriptions from the largest tools first so agy never silently drops tools.
  const compactedTools = [...current];
  let totalBytes = measureToolsTotalBytes(compactedTools);
  totalBytes = compactLargestToolsWithinBudget({
    tools: compactedTools,
    budgetBytes,
    totalBytes,
    compactOptions: { stripPropertyDescriptions: true },
  });
  totalBytes = compactLargestToolsWithinBudget({
    tools: compactedTools,
    budgetBytes,
    totalBytes,
    compactOptions: {
      maxToolDescriptionChars: FALLBACK_TOOL_DESCRIPTION_CHARS,
      stripPropertyDescriptions: true,
    },
  });
  totalBytes = compactLargestToolsWithinBudget({
    tools: compactedTools,
    budgetBytes,
    totalBytes,
    compactOptions: {
      maxToolDescriptionChars: 0,
      stripPropertyDescriptions: true,
    },
  });
  compactLargestToolsWithinBudget({
    tools: compactedTools,
    budgetBytes,
    totalBytes,
    compactOptions: {
      maxToolDescriptionChars: 0,
      stripPropertyDescriptions: true,
      stripAdditionalProperties: true,
    },
  });

  return compactedTools;
}
