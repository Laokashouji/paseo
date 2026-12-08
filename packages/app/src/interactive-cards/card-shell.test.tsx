// @vitest-environment jsdom
import type { InteractiveCardView } from "@getpaseo/protocol/interactive-cards";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  composeMessageWithQuotes,
  selectDraftQuotes,
  selectEditingQuoteId,
  useChatQuoteStore,
} from "@/chat-quotes";
import type { ToastApi } from "@/components/toast-host";
import { ToastApiProvider } from "@/contexts/toast-context";
import { buildDraftStoreKey } from "@/stores/draft-keys";
import { buildHostWorkspaceRoute } from "@/utils/host-routes";
import { InteractiveCardShell } from "./card-shell";
import { InteractiveCardContext, type InteractiveCardHostContextValue } from "./context";
import { resetCardSourceCache } from "./source-loader";
import { resetInteractiveCardsStore } from "./store";

const { mockRouterPush, mockOpenExternalUrl, mockIsCompactLayout } = vi.hoisted(() => ({
  mockRouterPush: vi.fn(),
  mockOpenExternalUrl: vi.fn(),
  mockIsCompactLayout: vi.fn(() => false),
}));

vi.mock("expo-router", () => ({
  router: {
    push: mockRouterPush,
    replace: vi.fn(),
    navigate: vi.fn(),
  },
  usePathname: () => "/",
}));

vi.mock("@/utils/open-external-url", () => ({
  openExternalUrl: mockOpenExternalUrl,
}));

vi.mock("@/constants/layout", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/constants/layout")>();
  return {
    ...actual,
    useIsCompactFormFactor: () => mockIsCompactLayout(),
  };
});

vi.mock("react-native-unistyles", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native-unistyles")>();
  return {
    ...actual,
    useUnistyles: () => ({
      ...actual.useUnistyles(),
      rt: { breakpoint: mockIsCompactLayout() ? "xs" : "xl" },
    }),
  };
});

const TEST_TOAST_API: ToastApi = {
  show: vi.fn(() => () => {}),
  copied: vi.fn(),
  error: vi.fn(),
};

function TestCardHarness({
  host,
  children,
}: {
  host: InteractiveCardHostContextValue;
  children: ReactNode;
}) {
  return (
    <ToastApiProvider api={TEST_TOAST_API}>
      <InteractiveCardContext.Provider value={host}>{children}</InteractiveCardContext.Provider>
    </ToastApiProvider>
  );
}

function createHostValue(
  hostOverrides?: Partial<InteractiveCardHostContextValue>,
): InteractiveCardHostContextValue {
  return {
    serverId: "srv_1",
    agentId: "agent_1",
    client: null,
    interactive: false,
    ...hostOverrides,
  };
}

function buildCodeSourceView(): InteractiveCardView {
  return {
    title: "Snippet Card",
    fallback: "See src/ready.ts",
    sections: [
      {
        items: [
          {
            type: "code",
            title: "Ready helper",
            source: { kind: "file", path: "src/ready.ts", fromLine: 1, toLine: 10 },
          },
        ],
      },
    ],
  };
}

function renderCard(
  view: InteractiveCardView,
  hostOverrides?: Partial<InteractiveCardHostContextValue>,
) {
  const hostValue = createHostValue(hostOverrides);
  return render(
    <TestCardHarness host={hostValue}>
      <InteractiveCardShell
        cardKey="inline:0123456789abcdef/0"
        view={view}
        version={1}
        live={false}
      />
    </TestCardHarness>,
  );
}

describe("InteractiveCardShell URL routing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockIsCompactLayout.mockReturnValue(false);
    resetInteractiveCardsStore();
    resetCardSourceCache();
    useChatQuoteStore.setState({
      quotesByDraftKey: {},
      editingQuoteIdByDraftKey: {},
      focusRequestByDraftKey: {},
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("preserves paseo://file/..., paseo://workspace/..., and https://... link behaviors", () => {
    const onOpenFilePath = vi.fn();
    const view: InteractiveCardView = {
      title: "Preserved Links",
      fallback: "Preserved links fallback",
      sections: [
        {
          items: [
            { type: "link", label: "Open File", url: "paseo://file/src/index.ts" },
            { type: "link", label: "Open Workspace", url: "paseo://workspace/ws_42" },
            { type: "link", label: "External Docs", url: "https://example.com/docs" },
          ],
        },
      ],
    };

    const { getByText } = renderCard(view, { onOpenFilePath });

    act(() => {
      fireEvent.click(getByText("Open File"));
    });
    expect(onOpenFilePath).toHaveBeenCalledWith("src/index.ts");

    act(() => {
      fireEvent.click(getByText("Open Workspace"));
    });
    expect(mockRouterPush).toHaveBeenCalledWith(buildHostWorkspaceRoute("srv_1", "ws_42"));

    act(() => {
      fireEvent.click(getByText("External Docs"));
    });
    expect(mockOpenExternalUrl).toHaveBeenCalledWith("https://example.com/docs");
  });

  it("loads P0 workspace sources once with caching, handles errors/retry, and gates older daemons", async () => {
    const resolveAgentCardSource = vi.fn().mockResolvedValueOnce({
      requestId: "r1",
      agentId: "agent_1",
      ok: true,
      resolved: { kind: "code", code: "const ready = 42;", language: "ts", totalLines: 10 },
      sourceLabel: "src/ready.ts:1-10",
      error: null,
    });
    const client = {
      supportsInteractiveCardSources: () => true,
      resolveAgentCardSource,
    } as unknown as DaemonClient;

    const view = buildCodeSourceView();

    const onOpenFilePath = vi.fn();
    const { getByText, rerender } = renderCard(view, { client, onOpenFilePath });

    await waitFor(() => {
      expect(getByText("src/ready.ts:1-10")).toBeTruthy();
    });
    expect(resolveAgentCardSource).toHaveBeenCalledTimes(1);

    // Rerendering with a fresh source object must reuse the cached resolution instead of refetching.
    const rerenderHost = createHostValue({ client, onOpenFilePath });
    const rerenderView = buildCodeSourceView();
    rerender(
      <TestCardHarness host={rerenderHost}>
        <InteractiveCardShell
          cardKey="inline:0123456789abcdef/0"
          view={rerenderView}
          version={1}
          live={false}
        />
      </TestCardHarness>,
    );
    expect(resolveAgentCardSource).toHaveBeenCalledTimes(1);

    act(() => {
      fireEvent.click(getByText("src/ready.ts:1-10"));
    });
    expect(onOpenFilePath).toHaveBeenCalledWith("src/ready.ts");

    cleanup();

    const unsupportedClient = {
      supportsInteractiveCardSources: () => false,
      resolveAgentCardSource: vi.fn(),
    } as unknown as DaemonClient;
    const unsupportedRender = renderCard(
      {
        title: "Old host",
        fallback: "fallback",
        sections: [{ items: [{ type: "diff", source: { kind: "git_diff" } }] }],
      },
      { client: unsupportedClient },
    );
    expect(unsupportedRender.getByTestId("interactive-card-source-unsupported")).toBeTruthy();
    expect(unsupportedClient.resolveAgentCardSource).not.toHaveBeenCalled();

    cleanup();
    resetCardSourceCache();

    const retryClient = {
      supportsInteractiveCardSources: () => true,
      resolveAgentCardSource: vi
        .fn()
        .mockResolvedValueOnce({
          requestId: "r2",
          agentId: "agent_1",
          ok: false,
          error: "File temporarily unavailable",
        })
        .mockResolvedValueOnce({
          requestId: "r3",
          agentId: "agent_1",
          ok: true,
          resolved: {
            kind: "table",
            columns: [{ key: "name", label: "Name" }],
            rows: [{ name: "recovered-row" }],
          },
          sourceLabel: "report.csv",
          error: null,
        }),
    } as unknown as DaemonClient;

    const tableRender = renderCard(
      {
        title: "Report",
        fallback: "fallback",
        sections: [{ items: [{ type: "table", source: { kind: "file", path: "report.csv" } }] }],
      },
      { client: retryClient },
    );
    await waitFor(() => {
      expect(tableRender.getByTestId("interactive-card-source-error")).toBeTruthy();
    });
    act(() => {
      fireEvent.click(tableRender.getByTestId("interactive-card-source-retry"));
    });
    await waitFor(() => {
      expect(tableRender.getByText("recovered-row")).toBeTruthy();
    });
    expect(retryClient.resolveAgentCardSource).toHaveBeenCalledTimes(2);
  });

  it("wires P1 checklist, table, and row annotations into useChatQuoteStore without duplicates", () => {
    const view: InteractiveCardView = {
      title: "Release Plan",
      fallback: "Review plan steps and matrix",
      sections: [
        {
          id: "plan",
          items: [
            {
              type: "checklist",
              variant: "steps",
              items: [
                {
                  id: "s1",
                  label: "Bump protocol",
                  detail: "Keep optional fields",
                  status: "done",
                },
                { id: "s2", label: "Ship daemon", status: "pending" },
              ],
            },
            {
              type: "table",
              columns: [
                { key: "target", label: "Target" },
                { key: "status", label: "Status" },
              ],
              rows: [{ target: "iOS", status: "Ready" }],
            },
            {
              type: "row",
              key: "note_1",
              title: "Risk note",
              subtitle: "Check migration window",
            },
            {
              type: "row",
              key: "hidden_note",
              title: "Silent row",
              annotatable: false,
            },
          ],
        },
      ],
    };

    const { getByTestId, queryByTestId } = renderCard(view, { interactive: true });
    const draftKey = buildDraftStoreKey({ serverId: "srv_1", agentId: "agent_1" });

    expect(queryByTestId("interactive-card-annotate-row-hidden_note")).toBeNull();

    act(() => {
      fireEvent.click(getByTestId("interactive-card-annotate-checklist-s1"));
    });
    let quotes = selectDraftQuotes(useChatQuoteStore.getState(), draftKey);
    expect(quotes).toHaveLength(1);
    expect(quotes[0]?.text).toBe("[Release Plan] Bump protocol — Keep optional fields");
    expect(selectEditingQuoteId(useChatQuoteStore.getState(), draftKey)).toBe(quotes[0]?.id);

    // Clicking the same item again focuses the existing annotation instead of duplicating it.
    act(() => {
      useChatQuoteStore.getState().updateCommentBody({
        draftKey,
        id: quotes[0]!.id,
        body: "Verify AOT validator too",
      });
      useChatQuoteStore.getState().setEditingQuoteId({ draftKey, id: null });
      fireEvent.click(getByTestId("interactive-card-annotate-checklist-s1"));
    });
    quotes = selectDraftQuotes(useChatQuoteStore.getState(), draftKey);
    expect(quotes).toHaveLength(1);
    expect(selectEditingQuoteId(useChatQuoteStore.getState(), draftKey)).toBe(quotes[0]?.id);

    // Annotate table row and static row, then compose a unified reply message.
    act(() => {
      fireEvent.click(getByTestId("interactive-card-annotate-table-0"));
      fireEvent.click(getByTestId("interactive-card-annotate-row-note_1"));
    });
    quotes = selectDraftQuotes(useChatQuoteStore.getState(), draftKey);
    expect(quotes).toHaveLength(3);
    expect(quotes[1]?.text).toBe("[Release Plan] Target: iOS · Status: Ready");
    expect(quotes[2]?.text).toBe("[Release Plan] Risk note — Check migration window");

    const composed = composeMessageWithQuotes("Please adjust these items.", quotes);
    expect(composed).toContain("[Release Plan] Bump protocol — Keep optional fields");
    expect(composed).toContain("Verify AOT validator too");
    expect(composed).toContain("[Release Plan] Target: iOS · Status: Ready");
    expect(composed).toContain("Please adjust these items.");
  });
});
