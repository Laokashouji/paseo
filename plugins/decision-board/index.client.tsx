import type { PluginClientContext } from "@getpaseo/plugin/client";
import { DecisionDockedCard } from "./client/decision-card.js";
import { initDecisionStore } from "./client/decision-store.js";
import { DecisionSidebarBadge } from "./client/sidebar-badge.js";

export default function contribute(client: PluginClientContext) {
  const cleanups: Array<() => void | Promise<void>> = [];

  cleanups.push(initDecisionStore(client));

  if (typeof client.addChatDockedItem === "function") {
    cleanups.push(
      client.addChatDockedItem({
        id: "decision-card",
        Component: DecisionDockedCard,
      }),
    );
  }

  if (typeof client.addWorkspaceRowBadgeItem === "function") {
    cleanups.push(
      client.addWorkspaceRowBadgeItem({
        id: "decision-summary",
        title: "待决策提醒",
        icon: "CircleHelp",
        Component: DecisionSidebarBadge,
      }),
    );
  }

  return () => {
    for (const stop of cleanups) {
      void stop();
    }
  };
}
