import {
  useAgent,
  useSubscription,
  useWorkspaceLayout,
  type PluginComposerPillItemProps,
} from "@getpaseo/plugin/client";
import { ComposerPill } from "@getpaseo/plugin/client/ui";
import { useCallback, useState } from "react";
import {
  ARTIFACTS_PANEL_ID,
  SWARM_PANEL_ID,
  watchArtifactsSubscription,
  watchSwarmStateSubscription,
  type ArtifactsSnapshot,
  type SwarmSnapshot,
} from "../shared/contracts.js";

export function formatSwarmPillLabel(snapshot: SwarmSnapshot): string {
  const alive = snapshot.members.filter((m) => m.state !== "killed");
  const workers = alive.filter((m) => !m.isSupportRole);
  const pool = workers.length > 0 ? workers : alive;
  const working = pool.filter((m) => m.state === "working").length;
  if (working > 0) {
    return `Swarm · ${working}/${pool.length} 运行中`;
  }
  if (snapshot.totalPosts > 0) {
    return `Swarm · ${snapshot.totalPosts} 条消息`;
  }
  return pool.length > 0 ? `Swarm · ${pool.length} 成员` : "Swarm";
}

export function formatArtifactsPillLabel(snapshot: ArtifactsSnapshot): string {
  if (snapshot.pendingFeedbackCount > 0) {
    return `Artifacts · ${snapshot.pendingFeedbackCount} 待确认`;
  }
  return `Artifacts · ${snapshot.artifacts.length}`;
}

export function SwarmComposerPill({ agentId, workspaceId }: PluginComposerPillItemProps) {
  const provider = useAgent(agentId, (agent) => agent.provider);
  if (provider !== "antigravity") return null;
  return <SwarmComposerPillLive agentId={agentId} workspaceId={workspaceId} />;
}

function SwarmComposerPillLive({ agentId, workspaceId }: { agentId: string; workspaceId: string }) {
  const [snapshot, setSnapshot] = useState<SwarmSnapshot | null>(null);
  const layout = useWorkspaceLayout(workspaceId);

  useSubscription(watchSwarmStateSubscription, { agentId }, (event) => {
    setSnapshot(event);
  });

  const handleOpen = useCallback(() => {
    layout.open({ panelId: SWARM_PANEL_ID, params: { agentId } });
  }, [agentId, layout]);

  if (!snapshot?.active) return null;

  const title = snapshot.title
    ? `打开 Swarm 看板：${snapshot.title}（Alt+S）`
    : "打开 Swarm 看板（Alt+S）";

  return (
    <ComposerPill
      icon="Network"
      label={formatSwarmPillLabel(snapshot)}
      title={title}
      onPress={handleOpen}
    />
  );
}

export function ArtifactsComposerPill({ agentId, workspaceId }: PluginComposerPillItemProps) {
  const provider = useAgent(agentId, (agent) => agent.provider);
  if (provider !== "antigravity") return null;
  return <ArtifactsComposerPillLive agentId={agentId} workspaceId={workspaceId} />;
}

function ArtifactsComposerPillLive({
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

  return (
    <ComposerPill
      icon="FileText"
      label={formatArtifactsPillLabel(snapshot)}
      title="打开 Artifacts 审阅面板"
      onPress={handleOpen}
    />
  );
}
