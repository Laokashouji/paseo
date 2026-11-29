// @vitest-environment jsdom
import type { InteractiveCardView } from "@getpaseo/protocol/interactive-cards";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToastApi } from "@/components/toast-host";
import { ToastApiProvider } from "@/contexts/toast-context";
import { buildHostWorkspaceRoute } from "@/utils/host-routes";
import { InteractiveCardShell } from "./card-shell";
import { InteractiveCardContext, type InteractiveCardHostContextValue } from "./context";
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
});
