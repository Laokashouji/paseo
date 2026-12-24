// @vitest-environment jsdom
import { useEffect } from "react";
import { cleanup, render, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import type { DaemonClient } from "@getpaseo/client/internal/daemon-client";
import { useSessionStore } from "@/stores/session-store";
import { useWorkspaceLayoutStore } from "@/stores/workspace-layout-store";
import {
  createTimelineReplica,
  createViewedTimelineOwner,
  type ViewedTimelineOwnerPorts,
} from "@/timeline/viewed-timeline-sync";
import { loadThinkingCue } from "@/voice/thinking-cue";
import { createVoiceRuntime } from "@/voice/voice-runtime";
import { useVoiceRuntimeOptional } from "@/contexts/voice-context";
import { SessionProvider } from "./session-context";

const serverId = "host";
const { fetchAgentTimelinePage } = vi.hoisted(() => ({
  fetchAgentTimelinePage: vi.fn(async () => ({
    page: { hasNewer: false, endCursor: null },
    outcome: "applied",
  })),
}));
vi.mock("@/runtime/host-runtime", () => ({
  useHostRuntimeIsConnected: () => true,
  getHostRuntimeStore: () => ({
    fetchAgentTimelinePage,
    createViewedTimelineOwner: (id: string, ports: ViewedTimelineOwnerPorts) =>
      createViewedTimelineOwner({
        serverId: id,
        ports,
        replica: createTimelineReplica({
          serverId: id,
          prepareAgent: async () => {},
          storage: { readTimeline: async () => undefined, commitTimeline: () => {} },
        }),
        replaceDemandedAgentIds: () => {},
        applyTurnLiveness: () => {},
      }),
  }),
}));
vi.mock("@/hooks/use-client-activity", () => ({ useClientActivity: () => {} }));
vi.mock("@/push-notifications", () => ({ startPushNotifications: () => {} }));
vi.mock("@/contexts/voice-context", () => ({
  useVoiceRuntimeOptional: vi.fn(() => null),
  useVoiceAudioEngineOptional: () => null,
}));
vi.mock("@/contexts/toast-context", () => ({ useToast: () => null }));

function createClient() {
  const observeTimeline = vi.fn((_agentIds: string[]) => ({
    ready: Promise.resolve({}),
    subscribe: () => () => {},
    release: vi.fn(async () => {}),
  }));
  const setVoiceMode = vi.fn(async (_enabled: boolean, _agentId?: string) => {});
  const sendVoiceAudioChunk = vi.fn(async () => {});
  const client = {
    setVoiceMode,
    sendVoiceAudioChunk,
    getLastServerInfoMessage: () => ({ features: { timelineFreshnessCheck: true } }),
    observeTimeline,
    observeEvents: () => ({ subscribe: () => () => {}, release: async () => {} }),
    on: () => () => {},
  } as unknown as DaemonClient;
  return { client, observeTimeline, setVoiceMode, sendVoiceAudioChunk };
}

function VisiblePane({ agentId }: { agentId: string }) {
  const sync = useSessionStore((state) => state.sessions[serverId]?.viewedTimelineSync);
  useEffect(() => {
    sync?.replaceVisibleAgentIds("pane", [agentId]);
    return () => sync?.replaceVisibleAgentIds("pane", []);
  }, [agentId, sync]);
  return null;
}

afterEach(() => {
  cleanup();
  useSessionStore.getState().clearSession(serverId);
  useWorkspaceLayoutStore.setState({ layoutByWorkspace: {} });
});

it("resubscribes visible and previously viewed open tabs when the online client is replaced", async () => {
  useSessionStore.getState().initializeSession(serverId, null);
  for (const agentId of ["hidden", "visible", "never-viewed"]) {
    useWorkspaceLayoutStore.getState().openTab({
      workspaceKey: serverId + ":workspace",
      target: { kind: "agent", agentId },
      intent: "background",
    });
    useSessionStore.getState().applyAgentTimelineResponseState(serverId, agentId, {
      items: [],
      head: [],
      range: { epoch: "e", startSeq: 1, endSeq: 1 },
      older: "none",
      newer: false,
      synchronized: true,
      acknowledgedClientMessageIds: [],
    });
  }
  const relay = createClient();
  const direct = createClient();
  const queryClient = new QueryClient();
  function session(client: DaemonClient, agentId: string) {
    return (
      <QueryClientProvider client={queryClient}>
        <SessionProvider client={client} serverId={serverId}>
          <VisiblePane agentId={agentId} />
        </SessionProvider>
      </QueryClientProvider>
    );
  }
  const owner = () => useSessionStore.getState().sessions[serverId]?.viewedTimelineSync;
  const view = render(session(relay.client, "hidden"));
  await waitFor(() => expect(owner()?.getAgentTimelineStatus("hidden")).toBe("ready"));
  view.rerender(session(relay.client, "visible"));
  await waitFor(() => expect(owner()?.getAgentTimelineStatus("visible")).toBe("ready"));

  const previousOwner = owner();
  const relaySubscription = relay.observeTimeline.mock.results.at(-1)?.value;
  fetchAgentTimelinePage.mockClear();
  view.rerender(session(direct.client, "visible"));
  expect(owner()).not.toBe(previousOwner);
  expect(relaySubscription?.release).toHaveBeenCalledOnce();
  await waitFor(() => expect(owner()?.getAgentTimelineStatus("visible")).toBe("ready"));
  expect(direct.observeTimeline).toHaveBeenLastCalledWith(["hidden", "visible"], {
    cursors: { hidden: { epoch: "e", seq: 1 }, visible: { epoch: "e", seq: 1 } },
  });
  await waitFor(() => expect(owner()?.getAgentTimelineStatus("hidden")).toBe("ready"));
  expect(fetchAgentTimelinePage).toHaveBeenCalledWith(
    serverId,
    "visible",
    expect.objectContaining({ direction: "after", cursor: { epoch: "e", seq: 1 } }),
    { discardOnOverflow: true },
  );

  view.unmount();
  const fresh = createClient();
  render(session(fresh.client, "visible"));
  await waitFor(() => expect(owner()?.getAgentTimelineStatus("visible")).toBe("ready"));
  expect(fresh.observeTimeline.mock.calls.map(([agentIds]) => agentIds)).toEqual([["visible"]]);
});

it("keeps capture active and resumes audio on the new socket only after voice mode is acknowledged", async () => {
  const engine = {
    initialize: vi.fn(async () => {}),
    destroy: vi.fn(async () => {}),
    startCapture: vi.fn(async () => {}),
    stopCapture: vi.fn(async () => {}),
    toggleMute: () => true,
    isMuted: () => false,
    play: vi.fn(async () => 0),
    stop: vi.fn(),
    clearQueue: vi.fn(),
    isPlaying: () => false,
  };
  const runtime = createVoiceRuntime({
    engine,
    loadThinkingCue,
    activateKeepAwake: async () => {},
    deactivateKeepAwake: async () => {},
    getServerInfo: () => ({
      serverId,
      hostname: "host",
      version: "1",
      capabilities: {
        voice: { dictation: { enabled: true, reason: "" }, voice: { enabled: true, reason: "" } },
      },
    }),
  });
  vi.mocked(useVoiceRuntimeOptional).mockReturnValue(runtime);
  const queryClient = new QueryClient();
  function provider(client: DaemonClient) {
    return (
      <QueryClientProvider client={queryClient}>
        <SessionProvider serverId={serverId} client={client}>
          {null}
        </SessionProvider>
      </QueryClientProvider>
    );
  }
  const relay = createClient();
  const direct = createClient();
  const ack = Promise.withResolvers<void>();
  direct.setVoiceMode.mockImplementationOnce(() => ack.promise);
  const view = render(provider(relay.client));
  await runtime.startVoice(serverId, "agent");
  view.rerender(provider(direct.client));
  expect(direct.setVoiceMode).toHaveBeenCalledWith(true, "agent");
  runtime.handleCapturePcm(new Uint8Array([42]));
  expect(direct.sendVoiceAudioChunk).not.toHaveBeenCalled();
  ack.resolve();
  await waitFor(() => expect(runtime.getSnapshot().isVoiceSwitching).toBe(false));
  runtime.handleCapturePcm(new Uint8Array([42]));
  expect(direct.sendVoiceAudioChunk).toHaveBeenCalledOnce();
  expect(relay.sendVoiceAudioChunk).not.toHaveBeenCalled();
  expect(engine.startCapture).toHaveBeenCalledOnce();
  expect(engine.stopCapture).not.toHaveBeenCalled();
  view.unmount();
  expect(engine.stopCapture).toHaveBeenCalledOnce();
  vi.mocked(useVoiceRuntimeOptional).mockReturnValue(null);
});
