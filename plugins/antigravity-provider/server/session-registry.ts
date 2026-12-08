import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

export interface AntigravitySessionBinding {
  agentId: string;
  conversationId: string;
  appDataDir: string;
  cwd: string;
  boundarySessionId?: string;
}

export interface RuntimeArtifactHint {
  path: string;
  summary: string;
  userFacing: boolean;
  requestFeedback: boolean;
  recordedAt: string;
}

export function resolveAntigravityAppDataDir(
  env?: Readonly<Record<string, string | undefined>>,
): string {
  const override = env?.ANTIGRAVITY_HOME?.trim();
  if (override) return path.resolve(override);
  const home = env?.HOME?.trim() || homedir();
  return path.join(home, ".gemini", "antigravity-cli");
}

export function resolveBrainDir(appDataDir: string, conversationId: string): string {
  return path.join(appDataDir, "brain", conversationId);
}

/**
 * Extracts an Antigravity conversation ID from Paseo's persistence shapes:
 * - Current plugin provider format: `plugin:{"version":1,"data":{"sessionId":"<uuid>"}}`
 * - Legacy stream-json format: `{"version":1,"data":{"conversationId":"<uuid>"}}`
 */
export function extractConversationIdFromPersistence(value: unknown): string | null {
  if (!value) return null;
  if (typeof value === "string") {
    const raw = value.startsWith("plugin:") ? value.slice("plugin:".length) : value;
    try {
      return extractConversationIdFromPersistence(JSON.parse(raw));
    } catch {
      return isUuidLike(raw) ? raw : null;
    }
  }
  if (typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const direct = readNonEmpty(record.sessionId) ?? readNonEmpty(record.conversationId);
  if (direct) {
    if (direct.startsWith("plugin:")) return extractConversationIdFromPersistence(direct);
    if (isUuidLike(direct)) return direct;
  }
  if (record.data && typeof record.data === "object") {
    const nested = extractConversationIdFromPersistence(record.data);
    if (nested) return nested;
  }
  if (record.metadata && typeof record.metadata === "object") {
    const meta = record.metadata as Record<string, unknown>;
    const nested = extractConversationIdFromPersistence(meta.pluginProviderPersistence);
    if (nested) return nested;
  }
  return null;
}

export function isUuidLike(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.trim());
}

function readNonEmpty(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

export class AntigravitySessionRegistry {
  private readonly byAgentId = new Map<string, AntigravitySessionBinding>();
  private readonly byBoundaryId = new Map<string, AntigravitySessionBinding>();
  private readonly pendingByBoundaryId = new Map<
    string,
    { agentId: string; appDataDir: string; cwd: string }
  >();
  private readonly artifactHints = new Map<string, Map<string, RuntimeArtifactHint>>();
  private readonly bindingListeners = new Map<
    string,
    Set<(binding: AntigravitySessionBinding) => void>
  >();
  private readonly artifactHintListeners = new Map<string, Set<() => void>>();

  constructor(private readonly paseoHomeResolver: () => string = resolveDefaultPaseoHome) {}

  noteSessionOpenRequest(input: {
    boundarySessionId: string;
    agentId?: string;
    env?: Readonly<Record<string, string>>;
    cwd: string;
    persistence?: unknown;
  }): void {
    const agentId = input.agentId?.trim();
    if (!agentId) return;
    const appDataDir = resolveAntigravityAppDataDir(input.env);
    this.pendingByBoundaryId.set(input.boundarySessionId, {
      agentId,
      appDataDir,
      cwd: input.cwd,
    });
    const conversationId = extractConversationIdFromPersistence(input.persistence);
    if (conversationId) {
      this.bind({
        agentId,
        conversationId,
        appDataDir,
        cwd: input.cwd,
        boundarySessionId: input.boundarySessionId,
      });
    }
  }

  noteSessionOpened(input: {
    boundarySessionId: string;
    persistence?: unknown;
    cwd?: string;
  }): AntigravitySessionBinding | null {
    const pending = this.pendingByBoundaryId.get(input.boundarySessionId);
    const existing = this.byBoundaryId.get(input.boundarySessionId);
    const conversationId =
      extractConversationIdFromPersistence(input.persistence) ?? existing?.conversationId ?? null;
    if (!conversationId) return null;
    const agentId = pending?.agentId ?? existing?.agentId;
    if (!agentId) return null;
    const binding: AntigravitySessionBinding = {
      agentId,
      conversationId,
      appDataDir: pending?.appDataDir ?? existing?.appDataDir ?? resolveAntigravityAppDataDir(),
      cwd: input.cwd ?? pending?.cwd ?? existing?.cwd ?? "",
      boundarySessionId: input.boundarySessionId,
    };
    this.bind(binding);
    return binding;
  }

  noteSessionClosed(boundarySessionId: string): void {
    this.pendingByBoundaryId.delete(boundarySessionId);
    this.byBoundaryId.delete(boundarySessionId);
  }

  getByBoundaryId(boundarySessionId: string): AntigravitySessionBinding | null {
    return this.byBoundaryId.get(boundarySessionId) ?? null;
  }

  getByAgentId(agentId: string): AntigravitySessionBinding | null {
    return this.byAgentId.get(agentId) ?? null;
  }

  bind(binding: AntigravitySessionBinding): void {
    const prev = this.byAgentId.get(binding.agentId);
    this.byAgentId.set(binding.agentId, binding);
    if (binding.boundarySessionId) {
      this.byBoundaryId.set(binding.boundarySessionId, binding);
    }
    if (
      !prev ||
      prev.conversationId !== binding.conversationId ||
      prev.appDataDir !== binding.appDataDir
    ) {
      const listeners = this.bindingListeners.get(binding.agentId);
      if (listeners) {
        for (const listener of listeners) listener(binding);
      }
    }
  }

  subscribeBinding(
    agentId: string,
    listener: (binding: AntigravitySessionBinding) => void,
  ): () => void {
    let set = this.bindingListeners.get(agentId);
    if (!set) {
      set = new Set();
      this.bindingListeners.set(agentId, set);
    }
    set.add(listener);
    return () => {
      const current = this.bindingListeners.get(agentId);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) this.bindingListeners.delete(agentId);
    };
  }

  recordArtifactHint(
    boundarySessionId: string,
    hint: Omit<RuntimeArtifactHint, "recordedAt">,
  ): void {
    const binding = this.byBoundaryId.get(boundarySessionId);
    const key = binding?.conversationId ?? boundarySessionId;
    let map = this.artifactHints.get(key);
    if (!map) {
      map = new Map();
      this.artifactHints.set(key, map);
    }
    const normalizedPath = path.resolve(hint.path);
    map.set(normalizedPath, {
      ...hint,
      path: normalizedPath,
      recordedAt: new Date().toISOString(),
    });
    this.notifyArtifactHintListeners(key);
  }

  clearArtifactFeedback(conversationId: string, fileName: string): void {
    const map = this.artifactHints.get(conversationId);
    if (!map) return;
    let changed = false;
    for (const [key, hint] of map.entries()) {
      if (path.basename(hint.path) === fileName && hint.requestFeedback) {
        map.set(key, { ...hint, requestFeedback: false });
        changed = true;
      }
    }
    if (changed) {
      this.notifyArtifactHintListeners(conversationId);
    }
  }

  getArtifactHints(conversationId: string): ReadonlyMap<string, RuntimeArtifactHint> {
    return this.artifactHints.get(conversationId) ?? new Map();
  }

  subscribeArtifactHints(conversationId: string, listener: () => void): () => void {
    let set = this.artifactHintListeners.get(conversationId);
    if (!set) {
      set = new Set();
      this.artifactHintListeners.set(conversationId, set);
    }
    set.add(listener);
    return () => {
      const current = this.artifactHintListeners.get(conversationId);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) this.artifactHintListeners.delete(conversationId);
    };
  }

  /**
   * Resolves an Antigravity session binding even for idle/historical sessions that have not been
   * opened in this daemon process yet, by reading Paseo's persisted agent metadata on disk.
   */
  async resolveAgentBinding(agentId: string): Promise<AntigravitySessionBinding | null> {
    const live = this.byAgentId.get(agentId);
    if (live) return live;
    const disk = await this.readBindingFromPaseoDisk(agentId);
    if (disk) {
      this.bind(disk);
      return disk;
    }
    return null;
  }

  private notifyArtifactHintListeners(conversationId: string): void {
    const listeners = this.artifactHintListeners.get(conversationId);
    if (!listeners) return;
    for (const listener of listeners) listener();
  }

  private async readBindingFromPaseoDisk(
    agentId: string,
  ): Promise<AntigravitySessionBinding | null> {
    const agentsRoot = path.join(this.paseoHomeResolver(), "agents");
    let namespaces: string[];
    try {
      namespaces = await readdir(agentsRoot);
    } catch {
      return null;
    }
    for (const dirName of namespaces) {
      const candidate = path.join(agentsRoot, dirName, `${agentId}.json`);
      let raw: string;
      try {
        raw = await readFile(candidate, "utf8");
      } catch {
        continue;
      }
      try {
        const parsed = JSON.parse(raw) as Record<string, unknown>;
        if (parsed.provider !== "antigravity") return null;
        const conversationId =
          extractConversationIdFromPersistence(parsed.persistence) ??
          extractConversationIdFromPersistence(parsed.runtimeInfo);
        if (!conversationId) return null;
        return {
          agentId,
          conversationId,
          appDataDir: resolveAntigravityAppDataDir(process.env),
          cwd: typeof parsed.cwd === "string" ? parsed.cwd : "",
        };
      } catch {
        return null;
      }
    }
    return null;
  }
}

function resolveDefaultPaseoHome(): string {
  const configured = process.env.PASEO_HOME?.trim();
  if (configured) return path.resolve(configured);
  return path.join(homedir(), ".paseo");
}
