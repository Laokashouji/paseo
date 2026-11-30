import type { HostConnection } from "@/types/host-connection";

export interface ConnectionCandidate {
  connectionId: string;
  connection: HostConnection;
}

export type ConnectionProbeState =
  | { status: "pending"; latencyMs: null }
  | { status: "unavailable"; latencyMs: null }
  | { status: "available"; latencyMs: number };

export interface AvailableConnectionSample {
  connectionId: string;
  latencyMs: number;
}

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

export function findFastestAvailableConnection(
  input: SelectBestConnectionInput,
): AvailableConnectionSample | null {
  let fastest: AvailableConnectionSample | null = null;

  for (const candidate of input.candidates) {
    const latencyMs = getAvailableLatency({
      connectionId: candidate.connectionId,
      probeByConnectionId: input.probeByConnectionId,
    });
    if (latencyMs === null) {
      continue;
    }
    if (fastest === null || latencyMs < fastest.latencyMs) {
      fastest = { connectionId: candidate.connectionId, latencyMs };
    }
  }

  return fastest;
}

export function selectBestConnection(input: SelectBestConnectionInput): string | null {
  const { candidates, probeByConnectionId } = input;
  if (candidates.length === 0) {
    return null;
  }

  // Routed candidates add an intermediate hop; only fall back to them when no direct or
  // single-hop relay candidate is available.
  const nonRoutedCandidates = candidates.filter(
    (candidate) => candidate.connection.type !== "routed",
  );
  const bestNonRouted = findFastestAvailableConnection({
    candidates: nonRoutedCandidates,
    probeByConnectionId,
  });
  if (bestNonRouted !== null) {
    return bestNonRouted.connectionId;
  }

  const routedCandidates = candidates.filter((candidate) => candidate.connection.type === "routed");
  return (
    findFastestAvailableConnection({
      candidates: routedCandidates,
      probeByConnectionId,
    })?.connectionId ?? null
  );
}
