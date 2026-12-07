import type { PluginClientContext } from "@getpaseo/plugin/client";
import { sessionArchiveCompletedSubscription } from "./shared/contracts.js";
import { ArchiveActionButton } from "./client/archive-action-button.js";
import { SessionArchiveSettingsScreen } from "./client/settings-screen.js";
import { sessionArchiveMessages } from "./client/translations.js";

const SETTINGS_SCREEN_ID = "general";

export default function contribute(client: PluginClientContext) {
  const cleanups: Array<() => void> = [];

  if (typeof client.subscribe === "function") {
    const subscription = client.subscribe(sessionArchiveCompletedSubscription, {}, (event) => {
      const workspaceId = event.workspaceId?.trim();
      if (!workspaceId || typeof client.workspaceLayout !== "function") return;
      try {
        const layout = client.workspaceLayout(workspaceId);
        const { tabs } = layout.get();
        for (const tab of tabs) {
          if (tab.params.agentId === event.agentId) {
            layout.close(tab.id);
          }
        }
      } catch {
        // Workspace may not be hydrated or open on this client.
      }
    });
    void subscription.ready?.catch(() => {});
    cleanups.push(() => subscription());
  }

  if (typeof client.addComposerActionItem === "function") {
    cleanups.push(
      client.addComposerActionItem({
        id: "archive",
        title: sessionArchiveMessages.message("tooltipIdle"),
        Component: ArchiveActionButton,
      }),
    );
  }

  cleanups.push(
    client.addSettingsScreen({
      id: SETTINGS_SCREEN_ID,
      title: sessionArchiveMessages.message("pluginTitle"),
      icon: "Archive",
      Component: SessionArchiveSettingsScreen,
    }),
  );

  cleanups.push(
    client.addCommandCenterItem({
      context: "global",
      id: "open-settings",
      title: sessionArchiveMessages.message("settingsTitle"),
      icon: "Archive",
      keywords: ["archive", "session", "settings", "归档", "对话归档", "设置"],
      onSelect: ({ openSettings }) => openSettings(SETTINGS_SCREEN_ID),
    }),
  );

  return () => {
    for (const cleanup of cleanups) {
      cleanup();
    }
  };
}
