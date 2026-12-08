import { useSyncExternalStore } from "react";

export type ArtifactFeedbackDecision = "approve" | "revise";

const resolvedDecisions = new Map<string, ArtifactFeedbackDecision>();
const listeners = new Set<() => void>();

function makeKey(agentId: string, fileName: string): string {
  return `${agentId}::${fileName}`;
}

export function recordArtifactFeedbackDecision(
  agentId: string,
  fileName: string,
  decision: ArtifactFeedbackDecision,
): void {
  const key = makeKey(agentId, fileName);
  if (resolvedDecisions.get(key) === decision) return;
  resolvedDecisions.set(key, decision);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useArtifactFeedbackDecision(
  agentId: string,
  fileName: string,
): ArtifactFeedbackDecision | null {
  const key = makeKey(agentId, fileName);
  return useSyncExternalStore(
    subscribe,
    () => resolvedDecisions.get(key) ?? null,
    () => resolvedDecisions.get(key) ?? null,
  );
}
