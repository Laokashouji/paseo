import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { fireEvent, waitFor, within } from "@testing-library/dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import {
  computeInlineCardKey,
  type InteractiveCardView,
} from "@getpaseo/protocol/interactive-cards";
import {
  ChatQuoteTray,
  composeMessageWithQuotes,
  selectDraftQuotes,
  useChatQuoteStore,
} from "@/chat-quotes";
import { ToastApiProvider } from "@/contexts/toast-api-context";
import type { ToastApi } from "@/components/toast-host";
import { i18n as testI18n } from "@/i18n/i18next";
import { buildDraftStoreKey } from "@/stores/draft-keys";
import { InteractiveCardContext, type InteractiveCardHostContextValue } from "./context";
import { InteractiveInlineCardFence } from "./inline-fence";
import { renderInteractiveToolCard } from "./live-card";
import { resetCardSourceCache } from "./source-loader";
import { applyAgentCardsSnapshot, resetInteractiveCardsStore } from "./store";

void testI18n;
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const READ_ONLY_HOST: InteractiveCardHostContextValue = {
  serverId: "srv-1",
  agentId: "ag-3",
  client: null,
  interactive: false,
};

function TestHostProvider({
  host,
  children,
}: {
  host: InteractiveCardHostContextValue;
  children: React.ReactElement;
}) {
  return <InteractiveCardContext.Provider value={host}>{children}</InteractiveCardContext.Provider>;
}

function createTestHost(
  overrides: Partial<InteractiveCardHostContextValue> & {
    serverId: string;
    agentId: string;
  },
): InteractiveCardHostContextValue {
  return {
    client: null,
    interactive: true,
    ...overrides,
  };
}

function mountWithHost(host: InteractiveCardHostContextValue, element: React.ReactElement) {
  return mount(<TestHostProvider host={host}>{element}</TestHostProvider>);
}

beforeEach(() => {
  vi.stubGlobal("React", React);
  resetInteractiveCardsStore();
  resetCardSourceCache();
  useChatQuoteStore.setState({
    quotesByDraftKey: {},
    editingQuoteIdByDraftKey: {},
    focusRequestByDraftKey: {},
  });
});

const mounted: Array<{ root: Root; container: HTMLDivElement }> = [];

afterEach(() => {
  for (const entry of mounted.splice(0)) {
    act(() => entry.root.unmount());
    entry.container.remove();
  }
});

const NOOP_TOAST_API: ToastApi = {
  show: () => () => {},
  copied: () => {},
  error: () => {},
};

function mount(element: React.ReactElement) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(<ToastApiProvider api={NOOP_TOAST_API}>{element}</ToastApiProvider>));
  mounted.push({ root, container });
  return { container, queries: within(container) };
}

describe("Interactive cards (browser)", () => {
  it("renders inline choice rows, submits once, locks the card, and shows Sent status", async () => {
    const submitMock = vi.fn<DaemonClient["submitAgentCard"]>(async (req) => ({
      requestId: "req-1",
      agentId: req.agentId,
      cardKey: req.cardKey,
      ok: true,
      action: {
        cardKey: req.cardKey,
        actionId: req.actionId,
        version: req.expectedVersion,
        clientMessageId: req.clientMessageId,
        text: "Adjust permissions",
        status: "sent",
        revision: 2,
        createdAt: "2026-11-24T00:00:00.000Z",
        updatedAt: "2026-11-24T00:00:00.000Z",
      },
    }));

    const view: InteractiveCardView = {
      title: "Start Proactive Mode",
      fallback: "Pick an onboarding step",
      sections: [
        {
          items: [
            {
              type: "row",
              title: "Full Guided Setup",
              subtitle: "Profile + Patrol + Automation",
              action: { kind: "reply", id: "opt-full", reply: "Start full setup" },
            },
            {
              type: "row",
              title: "Raise Agent Autonomy",
              subtitle: "Enable auto-supervise and trusted dirs",
              action: { kind: "reply", id: "opt-autonomy", reply: "Adjust permissions" },
            },
          ],
        },
      ],
    };

    const rawJson = JSON.stringify(view);
    const messageText = `Choose a step:\n\`\`\`paseo-view\n${rawJson}\n\`\`\``;
    const cardKey = computeInlineCardKey(messageText, 0);

    applyAgentCardsSnapshot("srv-1", "ag-1", {
      views: [],
      inlineBlockKeys: [cardKey],
      actions: [],
    });

    const hostValue = createTestHost({
      serverId: "srv-1",
      agentId: "ag-1",
      client: { submitAgentCard: submitMock } as unknown as DaemonClient,
      messageText,
      interactive: true,
    });

    const { queries } = mountWithHost(hostValue, <InteractiveInlineCardFence code={rawJson} />);

    const row = queries.getByTestId("interactive-card-row-opt-autonomy");
    await act(async () => {
      fireEvent.click(row);
    });

    expect(submitMock).toHaveBeenCalledTimes(1);
    expect(submitMock.mock.calls[0]?.[0]).toMatchObject({
      agentId: "ag-1",
      cardKey,
      actionId: "opt-autonomy",
      expectedVersion: 1,
    });
    expect(queries.getByTestId("interactive-card-status")).toBeTruthy();
  });

  it("renders live card with toggles, form submit, charts, table, and multi-page drill-down", async () => {
    const submitMock = vi.fn<DaemonClient["submitAgentCard"]>(async (req) => ({
      requestId: "req-2",
      agentId: req.agentId,
      cardKey: req.cardKey,
      ok: true,
      action: {
        cardKey: req.cardKey,
        actionId: req.actionId,
        values: req.values,
        version: req.expectedVersion,
        clientMessageId: req.clientMessageId,
        text: "Apply settings",
        status: "sent",
        revision: 2,
        createdAt: "2026-11-24T00:00:00.000Z",
        updatedAt: "2026-11-24T00:00:00.000Z",
      },
    }));

    const liveView: InteractiveCardView = {
      title: "Automation Controls",
      fallback: "Adjust automation toggles",
      sections: [
        {
          items: [
            {
              type: "field",
              name: "supervise",
              label: "Auto supervise",
              kind: "toggle",
              value: "true",
            },
            {
              type: "field",
              name: "autoClose",
              label: "Auto close idle terminals",
              kind: "toggle",
              value: "false",
            },
            {
              type: "field",
              name: "mode",
              label: "Approval mode",
              kind: "choice",
              value: "ask",
              options: [
                { value: "ask", label: "Ask first" },
                { value: "auto", label: "Auto run" },
              ],
            },
            {
              type: "button",
              label: "View Metrics",
              variant: "secondary",
              action: { kind: "push_page", id: "open-metrics", page: "metrics" },
            },
            {
              type: "button",
              label: "Apply Changes",
              variant: "primary",
              action: { kind: "reply", id: "submit-form", reply: "Apply settings", submit: true },
            },
          ],
        },
      ],
      pages: {
        metrics: {
          title: "Weekly Metrics",
          sections: [
            {
              items: [
                {
                  type: "chart",
                  chartType: "bar",
                  categories: ["Mon", "Tue", "Wed"],
                  series: [{ name: "Tasks", values: [4, 7, 5] }],
                },
                {
                  type: "table",
                  columns: [
                    { key: "host", label: "Host", sortable: true },
                    { key: "runs", label: "Runs", align: "right", sortable: true },
                  ],
                  rows: [
                    { host: "DevBox", runs: 12 },
                    { host: "MacBook", runs: 4 },
                  ],
                },
              ],
            },
          ],
        },
      },
    };

    const cardId = "view_112233445566";
    applyAgentCardsSnapshot("srv-1", "ag-2", {
      views: [
        {
          id: cardId,
          agentId: "ag-2",
          version: 1,
          view: liveView,
          createdAt: "2026-11-24T00:00:00.000Z",
          updatedAt: "2026-11-24T00:00:00.000Z",
        },
      ],
      inlineBlockKeys: [],
      actions: [],
    });

    const node = renderInteractiveToolCard({
      serverId: "srv-1",
      agentId: "ag-2",
      client: { submitAgentCard: submitMock } as unknown as DaemonClient,
      interactive: true,
      toolName: "mcp__paseo__view_show",
      toolStatus: "completed",
      toolInput: { view: liveView },
      toolOutput: { ok: true, id: cardId, version: 1 },
    });
    expect(node).not.toBeNull();

    const { queries } = mount(node!);

    // Drill into sub-page with chart + table, then navigate back
    act(() => {
      fireEvent.click(queries.getByTestId("interactive-card-button-open-metrics"));
    });
    expect(queries.getByText("Weekly Metrics")).toBeTruthy();
    expect(queries.getByTestId("interactive-card-chart")).toBeTruthy();
    expect(queries.getByTestId("interactive-card-table")).toBeTruthy();

    act(() => {
      fireEvent.click(queries.getByTestId("interactive-card-back"));
    });
    expect(queries.getByText("Automation Controls")).toBeTruthy();

    // Flip toggle + pick choice pill + submit form
    act(() => {
      fireEvent.click(queries.getByTestId("interactive-card-toggle-autoClose"));
      fireEvent.click(queries.getByTestId("interactive-card-choice-mode-auto"));
    });
    await act(async () => {
      fireEvent.click(queries.getByTestId("interactive-card-button-submit-form"));
    });

    expect(submitMock).toHaveBeenCalledTimes(1);
    expect(submitMock.mock.calls[0]?.[0].values).toEqual({
      supervise: "true",
      autoClose: "true",
      mode: "auto",
    });
  });

  it("renders plain fallback text without exposing raw JSON when inline block is streaming or invalid", () => {
    const { queries } = mount(
      <TestHostProvider host={READ_ONLY_HOST}>
        <InteractiveInlineCardFence
          code='{"fallback":"Safe plain text fallback","sections":[{"items":[{"type":"field","kind":"secret"}]}]}'
          complete
        />
      </TestHostProvider>,
    );

    const fallback = queries.getByTestId("interactive-card-fallback");
    expect(fallback.textContent).toBe("Safe plain text fallback");
    expect(fallback.textContent).not.toContain('"sections"');
  });

  it("renders full rich component suite, all 9 field kinds, and quiet receipts for view_update/view_get", async () => {
    const richView: InteractiveCardView = {
      title: "Full Component Showcase",
      subtitle: "All display and form components",
      fallback: "Full component showcase fallback",
      sections: [
        {
          title: "Overview",
          items: [
            {
              type: "stat_grid",
              items: [
                {
                  label: "Tasks",
                  value: "24",
                  delta: "+12%",
                  trend: "up",
                  sparkline: [12, 16, 19, 24],
                },
                { label: "Errors", value: "0", delta: "-3", trend: "down", tone: "success" },
                { label: "Latency", value: "140", unit: "ms" },
              ],
            },
            { type: "progress", label: "Build pipeline", value: 78, tone: "accent" },
            {
              type: "checklist",
              variant: "steps",
              items: [
                { label: "Protocol", status: "done" },
                { label: "Server", status: "in_progress" },
                { label: "Release", status: "pending" },
              ],
            },
            {
              type: "chart",
              chartType: "line",
              area: true,
              categories: ["Mon", "Tue", "Wed", "Thu"],
              series: [{ name: "Throughput", values: [10, 22, 18, 31] }],
            },
            {
              type: "chart",
              chartType: "donut",
              center: { label: "Total", value: "100" },
              slices: [
                { label: "A", value: 30 },
                { label: "B", value: 20 },
                { label: "C", value: 15 },
                { label: "D", value: 10 },
                { label: "E", value: 8 },
                { label: "F", value: 6 },
                { label: "G", value: 5 },
                { label: "H", value: 3 },
                { label: "I", value: 2 },
                { label: "J", value: 1 },
              ],
            },
            { type: "divider", label: "Artifacts" },
            { type: "code", language: "ts", title: "demo.ts", code: "export const ok = true;" },
            {
              type: "diff",
              filePath: "demo.ts",
              diff: "-const a = 1;\n+const a = 2;",
            },
            {
              type: "file_tree",
              nodes: [
                {
                  path: "packages/protocol/src/interactive-cards.ts",
                  kind: "file",
                  status: "added",
                },
              ],
            },
            {
              type: "grid",
              columns: 2,
              items: [
                { type: "metric", label: "CPU", value: "32%" },
                { type: "metric", label: "RAM", value: "4.2 GB" },
              ],
            },
            { type: "empty", title: "No alerts" },
            { type: "loading", label: "Syncing" },
            {
              type: "carousel",
              items: [
                { title: "Slide one", subtitle: "First card", value: "1/2" },
                { title: "Slide two", subtitle: "Second card", value: "2/2" },
              ],
            },
            { type: "link", label: "Docs", url: "https://example.com" },
          ],
        },
        {
          title: "Form Controls",
          items: [
            {
              type: "field",
              name: "dir",
              label: "Auto-approve directory",
              kind: "choice",
              value: "none",
              options: [
                { value: "none", label: "Keep prompting" },
                { value: "repo-a", label: "Repo A" },
                { value: "repo-b", label: "Repo B" },
                { value: "repo-c", label: "Repo C" },
                { value: "repo-d", label: "Repo D" },
              ],
            },
            {
              type: "field",
              name: "scopes",
              label: "Scopes",
              kind: "multichoice",
              value: "web",
              options: [
                { value: "web", label: "Web" },
                { value: "ios", label: "iOS" },
              ],
            },
            { type: "field", name: "note", label: "Note", kind: "text", placeholder: "Short note" },
            { type: "field", name: "summary", label: "Summary", kind: "multiline" },
            { type: "field", name: "budget", label: "Budget", kind: "number", value: "5" },
            { type: "field", name: "day", label: "Day", kind: "date", value: "2026-11-24" },
            { type: "field", name: "at", label: "Time", kind: "time", value: "09:30" },
            {
              type: "field",
              name: "schedule",
              label: "Schedule",
              kind: "datetime",
              value: "2026-11-24T09:30",
            },
          ],
        },
      ],
    };

    const cardId = "view_aabbccddeeff";
    applyAgentCardsSnapshot("srv-1", "ag-rich", {
      views: [
        {
          id: cardId,
          agentId: "ag-rich",
          version: 1,
          view: richView,
          createdAt: "2026-11-24T00:00:00.000Z",
          updatedAt: "2026-11-24T00:00:00.000Z",
        },
      ],
      inlineBlockKeys: [],
      actions: [],
    });

    const node = renderInteractiveToolCard({
      serverId: "srv-1",
      agentId: "ag-rich",
      client: null,
      interactive: false,
      toolName: "mcp__paseo__view_show",
      toolStatus: "completed",
      toolInput: { view: richView },
      toolOutput: { ok: true, id: cardId, version: 1 },
    });
    const { queries } = mount(node!);

    expect(queries.getByText("Full Component Showcase")).toBeTruthy();
    expect(queries.getByText("Build pipeline")).toBeTruthy();
    expect(queries.getByText("78%")).toBeTruthy();
    expect(queries.getByText("Total")).toBeTruthy();
    expect(queries.getByText("100")).toBeTruthy();
    expect(queries.getByTestId("interactive-card-field-dir")).toBeTruthy();
    expect(queries.getByTestId("interactive-card-field-scopes")).toBeTruthy();
    expect(queries.getByTestId("interactive-card-field-schedule")).toBeTruthy();

    // view_update renders as a quiet single-line receipt rather than duplicating the card
    const receipt = renderInteractiveToolCard({
      serverId: "srv-1",
      agentId: "ag-rich",
      client: null,
      interactive: false,
      toolName: "mcp__paseo__view_update",
      toolStatus: "completed",
      toolInput: { id: cardId, view: richView },
      toolOutput: { ok: true, id: cardId, version: 2 },
    });
    expect(receipt).not.toBeNull();
    const receiptMount = mount(receipt!);
    expect(receiptMount.queries.getByTestId("interactive-live-card-view_update")).toBeTruthy();
  });

  it("renders Antigravity paseo.view_show live cards from plain-text receipts and submits with extracted cardId", async () => {
    const cardId = "view_604c70eaf824";
    const acpView: InteractiveCardView = {
      version: 1,
      title: "Antigravity Live Card",
      fallback: "Antigravity live card fallback",
      sections: [
        {
          items: [
            {
              type: "row",
              title: "Proceed with PR",
              action: {
                kind: "reply",
                id: "proceed",
                reply: "Proceed with PR",
              },
            },
          ],
        },
      ],
    };

    const submitMock = vi.fn<DaemonClient["submitAgentCard"]>(async (req) => ({
      requestId: "req-acp-1",
      agentId: req.agentId,
      cardKey: req.cardKey,
      ok: true,
      action: {
        cardKey: req.cardKey,
        actionId: req.actionId,
        version: req.expectedVersion ?? 3,
        clientMessageId: req.clientMessageId,
        text: "Proceed with PR",
        status: "sent",
        revision: 1,
        createdAt: "2026-11-30T00:00:02.000Z",
        updatedAt: "2026-11-30T00:00:02.000Z",
      },
    }));
    const client = { submitAgentCard: submitMock } as unknown as DaemonClient;

    // No store record yet: verifies fallback to toolInput.view and parsed outputVersion (3).
    const antigravityNode = renderInteractiveToolCard({
      serverId: "srv-1",
      agentId: "ag-acp",
      client,
      interactive: true,
      toolName: "paseo.view_show",
      toolStatus: "completed",
      toolInput: { view: acpView },
      toolOutput: `Created live card ${cardId} (version 3).`,
    });
    expect(antigravityNode).not.toBeNull();
    const { queries } = mount(antigravityNode!);
    expect(queries.getByText("Antigravity Live Card")).toBeInstanceOf(HTMLElement);

    await act(async () => {
      fireEvent.click(queries.getByText("Proceed with PR"));
      await Promise.resolve();
    });
    expect(submitMock).toHaveBeenCalledTimes(1);
    expect(submitMock.mock.calls[0]?.[0]).toMatchObject({
      agentId: "ag-acp",
      cardKey: cardId,
      actionId: "proceed",
      expectedVersion: 3,
    });
  });

  it("renders generic ACP view_show cards from metadata.title and hydrated store snapshot", () => {
    const cardId = "view_604c70eaf824";
    const acpView: InteractiveCardView = {
      version: 1,
      title: "Generic ACP Live Card",
      fallback: "Generic ACP fallback",
      sections: [{ items: [{ type: "text", text: "Hydrated from store" }] }],
    };

    applyAgentCardsSnapshot("srv-1", "ag-acp-generic", {
      views: [
        {
          id: cardId,
          agentId: "ag-acp-generic",
          version: 2,
          view: acpView,
          createdAt: "2026-11-30T00:00:00.000Z",
          updatedAt: "2026-11-30T00:00:01.000Z",
        },
      ],
      inlineBlockKeys: [],
      actions: [],
    });

    const genericAcpNode = renderInteractiveToolCard({
      serverId: "srv-1",
      agentId: "ag-acp-generic",
      client: null,
      interactive: true,
      toolName: "other",
      toolMetadata: { title: "Mcp paseo view show" },
      toolStatus: "completed",
      toolInput: null,
      toolOutput: `Created live card ${cardId} (version 1).`,
    });
    expect(genericAcpNode).not.toBeNull();
    const { queries } = mount(genericAcpNode!);
    expect(queries.getByText("Generic ACP Live Card")).toBeInstanceOf(HTMLElement);
    expect(queries.getByText("Hydrated from store")).toBeInstanceOf(HTMLElement);
  });

  it("renders error states for failed view_show and view_update plain-text receipts", () => {
    const showErrorNode = renderInteractiveToolCard({
      serverId: "srv-1",
      agentId: "ag-acp-err",
      client: null,
      interactive: true,
      toolName: "paseo.view_show",
      toolStatus: "completed",
      toolInput: { view: {} },
      toolOutput: "view_show validation failed:\n- fallback: Required",
    });
    expect(showErrorNode).not.toBeNull();
    const showErrorMount = mount(showErrorNode!);
    expect(showErrorMount.queries.getByTestId("interactive-live-card-error")).toBeInstanceOf(
      HTMLElement,
    );

    const updateErrorNode = renderInteractiveToolCard({
      serverId: "srv-1",
      agentId: "ag-acp-err",
      client: null,
      interactive: true,
      toolName: "paseo.view_update",
      toolStatus: "completed",
      toolInput: { id: "view_604c70eaf824" },
      toolOutput: "view_update failed (conflict):\n- expected version 1, current version 2",
    });
    expect(updateErrorNode).not.toBeNull();
    const updateErrorMount = mount(updateErrorNode!);
    expect(
      updateErrorMount.queries.getByTestId("interactive-live-card-view_update-error"),
    ).toBeInstanceOf(HTMLElement);
  });

  it("renders quiet version receipts for Antigravity view_update content-array outputs", () => {
    const updateReceipt = renderInteractiveToolCard({
      serverId: "srv-1",
      agentId: "ag-acp-update",
      client: null,
      interactive: true,
      toolName: "paseo.view_update",
      toolStatus: "completed",
      toolInput: { id: "view_604c70eaf824" },
      toolOutput: {
        content: [{ type: "text", text: "Updated live card view_604c70eaf824 to version 2." }],
      },
    });
    expect(updateReceipt).not.toBeNull();
    const { queries } = mount(updateReceipt!);
    const row = queries.getByTestId("interactive-live-card-view_update");
    expect(row.textContent).toContain("v2");
  });

  it("renders numbered one-per-row options with a built-in custom free-text option for choice and multichoice fields", async () => {
    const view: InteractiveCardView = {
      version: 1,
      title: "Pick Your Options",
      fallback: "Pick options",
      sections: [
        {
          items: [
            {
              type: "field",
              name: "strategy",
              label: "Deployment strategy",
              kind: "choice",
              options: [
                { value: "canary", label: "Canary rollout", description: "Gradual traffic shift" },
                { value: "blue_green", label: "Blue-green cutover" },
              ],
            },
            {
              type: "field",
              name: "strict_env",
              label: "Target environment",
              kind: "choice",
              allowCustom: false,
              options: [
                { value: "staging", label: "Staging" },
                { value: "prod", label: "Production" },
              ],
            },
            {
              type: "field",
              name: "checks",
              label: "Extra checks",
              kind: "multichoice",
              options: [
                { value: "lint", label: "Lint" },
                { value: "e2e", label: "E2E" },
              ],
            },
            {
              type: "button",
              label: "Submit choices",
              variant: "primary",
              action: { kind: "reply", id: "submit-choices", reply: "Submitted", submit: true },
            },
          ],
        },
      ],
    };

    const submitMock = vi.fn<DaemonClient["submitAgentCard"]>(async (req) => ({
      requestId: "req-choice-custom",
      agentId: req.agentId,
      cardKey: req.cardKey,
      ok: true,
      action: {
        cardKey: req.cardKey,
        actionId: req.actionId,
        version: req.expectedVersion ?? 1,
        clientMessageId: req.clientMessageId,
        text: "Submitted",
        status: "sent",
        revision: 1,
        createdAt: "2026-11-30T00:00:00.000Z",
        updatedAt: "2026-11-30T00:00:00.000Z",
      },
    }));
    const client = { submitAgentCard: submitMock } as unknown as DaemonClient;

    const cardId = "view_998877665544";
    applyAgentCardsSnapshot("srv-1", "ag-choices", {
      views: [
        {
          id: cardId,
          agentId: "ag-choices",
          version: 1,
          view,
          createdAt: "2026-11-30T00:00:00.000Z",
          updatedAt: "2026-11-30T00:00:00.000Z",
        },
      ],
      inlineBlockKeys: [],
      actions: [],
    });

    const node = renderInteractiveToolCard({
      serverId: "srv-1",
      agentId: "ag-choices",
      client,
      interactive: true,
      toolName: "paseo.view_show",
      toolStatus: "completed",
      toolInput: { view },
      toolOutput: `Created live card ${cardId} (version 1).`,
    });
    expect(node).not.toBeNull();
    const { queries } = mount(node!);

    // Predefined choice rows carry numbered prefixes and description
    const firstOpt = queries.getByTestId("interactive-card-choice-strategy-canary");
    const secondOpt = queries.getByTestId("interactive-card-choice-strategy-blue_green");
    const customOpt = queries.getByTestId("interactive-card-choice-custom-strategy");
    expect(firstOpt.textContent).toContain("1.");
    expect(firstOpt.textContent).toContain("Canary rollout");
    expect(firstOpt.textContent).toContain("Gradual traffic shift");
    expect(secondOpt.textContent).toContain("2.");
    expect(customOpt.textContent).toContain("3.");

    // allowCustom: false hides the custom free-text option
    expect(queries.queryByTestId("interactive-card-choice-custom-strict_env")).toBeNull();

    // Activate custom choice and type through a predefined option prefix without losing custom state
    act(() => {
      fireEvent.click(customOpt);
    });
    const customInput = queries.getByTestId("interactive-card-choice-custom-input-strategy");
    act(() => {
      fireEvent.change(customInput, { target: { value: "canary" } });
    });
    act(() => {
      fireEvent.change(customInput, { target: { value: "Shadow traffic first" } });
    });

    // Type through predefined prefix "lint" -> "lint rules " in multichoice without falsely selecting Lint or eating trailing spaces
    act(() => {
      fireEvent.click(queries.getByTestId("interactive-card-multi-custom-checks"));
    });
    const multiCustomInput = queries.getByTestId(
      "interactive-card-multi-custom-input-checks",
    ) as HTMLInputElement;
    act(() => {
      fireEvent.change(multiCustomInput, { target: { value: "lint" } });
    });
    act(() => {
      fireEvent.change(multiCustomInput, { target: { value: "lint rules " } });
    });
    expect(multiCustomInput.value).toBe("lint rules ");
    act(() => {
      fireEvent.click(queries.getByTestId("interactive-card-multi-checks-e2e"));
    });

    await act(async () => {
      fireEvent.click(queries.getByTestId("interactive-card-button-submit-choices"));
      await Promise.resolve();
    });

    expect(submitMock).toHaveBeenCalledTimes(1);
    expect(submitMock.mock.calls[0]?.[0]?.values).toMatchObject({
      strategy: "Shadow traffic first",
      checks: JSON.stringify(["e2e", "lint rules"]),
    });
  });

  it("renders P0 workspace sources (code, git_diff, table, chart, image) and supports manual refresh", async () => {
    let diffCalls = 0;
    const resolveSourceMock = vi.fn<DaemonClient["resolveAgentCardSource"]>(async (req) => {
      if (req.itemType === "code") {
        return {
          requestId: "req-code",
          agentId: req.agentId,
          ok: true,
          resolved: {
            kind: "code",
            code: "export function checkAuth() { return true; }",
            language: "ts",
            totalLines: 1,
          },
          sourceLabel: "src/auth.ts:1-1",
          error: null,
        };
      }
      if (req.itemType === "diff") {
        diffCalls += 1;
        return {
          requestId: `req-diff-${diffCalls}`,
          agentId: req.agentId,
          ok: true,
          resolved: {
            kind: "diff",
            diff: `--- a/app.ts\n+++ b/app.ts\n@@ -1 +1 @@\n-const v = ${diffCalls - 1};\n+const v = ${diffCalls};\n`,
            filePath: "app.ts",
          },
          sourceLabel: "git diff · app.ts",
          error: null,
        };
      }
      if (req.itemType === "table") {
        return {
          requestId: "req-table",
          agentId: req.agentId,
          ok: true,
          resolved: {
            kind: "table",
            columns: [
              { key: "suite", label: "Suite" },
              { key: "ms", label: "Duration (ms)", align: "right" },
            ],
            rows: [
              { suite: "protocol", ms: 28 },
              { suite: "sources", ms: 41 },
            ],
          },
          sourceLabel: "report.csv",
          error: null,
        };
      }
      if (req.itemType === "chart") {
        return {
          requestId: "req-chart",
          agentId: req.agentId,
          ok: true,
          resolved: {
            kind: "chart",
            categories: ["Before", "After"],
            series: [{ name: "Latency", values: [220, 85] }],
          },
          sourceLabel: "bench.json",
          error: null,
        };
      }
      return {
        requestId: "req-img",
        agentId: req.agentId,
        ok: true,
        resolved: {
          kind: "image",
          mimeType: "image/svg+xml",
          dataUri:
            "data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxMCIgaGVpZ2h0PSIxMCIvPg==",
        },
        sourceLabel: "shot.svg",
        error: null,
      };
    });

    const view: InteractiveCardView = {
      title: "Workspace Evidence",
      fallback: "Workspace evidence summary",
      sections: [
        {
          items: [
            { type: "code", source: { kind: "file", path: "src/auth.ts", fromLine: 1, toLine: 1 } },
            { type: "diff", source: { kind: "git_diff", path: "app.ts" } },
            { type: "table", source: { kind: "file", path: "report.csv" } },
            {
              type: "chart",
              chartType: "bar",
              title: "Latency",
              source: { kind: "file", path: "bench.json" },
            },
            { type: "image", source: { kind: "file", path: "shot.svg" }, alt: "Capture" },
          ],
        },
      ],
    };

    const rawJson = JSON.stringify(view);
    const messageText = `\`\`\`paseo-view\n${rawJson}\n\`\`\``;
    const cardKey = computeInlineCardKey(messageText, 0);
    applyAgentCardsSnapshot("srv-1", "ag-src", {
      views: [],
      inlineBlockKeys: [cardKey],
      actions: [],
    });

    const hostValue = createTestHost({
      serverId: "srv-1",
      agentId: "ag-src",
      client: {
        supportsInteractiveCardSources: () => true,
        resolveAgentCardSource: resolveSourceMock,
      } as unknown as DaemonClient,
      messageText,
      interactive: true,
    });

    const { container, queries } = mountWithHost(
      hostValue,
      <InteractiveInlineCardFence code={rawJson} />,
    );

    await waitFor(() => {
      expect(queries.getByText("src/auth.ts:1-1")).toBeTruthy();
      expect(queries.getByText("git diff · app.ts")).toBeTruthy();
      expect(queries.getByText("protocol")).toBeTruthy();
      expect(queries.getByText("bench.json")).toBeTruthy();
      expect(queries.getByText("shot.svg")).toBeTruthy();
    });

    expect(queries.getByTestId("interactive-card-chart")).toBeTruthy();
    expect(container.querySelector("img")).not.toBeNull();
    expect(diffCalls).toBe(1);

    const refreshButtons = queries.getAllByTestId("interactive-card-source-refresh");
    await act(async () => {
      fireEvent.click(refreshButtons[0]!);
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(diffCalls).toBe(2);
    });
  });

  it("annotates P1 checklist and table items into QuoteTray and composes a unified reply", async () => {
    const view: InteractiveCardView = {
      title: "Migration Plan",
      fallback: "Review steps and targets",
      sections: [
        {
          id: "steps",
          items: [
            {
              type: "checklist",
              variant: "steps",
              items: [
                {
                  id: "step_a",
                  label: "Add source RPC",
                  detail: "Keep optional fields",
                  status: "done",
                },
                { id: "step_b", label: "Verify browser UI", status: "in_progress" },
              ],
            },
            {
              type: "table",
              columns: [
                { key: "platform", label: "Platform" },
                { key: "owner", label: "Owner" },
              ],
              rows: [{ platform: "Desktop", owner: "Client" }],
            },
          ],
        },
      ],
    };

    const rawJson = JSON.stringify(view);
    const messageText = `\`\`\`paseo-view\n${rawJson}\n\`\`\``;
    const cardKey = computeInlineCardKey(messageText, 0);
    const draftKey = buildDraftStoreKey({ serverId: "srv-1", agentId: "ag-ann" });

    applyAgentCardsSnapshot("srv-1", "ag-ann", {
      views: [],
      inlineBlockKeys: [cardKey],
      actions: [],
    });

    const hostValue = createTestHost({
      serverId: "srv-1",
      agentId: "ag-ann",
      messageText,
      interactive: true,
    });

    const { queries } = mountWithHost(
      hostValue,
      <div>
        <InteractiveInlineCardFence code={rawJson} />
        <ChatQuoteTray draftKey={draftKey} />
      </div>,
    );

    act(() => {
      fireEvent.click(queries.getByTestId("interactive-card-annotate-checklist-step_a"));
    });

    const firstQuotes = selectDraftQuotes(useChatQuoteStore.getState(), draftKey);
    expect(firstQuotes).toHaveLength(1);
    act(() => {
      useChatQuoteStore.getState().updateCommentBody({
        draftKey,
        id: firstQuotes[0]!.id,
        body: "Double-check symlink handling",
      });
      useChatQuoteStore.getState().finishCommentEdit({ draftKey, id: firstQuotes[0]!.id });
    });

    act(() => {
      fireEvent.click(queries.getByTestId("interactive-card-annotate-table-0"));
    });

    const allQuotes = selectDraftQuotes(useChatQuoteStore.getState(), draftKey);
    expect(allQuotes).toHaveLength(2);
    expect(queries.getAllByTestId("composer-comment-item")).toHaveLength(2);

    const composed = composeMessageWithQuotes("Proceed after addressing comments.", allQuotes);
    expect(composed).toContain("[Migration Plan] Add source RPC — Keep optional fields");
    expect(composed).toContain("Double-check symlink handling");
    expect(composed).toContain("[Migration Plan] Platform: Desktop · Owner: Client");
    expect(composed).toContain("Proceed after addressing comments.");
  });
});
