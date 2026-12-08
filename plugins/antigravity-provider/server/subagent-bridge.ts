import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { ProviderEvent, ProviderTimelineItem } from "@getpaseo/plugin/server/provider";
import { watchDirectoryWithPromotion } from "./dir-watcher.js";
import { resolveBrainDir } from "./session-registry.js";
import { parseTranscriptLine } from "./swarm-watcher.js";

const DEBOUNCE_MS = 120;

interface SubagentRecord {
  conversationId: string;
  role: string;
  typeName: string;
  state: string;
  cwd: string;
  toolCallId?: string;
}

interface TrackedChild {
  boundaryId: string;
  conversationId: string;
  turnSeq: number;
  turnId: string;
  turnActive: boolean;
  terminated: boolean;
  emittedSteps: number;
  transcriptWatcher: { promote: () => void; stop: () => void } | null;
}

/**
 * Watches `<appData>/brain/<conversationId>/.system_generated/subagents/*.json` and tails each
 * child session's `transcript.jsonl`, emitting Paseo native child session events (`session.opened`
 * with `parentSessionId` + `timeline.item` + `session.turn`) so `/boost` and `invoke_subagent`
 * workers appear inside Paseo's native subagent track.
 */
export class AntigravitySubagentBridge {
  private readonly children = new Map<string, TrackedChild>();
  private readonly toolCallIdsByRole = new Map<string, string>();
  private watcher: { promote: () => void; stop: () => void } | null = null;
  private closed = false;

  constructor(
    private readonly input: {
      parentBoundarySessionId: string;
      conversationId: string;
      appDataDir: string;
      cwd: string;
      emit: (event: ProviderEvent) => void;
    },
  ) {}

  noteParentToolCall(toolCallId: string, role?: string): void {
    const key = role?.trim().toLowerCase() || "__latest__";
    this.toolCallIdsByRole.set(key, toolCallId);
    this.toolCallIdsByRole.set("__latest__", toolCallId);
  }

  start(): void {
    if (this.closed) return;
    const brainDir = resolveBrainDir(this.input.appDataDir, this.input.conversationId);
    const sysDir = path.join(brainDir, ".system_generated");
    this.watcher = watchDirectoryWithPromotion({
      candidates: [this.subagentsDir, sysDir, brainDir],
      debounceMs: DEBOUNCE_MS,
      onChange: () => {
        void this.scanSubagents();
      },
    });
    void this.scanSubagents();
  }

  closeChild(boundaryId: string): void {
    for (const [convId, child] of this.children.entries()) {
      if (child.boundaryId !== boundaryId) continue;
      child.transcriptWatcher?.stop();
      child.transcriptWatcher = null;
      child.terminated = true;
      child.turnActive = false;
      this.children.delete(convId);
      break;
    }
  }

  stop(): void {
    this.closed = true;
    this.watcher?.stop();
    this.watcher = null;
    for (const child of this.children.values()) {
      child.transcriptWatcher?.stop();
      child.transcriptWatcher = null;
    }
    this.children.clear();
  }

  private get subagentsDir(): string {
    return path.join(
      resolveBrainDir(this.input.appDataDir, this.input.conversationId),
      ".system_generated",
      "subagents",
    );
  }

  private async scanSubagents(): Promise<void> {
    if (this.closed || !existsSync(this.subagentsDir)) return;
    let files: string[];
    try {
      files = (await readdir(this.subagentsDir)).filter((name) => name.endsWith(".json"));
    } catch {
      return;
    }

    for (const fileName of files) {
      if (this.closed) return;
      const record = await this.readSubagentFile(path.join(this.subagentsDir, fileName));
      if (!record) continue;

      let tracked = this.children.get(record.conversationId);
      if (!tracked) {
        tracked = this.openChild(record);
      }
      await this.syncChildTranscript(tracked);
      this.updateChildLifecycle(tracked, record.state);
    }
  }

  private openChild(record: SubagentRecord): TrackedChild {
    const boundaryId = `agy-subagent:${record.conversationId}`;
    const turnId = `agy-subagent-turn:${record.conversationId}`;
    const toolCallId =
      record.toolCallId ??
      this.toolCallIdsByRole.get(record.role.toLowerCase()) ??
      this.toolCallIdsByRole.get("__latest__");

    const tracked: TrackedChild = {
      boundaryId,
      conversationId: record.conversationId,
      turnSeq: 1,
      turnId,
      turnActive: true,
      terminated: false,
      emittedSteps: 0,
      transcriptWatcher: null,
    };
    this.children.set(record.conversationId, tracked);

    this.input.emit({
      type: "session.opened",
      sessionId: boundaryId,
      parentSessionId: this.input.parentBoundarySessionId,
      ...(toolCallId ? { toolCallId } : {}),
      capabilities: [],
      restoration: "parent",
      title: record.role || record.typeName || "Subagent",
      description: record.typeName ? `Antigravity ${record.typeName} subagent` : undefined,
      cwd: record.cwd || this.input.cwd,
    });
    this.input.emit({
      type: "session.ready",
      sessionId: boundaryId,
    });
    this.input.emit({
      type: "session.turn",
      sessionId: boundaryId,
      turnId,
      state: "started",
    });

    const childBrain = resolveBrainDir(this.input.appDataDir, tracked.conversationId);
    const logsDir = path.join(childBrain, ".system_generated", "logs");
    const sysDir = path.join(childBrain, ".system_generated");
    tracked.transcriptWatcher = watchDirectoryWithPromotion({
      candidates: [logsDir, sysDir, childBrain],
      debounceMs: DEBOUNCE_MS,
      onChange: () => {
        void this.syncChildTranscript(tracked);
      },
    });
    return tracked;
  }

  private async syncChildTranscript(tracked: TrackedChild): Promise<void> {
    if (this.closed) return;
    tracked.transcriptWatcher?.promote();
    const transcriptPath = path.join(
      resolveBrainDir(this.input.appDataDir, tracked.conversationId),
      ".system_generated",
      "logs",
      "transcript.jsonl",
    );
    let raw: string;
    try {
      raw = await readFile(transcriptPath, "utf8");
    } catch {
      return;
    }
    const lines = raw.split("\n").filter((line) => line.trim().length > 0);
    if (lines.length <= tracked.emittedSteps) return;

    const freshLines = lines.slice(tracked.emittedSteps);
    tracked.emittedSteps = lines.length;

    for (const line of freshLines) {
      const rawRecord = safeParseJsonRecord(line);
      const rawType = typeof rawRecord?.type === "string" ? rawRecord.type : "";
      if (rawType === "USER_INPUT" && !tracked.turnActive && !tracked.terminated) {
        tracked.turnSeq += 1;
        tracked.turnId = `agy-subagent-turn:${tracked.conversationId}:${tracked.turnSeq}`;
        tracked.turnActive = true;
        this.input.emit({
          type: "session.turn",
          sessionId: tracked.boundaryId,
          turnId: tracked.turnId,
          state: "started",
        });
      }

      const step = parseTranscriptLine(line);
      if (step) {
        const item = toChildTimelineItem(tracked.conversationId, step);
        if (item) {
          this.input.emit({
            type: "timeline.item",
            sessionId: tracked.boundaryId,
            item,
            ...(step.createdAt ? { timestamp: step.createdAt } : {}),
          });
        }
      }

      // Antigravity subagents remain SUBAGENT_STATE_ALIVE after finishing a turn so the parent can
      // message them again; a DONE PLANNER_RESPONSE without tool_calls marks the turn idle.
      if (
        rawRecord &&
        rawType === "PLANNER_RESPONSE" &&
        rawRecord.status === "DONE" &&
        !hasToolCalls(rawRecord) &&
        tracked.turnActive
      ) {
        tracked.turnActive = false;
        this.input.emit({
          type: "session.turn",
          sessionId: tracked.boundaryId,
          turnId: tracked.turnId,
          state: "completed",
        });
      }
    }
  }

  private updateChildLifecycle(tracked: TrackedChild, rawState: string): void {
    if (tracked.terminated) return;
    const upper = rawState.toUpperCase();
    const isTerminal =
      upper.includes("DONE") ||
      upper.includes("COMPLETED") ||
      upper.includes("TERMINATED") ||
      upper.includes("KILLED") ||
      upper.includes("FAILED") ||
      upper.includes("STOPPED");
    if (!isTerminal) return;

    tracked.terminated = true;
    if (!tracked.turnActive) return;
    tracked.turnActive = false;
    let turnState: "completed" | "failed" | "canceled" = "completed";
    if (upper.includes("FAILED")) {
      turnState = "failed";
    } else if (upper.includes("KILLED") || upper.includes("STOPPED")) {
      turnState = "canceled";
    }
    this.input.emit({
      type: "session.turn",
      sessionId: tracked.boundaryId,
      turnId: tracked.turnId,
      state: turnState,
    });
  }

  private async readSubagentFile(filePath: string): Promise<SubagentRecord | null> {
    try {
      const raw = await readFile(filePath, "utf8");
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const conversationId =
        typeof parsed.conversationId === "string" && parsed.conversationId.trim()
          ? parsed.conversationId.trim()
          : "";
      if (!conversationId) return null;
      const descriptor =
        parsed.subagentDescriptor &&
        typeof parsed.subagentDescriptor === "object" &&
        !Array.isArray(parsed.subagentDescriptor)
          ? (parsed.subagentDescriptor as Record<string, unknown>)
          : null;
      const role = typeof descriptor?.role === "string" ? descriptor.role.trim() : "";
      const typeName =
        typeof descriptor?.typeName === "string" ? descriptor.typeName.trim() : "subagent";
      const state = typeof parsed.state === "string" ? parsed.state : "SUBAGENT_STATE_ALIVE";
      const uris = Array.isArray(parsed.workspaceUris) ? parsed.workspaceUris : [];
      const firstUri = uris.find(
        (u): u is string => typeof u === "string" && u.startsWith("file://"),
      );
      const cwd = firstUri ? decodeURIComponent(firstUri.slice("file://".length)) : this.input.cwd;
      return { conversationId, role, typeName, state, cwd };
    } catch {
      return null;
    }
  }
}

function toChildTimelineItem(
  conversationId: string,
  step: NonNullable<ReturnType<typeof parseTranscriptLine>>,
): ProviderTimelineItem | null {
  const id = `agy-child:${conversationId}:${step.stepIndex}`;
  if (step.kind === "assistant") {
    if (step.title === "Thinking") {
      return { type: "reasoning", id, text: step.summary };
    }
    return { type: "assistant_message", id, text: step.summary };
  }
  if (step.kind === "tool") {
    const base = {
      type: "tool_call" as const,
      id,
      callId: id,
      name: step.title,
      detail: {
        type: "plain_text" as const,
        label: step.title,
        text: step.summary,
        icon: "wrench" as const,
      },
    };
    if (step.status === "ERROR") {
      return { ...base, status: "failed", error: { message: step.summary } };
    }
    return { ...base, status: "completed", error: null };
  }
  if (step.kind === "user") {
    return { type: "user_message", id, text: step.summary };
  }
  return null;
}

function safeParseJsonRecord(line: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(line);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function hasToolCalls(record: Record<string, unknown>): boolean {
  return Array.isArray(record.tool_calls) && record.tool_calls.length > 0;
}
