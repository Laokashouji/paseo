import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  computeInlineCardKey,
  extractFallbackFromRawCardJson,
  extractFencedCardBlocks,
  INTERACTIVE_CARD_MAX_BYTES,
  isActionsOnlyCardView,
  isAllowedCardUrl,
  isInteractiveCardToolName,
  isSafeCardGitRef,
  parseInteractiveCardToolOutput,
  resolveInteractiveCardToolKind,
  sha256HexSync,
  validateInteractiveCardView,
} from "./interactive-cards.js";
import {
  SessionEventSubscriptionSchema,
  SessionInboundMessageSchema,
  SessionOutboundMessageSchema,
} from "./messages.js";

describe("interactive-cards protocol", () => {
  it("computes FIPS 180-4 SHA-256 identically to node:crypto", () => {
    for (const sample of [
      "",
      "hello world",
      "你好，世界！🚀\n```paseo-view\n{}\n```",
      "a".repeat(200),
    ]) {
      const expected = createHash("sha256").update(sample, "utf8").digest("hex");
      expect(sha256HexSync(sample)).toBe(expected);
    }
    expect(computeInlineCardKey("foo\r\nbar  ", 0)).toBe(computeInlineCardKey("foo\nbar", 0));
  });

  it("extracts complete and streaming fenced paseo-view blocks", () => {
    const md = [
      "Intro text",
      "```paseo-view",
      '{"fallback":"A","sections":[{"items":[{"type":"text","text":"Hi"}]}]}',
      "```",
      "Middle",
      "```ts",
      "const x = 1;",
      "```",
      "~~~paseo-view",
      '{"fallback":"Streaming fallback"',
    ].join("\n");

    const blocks = extractFencedCardBlocks(md);
    expect(blocks).toHaveLength(2);
    expect(blocks[0]?.complete).toBe(true);
    expect(blocks[0]?.blockIndex).toBe(0);
    expect(blocks[1]?.complete).toBe(false);
    expect(blocks[1]?.blockIndex).toBe(1);
    expect(extractFallbackFromRawCardJson(blocks[1]!.raw)).toBe("Streaming fallback");
  });

  it("validates single-component shorthand, steps alias, and rich multi-page cards", () => {
    const shorthand = validateInteractiveCardView({
      type: "steps",
      title: "Release flow",
      fallback: "Step 1 done, step 2 running",
      steps: [
        { label: "Build", status: "done" },
        { label: "Verify", status: "in_progress" },
      ],
    });
    expect(shorthand.ok).toBe(true);
    if (shorthand.ok) {
      expect(shorthand.view.sections[0]?.items[0]?.type).toBe("checklist");
    }

    const rich = validateInteractiveCardView({
      title: "Automation Settings",
      fallback: "Configure toggles and directory",
      sections: [
        {
          items: [
            {
              type: "field",
              name: "autoSupervise",
              label: "Auto supervise",
              kind: "toggle",
              value: true,
            },
            {
              type: "field",
              name: "dir",
              label: "Allowed dir",
              kind: "choice",
              choices: ["none", "repo-a", "repo-b", "repo-c", "repo-d"],
              value: "none",
            },
            {
              type: "button",
              label: "Details",
              action: { kind: "push_page", id: "open-details", page: "detail" },
            },
            {
              type: "button",
              label: "Submit",
              variant: "primary",
              action: { kind: "reply", id: "submit-form", reply: "Apply settings", submit: true },
            },
          ],
        },
      ],
      pages: {
        detail: {
          title: "Metrics",
          sections: [
            {
              items: [
                {
                  type: "chart",
                  chartType: "bar",
                  categories: ["Mon", "Tue"],
                  series: [{ name: "Tasks", values: [3, 5] }],
                },
                {
                  type: "button",
                  label: "Back",
                  action: { kind: "pop_page", id: "go-back" },
                },
              ],
            },
          ],
        },
      },
    });
    expect(rich.ok).toBe(true);
  });

  it("rejects forbidden secret fields, html components, unsafe URLs, nested pages, and oversized views", () => {
    expect(
      validateInteractiveCardView({
        fallback: "Enter token",
        sections: [{ items: [{ type: "field", name: "tok", label: "Token", kind: "secret" }] }],
      }).ok,
    ).toBe(false);

    expect(
      validateInteractiveCardView({
        fallback: "Unsafe",
        sections: [{ items: [{ type: "html", html: "<script>alert(1)</script>" }] }],
      }).ok,
    ).toBe(false);

    expect(
      validateInteractiveCardView({
        fallback: "Bad link",
        sections: [{ items: [{ type: "link", label: "Click", url: "javascript:alert(1)" }] }],
      }).ok,
    ).toBe(false);

    expect(
      validateInteractiveCardView({
        fallback: "Nested",
        sections: [{ items: [{ type: "text", text: "Root" }] }],
        pages: {
          p1: {
            sections: [{ items: [{ type: "text", text: "Child" }] }],
            pages: { p2: { sections: [{ items: [{ type: "text", text: "Grandchild" }] }] } },
          },
        },
      }).ok,
    ).toBe(false);

    expect(
      validateInteractiveCardView({
        fallback: "Huge",
        sections: [{ items: [{ type: "text", text: "x".repeat(INTERACTIVE_CARD_MAX_BYTES) }] }],
      }).ok,
    ).toBe(false);

    expect(isAllowedCardUrl("https://example.com/path")).toBe(true);
    expect(isAllowedCardUrl("paseo://agent/srv1/ag1")).toBe(true);
    expect(isAllowedCardUrl("paseo://task/task_abcdef12")).toBe(true);
    expect(isAllowedCardUrl("paseo://file/src/index.ts")).toBe(true);
    expect(isAllowedCardUrl("paseo://workspace/ws_1")).toBe(true);
    expect(isAllowedCardUrl("http://example.com")).toBe(false);
    expect(isAllowedCardUrl("paseo://exec/rm")).toBe(false);

    expect(
      validateInteractiveCardView({
        fallback: "Open session or task",
        sections: [
          {
            items: [
              { type: "link", label: "Task", url: "paseo://task/task_abcdef12" },
              {
                type: "button",
                label: "Inspect",
                action: { kind: "open", id: "open-task", url: "paseo://task/task_abcdef12" },
              },
            ],
          },
        ],
      }).ok,
    ).toBe(true);
  });

  it("recognizes bare, MCP-prefixed, Antigravity, OpenCode, and ACP interactive card tool names without false positives", () => {
    expect(isInteractiveCardToolName("view_show")).toBe("view_show");
    expect(isInteractiveCardToolName("mcp__paseo__view_update")).toBe("view_update");
    expect(isInteractiveCardToolName("paseo:view_get")).toBe("view_get");
    expect(isInteractiveCardToolName("paseo.view_show")).toBe("view_show");
    expect(isInteractiveCardToolName("paseo/view_update")).toBe("view_update");
    expect(isInteractiveCardToolName("mcp_paseo_view_show")).toBe("view_show");
    expect(isInteractiveCardToolName("paseo_view_get")).toBe("view_get");
    expect(isInteractiveCardToolName("Mcp paseo view show")).toBe("view_show");
    expect(isInteractiveCardToolName("Mcp paseo view update")).toBe("view_update");
    expect(isInteractiveCardToolName("Mcp paseo view get")).toBe("view_get");
    expect(isInteractiveCardToolName("Show interactive live card")).toBe("view_show");
    expect(isInteractiveCardToolName("Update interactive live card")).toBe("view_update");
    expect(isInteractiveCardToolName("Get interactive live card")).toBe("view_get");

    expect(
      resolveInteractiveCardToolKind({
        name: "other",
        metadata: { title: "Mcp paseo view show" },
      }),
    ).toBe("view_show");
    expect(
      resolveInteractiveCardToolKind({
        name: "paseo.view_update",
        metadata: { title: "Update card" },
      }),
    ).toBe("view_update");
    expect(
      resolveInteractiveCardToolKind({
        name: "execute",
        metadata: { title: "Run view update" },
      }),
    ).toBeNull();
    expect(
      resolveInteractiveCardToolKind({
        name: "other",
        metadata: { title: "Run view update" },
      }),
    ).toBeNull();
    expect(resolveInteractiveCardToolKind({ name: "other" })).toBeNull();

    expect(isInteractiveCardToolName("preview_show")).toBeNull();
    expect(isInteractiveCardToolName("overview_get")).toBeNull();
    expect(isInteractiveCardToolName("custom_view_get")).toBeNull();
    expect(isInteractiveCardToolName("diff_view_show")).toBeNull();
    expect(isInteractiveCardToolName("view_show_extra")).toBeNull();
    expect(isInteractiveCardToolName("other_tool")).toBeNull();
  });

  it("parses interactive card outputs across structured, plain-text, nested, and error shapes", () => {
    expect(
      parseInteractiveCardToolOutput({
        structuredContent: { ok: true, id: "view_aabbccddeeff", version: 2 },
      }),
    ).toEqual({ cardId: "view_aabbccddeeff", version: 2, isError: false });

    expect(
      parseInteractiveCardToolOutput("Created live card view_604c70eaf824 (version 3)."),
    ).toEqual({ cardId: "view_604c70eaf824", version: 3, isError: false });

    expect(
      parseInteractiveCardToolOutput({
        output: { ok: true, id: "view_0123456789ab", version: 4 },
      }),
    ).toEqual({ cardId: "view_0123456789ab", version: 4, isError: false });

    expect(
      parseInteractiveCardToolOutput({
        result: [{ type: "text", text: "Updated live card view_604c70eaf824 to version 5." }],
      }),
    ).toEqual({ cardId: "view_604c70eaf824", version: 5, isError: false });

    expect(
      parseInteractiveCardToolOutput('{"ok":true,"id":"view_112233445566","version":6}'),
    ).toEqual({ cardId: "view_112233445566", version: 6, isError: false });

    expect(
      parseInteractiveCardToolOutput({
        details: { ok: true, id: "view_fedcba987654", version: 1 },
      }),
    ).toEqual({ cardId: "view_fedcba987654", version: 1, isError: false });

    expect(
      parseInteractiveCardToolOutput({
        isError: true,
        structuredContent: { error: "conflict" },
      }),
    ).toEqual({ cardId: null, version: null, isError: true });

    expect(
      parseInteractiveCardToolOutput("view_update failed (conflict):\n- version mismatch"),
    ).toEqual({ cardId: null, version: null, isError: true });

    expect(parseInteractiveCardToolOutput("view_get failed (not_found): missing")).toEqual({
      cardId: null,
      version: null,
      isError: true,
    });
  });

  it("parses interactive card RPCs and events in root session message unions", () => {
    expect(SessionEventSubscriptionSchema.parse("agent.cards.update")).toBe("agent.cards.update");
    expect(
      SessionInboundMessageSchema.parse({
        type: "agent.cards.list.request",
        requestId: "req-1",
        agentId: "agent-1",
      }).type,
    ).toBe("agent.cards.list.request");
    expect(
      SessionInboundMessageSchema.parse({
        type: "agent.cards.submit.request",
        requestId: "req-2",
        agentId: "agent-1",
        cardKey: "view_0123456789ab",
        actionId: "confirm",
        expectedVersion: 1,
        clientMessageId: "cmsg-1",
      }).type,
    ).toBe("agent.cards.submit.request");
    expect(
      SessionOutboundMessageSchema.parse({
        type: "agent.cards.update",
        payload: {
          agentId: "agent-1",
          kind: "inline_registered",
          inlineBlockKey: "inline:0123456789abcdef/0",
        },
      }).type,
    ).toBe("agent.cards.update");
    expect(
      SessionInboundMessageSchema.parse({
        type: "agent.cards.resolve_source.request",
        requestId: "req-3",
        agentId: "agent-1",
        itemType: "code",
        source: { kind: "file", path: "src/app.ts", fromLine: 1, toLine: 20 },
      }).type,
    ).toBe("agent.cards.resolve_source.request");
    expect(
      SessionOutboundMessageSchema.parse({
        type: "agent.cards.resolve_source.response",
        payload: {
          requestId: "req-3",
          agentId: "agent-1",
          ok: true,
          resolved: { kind: "code", code: "const x = 1;", language: "ts", totalLines: 1 },
          sourceLabel: "src/app.ts:1-20",
          error: null,
        },
      }).type,
    ).toBe("agent.cards.resolve_source.response");
  });

  it("validates P0 source-backed items, rejects unsafe refs/ranges, and detects actions-only cards", () => {
    const valid = validateInteractiveCardView({
      title: "Code & Data",
      fallback: "See workspace files",
      sections: [
        {
          items: [
            {
              type: "code",
              source: { kind: "file", path: "src/index.ts", fromLine: 5, toLine: 25 },
            },
            {
              type: "diff",
              source: { kind: "git_diff", ref: "HEAD~1..HEAD", path: "src" },
            },
            {
              type: "table",
              source: { kind: "file", path: "/tmp/results.csv", maxRows: 20 },
              annotatable: true,
            },
            {
              type: "chart",
              chartType: "bar",
              source: {
                kind: "file",
                path: "/tmp/bench.json",
                categoryKey: "name",
                valueKeys: ["ms"],
              },
            },
            {
              type: "image",
              source: { kind: "file", path: "/tmp/shot.png" },
            },
            {
              type: "checklist",
              variant: "steps",
              annotatable: true,
              items: [{ label: "Step 1", status: "done" }],
            },
            {
              type: "row",
              title: "Static note",
              annotatable: false,
            },
          ],
        },
      ],
    });
    expect(valid.ok).toBe(true);

    const missingData = validateInteractiveCardView({
      fallback: "Missing content",
      sections: [{ items: [{ type: "code" }, { type: "diff" }, { type: "image" }] }],
    });
    expect(missingData.ok).toBe(false);

    const badRangeAndRef = validateInteractiveCardView({
      fallback: "Bad source",
      sections: [
        {
          items: [
            { type: "code", source: { kind: "file", path: "a.ts", fromLine: 30, toLine: 10 } },
            { type: "diff", source: { kind: "git_diff", ref: "--upload-pack=evil" } },
            { type: "diff", source: { kind: "git_diff", path: ":(top)secret" } },
          ],
        },
      ],
    });
    expect(badRangeAndRef.ok).toBe(false);
    expect(isSafeCardGitRef("HEAD~1..HEAD")).toBe(true);
    expect(isSafeCardGitRef("-n")).toBe(false);
    expect(isSafeCardGitRef("main;rm -rf /")).toBe(false);

    const buttonsOnly = validateInteractiveCardView({
      fallback: "Approve or reject",
      sections: [
        {
          items: [
            {
              type: "button",
              label: "Approve",
              action: { kind: "reply", id: "approve", reply: "Approve" },
            },
          ],
        },
      ],
    });
    expect(buttonsOnly.ok).toBe(true);
    if (buttonsOnly.ok) {
      expect(isActionsOnlyCardView(buttonsOnly.view)).toBe(true);
    }

    const withContext = validateInteractiveCardView({
      fallback: "Approve or reject",
      sections: [
        {
          items: [
            { type: "text", text: "Deploy build #42 to staging?" },
            {
              type: "button",
              label: "Approve",
              action: { kind: "reply", id: "approve", reply: "Approve" },
            },
          ],
        },
      ],
    });
    expect(withContext.ok).toBe(true);
    if (withContext.ok) {
      expect(isActionsOnlyCardView(withContext.view)).toBe(false);
    }
  });

  it("normalizes id alias to name on field and segmented controls without overriding explicit name", () => {
    const withIdAlias = validateInteractiveCardView({
      version: 1,
      title: "Favicon options",
      fallback: "Pick option A or B",
      sections: [
        {
          items: [
            {
              type: "image",
              source: { kind: "file", path: "/tmp/favicon-options-preview.png" },
            },
            {
              type: "field",
              id: "favicon_style",
              kind: "choice",
              label: "Choose style",
              value: "A",
              options: [
                { value: "A", label: "Option A" },
                { value: "B", label: "Option B" },
              ],
            },
            {
              type: "segmented",
              id: "preview_size",
              choices: ["16", "48"],
              value: 16,
            },
            {
              type: "field",
              name: "canonical_name",
              id: "ignored_id",
              kind: "text",
              label: "Notes",
            },
            {
              type: "button",
              label: "Confirm",
              action: {
                kind: "reply",
                id: "confirm_style",
                reply: "Apply selected style",
                submit: true,
                requireFields: ["favicon_style", "preview_size", "canonical_name"],
              },
            },
          ],
        },
      ],
    });
    expect(withIdAlias.ok).toBe(true);
    if (!withIdAlias.ok) return;
    const items = withIdAlias.view.sections[0]?.items ?? [];
    expect(items[1]).toMatchObject({ type: "field", name: "favicon_style" });
    expect("id" in (items[1] ?? {})).toBe(false);
    expect(items[2]).toMatchObject({
      type: "segmented",
      name: "preview_size",
      value: "16",
      options: [
        { value: "16", label: "16" },
        { value: "48", label: "48" },
      ],
    });
    expect("id" in (items[2] ?? {})).toBe(false);
    expect(items[3]).toMatchObject({ type: "field", name: "canonical_name" });
  });
});
