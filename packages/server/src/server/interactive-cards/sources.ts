import { execFile } from "node:child_process";
import { constants } from "node:fs";
import { open, realpath } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import {
  INTERACTIVE_CARD_MAX_CHART_POINTS,
  INTERACTIVE_CARD_MAX_CHART_SERIES,
  INTERACTIVE_CARD_MAX_TABLE_COLUMNS,
  INTERACTIVE_CARD_MAX_TABLE_ROWS,
  isSafeCardGitRef,
  type CardChartSeries,
  type CardChartSlice,
  type CardFileSource,
  type CardGitDiffSource,
  type CardItemSource,
  type CardResolvedSourceData,
  type CardSourceItemType,
  type CardTableCell,
  type CardTableColumn,
} from "@getpaseo/protocol/interactive-cards";

const execFileAsync = promisify(execFile);

export const MAX_CARD_SOURCE_TEXT_BYTES = 2 * 1024 * 1024;
export const MAX_CARD_SOURCE_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_CODE_LINES = 400;
const MAX_CODE_CHARS = 24_000;
const MAX_DIFF_CHARS = 32_000;
const MAX_CELL_CHARS = 400;
const MAX_CATEGORY_CHARS = 60;
const MAX_CHART_SLICES = 32;
const GIT_TIMEOUT_MS = 10_000;
const GIT_MAX_BUFFER_BYTES = 4 * 1024 * 1024;

const IMAGE_MIME_BY_EXT: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".avif": "image/avif",
};

const CODE_LANG_BY_EXT: Readonly<Record<string, string>> = {
  ".ts": "ts",
  ".tsx": "tsx",
  ".mts": "ts",
  ".cts": "ts",
  ".js": "js",
  ".jsx": "jsx",
  ".mjs": "js",
  ".cjs": "js",
  ".json": "json",
  ".jsonl": "json",
  ".kt": "kotlin",
  ".kts": "kotlin",
  ".swift": "swift",
  ".java": "java",
  ".py": "python",
  ".go": "go",
  ".rs": "rust",
  ".rb": "ruby",
  ".sh": "bash",
  ".bash": "bash",
  ".zsh": "bash",
  ".yml": "yaml",
  ".yaml": "yaml",
  ".toml": "toml",
  ".md": "markdown",
  ".css": "css",
  ".html": "html",
  ".xml": "xml",
  ".sql": "sql",
  ".c": "c",
  ".h": "c",
  ".cc": "cpp",
  ".cpp": "cpp",
  ".hpp": "cpp",
  ".gradle": "groovy",
  ".diff": "diff",
  ".patch": "diff",
};

export interface ResolveCardSourceOptions {
  allowsPath?: (file: string) => boolean;
  agentId: string;
  itemType: CardSourceItemType;
  source: CardItemSource;
  chartType?: "bar" | "line" | "pie" | "donut";
  columns?: CardTableColumn[];
  agentCwd: string | null;
  extraAllowedRoots?: readonly string[];
}

export type ResolveCardSourceOutcome =
  | {
      ok: true;
      resolved: CardResolvedSourceData;
      truncated?: boolean;
      sourceLabel?: string;
    }
  | {
      ok: false;
      error: string;
    };

function isPathInside(root: string, target: string): boolean {
  const resolvedRoot = path.resolve(root);
  const resolvedTarget = path.resolve(target);
  if (resolvedRoot === resolvedTarget) return false;
  const rel = path.relative(resolvedRoot, resolvedTarget);
  return rel !== "" && rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

async function resolveAllowedRoots(
  agentCwd: string | null,
  extraAllowedRoots?: readonly string[],
): Promise<string[]> {
  const candidates: string[] = [];
  if (agentCwd) candidates.push(agentCwd);
  candidates.push(os.tmpdir());
  if (extraAllowedRoots) {
    for (const root of extraAllowedRoots) {
      if (root) candidates.push(root);
    }
  }
  const canonical = new Set<string>();
  for (const dir of candidates) {
    try {
      canonical.add(await realpath(dir));
    } catch {
      // Ignore roots that do not exist yet.
    }
  }
  return [...canonical];
}

interface ConfinedReadResult {
  buffer: Buffer;
  realPath: string;
  sourceLabel: string;
}

async function computeSourceLabel(agentCwd: string | null, realTarget: string): Promise<string> {
  if (!agentCwd) return path.basename(realTarget);
  try {
    const realCwd = await realpath(agentCwd);
    if (isPathInside(realCwd, realTarget)) {
      return path.relative(realCwd, realTarget).split(path.sep).join("/");
    }
  } catch {
    // Fall back to basename when workspace root cannot be resolved.
  }
  return path.basename(realTarget);
}

function resolveCandidateFilePath(
  trimmed: string,
  agentCwd: string | null,
): { ok: true; candidatePath: string } | { ok: false; error: string } {
  if (path.isAbsolute(trimmed)) {
    return { ok: true, candidatePath: path.resolve(trimmed) };
  }
  if (!agentCwd) {
    return { ok: false, error: "Relative file path requires an agent workspace directory." };
  }
  const candidatePath = path.resolve(agentCwd, trimmed);
  if (!isPathInside(agentCwd, candidatePath)) {
    return { ok: false, error: "Relative file path escapes the agent workspace." };
  }
  return { ok: true, candidatePath };
}

async function readConfinedFile(
  requestedPath: string,
  agentCwd: string | null,
  maxBytes: number,
  extraAllowedRoots?: readonly string[],
  allowsPath?: (file: string) => boolean,
): Promise<{ ok: true; file: ConfinedReadResult } | { ok: false; error: string }> {
  const trimmed = requestedPath.trim();
  if (!trimmed || trimmed.includes("\0")) {
    return { ok: false, error: "File path is empty or invalid." };
  }

  const candidate = resolveCandidateFilePath(trimmed, agentCwd);
  if (!candidate.ok) return candidate;

  const allowedRoots = await resolveAllowedRoots(agentCwd, extraAllowedRoots);
  if (allowedRoots.length === 0) {
    return { ok: false, error: "No readable workspace or temporary directory is available." };
  }

  let realTarget: string;
  try {
    realTarget = await realpath(candidate.candidatePath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    return {
      ok: false,
      error: code === "ENOENT" ? `File not found: ${trimmed}` : `Cannot access file: ${trimmed}`,
    };
  }

  if (
    (allowsPath && !allowsPath(realTarget)) ||
    !allowedRoots.some((root) => isPathInside(root, realTarget))
  ) {
    return {
      ok: false,
      error: "Access denied: path must stay inside the agent workspace or temporary directory.",
    };
  }

  // O_NOFOLLOW blocks symlink swap races after realpath verification.
  const openFlags = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);
  let handle: Awaited<ReturnType<typeof open>> | null = null;
  try {
    handle = await open(realTarget, openFlags);
    const stats = await handle.stat();
    if (!stats.isFile()) {
      return { ok: false, error: `Target is not a regular file: ${trimmed}` };
    }
    if (stats.size > maxBytes) {
      const limitMb = (maxBytes / (1024 * 1024)).toFixed(0);
      return { ok: false, error: `File exceeds the ${limitMb} MB size limit (${trimmed}).` };
    }
    const buffer = await handle.readFile();
    const sourceLabel = await computeSourceLabel(agentCwd, realTarget);
    return { ok: true, file: { buffer, realPath: realTarget, sourceLabel } };
  } catch (err) {
    const code = (err as NodeJS.ErrnoException | null)?.code;
    if (code === "ELOOP") {
      return { ok: false, error: "Access denied: symlinks cannot be followed directly." };
    }
    return {
      ok: false,
      error: `Failed to read file (${trimmed}): ${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    await handle?.close().catch(() => undefined);
  }
}

function truncateTextByChars(text: string, maxChars: number): { text: string; truncated: boolean } {
  if (text.length <= maxChars) return { text, truncated: false };
  const slice = text.slice(0, maxChars);
  const lastNewline = slice.lastIndexOf("\n");
  const trimmed = lastNewline > maxChars * 0.5 ? slice.slice(0, lastNewline) : slice;
  return { text: trimmed, truncated: true };
}

function resolveCodeFromText(
  text: string,
  filePath: string,
  sourceLabel: string,
  source: CardFileSource,
): ResolveCardSourceOutcome {
  const normalized = text.replace(/\r\n/g, "\n");
  const allLines = normalized.split("\n");
  // A trailing newline terminates the final line rather than creating an extra empty line.
  if (allLines.length > 1 && allLines[allLines.length - 1] === "") {
    allLines.pop();
  }
  const totalLines = allLines.length;
  const startIdx = Math.max(0, (source.fromLine ?? 1) - 1);
  const requestedEndIdx =
    source.toLine !== undefined ? Math.min(totalLines, source.toLine) : totalLines;

  let truncated = false;
  let endIdx = requestedEndIdx;
  if (endIdx - startIdx > MAX_CODE_LINES) {
    endIdx = startIdx + MAX_CODE_LINES;
    truncated = true;
  }

  const sliced = allLines.slice(startIdx, Math.max(startIdx, endIdx)).join("\n");
  const charTrimmed = truncateTextByChars(sliced, MAX_CODE_CHARS);
  if (charTrimmed.truncated) truncated = true;

  const ext = path.extname(filePath).toLowerCase();
  const language = CODE_LANG_BY_EXT[ext];
  const lineRange =
    source.fromLine !== undefined || source.toLine !== undefined
      ? `:${source.fromLine ?? 1}-${source.toLine ?? totalLines}`
      : "";

  return {
    ok: true,
    resolved: {
      kind: "code",
      code: charTrimmed.text,
      ...(language ? { language } : {}),
      totalLines,
    },
    truncated,
    sourceLabel: `${sourceLabel}${lineRange}`,
  };
}

function resolveGitPathFilter(
  rawPath: string | undefined,
  agentCwd: string,
): { ok: true; pathFilter?: string } | { ok: false; error: string } {
  if (rawPath === undefined) return { ok: true };
  const trimmed = rawPath.trim();
  if (!trimmed || trimmed.includes("\0") || trimmed.startsWith(":")) {
    return { ok: false, error: "Invalid git diff path filter." };
  }
  const resolvedFilter = path.isAbsolute(trimmed)
    ? path.resolve(trimmed)
    : path.resolve(agentCwd, trimmed);
  if (resolvedFilter !== path.resolve(agentCwd) && !isPathInside(agentCwd, resolvedFilter)) {
    return { ok: false, error: "Git diff path filter escapes the agent workspace." };
  }
  const rel = path.relative(agentCwd, resolvedFilter).split(path.sep).join("/");
  return { ok: true, pathFilter: rel || "." };
}

async function runGitDiffCommand(
  agentCwd: string,
  ref: string | undefined,
  pathFilter: string | undefined,
): Promise<string> {
  const execGit = (args: string[]) =>
    execFileAsync("git", args, {
      cwd: agentCwd,
      timeout: GIT_TIMEOUT_MS,
      maxBuffer: GIT_MAX_BUFFER_BYTES,
      encoding: "utf8",
    });
  const pathArgs = pathFilter ? ["--", pathFilter] : [];
  if (!ref) {
    try {
      return (await execGit(["diff", "--no-ext-diff", "--no-color", "HEAD", ...pathArgs])).stdout;
    } catch {
      return (await execGit(["diff", "--no-ext-diff", "--no-color", ...pathArgs])).stdout;
    }
  }
  if (ref.includes("..")) {
    return (await execGit(["diff", "--no-ext-diff", "--no-color", ref, ...pathArgs])).stdout;
  }
  return (
    await execGit(["show", "--no-ext-diff", "--no-color", "--format=", "--patch", ref, ...pathArgs])
  ).stdout;
}

async function resolveGitDiff(
  source: CardGitDiffSource,
  agentCwd: string | null,
): Promise<ResolveCardSourceOutcome> {
  if (!agentCwd) {
    return { ok: false, error: "Git diff source requires an agent workspace directory." };
  }
  if (source.ref !== undefined && !isSafeCardGitRef(source.ref)) {
    return { ok: false, error: "Invalid or unsafe git ref." };
  }
  const filterRes = resolveGitPathFilter(source.path, agentCwd);
  if (!filterRes.ok) return filterRes;

  let stdout = "";
  try {
    stdout = await runGitDiffCommand(agentCwd, source.ref, filterRes.pathFilter);
  } catch (err) {
    const msg =
      (err as { stderr?: string } | null)?.stderr?.trim() ||
      (err instanceof Error ? err.message : String(err));
    return { ok: false, error: `Failed to read git diff: ${msg.slice(0, 240)}` };
  }

  const normalized = stdout.replace(/\r\n/g, "\n").trimEnd();
  if (!normalized) {
    return { ok: false, error: "No diff changes found for the requested target." };
  }
  const trimmed = truncateTextByChars(normalized, MAX_DIFF_CHARS);
  const pathFilter = filterRes.pathFilter;
  const labelParts = [source.ref ? `git:${source.ref}` : "git diff", pathFilter].filter(Boolean);
  return {
    ok: true,
    resolved: {
      kind: "diff",
      diff: trimmed.text,
      ...(pathFilter && pathFilter !== "." ? { filePath: pathFilter } : {}),
    },
    truncated: trimmed.truncated,
    sourceLabel: labelParts.join(" · "),
  };
}

function parseDelimitedText(text: string, delimiter: "," | "\t"): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else if (ch === "\r") {
      // Handled with following \n or ignored.
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((cell) => cell.trim() !== ""));
}

function detectDataFormat(
  filePath: string,
  explicit?: CardFileSource["format"],
): "json" | "jsonl" | "csv" | "tsv" {
  if (explicit === "json" || explicit === "jsonl" || explicit === "csv") {
    return explicit;
  }
  const ext = path.extname(filePath).toLowerCase();
  if (ext === ".jsonl" || ext === ".ndjson") return "jsonl";
  if (ext === ".tsv") return "tsv";
  if (ext === ".csv") return "csv";
  return "json";
}

function parseDelimitedRecords(
  text: string,
  delimiter: "," | "\t",
): { ok: true; raw: unknown; records: Record<string, unknown>[] } | { ok: false; error: string } {
  const matrix = parseDelimitedText(text, delimiter);
  if (matrix.length < 2) {
    return {
      ok: false,
      error: "CSV/TSV file must contain a header row and at least one data row.",
    };
  }
  const headers = matrix[0]!.map((h, idx) => h.trim() || `col_${idx + 1}`);
  const records: Record<string, unknown>[] = [];
  for (let r = 1; r < matrix.length; r += 1) {
    const cells = matrix[r]!;
    const record: Record<string, unknown> = {};
    for (let c = 0; c < headers.length; c += 1) {
      record[headers[c]!] = (cells[c] ?? "").trim();
    }
    records.push(record);
  }
  return { ok: true, raw: records, records };
}

function parseJsonlRecords(
  text: string,
): { ok: true; raw: unknown; records: Record<string, unknown>[] } | { ok: false; error: string } {
  const records: Record<string, unknown>[] = [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      return { ok: false, error: "Invalid JSONL line in data file." };
    }
    records.push(
      parsed && typeof parsed === "object" && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : { value: parsed },
    );
  }
  if (records.length === 0) {
    return { ok: false, error: "JSONL file contains no records." };
  }
  return { ok: true, raw: records, records };
}

function parseJsonRecords(
  text: string,
): { ok: true; raw: unknown; records: Record<string, unknown>[] } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    return {
      ok: false,
      error: `Invalid JSON data file: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  let list: unknown[] | null = Array.isArray(parsed) ? parsed : null;
  if (!list && parsed && typeof parsed === "object") {
    const rec = parsed as Record<string, unknown>;
    for (const key of ["rows", "items", "data", "results", "entries"]) {
      if (Array.isArray(rec[key])) {
        list = rec[key] as unknown[];
        break;
      }
    }
  }
  if (list) {
    const records = list.map((entry) =>
      entry && typeof entry === "object" && !Array.isArray(entry)
        ? (entry as Record<string, unknown>)
        : { value: entry },
    );
    return { ok: true, raw: parsed, records };
  }
  if (parsed && typeof parsed === "object") {
    const records = Object.entries(parsed as Record<string, unknown>).map(([key, value]) => ({
      key,
      value,
    }));
    return { ok: true, raw: parsed, records };
  }
  return { ok: false, error: "JSON data file must contain an object or array." };
}

function parseRecordsFromStructuredText(
  text: string,
  filePath: string,
  explicitFormat?: CardFileSource["format"],
): { ok: true; raw: unknown; records: Record<string, unknown>[] } | { ok: false; error: string } {
  const format = detectDataFormat(filePath, explicitFormat);
  if (format === "csv" || format === "tsv") {
    return parseDelimitedRecords(text, format === "tsv" ? "\t" : ",");
  }
  if (format === "jsonl") {
    return parseJsonlRecords(text);
  }
  return parseJsonRecords(text);
}

function toFiniteNumber(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const cleaned = value.trim().replace(/,/g, "");
    if (!cleaned) return null;
    const num = Number(cleaned);
    if (Number.isFinite(num)) return num;
  }
  return null;
}

function toCardTableCell(value: unknown): CardTableCell {
  if (value === null || value === undefined) return "";
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") return value.slice(0, MAX_CELL_CHARS);
  if (typeof value === "boolean") return value ? "true" : "false";
  try {
    return JSON.stringify(value).slice(0, MAX_CELL_CHARS);
  } catch {
    return String(value).slice(0, MAX_CELL_CHARS);
  }
}

function resolveTableFromStructuredText(
  text: string,
  filePath: string,
  sourceLabel: string,
  source: CardFileSource,
  requestedColumns?: CardTableColumn[],
): ResolveCardSourceOutcome {
  const parsed = parseRecordsFromStructuredText(text, filePath, source.format);
  if (!parsed.ok) return parsed;
  if (parsed.records.length === 0) {
    return { ok: false, error: "Data source contains no rows." };
  }

  const maxRows = Math.min(
    source.maxRows ?? INTERACTIVE_CARD_MAX_TABLE_ROWS,
    INTERACTIVE_CARD_MAX_TABLE_ROWS,
  );
  const truncated = parsed.records.length > maxRows;
  const slicedRecords = parsed.records.slice(0, maxRows);

  let columns: CardTableColumn[];
  if (requestedColumns && requestedColumns.length > 0) {
    columns = requestedColumns.slice(0, INTERACTIVE_CARD_MAX_TABLE_COLUMNS);
  } else {
    const keyOrder: string[] = [];
    const seen = new Set<string>();
    for (const rec of slicedRecords) {
      for (const key of Object.keys(rec)) {
        if (!seen.has(key)) {
          seen.add(key);
          keyOrder.push(key);
        }
        if (keyOrder.length >= INTERACTIVE_CARD_MAX_TABLE_COLUMNS) break;
      }
      if (keyOrder.length >= INTERACTIVE_CARD_MAX_TABLE_COLUMNS) break;
    }
    if (keyOrder.length === 0) {
      return { ok: false, error: "Could not infer any columns from the data source." };
    }
    columns = [];
    for (const key of keyOrder) {
      const sample = slicedRecords
        .map((r) => r[key])
        .filter((v) => v !== null && v !== undefined && v !== "");
      const mostlyNumeric = sample.length > 0 && sample.every((v) => toFiniteNumber(v) !== null);
      columns.push({
        key: key.slice(0, 60),
        label: key.slice(0, 80),
        sortable: true,
        ...(mostlyNumeric ? { align: "right" as const } : {}),
      });
    }
  }

  const rows: Record<string, CardTableCell>[] = slicedRecords.map((rec) => {
    const row: Record<string, CardTableCell> = {};
    for (const col of columns) {
      row[col.key] = toCardTableCell(rec[col.key]);
    }
    return row;
  });

  return {
    ok: true,
    resolved: { kind: "table", columns, rows },
    truncated,
    sourceLabel,
  };
}

function tryResolveDirectChartSlices(
  rawSlices: readonly unknown[],
  sourceLabel: string,
): ResolveCardSourceOutcome | null {
  const slices: CardChartSlice[] = [];
  for (const entry of rawSlices.slice(0, MAX_CHART_SLICES)) {
    if (!entry || typeof entry !== "object") continue;
    const e = entry as Record<string, unknown>;
    const label = typeof e.label === "string" ? e.label.trim().slice(0, 80) : "";
    const val = toFiniteNumber(e.value);
    if (label && val !== null && val >= 0) {
      slices.push({ label, value: val });
    }
  }
  if (slices.length === 0) return null;
  return {
    ok: true,
    resolved: { kind: "chart", slices },
    truncated: rawSlices.length > MAX_CHART_SLICES,
    sourceLabel,
  };
}

function tryResolveDirectChartSeries(
  obj: Record<string, unknown>,
  rawSeries: readonly unknown[],
  sourceLabel: string,
): ResolveCardSourceOutcome | null {
  const categories = Array.isArray(obj.categories)
    ? obj.categories
        .slice(0, INTERACTIVE_CARD_MAX_CHART_POINTS)
        .map((c) => String(c).slice(0, MAX_CATEGORY_CHARS))
    : undefined;
  const series: CardChartSeries[] = [];
  for (const entry of rawSeries.slice(0, INTERACTIVE_CARD_MAX_CHART_SERIES)) {
    if (!entry || typeof entry !== "object") continue;
    const e = entry as Record<string, unknown>;
    if (!Array.isArray(e.values)) continue;
    const name = typeof e.name === "string" && e.name.trim() ? e.name.trim().slice(0, 80) : "Value";
    const nums = e.values
      .slice(0, INTERACTIVE_CARD_MAX_CHART_POINTS)
      .map((v) => toFiniteNumber(v) ?? 0);
    if (nums.length > 0) {
      series.push({ name, values: nums });
    }
  }
  if (series.length === 0) return null;
  const targetLen = categories?.length ?? series[0]!.values.length;
  if (targetLen <= 0) return null;
  const normalizedSeries: CardChartSeries[] = [];
  for (const s of series) {
    const vals = s.values.slice(0, targetLen);
    if (vals.length !== targetLen) return null;
    normalizedSeries.push({ name: s.name, values: vals });
  }
  return {
    ok: true,
    resolved: {
      kind: "chart",
      ...(categories ? { categories } : {}),
      series: normalizedSeries,
    },
    truncated: Boolean(Array.isArray(obj.categories) && obj.categories.length > targetLen),
    sourceLabel,
  };
}

function tryResolveDirectChartObject(
  raw: unknown,
  chartType: "bar" | "line" | "pie" | "donut",
  sourceLabel: string,
): ResolveCardSourceOutcome | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const isCircular = chartType === "pie" || chartType === "donut";
  if (isCircular && Array.isArray(obj.slices)) {
    return tryResolveDirectChartSlices(obj.slices, sourceLabel);
  }
  if (!isCircular && Array.isArray(obj.series)) {
    return tryResolveDirectChartSeries(obj, obj.series, sourceLabel);
  }
  return null;
}

function resolveChartFromStructuredText(
  text: string,
  filePath: string,
  sourceLabel: string,
  source: CardFileSource,
  chartType: "bar" | "line" | "pie" | "donut",
): ResolveCardSourceOutcome {
  const parsed = parseRecordsFromStructuredText(text, filePath, source.format);
  if (!parsed.ok) return parsed;

  const direct = tryResolveDirectChartObject(parsed.raw, chartType, sourceLabel);
  if (direct) return direct;

  if (parsed.records.length === 0) {
    return { ok: false, error: "Chart data source contains no records." };
  }

  const keys = Object.keys(parsed.records[0]!);
  if (keys.length === 0) {
    return { ok: false, error: "Chart data source records have no fields." };
  }

  const numericKeys = keys.filter((k) =>
    parsed.records.some((rec) => toFiniteNumber(rec[k]) !== null),
  );
  const categoryKey =
    source.categoryKey && keys.includes(source.categoryKey)
      ? source.categoryKey
      : (keys.find((k) => !numericKeys.includes(k)) ?? keys[0]!);

  const selectedValueKeys = (
    source.valueKeys?.filter((k) => keys.includes(k)) ??
    numericKeys.filter((k) => k !== categoryKey)
  ).slice(0, INTERACTIVE_CARD_MAX_CHART_SERIES);

  if (selectedValueKeys.length === 0) {
    return { ok: false, error: "Chart data source has no numeric value columns." };
  }

  if (chartType === "pie" || chartType === "donut") {
    const valKey = selectedValueKeys[0]!;
    const truncated = parsed.records.length > MAX_CHART_SLICES;
    const slices: CardChartSlice[] = [];
    for (const rec of parsed.records.slice(0, MAX_CHART_SLICES)) {
      const label = String(rec[categoryKey] ?? "")
        .trim()
        .slice(0, 80);
      const val = toFiniteNumber(rec[valKey]);
      if (label && val !== null && val >= 0) {
        slices.push({ label, value: val });
      }
    }
    if (slices.length === 0) {
      return { ok: false, error: "No valid non-negative slices found for chart." };
    }
    return { ok: true, resolved: { kind: "chart", slices }, truncated, sourceLabel };
  }

  const truncated = parsed.records.length > INTERACTIVE_CARD_MAX_CHART_POINTS;
  const sliced = parsed.records.slice(0, INTERACTIVE_CARD_MAX_CHART_POINTS);
  const categories = sliced.map((rec, idx) => {
    const rawLabel = rec[categoryKey];
    const label = rawLabel === undefined || rawLabel === null ? `#${idx + 1}` : String(rawLabel);
    return label.slice(0, MAX_CATEGORY_CHARS);
  });
  const series: CardChartSeries[] = selectedValueKeys.map((key) => ({
    name: key.slice(0, 80),
    values: sliced.map((rec) => toFiniteNumber(rec[key]) ?? 0),
  }));

  return {
    ok: true,
    resolved: { kind: "chart", categories, series },
    truncated,
    sourceLabel,
  };
}

function resolveImageFromBuffer(
  buffer: Buffer,
  filePath: string,
  sourceLabel: string,
): ResolveCardSourceOutcome {
  const ext = path.extname(filePath).toLowerCase();
  const mimeType = IMAGE_MIME_BY_EXT[ext];
  if (!mimeType) {
    return {
      ok: false,
      error: `Unsupported image format (${ext || "unknown"}). Allowed: png, jpg, gif, webp, svg, avif.`,
    };
  }
  const dataUri = `data:${mimeType};base64,${buffer.toString("base64")}`;
  return {
    ok: true,
    resolved: { kind: "image", dataUri, mimeType },
    sourceLabel,
  };
}

export async function resolveCardSource(
  options: ResolveCardSourceOptions,
): Promise<ResolveCardSourceOutcome> {
  const { itemType, source, agentCwd, extraAllowedRoots } = options;

  if (source.kind === "git_diff") {
    if (itemType !== "diff") {
      return {
        ok: false,
        error: `git_diff source is only supported for diff items (got ${itemType}).`,
      };
    }
    return resolveGitDiff(source, agentCwd);
  }

  const maxBytes = itemType === "image" ? MAX_CARD_SOURCE_IMAGE_BYTES : MAX_CARD_SOURCE_TEXT_BYTES;
  const read = await readConfinedFile(
    source.path,
    agentCwd,
    maxBytes,
    extraAllowedRoots,
    options.allowsPath,
  );
  if (!read.ok) return read;

  const { buffer, realPath, sourceLabel } = read.file;
  if (itemType === "image") {
    return resolveImageFromBuffer(buffer, realPath, sourceLabel);
  }

  const text = buffer.toString("utf8");
  if (itemType === "code") {
    return resolveCodeFromText(text, realPath, sourceLabel, source);
  }
  if (itemType === "diff") {
    const normalized = text.replace(/\r\n/g, "\n");
    const trimmed = truncateTextByChars(normalized, MAX_DIFF_CHARS);
    return {
      ok: true,
      resolved: { kind: "diff", diff: trimmed.text, filePath: sourceLabel },
      truncated: trimmed.truncated,
      sourceLabel,
    };
  }
  if (itemType === "table") {
    return resolveTableFromStructuredText(text, realPath, sourceLabel, source, options.columns);
  }
  return resolveChartFromStructuredText(
    text,
    realPath,
    sourceLabel,
    source,
    options.chartType ?? "bar",
  );
}
