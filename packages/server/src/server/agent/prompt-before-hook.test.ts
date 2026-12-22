import { SYSTEM_PLUGIN_CALLER } from "../authorization/index.js";
import { describe, expect, test, vi } from "vitest";
import type { PluginLifecycle } from "../plugins/lifecycle/index.js";
import type { AgentPromptInput } from "./agent-sdk-types.js";
import { renderProviderPromptText } from "./provider-switch/handoff-context.js";
import {
  applyAgentPromptBeforeHook,
  applyPromptBeforeResult,
  extractPromptSummary,
  type PromptBeforeHookAgent,
} from "./prompt-before-hook.js";

function makeAgent(overrides: Partial<PromptBeforeHookAgent> = {}): PromptBeforeHookAgent {
  return {
    id: "agent-1",
    workspaceId: "wks-1",
    provider: "claude",
    cwd: "/tmp/project",
    internal: false,
    background: false,
    labels: {},
    metadata: {},
    config: { title: "Demo" },
    ...overrides,
  };
}

describe("prompt-before-hook", () => {
  test("extractPromptSummary separates typed text from attachments", () => {
    expect(extractPromptSummary("hello")).toEqual({ userText: "hello", hasAttachments: false });
    const withAttachment: AgentPromptInput = [
      { type: "text", mimeType: "text/plain", text: "prior context", title: "ctx" },
      { type: "text", text: "user line 1" },
      { type: "image", data: "abc", mimeType: "image/png" },
      { type: "text", text: "user line 2" },
    ];
    expect(extractPromptSummary(withAttachment)).toEqual({
      userText: "user line 1\nuser line 2",
      hasAttachments: true,
    });
  });

  test("returns original string prompt untouched when hook makes no changes", () => {
    const out = applyPromptBeforeResult("/compact", {
      userText: "/compact",
      promptText: "/compact",
      injections: [{ text: "   " }],
    });
    expect(out).toBe("/compact");
  });

  test("hidden injections attach with mimeType so provider sees them while display text stays clean", () => {
    const out = applyPromptBeforeResult("分析一下方案", {
      userText: "分析一下方案",
      promptText: "分析一下方案",
      injections: [
        {
          text: "<workspace-note>前置提醒</workspace-note>",
          placement: "before",
          visibility: "hidden",
          label: "pre",
        },
        {
          text: "<system-reminder>任务 T1 尚未合入</system-reminder>",
          placement: "after",
          label: "hub",
        },
      ],
    });
    expect(Array.isArray(out)).toBe(true);
    if (!Array.isArray(out)) return;
    expect(out).toEqual([
      {
        type: "text",
        mimeType: "text/plain",
        title: "pre",
        text: "<workspace-note>前置提醒</workspace-note>",
      },
      { type: "text", text: "分析一下方案" },
      {
        type: "text",
        mimeType: "text/plain",
        title: "hub",
        text: "<system-reminder>任务 T1 尚未合入</system-reminder>",
      },
    ]);
    // 模拟 agent-manager 的 displayText 与 providerPromptText 分离逻辑
    const displayText = out
      .flatMap((b) => (b.type === "text" && !("mimeType" in b) ? [b.text] : []))
      .join("\n")
      .trim();
    expect(displayText).toBe("分析一下方案");
    expect(renderProviderPromptText(out)).toContain(
      "<system-reminder>任务 T1 尚未合入</system-reminder>",
    );
  });

  test("visible injections and promptText rewrites update display text while preserving existing attachments", () => {
    const original: AgentPromptInput = [
      { type: "image", data: "img", mimeType: "image/png" },
      { type: "text", text: "old prompt" },
    ];
    const out = applyPromptBeforeResult(original, {
      userText: "old prompt",
      promptText: "rewritten prompt",
      injections: [
        { text: "[prefix]", placement: "before", visibility: "visible" },
        { text: "[suffix]", placement: "after", visibility: "visible" },
        { text: "[hidden]", placement: "after", visibility: "hidden" },
      ],
    });
    expect(out).toEqual([
      { type: "image", data: "img", mimeType: "image/png" },
      { type: "text", text: "[prefix]\n\nrewritten prompt\n\n[suffix]" },
      { type: "text", mimeType: "text/plain", text: "[hidden]" },
    ]);
  });

  test("applyAgentPromptBeforeHook skips internal agents and fails open when lifecycle throws", async () => {
    const before = vi.fn(async () => {
      throw new Error("boom");
    });
    const lifecycle = { before } as unknown as PluginLifecycle;

    const internalResult = await applyAgentPromptBeforeHook({
      lifecycle,
      agent: makeAgent({ internal: true }),
      prompt: "hi",
      delivery: "turn",
    });
    expect(internalResult).toBe("hi");
    expect(before).not.toHaveBeenCalled();

    const failOpenResult = await applyAgentPromptBeforeHook({
      lifecycle,
      agent: makeAgent(),
      prompt: "hi",
      delivery: "steer",
      caller: SYSTEM_PLUGIN_CALLER,
    });
    expect(failOpenResult).toBe("hi");
    expect(before).toHaveBeenCalledTimes(1);
    expect(before).toHaveBeenCalledWith(
      "agent.prompt.before",
      expect.objectContaining({
        agentId: "agent-1",
        workspaceId: "wks-1",
        delivery: "steer",
        userText: "hi",
        promptText: "hi",
        injections: [],
      }),
      SYSTEM_PLUGIN_CALLER,
    );
  });
});
