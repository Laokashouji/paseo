import type { SwarmPost } from "../shared/contracts.js";

const LEADING_MENTIONS_RE = /^(?:\s*@#?[a-z0-9][a-z0-9_-]{0,23}(?![\p{L}\p{N}_-])\s*)+/iu;
const LEADING_STATUS_TAG_RE = /^\[(done|stall|blocked)\]\s*/i;
const DONE_TAG_RE = /(?:^|\s)\[done\](?:\s|$)/i;
const STALL_TAG_RE = /(?:^|\s)\[(?:stall|blocked)\](?:\s|$)/i;

const BRIEF_PREVIEW_CHARS = 180;
const POST_COLLAPSE_CHARS = 900;
const POST_COLLAPSE_LINES = 14;
const POST_PREVIEW_LINES = 9;
const POST_PREVIEW_CHARS = 580;

// Muted, accessible accents that read cleanly on both dark and light Paseo themes.
const AVATAR_PALETTE = [
  "#6B8FD6",
  "#5EA688",
  "#C48C56",
  "#9B7ED9",
  "#C97387",
  "#5AA3B0",
  "#A99652",
  "#7B9B64",
] as const;

export type PostStatusTag = "done" | "stall" | null;

export interface PostDisplayModel {
  statusTag: PostStatusTag;
  isBrief: boolean;
  bodyMarkdown: string;
  previewText: string | null;
  previewMarkdown: string | null;
  collapsible: boolean;
  totalLines: number;
}

export function memberAvatarColor(name: string): string {
  const normalized = name.trim().toLowerCase();
  if (normalized === "coordinator") return "#6B8FD6";
  let hash = 0;
  for (let i = 0; i < normalized.length; i += 1) {
    hash = (hash * 31 + normalized.charCodeAt(i)) >>> 0;
  }
  return AVATAR_PALETTE[hash % AVATAR_PALETTE.length]!;
}

export function memberInitial(name: string): string {
  const cleaned = name.replace(/^@+/, "").trim();
  return (cleaned[0] ?? "?").toUpperCase();
}

export function detectPostStatusTag(text: string): PostStatusTag {
  const head = text.slice(0, 180);
  if (DONE_TAG_RE.test(head)) return "done";
  if (STALL_TAG_RE.test(head)) return "stall";
  return null;
}

/**
 * Strips leading `@target` tokens (already displayed in the post header's `→ @target`) and an
 * optional leading `[done]` / `[stall]` marker when surfaced as a header badge.
 */
export function stripLeadingHeaderTokens(text: string, hasHeaderMentions: boolean): string {
  let rest = text.trimStart();
  if (hasHeaderMentions) {
    rest = rest.replace(LEADING_MENTIONS_RE, "");
  }
  rest = rest.replace(LEADING_STATUS_TAG_RE, "");
  if (hasHeaderMentions) {
    rest = rest.replace(LEADING_MENTIONS_RE, "");
  }
  const trimmed = rest.trim();
  return trimmed.length > 0 ? trimmed : text.trim();
}

function summarizePlainText(markdown: string, maxChars: number): string {
  const plain = markdown
    .replace(/```[\s\S]*?```/g, " [代码块] ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
  return plain.length > maxChars ? `${plain.slice(0, maxChars - 1)}…` : plain;
}

function buildMarkdownPreviewSlice(markdown: string): string {
  const lines = markdown.split("\n");
  const picked: string[] = [];
  let chars = 0;
  for (const line of lines) {
    if (picked.length >= POST_PREVIEW_LINES) break;
    if (chars > 0 && chars + line.length > POST_PREVIEW_CHARS) break;
    picked.push(line);
    chars += line.length + 1;
  }
  let snippet = picked.join("\n").trimEnd();
  // Close any unclosed fenced code block so the truncated preview still renders cleanly.
  const fenceCount = (snippet.match(/^```/gm) ?? []).length;
  if (fenceCount % 2 === 1) {
    snippet = `${snippet}\n\`\`\``;
  }
  return snippet;
}

export function buildPostDisplayModel(post: SwarmPost): PostDisplayModel {
  const isBrief = post.kind === "brief";
  const statusTag = isBrief ? null : detectPostStatusTag(post.text);
  const hasHeaderMentions = post.mentions.length > 0 || (post.channelMentions?.length ?? 0) > 0;
  const bodyMarkdown = stripLeadingHeaderTokens(post.text, hasHeaderMentions);
  const lines = bodyMarkdown.split("\n");
  const totalLines = lines.length;

  if (isBrief) {
    const collapsible = bodyMarkdown.length > BRIEF_PREVIEW_CHARS || totalLines > 3;
    return {
      statusTag,
      isBrief: true,
      bodyMarkdown,
      previewText: collapsible ? summarizePlainText(bodyMarkdown, BRIEF_PREVIEW_CHARS) : null,
      previewMarkdown: null,
      collapsible,
      totalLines,
    };
  }

  const collapsible = bodyMarkdown.length > POST_COLLAPSE_CHARS || totalLines > POST_COLLAPSE_LINES;
  return {
    statusTag,
    isBrief: false,
    bodyMarkdown,
    previewText: null,
    previewMarkdown: collapsible ? buildMarkdownPreviewSlice(bodyMarkdown) : null,
    collapsible,
    totalLines,
  };
}

export function formatPostClock(raw: string | null): string {
  if (!raw) return "";
  // Board timestamps come as "YYYY-MM-DD HH:MM:SS" or ISO strings.
  const normalized = raw.includes(" ") && !raw.includes("T") ? raw.replace(" ", "T") : raw;
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return "";
  const hh = String(date.getHours()).padStart(2, "0");
  const mm = String(date.getMinutes()).padStart(2, "0");
  return `${hh}:${mm}`;
}

export function formatRoleLabel(name: string, role: string | null): string | null {
  if (name === "coordinator" || role === "coordinator") return "协调者";
  const lowerRole = role?.toLowerCase();
  if (lowerRole === "monitor" || /^monitor(?:-\d+)?$/i.test(name)) return "监控";
  if (lowerRole === "narrator" || /^narrator(?:-\d+)?$/i.test(name)) return "旁白";
  return null;
}
