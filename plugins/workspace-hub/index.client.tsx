import type { PluginClientContext } from "@getpaseo/plugin/client";
import { HubComposerPill } from "./client/composer-pill.js";
import { contributeHeaderControls } from "./client/header-control.js";
import { initHubStore } from "./client/hub-store.js";
import {
  HubProposalCard,
  PROPOSAL_CARD_KIND,
  PROPOSAL_CARD_VERSION,
  proposalTimelineDataSchema,
  transformProposalToolCall,
} from "./client/proposal-card.js";
import { HubSettingsScreen } from "./client/settings-screen.js";
import { HubSidebarBadge } from "./client/sidebar-badge.js";
import { TaskPanel } from "./client/task-panel.js";
import { TASKS_PANEL_ID, openExplorerTasks } from "./client/theme.js";

export default function contribute(client: PluginClientContext) {
  const cleanups: Array<() => void | Promise<void>> = [];

  cleanups.push(initHubStore(client));

  cleanups.push(
    client.addWorkspacePanel({
      id: TASKS_PANEL_ID,
      title: "任务",
      icon: "ListTodo",
      locations: ["explorer", "workspace"],
      minWidth: 300,
      Component: TaskPanel,
    }),
  );

  cleanups.push(
    client.addSettingsScreen({
      id: "workspace-hub-settings",
      title: "任务协同",
      icon: "ListTodo",
      Component: HubSettingsScreen,
    }),
  );

  cleanups.push(contributeHeaderControls(client));

  if (typeof client.addComposerPillItem === "function") {
    cleanups.push(
      client.addComposerPillItem({
        id: "hub-context-pill",
        title: "任务协同",
        Component: HubComposerPill,
      }),
    );
  }

  if (typeof client.addWorkspaceRowBadgeItem === "function") {
    cleanups.push(
      client.addWorkspaceRowBadgeItem({
        id: "hub-summary",
        title: "任务协同摘要",
        icon: "ListTodo",
        Component: HubSidebarBadge,
      }),
    );
  }

  if (
    typeof client.addTimelineTransformer === "function" &&
    typeof client.addTimelineRenderer === "function"
  ) {
    cleanups.push(
      client.addTimelineTransformer({
        id: "hub-proposal-cards",
        query: { itemType: "tool_call" },
        transform: transformProposalToolCall,
      }),
    );
    cleanups.push(
      client.addTimelineRenderer({
        kind: PROPOSAL_CARD_KIND,
        version: PROPOSAL_CARD_VERSION,
        schema: proposalTimelineDataSchema,
        Component: HubProposalCard,
      }),
    );
  }

  cleanups.push(
    client.addCommandCenterItem({
      id: "open-workspace-tasks",
      title: "打开右侧任务栏",
      icon: "ListTodo",
      keywords: ["hub", "task", "tasks", "linear", "board", "任务", "任务栏", "协同"],
      context: "workspace",
      onSelect({ workspaceLayout }) {
        openExplorerTasks(workspaceLayout);
      },
    }),
  );

  cleanups.push(
    client.addSlashCommand({
      name: "hub",
      description: "在右侧栏展开当前工作空间的任务协同",
      argumentHint: "",
      context: "workspace",
      onSubmit({ workspaceLayout }) {
        openExplorerTasks(workspaceLayout);
      },
    }),
  );

  return () => {
    for (const stop of cleanups) {
      void stop();
    }
  };
}
