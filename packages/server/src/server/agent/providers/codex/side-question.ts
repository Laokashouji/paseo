import { z } from "zod";
import type { AgentSideQuestionResult } from "../../agent-sdk-types.js";
import type { CodexAppServerClient } from "./app-server-transport.js";

const forkResponse = z.object({
  thread: z.object({ id: z.string().min(1), ephemeral: z.boolean() }),
  sandbox: z.object({ type: z.string() }),
  model: z.string().optional(),
});

const message = z.object({
  type: z.literal("agentMessage"),
  text: z.string(),
  phase: z.string().nullish(),
});

const completion = z.object({
  status: z.string(),
  error: z.object({ message: z.string() }).nullish(),
});

export async function askCodexSideQuestion(
  client: Pick<
    CodexAppServerClient,
    "request" | "setNotificationHandler" | "setUnexpectedTerminationHandler"
  >,
  options: {
    threadId: string | null;
    prompt: string;
    cwd?: string;
    model?: string | null;
    developerInstructions?: string;
    customConfig?: {
      model_provider: string;
      model_providers: Record<string, Record<string, unknown>>;
    } | null;
  },
): Promise<AgentSideQuestionResult> {
  const { threadId, prompt, cwd, model, developerInstructions } = options;
  const { config } = z
    .object({
      config: z.object({ mcp_servers: z.record(z.string(), z.unknown()).nullish() }),
    })
    .parse(await client.request("config/read", { cwd }));
  // 主会话可能自动批准 MCP 写操作，旁问只使用本地只读工具。
  const servers = Object.fromEntries(
    Object.keys(config.mcp_servers ?? {}).map((name) => [name, { enabled: false }]),
  );
  const forkParams = {
    cwd,
    model,
    developerInstructions,
    ephemeral: true,
    sandbox: "read-only",
    approvalPolicy: "never",
    config: {
      ...options.customConfig,
      mcp_servers: servers,
      "features.apps": false,
      "features.hooks": false,
      "features.goals": false,
      "features.multi_agent": false,
      "features.multi_agent_v2": false,
      "features.shell_tool": false,
      web_search: "disabled",
    },
  };
  const fork = forkResponse.parse(
    threadId
      ? await client.request("thread/fork", { ...forkParams, threadId, excludeTurns: true })
      : await client.request("thread/start", forkParams),
  );
  const child = fork.thread.id;
  if (child === threadId || !fork.thread.ephemeral || fork.sandbox.type !== "readOnly") {
    throw new Error("Codex did not create a temporary read-only thread");
  }

  let answer = "";
  return new Promise<AgentSideQuestionResult>((resolve, reject) => {
    client.setUnexpectedTerminationHandler(reject);
    client.setNotificationHandler((method, raw) => {
      const params = raw as { threadId?: string; item?: unknown; turn?: unknown } | null;
      if (params?.threadId !== child) return;
      if (method === "item/completed") {
        const item = message.safeParse(params.item);
        if (item.success && item.data.phase !== "commentary") answer = item.data.text.trim();
      } else if (method === "turn/completed") {
        const turn = completion.safeParse(params.turn);
        if (!turn.success || turn.data.status !== "completed" || !answer) {
          reject(
            new Error(turn.data?.error?.message ?? "Codex side question ended without an answer"),
          );
          return;
        }
        resolve({ response: answer, model: fork.model ?? model ?? null });
      }
    });
    void client
      .request("turn/start", {
        threadId: child,
        input: [{ type: "text", text: prompt }],
      })
      .catch(reject);
  });
}
