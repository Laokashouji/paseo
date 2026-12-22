import type { PluginWorkspaceRowBadgeItemProps } from "@getpaseo/plugin/client";
import { WorkspaceRowBadge, type WorkspaceRowBadgeTone } from "@getpaseo/plugin/client/ui";
import type { ReactElement } from "react";
import type { WorkspaceDecisionSummary } from "../shared/schema.js";
import { useWorkspaceDecisionSummary } from "./decision-store.js";

export interface DecisionSidebarBadgePresentation {
  icon: string;
  label: string;
  tone: WorkspaceRowBadgeTone;
  accessibilityLabel: string;
}

export function formatDecisionSidebarBadge(
  summary: WorkspaceDecisionSummary | null,
): DecisionSidebarBadgePresentation | null {
  if (!summary) return null;
  const { pendingCount, urgentCount, submittedCount } = summary;
  if (pendingCount <= 0 && submittedCount <= 0) return null;

  if (pendingCount > 0 && urgentCount > 0) {
    const label =
      urgentCount === pendingCount
        ? `待决策 ${pendingCount} · 紧急`
        : `待决策 ${pendingCount} · ${urgentCount} 紧急`;
    const submittedSuffix = submittedCount > 0 ? `，另有 ${submittedCount} 项执行中` : "";
    return {
      icon: "CircleAlert",
      label,
      tone: "danger",
      accessibilityLabel: `待决策 ${pendingCount} 项，其中 ${urgentCount} 项紧急${submittedSuffix}`,
    };
  }

  if (pendingCount > 0) {
    const submittedSuffix = submittedCount > 0 ? `，另有 ${submittedCount} 项执行中` : "";
    return {
      icon: "CircleHelp",
      label: `待决策 ${pendingCount}`,
      tone: "warning",
      accessibilityLabel: `待决策 ${pendingCount} 项${submittedSuffix}`,
    };
  }

  return {
    icon: "Clock",
    label: `决策执行中 ${submittedCount}`,
    tone: "info",
    accessibilityLabel: `决策执行中 ${submittedCount} 项`,
  };
}

export function DecisionSidebarBadge({
  workspaceId,
}: PluginWorkspaceRowBadgeItemProps): ReactElement | null {
  const summary = useWorkspaceDecisionSummary(workspaceId);
  const badge = formatDecisionSidebarBadge(summary);
  if (!badge) return null;

  return (
    <WorkspaceRowBadge
      icon={badge.icon}
      label={badge.label}
      tone={badge.tone}
      accessibilityLabel={badge.accessibilityLabel}
    />
  );
}
