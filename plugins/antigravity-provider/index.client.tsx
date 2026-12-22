import type { PluginClientContext } from "@getpaseo/plugin/client";
import { z } from "zod";
import {
  ARTIFACT_TIMELINE_KIND,
  ArtifactCardDataSchema,
  ARTIFACTS_PANEL_ID,
  EMBED_TIMELINE_KIND,
  EmbedCardDataSchema,
  SWARM_PANEL_ID,
  SWARM_TIMELINE_KIND,
  SwarmCardDataSchema,
} from "./shared/contracts.js";
import {
  AntigravityArtifactCard,
  transformAntigravityArtifactToolCall,
} from "./client/artifact-timeline-card.js";
import { ArtifactsPanel } from "./client/artifacts-panel.js";
import { ArtifactsComposerPill, SwarmComposerPill } from "./client/composer-pills.js";
import {
  AntigravityEmbedCard,
  transformAntigravityEmbedMessage,
} from "./client/embed-timeline-card.js";
import { SwarmPanel } from "./client/swarm-panel.js";
import {
  AntigravitySwarmCard,
  setSwarmShortcutRegistered,
  SWARM_OPEN_ACTION_ID,
  transformAntigravitySwarmToolCall,
} from "./client/swarm-timeline-card.js";

const ARTIFACTS_OPEN_ACTION_ID = "artifacts.open";

const artifactsPanelParams = z.object({
  path: z.string().optional(),
});

function registerShortcutsAndCommands(client: PluginClientContext): Array<() => void> {
  const cleanups: Array<() => void> = [];
  if (typeof client.addAction === "function") {
    cleanups.push(
      client.addAction({
        id: SWARM_OPEN_ACTION_ID,
        title: "打开 Swarm 看板",
        icon: "Network",
        context: "agent",
        run({ agent, workspaceLayout }) {
          if (agent.provider !== "antigravity") return;
          workspaceLayout.open({ panelId: SWARM_PANEL_ID, params: { agentId: agent.id } });
        },
      }),
      client.addAction({
        id: ARTIFACTS_OPEN_ACTION_ID,
        title: "打开 Artifacts 面板",
        icon: "FileText",
        context: "agent",
        run({ agent, workspaceLayout }) {
          if (agent.provider !== "antigravity") return;
          workspaceLayout.open({ panelId: ARTIFACTS_PANEL_ID, params: { agentId: agent.id } });
        },
      }),
    );
    if (typeof client.addKeybinding === "function") {
      cleanups.push(
        client.addKeybinding({
          action: SWARM_OPEN_ACTION_ID,
          combo: "Alt+S",
        }),
      );
      setSwarmShortcutRegistered(true);
      cleanups.push(() => setSwarmShortcutRegistered(false));
    }
    cleanups.push(
      client.addCommandCenterItem({
        id: "open-swarm",
        action: SWARM_OPEN_ACTION_ID,
        keywords: ["swarm", "board", "antigravity", "看板", "消息板"],
      }),
      client.addCommandCenterItem({
        id: "open-artifacts",
        action: ARTIFACTS_OPEN_ACTION_ID,
        keywords: ["artifact", "artifacts", "antigravity", "产物", "审阅"],
      }),
    );
    return cleanups;
  }

  cleanups.push(
    client.addCommandCenterItem({
      id: "open-swarm",
      title: "打开 Swarm 看板",
      icon: "Network",
      keywords: ["swarm", "board", "antigravity", "看板", "消息板"],
      context: "agent",
      onSelect({ agent, workspaceLayout }) {
        if (agent.provider !== "antigravity") return;
        workspaceLayout.open({ panelId: SWARM_PANEL_ID, params: { agentId: agent.id } });
      },
    }),
    client.addCommandCenterItem({
      id: "open-artifacts",
      title: "打开 Artifacts 面板",
      icon: "FileText",
      keywords: ["artifact", "artifacts", "antigravity", "产物", "审阅"],
      context: "agent",
      onSelect({ agent, workspaceLayout }) {
        if (agent.provider !== "antigravity") return;
        workspaceLayout.open({ panelId: ARTIFACTS_PANEL_ID, params: { agentId: agent.id } });
      },
    }),
  );
  return cleanups;
}

export default function contribute(client: PluginClientContext) {
  const cleanups: Array<() => void> = [
    client.addAgentPanel({
      id: SWARM_PANEL_ID,
      title: "Swarm",
      icon: "Network",
      Component: SwarmPanel,
    }),
    client.addAgentPanel({
      id: ARTIFACTS_PANEL_ID,
      title: "Artifacts",
      icon: "FileText",
      params: artifactsPanelParams,
      identity: ({ agentId }) => agentId,
      Component: ArtifactsPanel,
    }),
    client.addTimelineTransformer({
      id: "antigravity-artifact-card",
      query: { itemType: "tool_call" },
      transform: transformAntigravityArtifactToolCall,
    }),
    client.addTimelineRenderer({
      kind: ARTIFACT_TIMELINE_KIND,
      version: 1,
      schema: ArtifactCardDataSchema,
      Component: AntigravityArtifactCard,
    }),
    client.addTimelineTransformer({
      id: "antigravity-swarm-card",
      query: { itemType: "tool_call" },
      transform: transformAntigravitySwarmToolCall,
    }),
    client.addTimelineRenderer({
      kind: SWARM_TIMELINE_KIND,
      version: 1,
      schema: SwarmCardDataSchema,
      Component: AntigravitySwarmCard,
    }),
    client.addTimelineTransformer({
      id: "antigravity-embed-card",
      query: { itemType: "assistant_message" },
      transform: transformAntigravityEmbedMessage,
    }),
    client.addTimelineRenderer({
      kind: EMBED_TIMELINE_KIND,
      version: 1,
      schema: EmbedCardDataSchema,
      Component: AntigravityEmbedCard,
    }),
    ...registerShortcutsAndCommands(client),
  ];

  if (typeof client.addComposerPillItem === "function") {
    cleanups.push(
      client.addComposerPillItem({
        id: "antigravity-swarm",
        title: "Swarm",
        Component: SwarmComposerPill,
      }),
      client.addComposerPillItem({
        id: "antigravity-artifacts",
        title: "Artifacts",
        Component: ArtifactsComposerPill,
      }),
    );
  }

  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}
