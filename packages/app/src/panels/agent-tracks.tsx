import type { AgentAddress } from "@getpaseo/protocol/addresses";
import { isAgentBusy, isAgentTurnRunning } from "@getpaseo/protocol/agent-state-bucket";
import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import type { View } from "react-native";
import { BackgroundWorkTrack, createHostBackgroundWorkModel } from "@/background-work";
import { BranchesTrack, useBranchesForAgent, type BranchRow } from "@/branches";
import {
  buildSideQuestionThreadKey,
  SideQuestionPill,
  useSideQuestionStore,
} from "@/side-questions";
import type { ToastApi } from "@/components/toast-host";
import { WorkspaceDiffStatPill } from "@/composer/diff-stat-pill";
import { shouldHideTrackDiffPill } from "@/composer/statusline/model";
import { AgentTaskList } from "@/composer/task-list";
import { ComposerTrackBar } from "@/composer/tracks";
import { useWorkspaceHasDiffStat } from "@/composer/workspace-diff-stat";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useForkAgent } from "@/hooks/use-fork-agent";
import { useSettings } from "@/hooks/use-settings";
import { usePaneContext } from "@/panels/pane-context";
import {
  PluginComposerPillItems,
  PluginComposerPills,
  useHasPluginComposerPillItems,
  useHasPluginComposerPills,
} from "@/plugins";
import { navigateToWorkspace } from "@/stores/navigation-active-workspace-store";
import { AgentHeartbeatsTrack } from "@/schedules/agent-heartbeats-track";
import { useHasAgentHeartbeats } from "@/schedules/live-heartbeats";
import { selectAgentTurnPresentation, useSessionStore } from "@/stores/session-store";
import {
  useArchiveFinishedSubagents,
  useArchiveProviderSubagent,
  useArchiveSubagent,
  useDetachSubagent,
  useHasSubagentsForParent,
  useRefreshProviderSubagents,
  useSubagentSheetTab,
  useSubagentsForParent,
} from "@/subagents";
import { ParentAgentPill } from "@/subagents/parent";
import { SubagentsTrack } from "@/subagents/track";
import { isInOtherWorkspace } from "@/subagents/workspace-meta";
import type { TodoEntry } from "@/types/stream";
import { navigateToAgent } from "@/utils/navigate-to-agent";
import type { WorkspaceRef } from "@/workspace/ref";
import type { WorkspaceTabTarget } from "@/workspace-tabs/model";
import { openPreferredWorkspaceTarget } from "@/workspace-tabs/open-beside";
import { openComposerChanges } from "@/workspace-tabs/open-supporting-view";

/**
 * The pane's ambient context — workspace changes, subagents, and tasks — as a row of pills above
 * the composer.
 *
 * The row shares the composer's keyboard transform and owns the space between itself and the
 * transcript. Each pill owns its action while tab placement stays behind the workspace boundary.
 */
export const AgentTracks = memo(function AgentTracks({
  agentId,
  parentAgentId,
  toast,
  onHasVisiblePillsChange,
}: {
  agentId: string;
  parentAgentId: string | null;
  toast?: ToastApi;
  onHasVisiblePillsChange?: (hasVisiblePills: boolean) => void;
}): ReactElement | null {
  const { workspace, tabId } = usePaneContext();
  const { serverId, workspaceId } = workspace;
  const trackTargetKey = `${serverId}:${workspaceId}:${agentId}`;

  // Single owner for provider subagent discovery across both empty and populated track states.
  useRefreshProviderSubagents({ serverId, parentAgentId: agentId });

  const hasAgentSessionTracks = useSessionStore((state) => {
    const session = state.sessions[serverId];
    if ((session?.agentTasks.get(agentId)?.length ?? 0) > 0) return true;
    const agent = session?.agents.get(agentId) ?? session?.agentDetails.get(agentId);
    return (agent?.backgroundWork?.count ?? 0) > 0;
  });
  const hasSubagents = useHasSubagentsForParent({ serverId, parentAgentId: agentId });
  const hasDiffStat = useWorkspaceHasDiffStat(serverId, workspaceId);
  const hasHeartbeats = useHasAgentHeartbeats(serverId, agentId);
  const hasPluginPillItems = useHasPluginComposerPillItems(serverId);
  const hasPluginButtons = useHasPluginComposerPills(serverId, workspaceId, agentId);
  const branchRows = useBranchesForAgent({ serverId, agentId });
  const threadKey = buildSideQuestionThreadKey(serverId, agentId);
  const hasSideQuestion = useSideQuestionStore((state) => {
    const thread = state.threads[threadKey];
    return thread?.displayMode === "minimized" && thread.turns.length > 0;
  });
  const hasAnyTrack =
    branchRows.length > 1 ||
    hasSideQuestion ||
    parentAgentId !== null ||
    hasAgentSessionTracks ||
    hasSubagents ||
    hasDiffStat ||
    hasHeartbeats ||
    hasPluginPillItems ||
    hasPluginButtons;

  // Keep tracks mounted for the current target once activated so transient error states
  // (e.g. a failed background-work stop dismissal) stay visible if the summary count drops to 0.
  const [latchedTargetKey, setLatchedTargetKey] = useState<string | null>(null);
  const showTracks = hasAnyTrack || latchedTargetKey === trackTargetKey;

  useEffect(() => {
    if (hasAnyTrack && latchedTargetKey !== trackTargetKey) {
      setLatchedTargetKey(trackTargetKey);
    }
  }, [hasAnyTrack, latchedTargetKey, trackTargetKey]);

  if (!showTracks) {
    return null;
  }

  return (
    <AgentTracksContent
      agentId={agentId}
      parentAgentId={parentAgentId}
      workspace={workspace}
      tabId={tabId}
      toast={toast}
      branchRows={branchRows}
      onHasVisiblePillsChange={onHasVisiblePillsChange}
      trackTargetKey={trackTargetKey}
    />
  );
});

const AgentTracksContent = memo(function AgentTracksContent({
  agentId,
  parentAgentId,
  workspace,
  tabId,
  trackTargetKey,
  toast,
  branchRows,
  onHasVisiblePillsChange,
}: {
  agentId: string;
  parentAgentId: string | null;
  workspace: WorkspaceRef;
  tabId: string;
  trackTargetKey: string;
  branchRows: BranchRow[];
  toast?: ToastApi;
  onHasVisiblePillsChange?: (hasVisiblePills: boolean) => void;
}): ReactElement {
  const { serverId, workspaceId } = workspace;
  const [isCreatingBranch, setIsCreatingBranch] = useState(false);
  const forkAgent = useForkAgent({ serverId, toast });
  const subagentRows = useSubagentsForParent(
    { serverId, parentAgentId: agentId },
    { refresh: false },
  );
  const tasks = useSessionStore((state): TodoEntry[] | undefined =>
    state.sessions[serverId]?.agentTasks.get(agentId),
  );
  const archiveFinishedSubagents = useArchiveFinishedSubagents({
    serverId,
    parentAgentId: agentId,
    rows: subagentRows,
  });
  const backgroundWorkSummary = useSessionStore((state) => {
    const session = state.sessions[serverId];
    const agent = session?.agents.get(agentId) ?? session?.agentDetails.get(agentId);
    return agent?.backgroundWork;
  });
  // The same turn state the tab reads, so a follow-up being sent turns both marks to running.
  const backgroundWorkBucket = useSessionStore((state) => {
    const session = state.sessions[serverId];
    const agent = session?.agents.get(agentId) ?? session?.agentDetails.get(agentId);
    const turnRunning =
      selectAgentTurnPresentation(session, agentId).isActive ||
      isAgentTurnRunning({ status: agent?.status });
    if (turnRunning) return "running";
    return agent && isAgentBusy(agent) ? "waiting" : null;
  });
  const backgroundModel = useMemo(
    () => createHostBackgroundWorkModel(serverId, agentId),
    [serverId, agentId],
  );
  const isCompact = useIsCompactFormFactor();
  const openInSidePane = useSettings((settings) => settings.openInSidePane);
  const hideTrackDiffPill = useSettings((settings) =>
    shouldHideTrackDiffPill(settings.composerStatusLine),
  );
  const canDetachSubagents = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.agentDetach === true,
  );
  const archiveSubagent = useArchiveSubagent();
  const archiveProviderSubagent = useArchiveProviderSubagent(serverId);
  const detachSubagent = useDetachSubagent();
  const openSubagentTarget = useCallback(
    (target: WorkspaceTabTarget) => {
      openPreferredWorkspaceTarget({
        workspaceKey: workspace.key,
        target,
        source: "subagents",
        preferences: openInSidePane,
        parentTabId: tabId,
      });
    },
    [openInSidePane, tabId, workspace.key],
  );
  const handleOpenSubagent = useCallback(
    ({ serverId: targetServerId, agentId: subagentId }: AgentAddress) => {
      const session = useSessionStore.getState().sessions[targetServerId];
      const agent = session?.agents.get(subagentId) ?? session?.agentDetails.get(subagentId);
      // A subagent in another workspace lives in that workspace's tabs.
      if (
        isInOtherWorkspace({
          serverId,
          workspaceId,
          rowServerId: targetServerId,
          rowWorkspaceId: agent?.workspaceId,
        })
      ) {
        navigateToAgent({ serverId: targetServerId, agentId: subagentId });
        return;
      }
      openSubagentTarget({ kind: "agent", agentId: subagentId });
    },
    [openSubagentTarget, serverId, workspaceId],
  );
  const handleOpenProviderSubagent = useCallback(
    (ownerAgentId: string, subagentId: string) => {
      openSubagentTarget({
        kind: "provider_subagent",
        parentAgentId: ownerAgentId,
        subagentId,
      });
    },
    [openSubagentTarget],
  );
  const sheetTabFor = useSubagentSheetTab(workspace.key, tabId);
  const handleOpenBranch = useCallback(
    ({ serverId: targetServerId, agentId: branchAgentId }: AgentAddress) => {
      const session = useSessionStore.getState().sessions[targetServerId];
      const agent = session?.agents.get(branchAgentId) ?? session?.agentDetails.get(branchAgentId);
      if (
        targetServerId !== serverId ||
        (agent?.workspaceId && agent.workspaceId !== workspaceId)
      ) {
        navigateToAgent({ serverId: targetServerId, agentId: branchAgentId });
        return;
      }
      navigateToWorkspace({
        serverId,
        workspaceId,
        target: { kind: "agent", agentId: branchAgentId },
      });
    },
    [serverId, workspaceId],
  );
  const handleCreateBranch = useCallback(() => {
    if (isCreatingBranch) return;
    const session = useSessionStore.getState().sessions[serverId];
    const currentAgent = session?.agents.get(agentId) ?? session?.agentDetails.get(agentId);
    if (!currentAgent) return;
    setIsCreatingBranch(true);
    void forkAgent({
      agentId,
      agent: currentAgent,
      workspaceId,
      target: "tab",
    }).finally(() => {
      setIsCreatingBranch(false);
    });
  }, [agentId, forkAgent, isCreatingBranch, serverId, workspaceId]);
  const trackViewportRef = useRef<View | null>(null);
  const handleOpenChanges = useCallback(() => {
    openComposerChanges({
      isCompact,
      workspaceKey: workspace.key,
      preferences: openInSidePane,
    });
  }, [isCompact, openInSidePane, workspace.key]);

  return (
    <ComposerTrackBar
      onHasVisiblePillsChange={onHasVisiblePillsChange}
      trackViewportRef={trackViewportRef}
    >
      {/* Track instances stay mounted across agent switches; each pill resets its own panel on targetKey. */}
      <BackgroundWorkTrack
        targetKey={trackTargetKey}
        model={backgroundModel}
        summary={backgroundWorkSummary}
        bucket={backgroundWorkBucket}
      />
      <AgentHeartbeatsTrack serverId={serverId} agentId={agentId} />
      {parentAgentId ? <ParentAgentPill serverId={serverId} parentAgentId={parentAgentId} /> : null}
      <AgentTaskList targetKey={trackTargetKey} tasks={tasks} />
      <SideQuestionPill serverId={serverId} agentId={agentId} />
      <BranchesTrack
        serverId={serverId}
        workspaceId={workspaceId}
        rows={branchRows}
        onOpenBranch={handleOpenBranch}
        onCreateBranch={handleCreateBranch}
        isCreatingBranch={isCreatingBranch}
        onArchiveBranch={archiveSubagent}
      />
      <SubagentsTrack
        targetKey={trackTargetKey}
        serverId={serverId}
        workspaceId={workspaceId}
        rows={subagentRows}
        onOpenSubagent={handleOpenSubagent}
        onOpenProviderSubagent={handleOpenProviderSubagent}
        sheetTabFor={sheetTabFor}
        onArchiveSubagent={archiveSubagent}
        onArchiveProviderSubagent={archiveProviderSubagent}
        onArchiveFinished={archiveFinishedSubagents.archiveFinished}
        archiveFinishedStatus={archiveFinishedSubagents.status}
        onDetachSubagent={canDetachSubagents ? detachSubagent : undefined}
      />
      <PluginComposerPillItems
        serverId={serverId}
        workspaceId={workspaceId}
        agentId={agentId}
        fallbackAnchorRef={trackViewportRef}
      />
      <PluginComposerPills
        serverId={serverId}
        workspaceId={workspaceId}
        agentId={agentId}
        compact={isCompact}
      />
      {hideTrackDiffPill ? null : (
        <WorkspaceDiffStatPill
          serverId={serverId}
          workspaceId={workspaceId}
          onPress={handleOpenChanges}
        />
      )}
    </ComposerTrackBar>
  );
});
