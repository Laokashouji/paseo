import { existsSync } from "node:fs";
import { open, readFile, stat } from "node:fs/promises";
import path from "node:path";
import type {
  SwarmEdge,
  SwarmMember,
  SwarmMemberState,
  SwarmPlan,
  SwarmPost,
  SwarmSnapshot,
  WorkerTranscriptStep,
} from "../shared/contracts.js";
import { watchDirectoryWithPromotion } from "./dir-watcher.js";
import { isUuidLike, resolveBrainDir } from "./session-registry.js";
import {
  deriveSwarmChannels,
  extractChannelMentions,
  findActiveNarratorConversationId,
  readSwarmNarratorView,
  resolveNarratorViewDir,
} from "./swarm-view.js";

const MENTION_PATTERN = /(^|[^\p{L}\p{N}_-])@([a-z0-9][a-z0-9_-]{0,23})(?![\p{L}\p{N}_-])/giu;
const LEADING_MENTION_PREFIX = /^(?:\s*@[a-z0-9][a-z0-9_-]{0,23}(?![\p{L}\p{N}_-]))+/iu;
const SUPPORT_ROLE_NAME = /^(?:narrator|monitor)(?:-\d+)?$/i;
const MAX_BOARD_POSTS = 300;
const DEBOUNCE_MS = 120;
const TRANSCRIPT_TAIL_BYTES = 24 * 1024;

export interface ExtractMentionsOptions {
  knownNames?: ReadonlySet<string>;
  selfAgent?: string;
  leadingOnly?: boolean;
}

interface WorkerLiveSummary {
  state: "working" | "waiting" | null;
  stepCount: number | null;
  activity: string | null;
}

export function emptySwarmSnapshot(agentId: string, conversationId: string | null): SwarmSnapshot {
  return {
    agentId,
    conversationId,
    active: false,
    title: null,
    plan: null,
    view: null,
    channels: [],
    members: [],
    posts: [],
    edges: [],
    totalPosts: 0,
    updatedAt: null,
  };
}

function buildAllowedMentionTargets(knownNames: ReadonlySet<string>): ReadonlySet<string> {
  const allowed = new Set<string>(["all"]);
  for (const name of knownNames) {
    const lower = name.toLowerCase();
    allowed.add(lower);
    const groupMatch = /^(.+)-\d+$/.exec(lower);
    if (groupMatch?.[1]) allowed.add(groupMatch[1]);
  }
  return allowed;
}

function scanMentions(
  source: string,
  selfLower: string | null,
  allowed: ReadonlySet<string> | null,
): string[] {
  const mentions: string[] = [];
  const seen = new Set<string>();
  for (const match of source.matchAll(MENTION_PATTERN)) {
    const raw = match[2]?.toLowerCase();
    if (!raw || seen.has(raw)) continue;
    if (selfLower && raw === selfLower) continue;
    if (allowed && !allowed.has(raw)) continue;
    seen.add(raw);
    mentions.push(raw);
  }
  return mentions;
}

export function extractMentions(text: string, options?: ExtractMentionsOptions): string[] {
  const selfLower = options?.selfAgent?.trim().toLowerCase() || null;
  const allowed =
    options?.knownNames && options.knownNames.size > 0
      ? buildAllowedMentionTargets(options.knownNames)
      : null;

  if (options?.leadingOnly) {
    const leadingChunk = LEADING_MENTION_PREFIX.exec(text)?.[0];
    if (leadingChunk) {
      const leadingMentions = scanMentions(leadingChunk, selfLower, allowed);
      if (leadingMentions.length > 0) return leadingMentions;
    }
  }
  return scanMentions(text, selfLower, allowed);
}

function summarizeBoardPosts(allPosts: readonly SwarmPost[]) {
  let boardHead = 0;
  let nonControlCount = 0;
  const latestPostByAgent = new Map<string, SwarmPost>();
  for (const post of allPosts) {
    if (post.isControl) continue;
    nonControlCount += 1;
    if (post.seq > boardHead) boardHead = post.seq;
    latestPostByAgent.set(post.agent, post);
  }
  return { boardHead, nonControlCount, latestPostByAgent };
}

function buildSwarmMtimeCandidates(swarmDir: string, viewDir: string | null): string[] {
  const candidates = [
    path.join(swarmDir, "board.jsonl"),
    path.join(swarmDir, "members.json"),
    path.join(swarmDir, "plan.json"),
  ];
  if (viewDir) {
    candidates.push(path.join(viewDir, "view.json"), path.join(viewDir, "view.html"));
  }
  return candidates;
}

function resolveSwarmTitle(
  rawRoster: { title: string | null } | null,
  view: SwarmSnapshot["view"],
  plan: SwarmPlan | null,
): string | null {
  if (rawRoster?.title) return rawRoster.title;
  if (view?.goal?.title) return view.goal.title;
  return plan?.goalTitle ?? null;
}

export async function readSwarmSnapshot(input: {
  agentId: string;
  conversationId: string;
  appDataDir: string;
}): Promise<SwarmSnapshot> {
  const swarmDir = path.join(
    resolveBrainDir(input.appDataDir, input.conversationId),
    ".system_generated",
    "swarm",
  );
  if (!existsSync(swarmDir)) {
    return emptySwarmSnapshot(input.agentId, input.conversationId);
  }

  const [membersRaw, boardRaw, planRaw] = await Promise.all([
    readOptionalText(path.join(swarmDir, "members.json")),
    readOptionalText(path.join(swarmDir, "board.jsonl")),
    readOptionalText(path.join(swarmDir, "plan.json")),
  ]);

  if (membersRaw === null && boardRaw === null && planRaw === null) {
    return emptySwarmSnapshot(input.agentId, input.conversationId);
  }

  const plan = planRaw ? parseSwarmPlan(planRaw) : null;
  const rawRoster = membersRaw ? parseRawRoster(membersRaw) : null;
  const rosterMembers = rawRoster?.members ?? {};
  const knownNames = new Set(Object.keys(rosterMembers).map((name) => name.toLowerCase()));
  const { posts: allPosts, rawRecords: rawBoardLines } = boardRaw
    ? parseBoardPosts(boardRaw, knownNames)
    : { posts: [], rawRecords: [] };
  const channels = deriveSwarmChannels(rawBoardLines, allPosts);
  const { boardHead, nonControlCount, latestPostByAgent } = summarizeBoardPosts(allPosts);

  const narratorConvId = findActiveNarratorConversationId(rosterMembers);
  const { view, viewDir } = await readSwarmNarratorView({
    appDataDir: input.appDataDir,
    swarmDir,
    narratorConversationId: narratorConvId,
  });

  const members = rawRoster
    ? await resolveMembers(rosterMembers, {
        appDataDir: input.appDataDir,
        plan,
        narratorNow: view?.now ?? null,
        latestPostByAgent,
        boardHead,
      })
    : [];
  const title = resolveSwarmTitle(rawRoster, view, plan);
  const edges = buildMentionEdges(allPosts, members);
  const posts = allPosts.length > MAX_BOARD_POSTS ? allPosts.slice(-MAX_BOARD_POSTS) : allPosts;
  const updatedAt = await resolveLatestMtimeIso(buildSwarmMtimeCandidates(swarmDir, viewDir));

  return {
    agentId: input.agentId,
    conversationId: input.conversationId,
    active: true,
    title,
    plan,
    view,
    channels,
    members,
    posts,
    edges,
    totalPosts: nonControlCount,
    updatedAt,
  };
}

/**
 * Watches a session's `.system_generated/swarm/` directory purely via event-driven `fs.watch`.
 * When `swarm/` has not been created yet, mounts on the nearest existing ancestor directory and
 * promotes automatically as soon as `swarm/` appears.
 */
export function watchSwarmDirectory(input: {
  agentId: string;
  conversationId: string;
  appDataDir: string;
  onSnapshot: (snapshot: SwarmSnapshot) => void;
}): () => void {
  const brainDir = resolveBrainDir(input.appDataDir, input.conversationId);
  const sysDir = path.join(brainDir, ".system_generated");
  const swarmDir = path.join(sysDir, "swarm");
  const brainRoot = path.join(input.appDataDir, "brain");

  let closed = false;
  let lastSerialized = "";
  let watchedNarratorDir: string | null = null;
  let narratorWatcher: { promote: () => void; stop: () => void } | null = null;

  const ensureNarratorWatcher = (snapshot: SwarmSnapshot) => {
    const narrator = snapshot.members.find(
      (m) =>
        m.state !== "killed" &&
        m.conversationId &&
        (m.role?.toLowerCase() === "narrator" || /^narrator(?:-\d+)?$/i.test(m.name)),
    );
    const targetDir = resolveNarratorViewDir(input.appDataDir, narrator?.conversationId ?? null);
    if (targetDir === watchedNarratorDir) return;
    narratorWatcher?.stop();
    narratorWatcher = null;
    watchedNarratorDir = targetDir;
    if (!targetDir || closed) return;
    const narratorBrainDir = path.dirname(targetDir);
    narratorWatcher = watchDirectoryWithPromotion({
      candidates: [targetDir, narratorBrainDir, brainRoot],
      debounceMs: DEBOUNCE_MS,
      onChange: () => {
        void emitSnapshot();
      },
    });
  };

  const emitSnapshot = async () => {
    if (closed) return;
    try {
      const snapshot = await readSwarmSnapshot(input);
      if (closed) return;
      ensureNarratorWatcher(snapshot);
      const serialized = JSON.stringify(snapshot);
      if (serialized === lastSerialized) return;
      lastSerialized = serialized;
      input.onSnapshot(snapshot);
    } catch {
      // Transient partial writes resolve on the next fs event.
    }
  };

  const watcher = watchDirectoryWithPromotion({
    candidates: [swarmDir, sysDir, brainDir, brainRoot, input.appDataDir],
    debounceMs: DEBOUNCE_MS,
    onChange: () => {
      void emitSnapshot();
    },
  });

  void emitSnapshot();

  return () => {
    closed = true;
    narratorWatcher?.stop();
    narratorWatcher = null;
    watcher.stop();
  };
}

export async function readWorkerTranscript(input: {
  appDataDir: string;
  workerConversationId: string;
  limit?: number;
}): Promise<{
  workerConversationId: string;
  steps: WorkerTranscriptStep[];
  totalSteps: number;
}> {
  if (!isUuidLike(input.workerConversationId)) {
    throw new Error("Invalid worker conversation ID");
  }
  const transcriptPath = path.join(
    resolveBrainDir(input.appDataDir, input.workerConversationId),
    ".system_generated",
    "logs",
    "transcript.jsonl",
  );
  const raw = await readOptionalText(transcriptPath);
  if (!raw) {
    return { workerConversationId: input.workerConversationId, steps: [], totalSteps: 0 };
  }
  const limit = input.limit ?? 30;
  const allSteps: WorkerTranscriptStep[] = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parsed = parseTranscriptLine(trimmed);
    if (parsed) allSteps.push(parsed);
  }
  return {
    workerConversationId: input.workerConversationId,
    steps: allSteps.length > limit ? allSteps.slice(-limit) : allSteps,
    totalSteps: allSteps.length,
  };
}

export function parseTranscriptLine(line: string): WorkerTranscriptStep | null {
  try {
    const record = JSON.parse(line) as Record<string, unknown>;
    const meta = {
      stepIndex: typeof record.step_index === "number" ? record.step_index : 0,
      status: typeof record.status === "string" ? record.status : null,
      createdAt: typeof record.created_at === "string" ? record.created_at : null,
    };
    const rawType = typeof record.type === "string" ? record.type : "";
    if (rawType === "PLANNER_RESPONSE") return parsePlannerStep(record, meta);
    if (rawType === "USER_INPUT") return parseUserStep(record, meta);
    if (rawType === "GENERIC") return parseToolStep(record, meta);
    return parseSystemStep(record, rawType, meta);
  } catch {
    return null;
  }
}

interface TranscriptStepMeta {
  stepIndex: number;
  status: string | null;
  createdAt: string | null;
}

function parsePlannerStep(
  record: Record<string, unknown>,
  meta: TranscriptStepMeta,
): WorkerTranscriptStep | null {
  const content = readStr(record.content) ?? "";
  const thinking = readStr(record.thinking) ?? "";
  const summary = content || thinking;
  if (summary) {
    return {
      ...meta,
      kind: "assistant",
      title: content ? "Assistant" : "Thinking",
      summary: truncateText(summary, 500),
    };
  }
  const names = extractToolCallNames(record.tool_calls).slice(0, 4);
  if (names.length > 0) {
    return {
      ...meta,
      kind: "tool",
      title: names[0] ?? "Tool",
      summary: `调用工具：${names.join(", ")}`,
    };
  }
  return null;
}

function parseUserStep(
  record: Record<string, unknown>,
  meta: TranscriptStepMeta,
): WorkerTranscriptStep | null {
  const content = readStr(record.content) ?? readStr(record.text);
  if (!content) return null;
  return { ...meta, kind: "user", title: "Prompt", summary: truncateText(content, 400) };
}

function parseToolStep(
  record: Record<string, unknown>,
  meta: TranscriptStepMeta,
): WorkerTranscriptStep {
  const title = readStr(record.tool) ?? readStr(record.tool_name) ?? "Tool";
  const content = readStr(record.content) ?? "(no output)";
  return { ...meta, kind: "tool", title, summary: truncateText(content, 400) };
}

function parseSystemStep(
  record: Record<string, unknown>,
  rawType: string,
  meta: TranscriptStepMeta,
): WorkerTranscriptStep | null {
  const content = readStr(record.content);
  if (!content) return null;
  return {
    ...meta,
    kind: "system",
    title: rawType || "Event",
    summary: truncateText(content, 300),
  };
}

function resolvePostChannel(
  item: Record<string, unknown>,
  controlRec: Record<string, unknown> | null,
): string {
  const raw = readStr(item.channel) ?? (controlRec ? readStr(controlRec.channel) : null);
  return raw ? raw.toLowerCase() : "main";
}

function parseBoardPosts(
  raw: string,
  knownNames: ReadonlySet<string>,
): { posts: SwarmPost[]; rawRecords: Record<string, unknown>[] } {
  const posts: SwarmPost[] = [];
  const rawRecords: Record<string, unknown>[] = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const item = JSON.parse(trimmed) as Record<string, unknown>;
      rawRecords.push(item);
      const seq = typeof item.seq === "number" ? item.seq : posts.length + 1;
      const agent =
        typeof item.agent === "string" && item.agent.trim() ? item.agent.trim() : "unknown";
      const text = typeof item.text === "string" ? item.text : "";
      const time = typeof item.time === "string" ? item.time : null;
      const kind = readStr(item.kind);
      const controlRec = asRecord(item.control);
      const isControl = controlRec !== null;
      const channel = resolvePostChannel(item, controlRec);
      const channelMentions = isControl ? [] : extractChannelMentions(text);
      posts.push({
        seq,
        agent,
        mentions: isControl
          ? []
          : extractMentions(text, {
              knownNames,
              selfAgent: agent,
              leadingOnly: kind === "brief",
            }),
        text,
        time,
        kind,
        channel,
        ...(channelMentions.length > 0 ? { channelMentions } : {}),
        ...(isControl ? { isControl: true } : {}),
      });
    } catch {
      // Skip incomplete trailing line mid-write.
    }
  }
  return { posts, rawRecords };
}

function parseRawRoster(
  raw: string,
): { title: string | null; members: Record<string, Record<string, unknown>> } | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const title = readStr(parsed.title);
    const membersObj = asRecord(parsed.members);
    if (!membersObj) return { title, members: {} };
    const members: Record<string, Record<string, unknown>> = {};
    for (const [name, value] of Object.entries(membersObj)) {
      const entry = asRecord(value);
      if (entry) members[name] = entry;
    }
    return { title, members };
  } catch {
    return null;
  }
}

async function resolveMembers(
  rawMembers: Record<string, Record<string, unknown>>,
  context: {
    appDataDir: string;
    plan: SwarmPlan | null;
    narratorNow: Readonly<Record<string, string>> | null;
    latestPostByAgent: ReadonlyMap<string, SwarmPost>;
    boardHead: number;
  },
): Promise<SwarmMember[]> {
  const entries = Object.entries(rawMembers);
  const resolved = await Promise.all(
    entries.map(([name, entry]) => resolveSingleMember(name, entry, context)),
  );

  resolved.sort((left, right) => {
    if (left.name === "coordinator") return -1;
    if (right.name === "coordinator") return 1;
    if (Boolean(left.isSupportRole) !== Boolean(right.isSupportRole)) {
      return left.isSupportRole ? 1 : -1;
    }
    const diff = memberStateRank(left.state) - memberStateRank(right.state);
    return diff !== 0 ? diff : left.name.localeCompare(right.name);
  });
  return resolved;
}

function isSupportRoleMember(name: string, role: string | null): boolean {
  const lowerRole = role?.toLowerCase();
  if (lowerRole === "monitor" || lowerRole === "narrator") return true;
  return SUPPORT_ROLE_NAME.test(name);
}

interface ResolveMemberContext {
  appDataDir: string;
  plan: SwarmPlan | null;
  narratorNow: Readonly<Record<string, string>> | null;
  latestPostByAgent: ReadonlyMap<string, SwarmPost>;
  boardHead: number;
}

function computeMemberUnreadCount(entry: Record<string, unknown>, boardHead: number): number {
  const lastReadSeq = readNonNegInt(entry.last_read_seq ?? entry.lastReadSeq);
  if (lastReadSeq === null || boardHead <= lastReadSeq) return 0;
  return boardHead - lastReadSeq;
}

function resolveMemberLiveActivity(
  state: SwarmMemberState,
  liveSummary: WorkerLiveSummary | null,
): string | null {
  if (state !== "working" || !liveSummary) return null;
  return liveSummary.activity;
}

async function resolveSingleMember(
  name: string,
  entry: Record<string, unknown>,
  context: ResolveMemberContext,
): Promise<SwarmMember> {
  const conversationId = readStr(entry.conversation_id) ?? readStr(entry.conversationId);
  const liveSummary =
    conversationId && entry.killed !== true
      ? await readWorkerLiveSummary(context.appDataDir, conversationId)
      : null;
  const latestPost = context.latestPostByAgent.get(name) ?? null;
  const waitSince = readWaitSince(entry);
  const state = deriveMemberState(entry, waitSince, liveSummary?.state ?? null);
  const role = readStr(entry.role);
  return {
    name,
    conversationId,
    model: readStr(entry.model) ?? readStr(entry.applied_model),
    role,
    state,
    waitSince,
    lastPostSeq: latestPost ? latestPost.seq : null,
    lastPostPreview: latestPost ? truncateText(latestPost.text, 140) : null,
    taskSummary: context.plan?.tasks[name] ?? null,
    stepCount: liveSummary ? liveSummary.stepCount : null,
    activity: resolveMemberLiveActivity(state, liveSummary),
    unreadCount: computeMemberUnreadCount(entry, context.boardHead),
    isSupportRole: isSupportRoleMember(name, role),
    narratorNow: context.narratorNow ? (context.narratorNow[name] ?? null) : null,
  };
}

async function readWorkerLiveSummary(
  appDataDir: string,
  conversationId: string,
): Promise<WorkerLiveSummary | null> {
  if (!isUuidLike(conversationId)) return null;
  const transcriptPath = path.join(
    resolveBrainDir(appDataDir, conversationId),
    ".system_generated",
    "logs",
    "transcript.jsonl",
  );
  const tail = await readOptionalTailText(transcriptPath, TRANSCRIPT_TAIL_BYTES);
  if (!tail) return null;
  const records = parseJsonLines(tail);
  if (records.length === 0) return null;
  return summarizeTranscriptRecords(records);
}

function parseJsonLines(raw: string): Record<string, unknown>[] {
  const records: Record<string, unknown>[] = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed);
      const record = asRecord(parsed);
      if (record) records.push(record);
    } catch {
      // Tail slice may start mid-line or end mid-write; skip partial lines.
    }
  }
  return records;
}

export function summarizeTranscriptRecords(
  records: readonly Record<string, unknown>[],
): WorkerLiveSummary {
  const lastRecord = records.at(-1);
  const stepCount =
    lastRecord &&
    typeof lastRecord.step_index === "number" &&
    Number.isFinite(lastRecord.step_index)
      ? Math.max(0, Math.floor(lastRecord.step_index) + 1)
      : records.length;

  const state = deriveTranscriptRunState(records);
  const activity = state === "working" ? extractCurrentTurnActivity(records) : null;
  return { state, stepCount, activity };
}

const NON_WAKEUP_SYSTEM_MESSAGE_RE =
  /priority=MESSAGE_PRIORITY_LOW|All your subagents and background tasks have been stopped/i;
const SWARM_WAIT_PARK_BLOCKED_RE = /cannot park|park.?blocked|unread message/i;

export function isWakeupTranscriptRecord(record: Record<string, unknown>): boolean {
  const rawType = typeof record.type === "string" ? record.type : "";
  if (rawType === "USER_INPUT") return true;
  if (rawType !== "SYSTEM_MESSAGE") return false;
  const content = typeof record.content === "string" ? record.content : "";
  return !NON_WAKEUP_SYSTEM_MESSAGE_RE.test(content);
}

export function isSwarmWaitParkedResult(record: Record<string, unknown>): boolean {
  if (record.status !== "DONE") return false;
  const content = typeof record.content === "string" ? record.content : "";
  return !SWARM_WAIT_PARK_BLOCKED_RE.test(content);
}

function deriveTranscriptRunState(
  records: readonly Record<string, unknown>[],
): "working" | "waiting" | null {
  const lastPlannerIndex = findLastRecordIndex(records, "PLANNER_RESPONSE");
  if (lastPlannerIndex < 0) return null;

  const trailing = records.slice(lastPlannerIndex + 1);
  // A new prompt or wakeup envelope arrived after the last planner turn.
  if (trailing.some((step) => isWakeupTranscriptRecord(step))) {
    return "working";
  }

  const planner = records[lastPlannerIndex]!;
  const toolNames = extractToolCallNames(planner.tool_calls);
  if (toolNames.length === 0) {
    // Turn ended on a plain reply with no tool calls.
    return "waiting";
  }

  const waitIndex = toolNames.indexOf("swarm_wait");
  const genericTrailing = trailing.filter((step) => step.type === "GENERIC");
  const waitResult = waitIndex >= 0 ? genericTrailing[waitIndex] : undefined;
  const parkedBySwarmWait =
    waitIndex >= 0 &&
    genericTrailing.length >= toolNames.length &&
    waitResult !== undefined &&
    isSwarmWaitParkedResult(waitResult);
  return parkedBySwarmWait ? "waiting" : "working";
}

function extractCurrentTurnActivity(records: readonly Record<string, unknown>[]): string | null {
  for (let i = records.length - 1; i >= 0; i -= 1) {
    const step = records[i]!;
    if (step.type === "USER_INPUT") break;
    if (step.type !== "PLANNER_RESPONSE") continue;
    const toolNames = extractToolCallNames(step.tool_calls);
    if (toolNames.includes("swarm_wait")) break;
    const nonBoardTool = toolNames
      .toReversed()
      .find((name) => name !== "read_board" && name !== "post_message");
    if (nonBoardTool) return `执行 ${nonBoardTool}`;
    if (toolNames.length > 0) return `执行 ${toolNames.at(-1)}`;
    const heading = extractThinkingHeading(readStr(step.thinking));
    if (heading) return heading;
  }
  return null;
}

function extractThinkingHeading(thinking: string | null): string | null {
  if (!thinking) return null;
  const boldMatch = /\*\*([^*\n]{2,60})\*\*/.exec(thinking);
  if (boldMatch?.[1]) return boldMatch[1].trim();
  const firstLine = thinking
    .split("\n")
    .map((line) => line.replace(/^#+\s*/, "").trim())
    .find((line) => line.length > 0);
  return firstLine ? truncateText(firstLine, 60) : null;
}

function findLastRecordIndex(records: readonly Record<string, unknown>[], type: string): number {
  for (let i = records.length - 1; i >= 0; i -= 1) {
    if (records[i]?.type === type) return i;
  }
  return -1;
}

export function extractToolCallNames(rawToolCalls: unknown): string[] {
  if (!Array.isArray(rawToolCalls)) return [];
  const names: string[] = [];
  for (const tc of rawToolCalls) {
    const rec = asRecord(tc);
    const name = rec ? readStr(rec.name) : null;
    if (name) names.push(name);
  }
  return names;
}

function memberStateRank(state: SwarmMemberState): number {
  switch (state) {
    case "working":
      return 0;
    case "waiting":
      return 1;
    case "stopped":
      return 2;
    case "killed":
      return 3;
  }
}

function readWaitSince(entry: Record<string, unknown>): string | null {
  const raw = entry.wait_since ?? entry.waitSince;
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) {
    return `#${raw}`;
  }
  return readStr(raw);
}

function readNonNegInt(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : null;
}

export function deriveMemberState(
  entry: Record<string, unknown>,
  waitSince: string | null,
  transcriptState: "working" | "waiting" | null = null,
): SwarmMemberState {
  if (entry.killed === true) return "killed";
  const explicit = parseExplicitMemberState(entry);
  if (explicit) return explicit;
  if (transcriptState) return transcriptState;
  const wakeState = parseWakeModeState(entry);
  if (wakeState) return wakeState;
  if (waitSince) return "waiting";
  return "working";
}

function parseExplicitMemberState(entry: Record<string, unknown>): SwarmMemberState | null {
  const rawState = readStr(entry.state)?.toLowerCase();
  if (rawState === "working" || rawState === "active") return "working";
  if (rawState === "waiting" || rawState === "idle") return "waiting";
  if (rawState === "killed") return "killed";
  if (rawState === "stopped") return "stopped";
  const rawPhase = readStr(entry.phase)?.toLowerCase();
  if (rawPhase === "stopped") return "stopped";
  if (rawPhase === "killed") return "killed";
  return null;
}

function parseWakeModeState(entry: Record<string, unknown>): "working" | "waiting" | null {
  const wakeMode = readStr(entry.wake_mode ?? entry.wakeMode)?.toLowerCase();
  if (wakeMode === "working") return "working";
  if (wakeMode === "mentions" || wakeMode === "any" || wakeMode === "none") return "waiting";
  return null;
}

function parseSwarmPlan(raw: string): SwarmPlan | null {
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const goal = asRecord(parsed.goal);
    return {
      goalTitle: goal ? readStr(goal.title) : null,
      goalLine: goal ? readStr(goal.line) : null,
      tasks: parsePlanTasks(parsed.tasks),
      threads: parsePlanThreads(parsed.threads),
    };
  } catch {
    return null;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function parsePlanTasks(raw: unknown): Record<string, string> {
  const tasks: Record<string, string> = {};
  const record = asRecord(raw);
  if (!record) return tasks;
  for (const [key, value] of Object.entries(record)) {
    const text = readStr(value);
    if (text) tasks[key] = text;
  }
  return tasks;
}

function parsePlanThreads(raw: unknown): SwarmPlan["threads"] {
  if (!Array.isArray(raw)) return [];
  const threads: SwarmPlan["threads"] = [];
  for (const item of raw) {
    const entry = asRecord(item);
    if (!entry) continue;
    const id = readStr(entry.id) ?? `thread-${threads.length + 1}`;
    const title = readStr(entry.title) ?? id;
    const goal = readStr(entry.goal);
    const taskList = Array.isArray(entry.tasks)
      ? entry.tasks.filter(
          (name): name is string => typeof name === "string" && name.trim().length > 0,
        )
      : [];
    threads.push({ id, title, goal, tasks: taskList });
  }
  return threads;
}

function buildMentionEdges(
  posts: readonly SwarmPost[],
  members: readonly SwarmMember[],
): SwarmEdge[] {
  const knownNames = new Set(members.map((m) => m.name.toLowerCase()));
  const counts = new Map<string, SwarmEdge>();
  for (const post of posts) {
    const from = post.agent.toLowerCase();
    for (const mention of post.mentions) {
      if (mention === from) continue;
      if (mention !== "all" && knownNames.size > 0 && !knownNames.has(mention)) continue;
      const key = `${from}->${mention}`;
      const existing = counts.get(key);
      if (existing) existing.count += 1;
      else counts.set(key, { from: post.agent, to: mention, count: 1 });
    }
  }
  return [...counts.values()].sort((a, b) => b.count - a.count || a.from.localeCompare(b.from));
}

async function readOptionalText(filePath: string): Promise<string | null> {
  try {
    return await readFile(filePath, "utf8");
  } catch {
    return null;
  }
}

async function readOptionalTailText(filePath: string, maxBytes: number): Promise<string | null> {
  try {
    const info = await stat(filePath);
    if (info.size <= maxBytes) return await readFile(filePath, "utf8");
    const handle = await open(filePath, "r");
    try {
      const buf = Buffer.allocUnsafe(maxBytes);
      const { bytesRead } = await handle.read(buf, 0, maxBytes, info.size - maxBytes);
      return buf.subarray(0, bytesRead).toString("utf8");
    } finally {
      await handle.close();
    }
  } catch {
    return null;
  }
}

async function resolveLatestMtimeIso(paths: readonly string[]): Promise<string | null> {
  let latest = 0;
  for (const filePath of paths) {
    try {
      const info = await stat(filePath);
      if (info.mtimeMs > latest) latest = info.mtimeMs;
    } catch {
      // Optional file may not exist yet.
    }
  }
  return latest > 0 ? new Date(latest).toISOString() : null;
}

function readStr(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function truncateText(text: string, maxChars: number): string {
  const collapsed = text.replace(/\s+/g, " ").trim();
  return collapsed.length > maxChars ? `${collapsed.slice(0, maxChars - 1)}…` : collapsed;
}
