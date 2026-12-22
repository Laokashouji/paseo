import { readFile, realpath, stat } from "node:fs/promises";
import path from "node:path";
import type {
  SwarmChannel,
  SwarmNarratorAction,
  SwarmNarratorAttention,
  SwarmNarratorAttentionKind,
  SwarmNarratorRef,
  SwarmNarratorReelFrame,
  SwarmNarratorThread,
  SwarmNarratorView,
  SwarmNarratorWorkstream,
  SwarmNarratorWorkstreamState,
  SwarmPost,
} from "../shared/contracts.js";
import { isUuidLike, resolveBrainDir } from "./session-registry.js";

const VIEW_JSON_MAX_BYTES = 64 * 1024;
const VIEW_HTML_MAX_BYTES = 48 * 1024;
const MEDIA_MAX_BYTES = 8 * 1024 * 1024;

const REEL_IMAGE_EXT_MIME: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
};

const ATTENTION_KINDS: ReadonlySet<SwarmNarratorAttentionKind> = new Set([
  "decision",
  "failure",
  "review",
  "stuck",
  "quota",
  "error",
  "fyi",
]);

const ATTENTION_RANK: Readonly<Record<SwarmNarratorAttentionKind, number>> = {
  decision: 0,
  failure: 1,
  review: 2,
  stuck: 3,
  quota: 4,
  error: 5,
  fyi: 6,
};

const WORKSTREAM_STATES: ReadonlySet<SwarmNarratorWorkstreamState> = new Set([
  "queued",
  "active",
  "blocked",
  "review",
  "done",
  "failed",
]);

const CHANNEL_MENTION_RE = /(^|[^\p{L}\p{N}_-])@#([a-z][a-z0-9-]{0,23})(?![\p{L}\p{N}_-])/giu;

interface CachedViewEntry {
  mtimeMs: number;
  size: number;
  view: SwarmNarratorView;
}

const lastGoodViewCache = new Map<string, CachedViewEntry>();

export function extractChannelMentions(text: string): string[] {
  const result: string[] = [];
  const seen = new Set<string>();
  for (const match of text.matchAll(CHANNEL_MENTION_RE)) {
    const channel = match[2]?.toLowerCase();
    if (!channel || seen.has(channel)) continue;
    seen.add(channel);
    result.push(channel);
  }
  return result;
}

export function findActiveNarratorConversationId(
  rawMembers: Readonly<Record<string, Record<string, unknown>>>,
): string | null {
  const candidates: Array<{ name: string; convId: string; killed: boolean; suffix: number }> = [];
  for (const [name, entry] of Object.entries(rawMembers)) {
    const role = readStr(entry.role)?.toLowerCase();
    const match = /^narrator(?:-(\d+))?$/i.exec(name);
    if (role !== "narrator" && !match) continue;
    const convId = readStr(entry.conversation_id) ?? readStr(entry.conversationId);
    if (!convId || !isUuidLike(convId)) continue;
    candidates.push({
      name,
      convId,
      killed: entry.killed === true,
      suffix: match?.[1] ? Number(match[1]) : 0,
    });
  }
  if (candidates.length === 0) return null;
  // Newest non-killed narrator wins (highest suffix); otherwise newest killed one.
  candidates.sort(
    (a, b) =>
      Number(a.killed) - Number(b.killed) || b.suffix - a.suffix || a.name.localeCompare(b.name),
  );
  return candidates[0]!.convId;
}

export function resolveNarratorViewDir(
  appDataDir: string,
  narratorConversationId: string | null,
): string | null {
  if (!narratorConversationId || !isUuidLike(narratorConversationId)) return null;
  return path.join(resolveBrainDir(appDataDir, narratorConversationId), "swarm_view");
}

export async function readSwarmNarratorView(input: {
  appDataDir: string;
  swarmDir: string;
  narratorConversationId: string | null;
}): Promise<{ view: SwarmNarratorView | null; viewDir: string | null }> {
  const candidateDirs = [input.swarmDir];
  const narratorDir = resolveNarratorViewDir(input.appDataDir, input.narratorConversationId);
  if (narratorDir) candidateDirs.push(narratorDir);

  let selectedDir: string | null = null;
  let jsonStat: { mtimeMs: number; size: number } | null = null;
  let jsonPath: string | null = null;

  for (const dir of candidateDirs) {
    const candidate = path.join(dir, "view.json");
    try {
      const info = await stat(candidate);
      if (!info.isFile()) continue;
      selectedDir = dir;
      jsonPath = candidate;
      jsonStat = { mtimeMs: info.mtimeMs, size: info.size };
      break;
    } catch {
      // Try fallback dir.
    }
  }

  if (!selectedDir || !jsonPath || !jsonStat) {
    lastGoodViewCache.delete(input.swarmDir);
    return { view: null, viewDir: null };
  }

  const hasCustomViewHtml = await hasValidCustomViewHtml(path.join(selectedDir, "view.html"));
  const cached = lastGoodViewCache.get(input.swarmDir);
  if (cached && cached.mtimeMs === jsonStat.mtimeMs && cached.size === jsonStat.size) {
    return {
      view: { ...cached.view, hasCustomViewHtml },
      viewDir: selectedDir,
    };
  }

  if (jsonStat.size > VIEW_JSON_MAX_BYTES) {
    return {
      view: cached ? { ...cached.view, hasCustomViewHtml } : null,
      viewDir: selectedDir,
    };
  }

  try {
    const raw = await readFile(jsonPath, "utf8");
    const parsed = JSON.parse(raw) as unknown;
    const sanitized = sanitizeNarratorView(parsed, {
      appDataDir: input.appDataDir,
      hasCustomViewHtml,
    });
    if (!sanitized) {
      return {
        view: cached ? { ...cached.view, hasCustomViewHtml } : null,
        viewDir: selectedDir,
      };
    }
    lastGoodViewCache.set(input.swarmDir, {
      mtimeMs: jsonStat.mtimeMs,
      size: jsonStat.size,
      view: sanitized,
    });
    return { view: sanitized, viewDir: selectedDir };
  } catch {
    return {
      view: cached ? { ...cached.view, hasCustomViewHtml } : null,
      viewDir: selectedDir,
    };
  }
}

export async function readSwarmCustomViewHtml(input: {
  appDataDir: string;
  conversationId: string;
}): Promise<string | null> {
  const swarmDir = path.join(
    resolveBrainDir(input.appDataDir, input.conversationId),
    ".system_generated",
    "swarm",
  );
  const dirs = [swarmDir];
  try {
    const membersRaw = await readFile(path.join(swarmDir, "members.json"), "utf8");
    const parsed = asRecord(JSON.parse(membersRaw));
    const membersObj = asRecord(parsed?.members);
    if (membersObj) {
      const normalized: Record<string, Record<string, unknown>> = {};
      for (const [name, value] of Object.entries(membersObj)) {
        const rec = asRecord(value);
        if (rec) normalized[name] = rec;
      }
      const narratorId = findActiveNarratorConversationId(normalized);
      const narratorDir = resolveNarratorViewDir(input.appDataDir, narratorId);
      if (narratorDir) dirs.push(narratorDir);
    }
  } catch {
    // Members file optional.
  }

  for (const dir of dirs) {
    const htmlPath = path.join(dir, "view.html");
    try {
      const info = await stat(htmlPath);
      if (!info.isFile() || info.size === 0 || info.size > VIEW_HTML_MAX_BYTES) continue;
      return await readFile(htmlPath, "utf8");
    } catch {
      // Try next candidate.
    }
  }
  return null;
}

export async function readSwarmMediaImage(input: {
  appDataDir: string;
  targetPath: string;
}): Promise<{
  path: string;
  fileName: string;
  mimeType: string;
  dataUri: string | null;
  truncated: boolean;
}> {
  const brainRoot = path.resolve(input.appDataDir, "brain");
  const resolved = path.resolve(input.targetPath.trim());
  if (!isPathInside(resolved, brainRoot)) {
    throw new Error("Swarm media path is outside Antigravity brain directory");
  }
  const ext = path.extname(resolved).toLowerCase();
  const mimeType = REEL_IMAGE_EXT_MIME[ext];
  if (!mimeType) {
    throw new Error("Unsupported swarm media image type");
  }
  const [realBrain, realTarget] = await Promise.all([
    realpath(brainRoot).catch(() => brainRoot),
    realpath(resolved),
  ]);
  if (!isPathInside(realTarget, realBrain)) {
    throw new Error("Swarm media path is outside Antigravity brain directory");
  }
  const info = await stat(realTarget);
  if (!info.isFile()) {
    throw new Error("Swarm media target is not a file");
  }
  if (info.size > MEDIA_MAX_BYTES) {
    return {
      path: resolved,
      fileName: path.basename(resolved),
      mimeType,
      dataUri: null,
      truncated: true,
    };
  }
  const buf = await readFile(realTarget);
  return {
    path: resolved,
    fileName: path.basename(resolved),
    mimeType,
    dataUri: `data:${mimeType};base64,${buf.toString("base64")}`,
    truncated: false,
  };
}

export function deriveSwarmChannels(
  rawLines: readonly Record<string, unknown>[],
  posts: readonly SwarmPost[],
): SwarmChannel[] {
  const map = new Map<string, { topic: string | null; archived: boolean; postCount: number }>();

  for (const item of rawLines) {
    const control = asRecord(item.control);
    if (!control) continue;
    const op = readStr(control.op)?.toLowerCase();
    const channel = readStr(control.channel)?.toLowerCase();
    if (!channel || channel === "main") continue;
    const existing = map.get(channel) ?? { topic: null, archived: false, postCount: 0 };
    if (op === "create" || op === "topic") {
      existing.topic = readStr(control.topic) ?? existing.topic;
      if (op === "create") existing.archived = false;
    } else if (op === "archive") {
      existing.archived = true;
    } else if (op === "unarchive") {
      existing.archived = false;
    }
    map.set(channel, existing);
  }

  for (const post of posts) {
    if (post.isControl) continue;
    const ch = (post.channel ?? "main").toLowerCase();
    const existing = map.get(ch) ?? { topic: null, archived: false, postCount: 0 };
    existing.postCount += 1;
    map.set(ch, existing);
  }

  const nonMainCount = [...map.keys()].filter((name) => name !== "main").length;
  if (nonMainCount === 0) return [];

  if (!map.has("main")) {
    map.set("main", { topic: null, archived: false, postCount: 0 });
  }

  return [...map.entries()]
    .map(([name, info]) => ({
      name,
      topic: info.topic,
      archived: info.archived,
      postCount: info.postCount,
    }))
    .sort((a, b) => {
      if (a.name === "main") return -1;
      if (b.name === "main") return 1;
      if (a.archived !== b.archived) return a.archived ? 1 : -1;
      return a.name.localeCompare(b.name);
    });
}

export function sanitizeNarratorView(
  raw: unknown,
  options: { appDataDir: string; hasCustomViewHtml: boolean },
): SwarmNarratorView | null {
  const root = asRecord(raw);
  if (!root) return null;

  const brainRoot = path.resolve(options.appDataDir, "brain");
  const attention = parseAttentionList(root.attention);
  const workstreams = parseWorkstreamList(root.workstreams);
  const threads = parseThreadList(root.threads);
  const milestones = parseNoteItemList(root.milestones);
  const risks = parseNoteItemList(root.risks);
  const reel = parseReelFrames(root.reel, brainRoot);
  const now = parseStringMap(root.now);
  const goal = parseGoal(root.goal);
  const phase = parsePhase(root.phase);
  const feedbackAck = parseFeedbackAck(root.feedback_ack);

  return {
    asOfSeq: readNonNegInt(root.as_of_seq),
    updatedAt: readStr(root.updated_at),
    headline: readStr(root.headline),
    runningSummary: readStr(root.running_summary),
    phase,
    goal,
    now,
    attention,
    workstreams,
    threads,
    milestones,
    risks,
    feedbackAck,
    reel,
    hasCustomViewHtml: options.hasCustomViewHtml,
  };
}

function parseGoal(raw: unknown): SwarmNarratorView["goal"] {
  const rec = asRecord(raw);
  if (!rec) return null;
  const title = readStr(rec.title);
  if (!title) return null;
  return { title, line: readStr(rec.line) };
}

function parsePhase(raw: unknown): SwarmNarratorView["phase"] {
  const rec = asRecord(raw);
  if (!rec) return null;
  const label = readStr(rec.label);
  const index = readPosInt(rec.index);
  const total = readPosInt(rec.total);
  if (!label || !index || !total) return null;
  return { label, index, total };
}

function parseFeedbackAck(raw: unknown): SwarmNarratorView["feedbackAck"] {
  const rec = asRecord(raw);
  if (!rec) return null;
  const text = readStr(rec.text);
  if (!text) return null;
  return { throughSeq: readNonNegInt(rec.through_seq), text };
}

function parseShortCopy(raw: unknown): { title: string; line: string } | null {
  const rec = asRecord(raw);
  if (!rec) return null;
  const title = readStr(rec.title);
  if (!title) return null;
  return { title, line: readStr(rec.line) ?? "" };
}

function parseRefs(raw: unknown): SwarmNarratorRef[] {
  if (!Array.isArray(raw)) return [];
  const refs: SwarmNarratorRef[] = [];
  for (const item of raw.slice(0, 12)) {
    const rec = asRecord(item);
    if (!rec) continue;
    const seq = readPosInt(rec.seq);
    const member = readStr(rec.member);
    if (seq !== null) refs.push({ seq });
    else if (member) refs.push({ member });
  }
  return refs;
}

function parseActions(raw: unknown): SwarmNarratorAction[] {
  if (!Array.isArray(raw)) return [];
  const actions: SwarmNarratorAction[] = [];
  for (const item of raw.slice(0, 6)) {
    const rec = asRecord(item);
    if (!rec) continue;
    const type = readStr(rec.type);
    const label = readStr(rec.label);
    if (!label) continue;
    if (type === "board_post") {
      const target = readPosInt(rec.target);
      if (target !== null) actions.push({ type, target, label });
    } else if (type === "open_conv" || type === "file") {
      const target = readStr(rec.target);
      if (target) actions.push({ type, target, label });
    } else if (type === "url") {
      const target = readStr(rec.target);
      if (target?.startsWith("https://")) actions.push({ type, target, label });
    }
  }
  return actions;
}

function parseAttentionList(raw: unknown): SwarmNarratorAttention[] {
  if (!Array.isArray(raw)) return [];
  const list: SwarmNarratorAttention[] = [];
  for (const item of raw.slice(0, 24)) {
    const rec = asRecord(item);
    if (!rec) continue;
    const title = readStr(rec.title);
    if (!title) continue;
    const rawKind = readStr(rec.kind)?.toLowerCase() as SwarmNarratorAttentionKind | undefined;
    const kind: SwarmNarratorAttentionKind =
      rawKind && ATTENTION_KINDS.has(rawKind) ? rawKind : "fyi";
    const rawSeverity = readStr(rec.severity)?.toLowerCase();
    const severity =
      rawSeverity === "high" || rawSeverity === "med" || rawSeverity === "low"
        ? rawSeverity
        : "med";
    list.push({
      id: readStr(rec.id) ?? `att-${list.length + 1}`,
      kind,
      severity,
      title,
      why: readStr(rec.why) ?? "",
      short: parseShortCopy(rec.short),
      refs: parseRefs(rec.refs),
      actions: parseActions(rec.actions),
    });
  }
  return list.sort((a, b) => ATTENTION_RANK[a.kind] - ATTENTION_RANK[b.kind]);
}

function parseWorkstreamList(raw: unknown): SwarmNarratorWorkstream[] {
  if (!Array.isArray(raw)) return [];
  const list: SwarmNarratorWorkstream[] = [];
  for (const item of raw.slice(0, 32)) {
    const rec = asRecord(item);
    if (!rec) continue;
    const title = readStr(rec.title);
    if (!title) continue;
    const rawState = readStr(rec.state)?.toLowerCase() as SwarmNarratorWorkstreamState | undefined;
    const state: SwarmNarratorWorkstreamState =
      rawState && WORKSTREAM_STATES.has(rawState) ? rawState : "active";
    const owners = Array.isArray(rec.owners)
      ? rec.owners.filter((o): o is string => typeof o === "string" && o.trim().length > 0)
      : [];
    const prog = asRecord(rec.progress);
    const done = prog ? readNonNegInt(prog.done) : null;
    const total = prog ? readPosInt(prog.total) : null;
    list.push({
      id: readStr(rec.id) ?? `ws-${list.length + 1}`,
      title,
      owners,
      state,
      note: readStr(rec.note) ?? "",
      short: parseShortCopy(rec.short),
      progress: done !== null && total !== null ? { done, total } : null,
      refs: parseRefs(rec.refs),
    });
  }
  return list;
}

function parseThreadList(raw: unknown): SwarmNarratorThread[] {
  if (!Array.isArray(raw)) return [];
  const list: SwarmNarratorThread[] = [];
  for (const item of raw.slice(0, 12)) {
    const rec = asRecord(item);
    if (!rec) continue;
    const title = readStr(rec.title);
    if (!title) continue;
    const workstreams = Array.isArray(rec.workstreams)
      ? rec.workstreams.filter((w): w is string => typeof w === "string" && w.trim().length > 0)
      : [];
    const attention = Array.isArray(rec.attention)
      ? rec.attention.filter((a): a is string => typeof a === "string" && a.trim().length > 0)
      : [];
    list.push({
      id: readStr(rec.id) ?? `t-${list.length + 1}`,
      title,
      goal: readStr(rec.goal),
      now: readStr(rec.now),
      workstreams,
      attention,
    });
  }
  return list;
}

function parseNoteItemList(
  raw: unknown,
): Array<{ id: string; text: string; refs: SwarmNarratorRef[] }> {
  if (!Array.isArray(raw)) return [];
  const list: Array<{ id: string; text: string; refs: SwarmNarratorRef[] }> = [];
  for (const item of raw.slice(0, 20)) {
    const rec = asRecord(item);
    if (!rec) continue;
    const text = readStr(rec.text);
    if (!text) continue;
    list.push({
      id: readStr(rec.id) ?? `note-${list.length + 1}`,
      text,
      refs: parseRefs(rec.refs),
    });
  }
  return list;
}

function parseReelFrames(raw: unknown, brainRoot: string): SwarmNarratorReelFrame[] {
  const rec = asRecord(raw);
  const rawFrames = rec && Array.isArray(rec.frames) ? rec.frames : [];
  const frames: SwarmNarratorReelFrame[] = [];
  for (const item of rawFrames.slice(0, 24)) {
    const entry = asRecord(item);
    if (!entry) continue;
    const filePath = readStr(entry.path);
    if (!filePath || !path.isAbsolute(filePath)) continue;
    const resolved = path.resolve(filePath);
    if (!isPathInside(resolved, brainRoot)) continue;
    const ext = path.extname(resolved).toLowerCase();
    if (!REEL_IMAGE_EXT_MIME[ext]) continue;
    frames.push({
      path: resolved,
      seq: readPosInt(entry.seq),
      caption: readStr(entry.caption) ?? path.basename(resolved),
    });
  }
  return frames;
}

function parseStringMap(raw: unknown): Record<string, string> {
  const rec = asRecord(raw);
  if (!rec) return {};
  const result: Record<string, string> = {};
  for (const [key, value] of Object.entries(rec)) {
    const text = readStr(value);
    if (text) result[key] = text;
  }
  return result;
}

async function hasValidCustomViewHtml(htmlPath: string): Promise<boolean> {
  try {
    const info = await stat(htmlPath);
    return info.isFile() && info.size > 0 && info.size <= VIEW_HTML_MAX_BYTES;
  } catch {
    return false;
  }
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function readStr(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function readNonNegInt(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : null;
}

function readPosInt(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) && value >= 1
    ? Math.floor(value)
    : null;
}

function isPathInside(candidate: string, parentDir: string): boolean {
  const relative = path.relative(path.resolve(parentDir), path.resolve(candidate));
  return relative.length > 0 && !relative.startsWith("..") && !path.isAbsolute(relative);
}
