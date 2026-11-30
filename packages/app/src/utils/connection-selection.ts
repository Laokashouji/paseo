import type { HostConnection } from "@/types/host-connection";

export interface ConnectionCandidate {
  connectionId: string;
  connection: HostConnection;
}

export type ConnectionProbeState =
  | { status: "pending"; latencyMs: null }
  | { status: "unavailable"; latencyMs: null }
  | { status: "available"; latencyMs: number };

export interface SelectBestConnectionInput {
  candidates: ConnectionCandidate[];
  probeByConnectionId: Map<string, ConnectionProbeState>;
}

function getAvailableLatency(input: {
  connectionId: string;
  probeByConnectionId: Map<string, ConnectionProbeState>;
}): number | null {
  const probe = input.probeByConnectionId.get(input.connectionId);
  return probe?.status === "available" ? probe.latencyMs : null;
}

function selectFastestCandidate(input: SelectBestConnectionInput): string | null {
  let bestConnectionId: string | null = null;
  let bestLatency: number | null = null;

  for (const candidate of input.candidates) {
    const latencyMs = getAvailableLatency({
      connectionId: candidate.connectionId,
      probeByConnectionId: input.probeByConnectionId,
    });
    if (latencyMs === null) {
      continue;
    }
    if (bestLatency === null || latencyMs < bestLatency) {
      bestConnectionId = candidate.connectionId;
      bestLatency = latencyMs;
    }
  }

  return bestConnectionId;
}

export function selectBestConnection(input: SelectBestConnectionInput): string | null {
  const { candidates, probeByConnectionId } = input;
  if (candidates.length === 0) {
    return null;
  }

  // Routed candidates add an intermediate hop; only fall back to them when no direct or
  // single-hop relay candidate is available.
  const directCandidates = candidates.filter((candidate) => candidate.connection.type !== "routed");
  const bestDirect = selectFastestCandidate({
    candidates: directCandidates,
    probeByConnectionId,
  });
  if (bestDirect !== null) {
    return bestDirect;
  }

  const routedCandidates = candidates.filter((candidate) => candidate.connection.type === "routed");
  return selectFastestCandidate({
    candidates: routedCandidates,
    probeByConnectionId,
  });
}
