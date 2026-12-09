import type { PluginWorkspaceRowBadgeItemProps } from "@getpaseo/plugin/client";
import { WorkspaceRowBadge, type WorkspaceRowBadgeTone } from "@getpaseo/plugin/client/ui";
import type { ReactElement } from "react";
import type { HubSummaryBadge } from "../shared/schema.js";
import { useHubBadge } from "./hub-store.js";

function mapBadgeTone(tone: HubSummaryBadge["tone"]): WorkspaceRowBadgeTone {
  switch (tone) {
    case "danger":
      return "danger";
    case "warning":
      return "warning";
    case "success":
      return "success";
    case "accent":
      return "info";
    case "muted":
    default:
      return "muted";
  }
}

export function HubSidebarBadge({
  workspaceId,
}: PluginWorkspaceRowBadgeItemProps): ReactElement | null {
  const badge = useHubBadge(workspaceId);

  if (!badge || !badge.enabled || !badge.compactLabel) {
    return null;
  }

  return (
    <WorkspaceRowBadge icon="ListTodo" label={badge.compactLabel} tone={mapBadgeTone(badge.tone)} />
  );
}
