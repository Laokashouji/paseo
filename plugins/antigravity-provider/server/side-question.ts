import { once } from "node:events";
import { createInterface } from "node:readline";
import { spawnProcess, terminateProcess } from "@getpaseo/plugin/server";
import type { AcpSideQuestion } from "@getpaseo/plugin/server/acp";
import { z } from "zod";

const resultSchema = z.object({
  event: z.literal("result"),
  result: z.object({
    conversation_id: z.string(),
    status: z.string(),
    response: z.string(),
    error: z.string().optional(),
  }),
});

const settings = JSON.stringify({
  permissions: {
    deny: [
      "write_file(*)",
      "command(*)",
      "unsandboxed(*)",
      "mcp(*)",
      "execute_url(*)",
      "download_url(*)",
    ],
  },
});

async function runAgy(
  input: AcpSideQuestion,
  args: string[],
  signal: AbortSignal,
  prompt?: string,
): Promise<string> {
  signal.throwIfAborted();
  const acp = input.args.indexOf("acp");
  const prefix = acp < 0 ? [] : input.args.slice(0, acp);
  const child = spawnProcess(input.command, [...prefix, ...args], {
    cwd: input.cwd,
    wrap: input.wrap,
    env: input.env,
    stdio: "pipe",
  });
  const stop = () => {
    void terminateProcess(child).catch(() => undefined);
  };
  signal.addEventListener("abort", stop, { once: true });
  try {
    const lines = createInterface({ input: child.stdout });
    let last = "";
    lines.on("line", (line) => {
      if (line.trim()) last = line;
    });
    child.stderr.resume();
    const closed = once(child, "close");
    child.stdin.on("error", stop);
    // 只通过 stdin 发送问题，避免引用内容进入进程参数。
    child.stdin.end(
      prompt ? JSON.stringify({ event: "user", message: { content: prompt } }) + "\n" : "",
    );
    const [code] = await closed;
    signal.throwIfAborted();
    if (code !== 0)
      throw new Error(
        prompt
          ? "Antigravity side question failed"
          : "Could not remove the temporary Antigravity conversation",
      );
    return last;
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

export async function askAntigravitySideQuestion(input: AcpSideQuestion): Promise<string> {
  // clean 支持批量删除，只允许本次分叉返回的完整 UUID。
  const id = z.string().uuid().parse(input.forkId);
  try {
    await input.closeFork();
    const line = await runAgy(
      input,
      [
        "--conversation",
        id,
        ...(input.model ? ["--model", input.model] : []),
        "--disable-slash-commands",
        "--settings",
        settings,
        "--input-format",
        "stream-json",
        "--output-format",
        "stream-json",
        "--print-timeout",
        "100s",
      ],
      input.signal,
      input.prompt,
    );
    const { result } = resultSchema.parse(JSON.parse(line));
    if (result.conversation_id !== id) throw new Error("Unexpected Antigravity side session");
    if (result.status !== "SUCCESS" || !result.response.trim()) {
      throw new Error(result.error || "Empty Antigravity side answer");
    }
    return result.response.trim();
  } finally {
    await runAgy(input, ["conversations", "clean", "--yes", id], AbortSignal.timeout(8000));
  }
}
