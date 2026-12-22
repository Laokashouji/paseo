import { existsSync } from "node:fs";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type {
  ArtifactContentKind,
  ArtifactsSnapshot,
  ArtifactSummary,
} from "../shared/contracts.js";
import { watchDirectoryWithPromotion } from "./dir-watcher.js";
import { resolveBrainDir, type AntigravitySessionRegistry } from "./session-registry.js";

const DEBOUNCE_MS = 120;
const MAX_ARTIFACT_BYTES = 512 * 1024;
const MAX_IMAGE_ARTIFACT_BYTES = 8 * 1024 * 1024;
const METADATA_SUFFIX = ".metadata.json";

const IMAGE_MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
};

export function classifyArtifactFile(fileName: string): {
  kind: ArtifactContentKind;
  mimeType: string | null;
} {
  const ext = path.extname(fileName.trim()).toLowerCase();
  if (ext === ".md" || ext === ".markdown" || ext === ".mdx") {
    return { kind: "markdown", mimeType: "text/markdown" };
  }
  if (ext === ".html" || ext === ".htm") {
    return { kind: "html", mimeType: "text/html" };
  }
  const imageMime = IMAGE_MIME_BY_EXT[ext];
  if (imageMime) {
    return { kind: "image", mimeType: imageMime };
  }
  return { kind: "text", mimeType: "text/plain" };
}

export function normalizeArtifactTargetPath(rawTarget: string): string {
  const trimmed = rawTarget.trim();
  if (trimmed.startsWith("file://")) {
    try {
      return fileURLToPath(trimmed);
    } catch {
      return decodeURIComponent(trimmed.slice("file://".length));
    }
  }
  return trimmed;
}

export function emptyArtifactsSnapshot(
  agentId: string,
  conversationId: string | null,
): ArtifactsSnapshot {
  return {
    agentId,
    conversationId,
    artifacts: [],
    pendingFeedbackCount: 0,
    teamworkDir: null,
    updatedAt: null,
  };
}

export async function readArtifactsSnapshot(input: {
  agentId: string;
  conversationId: string;
  appDataDir: string;
  registry: AntigravitySessionRegistry;
}): Promise<ArtifactsSnapshot> {
  const brainDir = resolveBrainDir(input.appDataDir, input.conversationId);
  if (!existsSync(brainDir)) {
    return emptyArtifactsSnapshot(input.agentId, input.conversationId);
  }

  let entries: string[];
  try {
    entries = await readdir(brainDir);
  } catch {
    return emptyArtifactsSnapshot(input.agentId, input.conversationId);
  }

  const hints = input.registry.getArtifactHints(input.conversationId);
  const metadataFiles = entries.filter((name) => name.endsWith(METADATA_SUFFIX));
  const artifactsByPath = new Map<string, ArtifactSummary>();

  for (const metaFile of metadataFiles) {
    const artifactName = metaFile.slice(0, -METADATA_SUFFIX.length);
    const artifactPath = path.resolve(brainDir, artifactName);
    if (!isPathInside(artifactPath, brainDir)) continue;
    let fileStat;
    try {
      fileStat = await stat(artifactPath);
      if (!fileStat.isFile()) continue;
    } catch {
      continue;
    }
    const meta = await parseMetadataFile(path.join(brainDir, metaFile));
    const hint = hints.get(artifactPath);
    artifactsByPath.set(artifactPath, {
      fileName: artifactName,
      path: artifactPath,
      summary: hint?.summary || meta.summary,
      userFacing: hint ? hint.userFacing : meta.userFacing,
      requestFeedback: hint?.requestFeedback ?? false,
      updatedAt: meta.updatedAt ?? new Date(fileStat.mtimeMs).toISOString(),
      sizeBytes: fileStat.size,
    });
  }

  // Also include runtime-hinted artifacts whose `.metadata.json` may not be flushed yet.
  for (const [artifactPath, hint] of hints.entries()) {
    if (artifactsByPath.has(artifactPath)) continue;
    if (!isPathInside(artifactPath, brainDir)) continue;
    try {
      const fileStat = await stat(artifactPath);
      if (!fileStat.isFile()) continue;
      artifactsByPath.set(artifactPath, {
        fileName: path.basename(artifactPath),
        path: artifactPath,
        summary: hint.summary,
        userFacing: hint.userFacing,
        requestFeedback: hint.requestFeedback,
        updatedAt: hint.recordedAt,
        sizeBytes: fileStat.size,
      });
    } catch {
      // Artifact file not yet on disk.
    }
  }

  const artifacts = [...artifactsByPath.values()].sort((left, right) => {
    if (left.requestFeedback !== right.requestFeedback) {
      return left.requestFeedback ? -1 : 1;
    }
    const leftTs = left.updatedAt ? Date.parse(left.updatedAt) : 0;
    const rightTs = right.updatedAt ? Date.parse(right.updatedAt) : 0;
    return rightTs - leftTs || left.fileName.localeCompare(right.fileName);
  });

  const teamworkDir = await detectTeamworkDir(artifacts);
  const updatedAt = artifacts[0]?.updatedAt ?? null;
  const pendingFeedbackCount = artifacts.filter((item) => item.requestFeedback).length;

  return {
    agentId: input.agentId,
    conversationId: input.conversationId,
    artifacts,
    pendingFeedbackCount,
    teamworkDir,
    updatedAt,
  };
}

export async function readArtifactContent(input: {
  conversationId: string;
  appDataDir: string;
  targetPath: string;
  registry?: AntigravitySessionRegistry;
}): Promise<{
  path: string;
  fileName: string;
  content: string;
  truncated: boolean;
  summary: string;
  requestFeedback: boolean;
  updatedAt: string | null;
  kind: ArtifactContentKind;
  mimeType: string | null;
  dataUri: string | null;
}> {
  const brainDir = path.resolve(resolveBrainDir(input.appDataDir, input.conversationId));
  const normalizedTarget = normalizeArtifactTargetPath(input.targetPath);
  const resolved = path.resolve(normalizedTarget);
  if (!isPathInside(resolved, brainDir)) {
    throw new Error("Artifact path is outside this conversation's artifact directory");
  }
  const [realBrain, realTarget] = await Promise.all([
    realpath(brainDir).catch(() => brainDir),
    realpath(resolved),
  ]);
  if (!isPathInside(realTarget, realBrain)) {
    throw new Error("Artifact path is outside this conversation's artifact directory");
  }
  const info = await stat(realTarget);
  if (!info.isFile()) {
    throw new Error("Artifact target is not a file");
  }

  const fileName = path.basename(resolved);
  const { kind, mimeType } = classifyArtifactFile(fileName);
  const meta = await parseMetadataFile(`${resolved}${METADATA_SUFFIX}`);
  const hint = input.registry?.getArtifactHints(input.conversationId).get(resolved);
  const common = {
    path: resolved,
    fileName,
    summary: hint?.summary || meta.summary,
    requestFeedback: hint?.requestFeedback ?? false,
    updatedAt: meta.updatedAt ?? new Date(info.mtimeMs).toISOString(),
    kind,
    mimeType,
  };

  if (kind === "image" && mimeType) {
    if (info.size > MAX_IMAGE_ARTIFACT_BYTES) {
      return { ...common, content: "", truncated: true, dataUri: null };
    }
    const rawBuffer = await readFile(realTarget);
    return {
      ...common,
      content: "",
      truncated: false,
      dataUri: `data:${mimeType};base64,${rawBuffer.toString("base64")}`,
    };
  }

  const rawBuffer = await readFile(realTarget);
  const truncated = rawBuffer.byteLength > MAX_ARTIFACT_BYTES;
  const content = (truncated ? rawBuffer.subarray(0, MAX_ARTIFACT_BYTES) : rawBuffer).toString(
    "utf8",
  );
  return {
    ...common,
    content,
    truncated,
    dataUri: null,
  };
}

export function watchArtifactsDirectory(input: {
  agentId: string;
  conversationId: string;
  appDataDir: string;
  registry: AntigravitySessionRegistry;
  onSnapshot: (snapshot: ArtifactsSnapshot) => void;
}): () => void {
  const brainDir = resolveBrainDir(input.appDataDir, input.conversationId);
  const brainRoot = path.join(input.appDataDir, "brain");

  let closed = false;
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let lastSerialized = "";

  const emitSnapshot = async () => {
    if (closed) return;
    try {
      const snapshot = await readArtifactsSnapshot(input);
      if (closed) return;
      const serialized = JSON.stringify(snapshot);
      if (serialized === lastSerialized) return;
      lastSerialized = serialized;
      input.onSnapshot(snapshot);
    } catch {
      // Transient partial writes settle on the next fs event.
    }
  };

  const scheduleRefresh = () => {
    if (closed) return;
    watcher.promote();
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      void emitSnapshot();
    }, DEBOUNCE_MS);
  };

  const watcher = watchDirectoryWithPromotion({
    candidates: [brainDir, brainRoot, input.appDataDir],
    debounceMs: DEBOUNCE_MS,
    onChange: () => {
      void emitSnapshot();
    },
  });

  const unsubscribeHints = input.registry.subscribeArtifactHints(input.conversationId, () => {
    scheduleRefresh();
  });

  void emitSnapshot();

  return () => {
    closed = true;
    unsubscribeHints();
    if (debounceTimer) clearTimeout(debounceTimer);
    watcher.stop();
  };
}

async function parseMetadataFile(filePath: string): Promise<{
  summary: string;
  userFacing: boolean;
  updatedAt: string | null;
}> {
  try {
    const raw = await readFile(filePath, "utf8");
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return {
      summary: typeof parsed.summary === "string" ? parsed.summary.trim() : "",
      userFacing: parsed.userFacing !== false,
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : null,
    };
  } catch {
    return { summary: "", userFacing: true, updatedAt: null };
  }
}

async function detectTeamworkDir(artifacts: readonly ArtifactSummary[]): Promise<string | null> {
  const teamworkPattern = /(?:~|\/[^\s"'`]+)\/teamwork_projects\/[A-Za-z0-9._-]+/;
  for (const artifact of artifacts.slice(0, 6)) {
    const fromSummary = teamworkPattern.exec(artifact.summary)?.[0];
    if (fromSummary) return expandTilde(fromSummary);
    if (classifyArtifactFile(artifact.fileName).kind === "image") continue;
    try {
      const head = (await readFile(artifact.path, "utf8")).slice(0, 4096);
      const fromContent = teamworkPattern.exec(head)?.[0];
      if (fromContent) return expandTilde(fromContent);
    } catch {
      // Ignore transient read failure.
    }
  }
  return null;
}

function expandTilde(rawPath: string): string {
  return rawPath.startsWith("~/") ? path.join(homedir(), rawPath.slice(2)) : rawPath;
}

function isPathInside(candidate: string, parentDir: string): boolean {
  const relative = path.relative(path.resolve(parentDir), path.resolve(candidate));
  return relative.length > 0 && !relative.startsWith("..") && !path.isAbsolute(relative);
}
