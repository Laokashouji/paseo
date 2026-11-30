import type { AgentOwner } from "./agent/agent-owner.js";

export interface MetadataAutomationEligibilitySubject {
  internal?: boolean;
  background?: boolean;
  archivedAt?: string | null;
  owner?: AgentOwner;
  createdBy?: "human" | "agent";
  labels?: Record<string, string>;
}

/**
 * Returns whether an agent originated from another agent, schedule, or plugin
 * rather than a human user starting a conversation directly.
 */
export function isAgentCreatedByAgent(
  agent: Pick<MetadataAutomationEligibilitySubject, "createdBy" | "labels">,
): boolean {
  if (agent.createdBy === "agent") {
    return true;
  }
  const labels = agent.labels;
  if (!labels) {
    return false;
  }
  return Boolean(labels["paseo.parent-agent-id"] || labels["paseo.schedule-id"]);
}

/**
 * Checks whether metadata automation (auto-titling or idle recap) applies to an agent.
 * Internal, background, archived, and daemon-owned executions are always excluded.
 */
export function isAgentEligibleForMetadataAutomation(
  agent: MetadataAutomationEligibilitySubject | null | undefined,
  options: { includeAgentCreated: boolean },
): boolean {
  if (!agent) {
    return false;
  }
  if (
    agent.internal === true ||
    agent.background === true ||
    Boolean(agent.archivedAt) ||
    agent.owner?.kind === "daemon"
  ) {
    return false;
  }
  if (isAgentCreatedByAgent(agent)) {
    return options.includeAgentCreated === true;
  }
  return true;
}
