#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { enhanceForkDiffHtml } from "./forkdiff-theme.mjs";

export const PINNED_FORKDIFF_MODULE =
  "github.com/protolambda/forkdiff@2f86c6bc60d8d963ec23d4f959fda8cdfff82c1e";

const DEFAULT_OUT_RELATIVE = ".dev/forkdiff/index.html";
const DEFAULT_FORK_YAML = "fork.yaml";
const DEFAULT_LOGO_SOURCE = "packages/desktop/assets/icon.png";

/**
 * Convert a doublestar-style glob pattern (supporting `**`, `*`, `?`, `[...]`)
 * into a RegExp for local coverage auditing of `fork.yaml`.
 */
export function globToRegExp(pattern) {
  let regex = "^";
  let index = 0;

  while (index < pattern.length) {
    if (pattern.startsWith("**/", index)) {
      regex += "(?:.*/)?";
      index += 3;
      continue;
    }

    if (pattern.startsWith("**", index)) {
      regex += ".*";
      index += 2;
      continue;
    }

    const ch = pattern[index];
    if (ch === "*") {
      regex += "[^/]*";
      index += 1;
      continue;
    }

    if (ch === "?") {
      regex += "[^/]";
      index += 1;
      continue;
    }

    if (ch === "[") {
      const closeIndex = pattern.indexOf("]", index + 1);
      if (closeIndex > index + 1) {
        const rawBody = pattern.slice(index + 1, closeIndex);
        const body = rawBody.startsWith("!") ? `^${rawBody.slice(1)}` : rawBody;
        regex += `[${body}]`;
        index = closeIndex + 1;
        continue;
      }
    }

    regex += "\\^$+?.()|{}[]".includes(ch) ? `\\${ch}` : ch;
    index += 1;
  }

  regex += "$";
  return new RegExp(regex);
}

export function matchGlob(pattern, filePath) {
  const normalizedPath = filePath.replace(/\\/g, "/");
  const normalizedPattern = pattern.replace(/\\/g, "/");
  return globToRegExp(normalizedPattern).test(normalizedPath);
}

function unquoteYamlScalar(raw) {
  const trimmed = raw.trim();
  if (trimmed.startsWith('"')) {
    const endQuote = trimmed.indexOf('"', 1);
    if (endQuote > 0) {
      return trimmed.slice(1, endQuote);
    }
  }
  if (trimmed.startsWith("'")) {
    const endQuote = trimmed.indexOf("'", 1);
    if (endQuote > 0) {
      return trimmed.slice(1, endQuote);
    }
  }
  const commentIndex = trimmed.indexOf(" #");
  return commentIndex >= 0 ? trimmed.slice(0, commentIndex).trim() : trimmed;
}

function isBlockScalarStart(trimmed) {
  return /:\s*[|>][+-]?\s*(#.*)?$/.test(trimmed);
}

function appendListItem(state, value) {
  if (state.listMode === "sub_globs" && state.currentSection) {
    state.currentSection.globs.push(value);
    return true;
  }
  if (state.listMode === "sub_ignore" && state.currentSection) {
    state.currentSection.ignore.push(value);
    return true;
  }
  if (state.listMode === "root_globs") {
    state.rootGlobs.push(value);
    return true;
  }
  if (state.listMode === "root_ignore") {
    state.rootIgnore.push(value);
    return true;
  }
  return false;
}

function updateDefSectionState(state, indent, trimmed) {
  const subTitleMatch = /^-\s+title:\s*(.*)$/.exec(trimmed);
  if (subTitleMatch && indent === 4) {
    state.currentSection = {
      title: unquoteYamlScalar(subTitleMatch[1]),
      globs: [],
      ignore: [],
    };
    state.sections.push(state.currentSection);
    state.listMode = null;
    state.listIndent = -1;
    return;
  }

  if (indent === 2 && (trimmed === "globs:" || trimmed === "ignore:")) {
    state.currentSection = null;
    state.listMode = trimmed === "globs:" ? "root_globs" : "root_ignore";
    state.listIndent = 4;
    return;
  }

  if (state.currentSection && indent === 6 && (trimmed === "globs:" || trimmed === "ignore:")) {
    state.listMode = trimmed === "globs:" ? "sub_globs" : "sub_ignore";
    state.listIndent = 8;
    return;
  }

  if (indent <= state.listIndent) {
    state.listMode = null;
    state.listIndent = -1;
  }
}

/**
 * Parse the `ignore` and `def.sub` sections from `fork.yaml` without external YAML deps.
 * Tracks multiline block scalars (`description: |`) so Markdown bullets inside prose are skipped.
 */
export function parseForkYamlStructure(yamlText) {
  const state = {
    globalIgnore: [],
    sections: [],
    rootGlobs: [],
    rootIgnore: [],
    topKey: null,
    currentSection: null,
    listMode: null,
    listIndent: -1,
    blockScalarIndent: null,
  };

  for (const rawLine of yamlText.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      continue;
    }

    const indent = rawLine.length - rawLine.trimStart().length;
    if (state.blockScalarIndent !== null) {
      if (indent > state.blockScalarIndent) {
        continue;
      }
      state.blockScalarIndent = null;
    }

    if (trimmed.startsWith("#")) {
      continue;
    }

    if (indent === 0 && !trimmed.startsWith("- ")) {
      state.currentSection = null;
      state.listMode = null;
      state.listIndent = -1;
      const keyMatch = /^([a-zA-Z0-9_-]+):/.exec(trimmed);
      state.topKey = keyMatch ? keyMatch[1] : null;
      if (isBlockScalarStart(trimmed)) {
        state.blockScalarIndent = indent;
      }
      continue;
    }

    if (state.topKey === "ignore" && trimmed.startsWith("- ")) {
      state.globalIgnore.push(unquoteYamlScalar(trimmed.slice(2)));
      continue;
    }

    if (state.topKey !== "def") {
      continue;
    }

    if (isBlockScalarStart(trimmed)) {
      state.blockScalarIndent = indent;
      state.listMode = null;
      state.listIndent = -1;
      continue;
    }

    if (state.listMode && indent >= state.listIndent && trimmed.startsWith("- ")) {
      if (appendListItem(state, unquoteYamlScalar(trimmed.slice(2)))) {
        continue;
      }
    }

    updateDefSectionState(state, indent, trimmed);
  }

  return {
    globalIgnore: state.globalIgnore,
    sections: state.sections,
    rootGlobs: state.rootGlobs,
    rootIgnore: state.rootIgnore,
  };
}

/**
 * Simulate `protolambda/forkdiff`'s exact file assignment order:
 * 1. global `ignore`
 * 2. `def.sub` in order (`ignore` then `globs` per subsection, each consuming from `remaining`)
 * 3. root `def.ignore` then `def.globs`
 * 4. remaining unmatched files ("Other changes")
 */
export function computeCoverage(changedFiles, structure) {
  const remaining = new Set(changedFiles);
  const ignored = [];

  for (const file of [...remaining].sort()) {
    if (structure.globalIgnore.some((pattern) => matchGlob(pattern, file))) {
      ignored.push(file);
      remaining.delete(file);
    }
  }

  const grouped = structure.sections.map((section) => {
    const files = [];
    const sectionIgnored = [];
    for (const file of [...remaining].sort()) {
      if (section.ignore.some((pattern) => matchGlob(pattern, file))) {
        sectionIgnored.push(file);
        remaining.delete(file);
        continue;
      }
      if (section.globs.some((pattern) => matchGlob(pattern, file))) {
        files.push(file);
        remaining.delete(file);
      }
    }
    return {
      title: section.title,
      files,
      ignored: sectionIgnored,
    };
  });

  const rootFiles = [];
  for (const file of [...remaining].sort()) {
    if (structure.rootIgnore.some((pattern) => matchGlob(pattern, file))) {
      ignored.push(file);
      remaining.delete(file);
      continue;
    }
    if (structure.rootGlobs.some((pattern) => matchGlob(pattern, file))) {
      rootFiles.push(file);
      remaining.delete(file);
    }
  }

  return {
    grouped,
    rootFiles,
    ignored,
    unmatched: [...remaining].sort(),
  };
}

/**
 * Extract top-level page metadata (`title`, `logo`, `base.{name,url}`, `fork.{name,url}`)
 * directly from `fork.yaml` so the HTML enhancement layer shares a single source of truth.
 */
const TOP_LEVEL_META_FIELDS = {
  title: "title",
  logo: "logo",
};

const NESTED_META_FIELDS = {
  "base.name": "baseName",
  "base.url": "baseUrl",
  "fork.name": "forkName",
  "fork.url": "forkUrl",
};

export function parseForkYamlMetadata(yamlText) {
  const meta = {
    title: "",
    logo: "",
    baseName: "",
    baseUrl: "",
    forkName: "",
    forkUrl: "",
  };

  let section = null;
  for (const rawLine of yamlText.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const indent = rawLine.length - rawLine.trimStart().length;
    if (indent === 0) {
      const topMatch = /^([a-zA-Z0-9_-]+):\s*(.*)$/.exec(trimmed);
      section = topMatch ? topMatch[1] : null;
      const topField = section ? TOP_LEVEL_META_FIELDS[section] : undefined;
      if (topField && topMatch[2]) {
        meta[topField] = unquoteYamlScalar(topMatch[2]);
      }
      continue;
    }

    if (indent === 2 && section) {
      const fieldMatch = /^(name|url):\s*(.+)$/.exec(trimmed);
      const targetKey = fieldMatch ? NESTED_META_FIELDS[`${section}.${fieldMatch[1]}`] : undefined;
      if (targetKey) {
        meta[targetKey] = unquoteYamlScalar(fieldMatch[2]);
      }
    }
  }

  return meta;
}

/**
 * Produce a resolved copy of `fork.yaml` with `base.hash` and `fork.hash`
 * pinned to exact commit SHAs (replacing any `ref:` or `hash:` lines).
 */
export function renderResolvedForkYaml(yamlText, { baseHash, forkHash }) {
  const lines = yamlText.split(/\r?\n/);
  const out = [];
  let section = null;
  let replacedBase = false;
  let replacedFork = false;

  for (const line of lines) {
    const trimmed = line.trim();
    const indent = line.length - line.trimStart().length;

    if (indent === 0 && trimmed && !trimmed.startsWith("#")) {
      const match = /^([a-zA-Z0-9_-]+):/.exec(trimmed);
      section = match ? match[1] : null;
      out.push(line);
      continue;
    }

    if (section === "base" && indent === 2 && /^(ref|hash):/.test(trimmed)) {
      if (!replacedBase) {
        out.push(`  hash: ${baseHash}`);
        replacedBase = true;
      }
      continue;
    }

    if (section === "fork" && indent === 2 && /^(ref|hash):/.test(trimmed)) {
      if (!replacedFork) {
        out.push(`  hash: ${forkHash}`);
        replacedFork = true;
      }
      continue;
    }

    out.push(line);
  }

  if (!replacedBase) {
    throw new Error("Could not find base.ref or base.hash in fork.yaml");
  }
  if (!replacedFork) {
    throw new Error("Could not find fork.ref or fork.hash in fork.yaml");
  }

  return out.join("\n");
}

function runGit(repoRoot, args, { allowFailure = false } = {}) {
  const result = spawnSync("git", args, {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
  });
  if (result.error && !allowFailure) {
    throw new Error(`git ${args.join(" ")} failed to spawn: ${result.error.message}`);
  }
  if (result.status !== 0 && !allowFailure) {
    const stderr = (result.stderr ?? "").trim();
    throw new Error(`git ${args.join(" ")} failed: ${stderr || `exit ${result.status}`}`);
  }
  return result;
}

function resolveCommitRef(repoRoot, ref) {
  return runGit(repoRoot, ["rev-parse", "--verify", `${ref}^{commit}`]).stdout.trim();
}

function resolveUpstreamRef(repoRoot, explicitRef) {
  if (explicitRef) {
    resolveCommitRef(repoRoot, explicitRef);
    return explicitRef;
  }

  const candidates = ["refs/remotes/upstream/main", "refs/heads/main", "refs/remotes/origin/main"];
  for (const candidate of candidates) {
    const check = runGit(repoRoot, ["rev-parse", "--verify", "--quiet", `${candidate}^{commit}`], {
      allowFailure: true,
    });
    if (!check.error && check.status === 0) {
      return candidate;
    }
  }

  throw new Error(
    `Could not locate upstream ref (tried ${candidates.join(", ")}). Pass --upstream-ref explicitly or fetch upstream.`,
  );
}

function requireOptionValue(flag, inlineValue, argv, nextIndex) {
  const value = inlineValue !== undefined ? inlineValue : argv[nextIndex];
  if (value === undefined || value === "" || (inlineValue === undefined && value.startsWith("-"))) {
    throw new Error(`Missing value for ${flag}`);
  }
  return value;
}

const VALUE_FLAG_TO_KEY = {
  "--out": "out",
  "--fork-yaml": "forkYaml",
  "--upstream-ref": "upstreamRef",
  "--fork-ref": "forkRef",
  "--forkdiff-bin": "forkdiffBin",
};

export function parseCliArgs(argv) {
  const args = {
    out: DEFAULT_OUT_RELATIVE,
    forkYaml: DEFAULT_FORK_YAML,
    upstreamRef: "",
    forkRef: "HEAD",
    forkdiffBin: "",
    checkCoverage: false,
    strictCoverage: false,
    help: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    const eqIndex = token.indexOf("=");
    const flag = eqIndex > 0 ? token.slice(0, eqIndex) : token;
    const inlineValue = eqIndex > 0 ? token.slice(eqIndex + 1) : undefined;

    const valueKey = VALUE_FLAG_TO_KEY[flag];
    if (valueKey) {
      args[valueKey] = requireOptionValue(flag, inlineValue, argv, index + 1);
      if (inlineValue === undefined) {
        index += 1;
      }
      continue;
    }

    if (token === "--check-coverage") {
      args.checkCoverage = true;
      continue;
    }
    if (token === "--strict-coverage") {
      args.strictCoverage = true;
      continue;
    }
    if (token === "-h" || token === "--help") {
      args.help = true;
      continue;
    }

    throw new Error(`Unknown argument: ${token}`);
  }

  return args;
}

function printUsage() {
  console.log(`Usage: ./scripts/fork/build-forkdiff.sh [options]

Options:
  --out <path>            Output HTML file path (default: ${DEFAULT_OUT_RELATIVE})
  --fork-yaml <path>      Fork definition YAML path (default: ${DEFAULT_FORK_YAML})
  --upstream-ref <ref>    Upstream ref used to compute merge-base (default: auto-detect upstream/main)
  --fork-ref <ref>        Fork commit/ref to compare (default: HEAD)
  --forkdiff-bin <path>   Explicit path to protolambda/forkdiff binary
  --check-coverage        Audit fork.yaml glob coverage without running forkdiff
  --strict-coverage       Exit non-zero if any changed file is unclassified ("Other changes")
  -h, --help              Show this help message`);
}

function findCommandInPath(commandName) {
  const result = spawnSync("which", [commandName], { encoding: "utf8" });
  if (!result.error && result.status === 0) {
    const found = (result.stdout ?? "").trim();
    if (found) {
      return found;
    }
  }
  return null;
}

function resolveForkdiffRunner(explicitBin) {
  if (explicitBin) {
    return { command: explicitBin, prefixArgs: [] };
  }

  const inPath = findCommandInPath("forkdiff");
  if (inPath) {
    return { command: inPath, prefixArgs: [] };
  }

  const goBinCandidate = path.join(os.homedir(), "go", "bin", "forkdiff");
  if (fs.existsSync(goBinCandidate)) {
    return { command: goBinCandidate, prefixArgs: [] };
  }

  const goCmd = findCommandInPath("go");
  if (goCmd) {
    return { command: goCmd, prefixArgs: ["run", PINNED_FORKDIFF_MODULE] };
  }

  return null;
}

function printCoverageSummary(coverage, { baseHash, forkHash, upstreamRef, forkRef }) {
  const totalMatched =
    coverage.grouped.reduce((sum, section) => sum + section.files.length, 0) +
    coverage.rootFiles.length;
  const totalSectionIgnored = coverage.grouped.reduce(
    (sum, section) => sum + section.ignored.length,
    0,
  );
  const totalIgnored = coverage.ignored.length + totalSectionIgnored;
  const totalFiles = totalMatched + totalIgnored + coverage.unmatched.length;

  console.log("=== Paseo Fork Diff Summary ===");
  console.log(`  Upstream ref : ${upstreamRef}`);
  console.log(`  Merge-base   : ${baseHash.slice(0, 12)}`);
  console.log(`  Fork ref     : ${forkRef} (${forkHash.slice(0, 12)})`);
  console.log(
    `  Files        : ${totalFiles} total (${totalMatched} categorized, ${totalIgnored} ignored, ${coverage.unmatched.length} unmatched)`,
  );
  console.log("");
  for (const section of coverage.grouped) {
    const ignoredSuffix = section.ignored.length > 0 ? ` (${section.ignored.length} ignored)` : "";
    console.log(`  - ${section.title}: ${section.files.length} files${ignoredSuffix}`);
  }
  if (totalIgnored > 0) {
    console.log(`  - Ignored (total): ${totalIgnored} files`);
  }
  if (coverage.unmatched.length > 0) {
    console.log("");
    console.log("  Unmatched files (would appear under 'Other changes'):");
    for (const file of coverage.unmatched) {
      console.log(`    - ${file}`);
    }
  }
}

function main(argv) {
  const args = parseCliArgs(argv);
  if (args.help) {
    printUsage();
    return;
  }

  const scriptDir = path.dirname(fileURLToPath(import.meta.url));
  const repoRoot = path.resolve(scriptDir, "../..");
  const forkYamlPath = path.resolve(repoRoot, args.forkYaml);
  const outPath = path.resolve(repoRoot, args.out);

  const upstreamRef = resolveUpstreamRef(repoRoot, args.upstreamRef);
  const forkHash = resolveCommitRef(repoRoot, args.forkRef);
  const upstreamHash = resolveCommitRef(repoRoot, upstreamRef);
  const baseHash = runGit(repoRoot, ["merge-base", upstreamHash, forkHash]).stdout.trim();

  const yamlText = fs.readFileSync(forkYamlPath, "utf8");
  const structure = parseForkYamlStructure(yamlText);
  const changedOutput = runGit(repoRoot, [
    "-c",
    "core.quotepath=false",
    "diff",
    "--no-renames",
    "--name-only",
    `${baseHash}..${forkHash}`,
  ]).stdout.trim();
  const changedFiles = changedOutput ? changedOutput.split(/\r?\n/).filter(Boolean) : [];
  const coverage = computeCoverage(changedFiles, structure);

  printCoverageSummary(coverage, {
    baseHash,
    forkHash,
    upstreamRef,
    forkRef: args.forkRef,
  });

  if (args.strictCoverage && coverage.unmatched.length > 0) {
    process.exitCode = 1;
    console.error(
      `\nStrict coverage check failed: ${coverage.unmatched.length} file(s) are not classified in ${args.forkYaml}.`,
    );
    return;
  }

  if (args.checkCoverage) {
    return;
  }

  const runner = resolveForkdiffRunner(args.forkdiffBin);
  if (!runner) {
    throw new Error(
      [
        "Neither `forkdiff` nor `go` was found on this machine.",
        "Install Go and protolambda/forkdiff locally with:",
        `  brew install go && go install ${PINNED_FORKDIFF_MODULE}`,
        "Or audit fork.yaml coverage without Go using:",
        "  ./scripts/fork/build-forkdiff.sh --check-coverage",
      ].join("\n"),
    );
  }

  const outDir = path.dirname(outPath);
  fs.mkdirSync(outDir, { recursive: true });

  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "paseo-forkdiff-"));
  const resolvedYamlPath = path.join(tempDir, "fork.resolved.yaml");
  try {
    const resolvedYaml = renderResolvedForkYaml(yamlText, { baseHash, forkHash });
    fs.writeFileSync(resolvedYamlPath, resolvedYaml, "utf8");

    const runResult = spawnSync(
      runner.command,
      [...runner.prefixArgs, "-repo", repoRoot, "-fork", resolvedYamlPath, "-out", outPath],
      {
        cwd: repoRoot,
        stdio: "inherit",
      },
    );
    if (runResult.error) {
      throw new Error(`Failed to run ${runner.command}: ${runResult.error.message}`);
    }
    if (runResult.status !== 0) {
      throw new Error(`forkdiff exited with code ${runResult.status ?? 1}`);
    }
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }

  const rawHtml = fs.readFileSync(outPath, "utf8");
  const pageMeta = parseForkYamlMetadata(yamlText);
  const styledHtml = enhanceForkDiffHtml(rawHtml, {
    ...pageMeta,
    baseHash,
    forkHash,
  });
  fs.writeFileSync(outPath, styledHtml, "utf8");

  const logoSource = path.resolve(repoRoot, DEFAULT_LOGO_SOURCE);
  if (fs.existsSync(logoSource)) {
    fs.copyFileSync(logoSource, path.join(outDir, "logo.png"));
  }

  console.log(`\nGenerated Fork Diff page: ${outPath}`);
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectExecution) {
  try {
    main(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
