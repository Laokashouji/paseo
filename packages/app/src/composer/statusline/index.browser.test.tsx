import { PortalProvider } from "@gorhom/portal";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { act } from "react";
import type { Root } from "react-dom/client";
import { createRegistriesRoot } from "@/core-actions/testing";
import {
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
  type MockInstance,
} from "vitest";
import { page } from "vitest/browser";
import { ToastProvider } from "@/contexts/toast-context";
import { useSessionStore, type Agent, type WorkspaceDescriptor } from "@/stores/session-store";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

let ComposerStatusLine: typeof import("./index").ComposerStatusLine;

type WorkspacePullRequest = NonNullable<
  NonNullable<WorkspaceDescriptor["githubRuntime"]>["pullRequest"]
>;

const SERVER_ID = "srv-statusline-test";
const WORKSPACE_ID = "wks-statusline-test";
const AGENT_ID = "agt-statusline-test";

function isSnapshotLoopMessage(arg: unknown): boolean {
  let text = "";
  if (arg instanceof Error) {
    text = arg.message;
  } else if (typeof arg === "string") {
    text = arg;
  }
  return text.includes("getSnapshot") || text.includes("Maximum update depth");
}

function createTestWorkspace(
  pullRequest: WorkspacePullRequest | null,
  forge = "github",
): WorkspaceDescriptor {
  return {
    createdAt: null,
    lastUserMessageAt: null,
    id: WORKSPACE_ID,
    projectId: "proj-statusline-test",
    projectDisplayName: "Commensia",
    projectRootPath: "/repo/commensia",
    workspaceDirectory: "/repo/commensia/work",
    projectKind: "git",
    workspaceKind: "worktree",
    name: "work",
    title: "Work mode release",
    pinnedAt: null,
    status: "done",
    statusEnteredAt: new Date("2026-12-01T00:00:00.000Z"),
    archivingAt: null,
    diffStat: { additions: 14, deletions: 4 },
    gitRuntime: {
      currentBranch: "feat/work-mode",
      remoteUrl: "https://github.com/acme/commensia.git",
      isPaseoOwnedWorktree: true,
      isDirty: true,
      aheadBehind: { ahead: 1, behind: 0 },
      aheadOfOrigin: 1,
      behindOfOrigin: 0,
    },
    githubRuntime: {
      featuresEnabled: true,
      pullRequest,
      error: null,
      refreshedAt: "2026-12-01T00:00:00.000Z",
    },
    forge,
    scripts: [],
  };
}

function createTestAgent(): Agent {
  return {
    serverId: SERVER_ID,
    id: AGENT_ID,
    provider: "claude",
    status: "idle",
    turn: { phase: "idle", cancellationRequestId: null },
    createdAt: new Date("2026-12-01T00:00:00.000Z"),
    updatedAt: new Date("2026-12-01T00:01:00.000Z"),
    lastUserMessageAt: null,
    lastActivityAt: new Date("2026-12-01T00:01:00.000Z"),
    capabilities: {
      supportsStreaming: true,
      supportsSessionPersistence: true,
      supportsDynamicModes: true,
      supportsMcpServers: true,
      supportsReasoningStream: true,
      supportsToolInvocations: true,
    },
    currentModeId: "default",
    availableModes: [],
    pendingPermissions: [],
    persistence: null,
    title: "Work mode release",
    cwd: "/repo/commensia/work",
    workspaceId: WORKSPACE_ID,
    model: "claude-sonnet-4-6",
    thinkingOptionId: null,
    requiresAttention: false,
    attentionReason: null,
    parentAgentId: null,
    labels: {},
    metadata: {},
  };
}

let root: Root;
let host: HTMLDivElement;
let queryClient: QueryClient;
let consoleErrorSpy: MockInstance<typeof console.error>;

function setWorkspacePullRequest(pullRequest: WorkspacePullRequest | null, forge = "github"): void {
  const workspace = createTestWorkspace(pullRequest, forge);
  useSessionStore.getState().setWorkspaces(SERVER_ID, new Map([[WORKSPACE_ID, workspace]]));
}

function renderStatusLine(workspaceId: string | null = WORKSPACE_ID): void {
  act(() => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <PortalProvider>
          <ToastProvider>
            <ComposerStatusLine
              serverId={SERVER_ID}
              workspaceId={workspaceId}
              agentId={AGENT_ID}
              cwd="/repo/commensia/work"
            />
          </ToastProvider>
        </PortalProvider>
      </QueryClientProvider>,
    );
  });
}

function assertNoSnapshotLoopErrors(): void {
  const snapshotErrors = consoleErrorSpy.mock.calls.filter((args) =>
    args.some(isSnapshotLoopMessage),
  );
  expect(snapshotErrors).toEqual([]);
}

beforeAll(async () => {
  await page.viewport(1280, 800);
  ({ ComposerStatusLine } = await import("./index"));
});

beforeEach(() => {
  vi.stubGlobal("React", React);
  consoleErrorSpy = vi.spyOn(console, "error");
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  host = document.createElement("div");
  host.style.width = "960px";
  document.body.appendChild(host);
  root = createRegistriesRoot(host);

  const store = useSessionStore.getState();
  store.initializeSession(SERVER_ID, null);
  store.setAgents(SERVER_ID, new Map([[AGENT_ID, createTestAgent()]]));
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  queryClient.clear();
  useSessionStore.getState().clearSession(SERVER_ID);
  consoleErrorSpy.mockRestore();
  vi.unstubAllGlobals();
});

describe("ComposerStatusLine", () => {
  it("renders a workspace with a pull request without triggering a getSnapshot loop and updates reactively", async () => {
    setWorkspacePullRequest({
      url: "https://github.com/acme/commensia/pull/555",
      title: "Ship work mode",
      state: "merged",
      baseRefName: "main",
      headRefName: "feat/work-mode",
      isMerged: true,
      checksStatus: "success",
    });

    renderStatusLine();

    await expect.element(page.getByTestId("composer-statusline")).toBeVisible();
    await expect.element(page.getByTestId("composer-statusline-pr")).toBeVisible();
    await expect.element(page.getByText("#555")).toBeVisible();
    await expect.element(page.getByText("feat/work-mode")).toBeVisible();

    act(() => {
      setWorkspacePullRequest(
        {
          url: "https://gitlab.example.com/acme/commensia/-/merge_requests/556",
          title: "Follow-up polish",
          state: "open",
          baseRefName: "main",
          headRefName: "feat/work-mode",
          isMerged: false,
          checksStatus: "pending",
        },
        "gitlab",
      );
    });

    await expect.element(page.getByText("#556")).toBeVisible();

    act(() => {
      setWorkspacePullRequest(null);
    });

    expect(host.querySelector('[data-testid="composer-statusline-pr"]')).toBeNull();
    assertNoSnapshotLoopErrors();
  });

  it("renders cleanly without a workspaceId", async () => {
    renderStatusLine(null);

    await expect.element(page.getByTestId("composer-statusline")).toBeVisible();
    expect(host.querySelector('[data-testid="composer-statusline-pr"]')).toBeNull();
    assertNoSnapshotLoopErrors();
  });
});
