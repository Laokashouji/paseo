import type { PluginClientContext } from "@getpaseo/plugin/client";
import { z } from "zod";
import {
  ARTIFACT_TIMELINE_KIND,
  ArtifactCardDataSchema,
  ARTIFACTS_PANEL_ID,
  SWARM_PANEL_ID,
} from "./shared/contracts.js";
import {
  AntigravityArtifactCard,
  transformAntigravityArtifactToolCall,
} from "./client/artifact-timeline-card.js";
import { ArtifactsPanel } from "./client/artifacts-panel.js";
import { ArtifactsStatusItem, SwarmStatusItem } from "./client/status-items.js";
import { SwarmPanel } from "./client/swarm-panel.js";

const artifactsPanelParams = z.object({
  path: z.string().optional(),
});

export default function contribute(client: PluginClientContext) {
  const cleanups = [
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
    client.addComposerStatusItem({
      id: "antigravity-swarm",
      title: "Antigravity Swarm",
      icon: "Network",
      defaultLine: 2,
      Component: SwarmStatusItem,
    }),
    client.addComposerStatusItem({
      id: "antigravity-artifacts",
      title: "Antigravity Artifacts",
      icon: "FileText",
      defaultLine: 2,
      Component: ArtifactsStatusItem,
    }),
    client.addSlashCommand({
      name: "swarm-board",
      description: "打开 Antigravity Swarm 实时消息板与花名册",
      argumentHint: "",
      context: "agent",
      onSubmit({ agent, workspaceLayout }) {
        workspaceLayout.open({
          panelId: SWARM_PANEL_ID,
          params: { agentId: agent.id },
        });
      },
    }),
    client.addSlashCommand({
      name: "artifacts",
      description: "打开 Antigravity Artifacts 审阅与批准面板",
      argumentHint: "",
      context: "agent",
      onSubmit({ agent, workspaceLayout }) {
        workspaceLayout.open({
          panelId: ARTIFACTS_PANEL_ID,
          params: { agentId: agent.id },
        });
      },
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
  ];

  return () => {
    for (const cleanup of cleanups) cleanup();
  };
}
