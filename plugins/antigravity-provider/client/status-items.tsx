import {
  useAgent,
  useSubscription,
  useWorkspaceLayout,
  type PluginComposerStatusItemProps,
} from "@getpaseo/plugin/client";
import { ComposerStatusItem } from "@getpaseo/plugin/client/ui";
import { useCallback, useState } from "react";
import {
  ARTIFACTS_PANEL_ID,
  SWARM_PANEL_ID,
  watchArtifactsSubscription,
  watchSwarmStateSubscription,
  type ArtifactsSnapshot,
  type SwarmSnapshot,
} from "../shared/contracts.js";

export function SwarmStatusItem({ agentId, workspaceId }: PluginComposerStatusItemProps) {
  const provider = useAgent(agentId, (agent) => agent.provider);
  if (provider !== "antigravity") return null;
  return <SwarmStatusItemLive agentId={agentId} workspaceId={workspaceId} />;
}

function SwarmStatusItemLive({ agentId, workspaceId }: { agentId: string; workspaceId: string }) {
  const [snapshot, setSnapshot] = useState<SwarmSnapshot | null>(null);
  const layout = useWorkspaceLayout(workspaceId);

  useSubscription(watchSwarmStateSubscription, { agentId }, (event) => {
    setSnapshot(event);
  });

  const handleOpen = useCallback(() => {
    layout.open({ panelId: SWARM_PANEL_ID, params: { agentId } });
  }, [agentId, layout]);

  if (!snapshot?.active) return null;

  const working = snapshot.members.filter((m) => m.state === "working").length;
  const alive = snapshot.members.filter((m) => m.state !== "killed").length;
  const label =
    working > 0
      ? `Swarm ${working}/${alive} · ${snapshot.totalPosts}`
      : `Swarm · ${snapshot.totalPosts}`;

  return (
    <ComposerStatusItem
      icon="Network"
      label={label}
      tone={working > 0 ? "success" : "muted"}
      onPress={handleOpen}
      accessibilityLabel="打开 Swarm 实时看板"
    />
  );
}

export function ArtifactsStatusItem({ agentId, workspaceId }: PluginComposerStatusItemProps) {
  const provider = useAgent(agentId, (agent) => agent.provider);
  if (provider !== "antigravity") return null;
  return <ArtifactsStatusItemLive agentId={agentId} workspaceId={workspaceId} />;
}

function ArtifactsStatusItemLive({
  agentId,
  workspaceId,
}: {
  agentId: string;
  workspaceId: string;
}) {
  const [snapshot, setSnapshot] = useState<ArtifactsSnapshot | null>(null);
  const layout = useWorkspaceLayout(workspaceId);

  useSubscription(watchArtifactsSubscription, { agentId }, (event) => {
    setSnapshot(event);
  });

  const handleOpen = useCallback(() => {
    layout.open({ panelId: ARTIFACTS_PANEL_ID, params: { agentId } });
  }, [agentId, layout]);

  if (!snapshot || snapshot.artifacts.length === 0) return null;

  const pending = snapshot.pendingFeedbackCount;
  const label =
    pending > 0 ? `Artifact · 待确认 (${pending})` : `Artifacts (${snapshot.artifacts.length})`;

  return (
    <ComposerStatusItem
      icon="FileText"
      label={label}
      tone={pending > 0 ? "warning" : "info"}
      onPress={handleOpen}
      accessibilityLabel="打开 Artifacts 审阅面板"
    />
  );
}
