import type { PluginTheme } from "@getpaseo/plugin";
import type { HtmlFrameCsp } from "@getpaseo/plugin/client/ui";
import type { ArtifactContentKind, EmbedSegment } from "../shared/contracts.js";

export const GENERATIVE_UI_CSP: HtmlFrameCsp = {
  resourceDomains: ["https://www.gstatic.com/antigravity/"],
};

const MARKDOWN_EXT_RE = /\.(?:md|markdown|mdx)$/i;
const HTML_EXT_RE = /\.(?:html|htm)$/i;
const IMAGE_EXT_RE = /\.(?:png|jpe?g|webp|gif|svg)$/i;
const AGENT_EMBED_TAG_RE =
  /<agent-embed\s+[^>]*\bsrc=(?:"([^"]+)"|'([^']+)')[^>]*>(?:\s*<\/agent-embed>)?/gi;

export function classifyClientArtifactKind(fileName: string): ArtifactContentKind {
  const trimmed = fileName.trim();
  if (MARKDOWN_EXT_RE.test(trimmed)) return "markdown";
  if (HTML_EXT_RE.test(trimmed)) return "html";
  if (IMAGE_EXT_RE.test(trimmed)) return "image";
  return "text";
}

function isDarkHex(color: string): boolean {
  const hex = color.trim().replace(/^#/, "");
  if (hex.length !== 6 && hex.length !== 3) return true;
  const full = hex.length === 3 ? `${hex[0]}${hex[0]}${hex[1]}${hex[1]}${hex[2]}${hex[2]}` : hex;
  const r = Number.parseInt(full.slice(0, 2), 16);
  const g = Number.parseInt(full.slice(2, 4), 16);
  const b = Number.parseInt(full.slice(4, 6), 16);
  if ([r, g, b].some((v) => Number.isNaN(v))) return true;
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.5;
}

/**
 * Injects Antigravity's `generative_ui` semantic CSS custom properties mapped from the active
 * Paseo theme so HTML widgets adapt cleanly to both light and dark modes.
 */
export function injectAntigravityThemeVars(html: string, theme: PluginTheme): string {
  const c = theme.colors;
  const scheme = isDarkHex(c.surface0) ? "dark" : "light";
  const styleTag = [
    `<style data-paseo-antigravity-theme>`,
    `:root{color-scheme:${scheme};`,
    `--background:${c.surface0};--content:${c.surface0};--card:${c.surface1};--sidebar:${c.surface1};`,
    `--border:${c.border};--card-border:${c.border};`,
    `--foreground:${c.foreground};--muted-foreground:${c.foregroundMuted};`,
    `--placeholder:${c.foregroundMuted};--code-foreground:${c.foreground};`,
    `--primary:${c.accent};--primary-foreground:${c.accentForeground};`,
    `--secondary:${c.surface2};--secondary-foreground:${c.foreground};`,
    `--accent:${c.accent};--link:${c.accent};`,
    `--success:${c.statusSuccess};--warning:${c.statusWarning};--error:${c.statusDanger};`,
    `--chart-1:#6B8FD6;--chart-2:#5EA688;--chart-3:#C48C56;--chart-4:#9B7ED9;--chart-5:#C97387;--chart-6:#5AA3B0;}`,
    `html,body{margin:0;padding:0;background:transparent;color:var(--foreground);font-size:14px;line-height:1.5;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,sans-serif;}`,
    `</style>`,
  ].join("");

  const headMatch = /<head\b[^>]*>/i.exec(html);
  if (headMatch) {
    const insertAt = headMatch.index + headMatch[0].length;
    return `${html.slice(0, insertAt)}${styleTag}${html.slice(insertAt)}`;
  }
  const htmlMatch = /<html\b[^>]*>/i.exec(html);
  if (htmlMatch) {
    const insertAt = htmlMatch.index + htmlMatch[0].length;
    return `${html.slice(0, insertAt)}<head>${styleTag}</head>${html.slice(insertAt)}`;
  }
  return `${styleTag}${html}`;
}

function extractFileNameFromSrc(src: string): string {
  const cleaned = src.split(/[?#]/)[0] ?? src;
  const slash = cleaned.lastIndexOf("/");
  const base = slash >= 0 ? cleaned.slice(slash + 1) : cleaned;
  try {
    return decodeURIComponent(base) || "widget.html";
  } catch {
    return base || "widget.html";
  }
}

/**
 * Splits an assistant message containing `<agent-embed src="...">` tags outside fenced code
 * blocks into ordered Markdown + embed segments. Returns `null` when no embeds are present.
 */
export function parseAgentEmbedSegments(text: string): EmbedSegment[] | null {
  if (!text.includes("<agent-embed")) return null;

  const segments: EmbedSegment[] = [];
  const markdownBuffer: string[] = [];
  let inFence = false;
  let foundEmbed = false;

  const flushMarkdown = () => {
    const joined = markdownBuffer.join("\n").trim();
    markdownBuffer.length = 0;
    if (joined) segments.push({ type: "markdown", text: joined });
  };

  for (const line of text.split("\n")) {
    const trimmed = line.trimStart();
    if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
      inFence = !inFence;
      markdownBuffer.push(line);
      continue;
    }
    if (inFence || !line.includes("<agent-embed")) {
      markdownBuffer.push(line);
      continue;
    }

    let cursor = 0;
    let matchedOnLine = false;
    AGENT_EMBED_TAG_RE.lastIndex = 0;
    for (const match of line.matchAll(AGENT_EMBED_TAG_RE)) {
      const src = (match[1] ?? match[2] ?? "").trim();
      if (!src) continue;
      matchedOnLine = true;
      foundEmbed = true;
      const before = line.slice(cursor, match.index).trim();
      if (before) markdownBuffer.push(before);
      flushMarkdown();
      const fileName = extractFileNameFromSrc(src);
      segments.push({
        type: "embed",
        src,
        fileName,
        kind: classifyClientArtifactKind(fileName),
      });
      cursor = match.index + match[0].length;
    }

    if (!matchedOnLine) {
      markdownBuffer.push(line);
    } else {
      const after = line.slice(cursor).trim();
      if (after) markdownBuffer.push(after);
    }
  }

  if (!foundEmbed) return null;
  flushMarkdown();
  return segments.length > 0 ? segments : null;
}
