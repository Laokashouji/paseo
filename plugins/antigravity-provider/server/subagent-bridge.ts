import { isSafeSessionId } from "./subagent-transcript.js";
import { existsSync } from "node:fs";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type { ProviderEvent, ProviderTimelineItem } from "@getpaseo/plugin/server/provider";
import { watchDirectoryWithPromotion } from "./dir-watcher.js";
import { resolveBrainDir } from "./session-registry.js";
import {
  extractToolCallNames,
  isSwarmWaitParkedResult,
  isWakeupTranscriptRecord,
  parseTranscriptLine,
} from "./swarm-watcher.js";

const DEBOUNCE_MS = 120;

export interface SubagentRecord {
  conversationId: string;
  role: string;
  typeName: string;
  state: string;
  cwd: string;
  toolCallId?: string;
}

interface PendingSwarmWait {
  remaining: number;
  waitOffset: number;
  seen: number;
  waitDone: boolean;
}

interface TrackedChild {
  record: SubagentRecord;
  boundaryId: string;
  conversationId: string;
  turnSeq: number;
  turnId: string;
  turnActive: boolean;
  terminated: boolean;
  emittedSteps: number;
  pendingSwarmWait: PendingSwarmWait | null;
  transcriptWatcher: { promote: () => void; stop: () => void } | null;
}

/**
 * Watches `<appData>/brain/<conversationId>/.system_generated/subagents/*.json` and tails each
 * child session's `transcript.jsonl`, emitting Paseo native child session events (`session.opened`
 * with `parentSessionId` + `timeline.item` + `session.turn`) so `/boost`, `invoke_subagent`, and
 * Swarm workers appear inside Paseo's native subagent track with accurate live/idle states.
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
      emit: (event: ProviderEvent, record: SubagentRecord) => void;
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
      child.pendingSwarmWait = null;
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
      if (this.closed) return;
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
      record,
      boundaryId,
      conversationId: record.conversationId,
      turnSeq: 1,
      turnId,
      turnActive: true,
      terminated: false,
      emittedSteps: 0,
      pendingSwarmWait: null,
      transcriptWatcher: null,
    };
    this.children.set(record.conversationId, tracked);

    this.input.emit(
      {
        type: "session.opened",
        sessionId: boundaryId,
        parentSessionId: this.input.parentBoundarySessionId,
        ...(toolCallId ? { toolCallId } : {}),
        capabilities: [],
        restoration: "parent",
        title: record.role || record.typeName || "Subagent",
        description: record.typeName ? `Antigravity ${record.typeName} subagent` : undefined,
        cwd: record.cwd || this.input.cwd,
      },
      tracked.record,
    );
    this.input.emit(
      {
        type: "session.ready",
        sessionId: boundaryId,
      },
      tracked.record,
    );
    this.input.emit(
      {
        type: "session.turn",
        sessionId: boundaryId,
        turnId,
        state: "started",
      },
      tracked.record,
    );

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

  private emitTurnStarted(tracked: TrackedChild): void {
    tracked.turnSeq += 1;
    tracked.turnId = `agy-subagent-turn:${tracked.conversationId}:${tracked.turnSeq}`;
    tracked.turnActive = true;
    this.input.emit(
      {
        type: "session.turn",
        sessionId: tracked.boundaryId,
        turnId: tracked.turnId,
        state: "started",
      },
      tracked.record,
    );
  }

  private emitTurnCompleted(tracked: TrackedChild): void {
    tracked.turnActive = false;
    this.input.emit(
      {
        type: "session.turn",
        sessionId: tracked.boundaryId,
        turnId: tracked.turnId,
        state: "completed",
      },
      tracked.record,
    );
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

    const isInitialReplay = tracked.emittedSteps === 0;
    const freshLines = lines.slice(tracked.emittedSteps);
    tracked.emittedSteps = lines.length;

    let desiredTurnActive = tracked.turnActive;
    for (const line of freshLines) {
      const rawRecord = safeParseJsonRecord(line);
      if (rawRecord) {
        desiredTurnActive = this.handlePreStepTurnWake(
          tracked,
          rawRecord,
          desiredTurnActive,
          isInitialReplay,
        );
      }

      const step = parseTranscriptLine(line);
      if (step) {
        const item = toChildTimelineItem(tracked.conversationId, step);
        if (item) {
          this.input.emit(
            {
              type: "timeline.item",
              sessionId: tracked.boundaryId,
              item,
              ...(step.createdAt ? { timestamp: step.createdAt } : {}),
            },
            tracked.record,
          );
        }
      }

      if (rawRecord) {
        desiredTurnActive = this.handlePostStepTurnIdle(
          tracked,
          rawRecord,
          desiredTurnActive,
          isInitialReplay,
        );
      }
    }

    // During initial attach/replay of an existing transcript, avoid emitting dozens of historical
    // started/completed pairs; settle once into the final idle state if the child is currently parked.
    if (isInitialReplay && !desiredTurnActive && tracked.turnActive) {
      this.emitTurnCompleted(tracked);
    }
  }

  private handlePreStepTurnWake(
    tracked: TrackedChild,
    rawRecord: Record<string, unknown>,
    desiredTurnActive: boolean,
    isInitialReplay: boolean,
  ): boolean {
    const rawType = typeof rawRecord.type === "string" ? rawRecord.type : "";
    const wakesTurn = isWakeupTranscriptRecord(rawRecord) || rawType === "PLANNER_RESPONSE";
    if (!wakesTurn) return desiredTurnActive;

    tracked.pendingSwarmWait = null;
    if (desiredTurnActive || tracked.terminated) return desiredTurnActive;

    if (!isInitialReplay) {
      this.emitTurnStarted(tracked);
    }
    return true;
  }

  private handlePostStepTurnIdle(
    tracked: TrackedChild,
    rawRecord: Record<string, unknown>,
    desiredTurnActive: boolean,
    isInitialReplay: boolean,
  ): boolean {
    const rawType = typeof rawRecord.type === "string" ? rawRecord.type : "";
    if (rawType === "PLANNER_RESPONSE") {
      const toolNames = extractToolCallNames(rawRecord.tool_calls);
      // Normal subagents finish a turn with a DONE PLANNER_RESPONSE containing no tool_calls.
      if (rawRecord.status === "DONE" && toolNames.length === 0) {
        if (!isInitialReplay && tracked.turnActive) {
          this.emitTurnCompleted(tracked);
        }
        return false;
      }
      // Swarm workers park by calling `swarm_wait` (possibly batched with `post_message`).
      const waitOffset = toolNames.indexOf("swarm_wait");
      if (waitOffset >= 0) {
        tracked.pendingSwarmWait = {
          remaining: toolNames.length,
          waitOffset,
          seen: 0,
          waitDone: false,
        };
      }
      return desiredTurnActive;
    }

    if (rawType === "GENERIC" && tracked.pendingSwarmWait !== null) {
      const batch = tracked.pendingSwarmWait;
      if (batch.seen === batch.waitOffset && isSwarmWaitParkedResult(rawRecord)) {
        batch.waitDone = true;
      }
      batch.seen += 1;
      batch.remaining -= 1;
      if (batch.remaining <= 0) {
        const parked = batch.waitDone;
        tracked.pendingSwarmWait = null;
        if (parked) {
          if (!isInitialReplay && tracked.turnActive) {
            this.emitTurnCompleted(tracked);
          }
          return false;
        }
      }
    }

    return desiredTurnActive;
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
    tracked.pendingSwarmWait = null;
    if (!tracked.turnActive) return;
    tracked.turnActive = false;
    let turnState: "completed" | "failed" | "canceled" = "completed";
    if (upper.includes("FAILED")) {
      turnState = "failed";
    } else if (upper.includes("KILLED") || upper.includes("STOPPED")) {
      turnState = "canceled";
    }
    this.input.emit(
      {
        type: "session.turn",
        sessionId: tracked.boundaryId,
        turnId: tracked.turnId,
        state: turnState,
      },
      tracked.record,
    );
  }

  private async readSubagentFile(filePath: string): Promise<SubagentRecord | null> {
    try {
      const raw = await readFile(filePath, "utf8");
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      const conversationId =
        typeof parsed.conversationId === "string" && parsed.conversationId.trim()
          ? parsed.conversationId.trim()
          : "";
      if (!isSafeSessionId(conversationId)) return null;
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
