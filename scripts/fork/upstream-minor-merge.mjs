import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { parseUpstreamVersion } from "./version-utils.mjs";

export const DEFAULT_UPSTREAM_URL = "https://github.com/getpaseo/paseo.git";
export const DEFAULT_UPSTREAM_REMOTE = "upstream";
export const DEFAULT_UPSTREAM_BRANCH = "main";
export const DEFAULT_ORIGIN_REMOTE = "origin";
export const DEFAULT_BASE_BRANCH = "fork";
export const EXIT_CODE_CONFLICTS = 3;

const STABLE_TAG_RE = /^v(?<major>\d+)\.(?<minor>\d+)\.(?<patch>\d+)$/;
const RECONCILE_SCAN_LIMIT = 300;

export function parseStableReleaseTag(rawTag) {
  const cleaned = String(rawTag ?? "")
    .trim()
    .replace(/^refs\/tags\//, "");
  const match = cleaned.match(STABLE_TAG_RE);
  if (!match?.groups) {
    return null;
  }
  const major = Number.parseInt(match.groups.major, 10);
  const minor = Number.parseInt(match.groups.minor, 10);
  const patch = Number.parseInt(match.groups.patch, 10);
  return {
    tag: cleaned,
    version: `${major}.${minor}.${patch}`,
    major,
    minor,
    patch,
  };
}

export function compareSemver(left, right) {
  if (left.major !== right.major) return left.major > right.major ? 1 : -1;
  if (left.minor !== right.minor) return left.minor > right.minor ? 1 : -1;
  if (left.patch !== right.patch) return left.patch > right.patch ? 1 : -1;
  return 0;
}

export function isNewerMinorOrMajor(candidate, current) {
  if (candidate.major !== current.major) {
    return candidate.major > current.major;
  }
  return candidate.minor > current.minor;
}

export function normalizeExplicitTarget(rawTarget) {
  const trimmed = String(rawTarget ?? "").trim();
  if (!trimmed) {
    return null;
  }
  if (trimmed === "main" || trimmed === "upstream/main") {
    return { kind: "main", raw: trimmed };
  }
  const normalizedTag = trimmed.startsWith("v") ? trimmed : `v${trimmed}`;
  const parsed = parseStableReleaseTag(normalizedTag);
  if (!parsed) {
    throw new Error(
      `Unsupported --target "${rawTarget}". Expected a stable upstream tag like v0.19.0 or "main".`,
    );
  }
  return { kind: "tag", ...parsed };
}

export function selectNextUpstreamMinorTarget({
  currentVersion,
  upstreamTags = [],
  explicitTarget = null,
  force = false,
}) {
  const current = parseUpstreamVersion(currentVersion);
  const uniqueTags = new Map();
  for (const rawTag of upstreamTags) {
    const parsed = parseStableReleaseTag(rawTag);
    if (parsed) {
      uniqueTags.set(parsed.tag, parsed);
    }
  }
  const stableTags = [...uniqueTags.values()].sort((a, b) => compareSemver(b, a));
  const latestStable = stableTags[0] ?? null;

  const explicit = normalizeExplicitTarget(explicitTarget);
  if (explicit) {
    if (explicit.kind === "main") {
      return {
        needed: true,
        reason: "explicit-main",
        targetKind: "main",
        currentVersion: current.version,
        targetTag: null,
        targetVersion: null,
        latestStableTag: latestStable?.tag ?? null,
      };
    }
    if (upstreamTags.length > 0 && !uniqueTags.has(explicit.tag)) {
      throw new Error(`Upstream tag "${explicit.tag}" was not found in fetched upstream tags.`);
    }
    return {
      needed: true,
      reason: "explicit-tag",
      targetKind: "tag",
      currentVersion: current.version,
      targetTag: explicit.tag,
      targetVersion: explicit.version,
      latestStableTag: latestStable?.tag ?? null,
    };
  }

  if (!latestStable) {
    return {
      needed: false,
      reason: "no-upstream-tags",
      targetKind: null,
      currentVersion: current.version,
      targetTag: null,
      targetVersion: null,
      latestStableTag: null,
    };
  }

  const newerMinor = isNewerMinorOrMajor(latestStable, current);
  if (!force && !newerMinor) {
    return {
      needed: false,
      reason: "same-or-older-minor",
      targetKind: null,
      currentVersion: current.version,
      targetTag: null,
      targetVersion: null,
      latestStableTag: latestStable.tag,
    };
  }

  return {
    needed: true,
    reason: newerMinor ? "new-minor-release" : "forced-latest-stable",
    targetKind: "tag",
    currentVersion: current.version,
    targetTag: latestStable.tag,
    targetVersion: latestStable.version,
    latestStableTag: latestStable.tag,
  };
}

export function matchReconcileCommitForVersion(commits, targetVersion) {
  const escapedVersion = String(targetVersion).replaceAll(".", "\\.");
  const versionPattern = new RegExp(`(?:^|[^0-9.])v?${escapedVersion}(?:$|[^0-9A-Za-z.-])`);
  for (const commit of commits) {
    const subject = String(commit.subject ?? "");
    if (!/\breconcile\b/i.test(subject)) {
      continue;
    }
    if (versionPattern.test(subject)) {
      return commit;
    }
  }
  return null;
}

export function formatSyncBranchName({ targetKind, targetVersion }) {
  if (targetKind === "main") {
    return "chore/sync-upstream-main";
  }
  return `chore/sync-upstream-v${targetVersion}`;
}

function describeResolution(resolution, reconcileSubject) {
  switch (resolution) {
    case "reconcile-commit":
      return `上游 main 上的版本对齐提交（${reconcileSubject ?? "reconcile"}）`;
    case "tag-on-main":
      return "上游 main 历史上的发布标签提交";
    case "tag-fallback":
      return "上游发布分支标签提交（尚未在 main 上合入 reconcile 提交，已启用回退模式）";
    case "upstream-main":
      return "上游 main 分支最新提交";
    default:
      return resolution ?? "未知";
  }
}

export function buildPullRequestSummary({
  currentVersion,
  targetTag,
  targetKind,
  mergeSha,
  resolution,
  reconcileSubject = null,
  commitCount = null,
  branchName,
  conflictedFiles = [],
  verifySummary = null,
}) {
  const targetLabel = targetKind === "main" ? "upstream/main" : (targetTag ?? "upstream/main");
  const shortSha = mergeSha ? mergeSha.slice(0, 9) : "unknown";
  const resolutionLabel = describeResolution(resolution, reconcileSubject);
  const countLine = typeof commitCount === "number" ? `- **新增上游提交数**：${commitCount}` : null;

  const prTitle = `merge(fork): 同步上游版本 ${targetLabel}`;
  const prLines = [
    "## 上游常规合并摘要",
    "",
    `- **当前 Fork 上游基线版本**：\`${currentVersion}\``,
    `- **目标上游版本**：\`${targetLabel}\`（\`${shortSha}\`）`,
    `- **合并基点解析**：${resolutionLabel}`,
    ...(countLine ? [countLine] : []),
    ...(verifySummary ? ["", "## 自动检查结果", "", verifySummary] : []),
    "",
    "## Fork 保留能力核查清单",
    "",
    "- [ ] GFM 表格单元格 `<br>` 换行修复（`packages/react-native-enriched-markdown` 与 Web 渲染器）",
    "- [ ] 协议层分片 AOT 校验器生成（`packages/protocol/scripts/generate-validation-aot.mjs`）",
    "- [ ] 客户端扩展 RPC 通道（`/branch`、`/btw`、交互式活卡片）",
    "- [ ] 桌面蓝图蓝图标适配（`scripts/fork/apply-icon.sh`，含 macOS `icon.icon`）",
    "- [ ] 保留的 Fork 功能（`/branch`、`/btw`、交互式卡片、多引用回复、侧边栏导航溢出菜单、一键归档、桌面 Markdown 输入框）",
    "",
    "## 合入后发版",
    "",
    "合入 `fork` 分支后，可执行 `./scripts/fork/release.sh` 预览版本，确认后运行 `./scripts/fork/release.sh --push` 触发多端构建发布。",
    "",
  ];

  const issueTitle = `上游版本 ${targetLabel} 常规合并存在冲突，需人工处理`;
  const conflictList =
    conflictedFiles.length > 0
      ? conflictedFiles.map((filePath) => `- \`${filePath}\``).join("\n")
      : "- （未获取到具体冲突文件列表，请本地运行合并命令查看）";
  const targetFlag = targetKind === "main" ? "--target main" : `--target ${targetLabel}`;
  const issueLines = [
    "## 合并阻塞摘要",
    "",
    `尝试将上游 \`${targetLabel}\`（\`${shortSha}\`）常规合并到 \`fork\` 分支时检测到冲突，未改动远端 \`fork\` 分支。`,
    "",
    `- **当前 Fork 上游基线版本**：\`${currentVersion}\``,
    `- **目标上游版本**：\`${targetLabel}\`（\`${shortSha}\`）`,
    `- **合并基点解析**：${resolutionLabel}`,
    ...(countLine ? [countLine] : []),
    "",
    `## 冲突文件列表（共 ${conflictedFiles.length} 个）`,
    "",
    conflictList,
    "",
    "## 本地复现与解决步骤",
    "",
    "```bash",
    `./scripts/fork/merge-upstream-minor.sh run ${targetFlag}`,
    "# 解决上述冲突并补充必要语义迁移后：",
    "git add -A && git commit",
    "npm run build:server && npm run typecheck && npm run lint",
    `git push -u origin ${branchName}`,
    "```",
    "",
  ];

  return {
    title: prTitle,
    body: prLines.join("\n"),
    issueTitle,
    issueBody: issueLines.join("\n"),
  };
}

function runCommand(command, repoRoot, args, { allowFailure = false } = {}) {
  const result = spawnSync(command, args, {
    cwd: repoRoot,
    encoding: "utf8",
  });
  if (result.error) {
    throw new Error(`Failed to execute ${command} ${args.join(" ")}: ${result.error.message}`, {
      cause: result.error,
    });
  }
  if (!allowFailure && result.status !== 0) {
    const detail = (result.stderr || result.stdout || "").trim();
    throw new Error(`${command} ${args.join(" ")} failed (exit ${result.status}): ${detail}`);
  }
  return result;
}

function runGit(repoRoot, args, options) {
  return runCommand("git", repoRoot, args, options);
}

function runGh(repoRoot, args, options) {
  return runCommand("gh", repoRoot, args, options);
}

export function ensureUpstreamRemote(repoRoot, { upstreamRemote, upstreamUrl }) {
  const check = runGit(repoRoot, ["remote", "get-url", upstreamRemote], { allowFailure: true });
  if (check.status === 0) {
    return check.stdout.trim();
  }
  if (!upstreamUrl) {
    throw new Error(
      `Git remote "${upstreamRemote}" does not exist and no --upstream-url was provided.`,
    );
  }
  runGit(repoRoot, ["remote", "add", upstreamRemote, upstreamUrl]);
  return upstreamUrl;
}

export function fetchUpstream(repoRoot, { upstreamRemote, upstreamBranch, upstreamUrl }) {
  ensureUpstreamRemote(repoRoot, { upstreamRemote, upstreamUrl });
  runGit(repoRoot, [
    "fetch",
    "--no-tags",
    upstreamRemote,
    `+refs/heads/${upstreamBranch}:refs/remotes/${upstreamRemote}/${upstreamBranch}`,
    "+refs/tags/v*:refs/tags/v*",
  ]);
}

function refExists(repoRoot, refName) {
  const res = runGit(repoRoot, ["rev-parse", "--verify", "--quiet", `${refName}^{commit}`], {
    allowFailure: true,
  });
  return res.status === 0;
}

export function resolveBaseRef(repoRoot, { baseBranch, originRemote }) {
  if (baseBranch === "HEAD" && refExists(repoRoot, "HEAD")) {
    return "HEAD";
  }
  if (refExists(repoRoot, `refs/heads/${baseBranch}`)) {
    return baseBranch;
  }
  const remoteRef = `${originRemote}/${baseBranch}`;
  if (refExists(repoRoot, `refs/remotes/${remoteRef}`)) {
    return remoteRef;
  }
  if (refExists(repoRoot, baseBranch)) {
    return baseBranch;
  }
  throw new Error(
    `Base branch "${baseBranch}" was not found locally or at "${remoteRef}". Fetch or pass --base-branch.`,
  );
}

export function readPackageVersionAtRef(repoRoot, gitRef) {
  const pkgRaw = runGit(repoRoot, ["show", `${gitRef}:package.json`]).stdout;
  const parsed = JSON.parse(pkgRaw);
  if (!parsed?.version) {
    throw new Error(`package.json at "${gitRef}" does not declare a valid "version" field.`);
  }
  return String(parsed.version);
}

function listUpstreamTags(repoRoot) {
  const out = runGit(repoRoot, ["tag", "-l", "v*"]).stdout;
  return out
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function readRecentMainCommits(repoRoot, upstreamMainRef) {
  const out = runGit(repoRoot, [
    "log",
    `--max-count=${RECONCILE_SCAN_LIMIT}`,
    "--format=%H%x09%s",
    upstreamMainRef,
  ]).stdout;
  return out
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const tabIndex = line.indexOf("\t");
      return {
        sha: tabIndex === -1 ? line.trim() : line.slice(0, tabIndex).trim(),
        subject: tabIndex === -1 ? "" : line.slice(tabIndex + 1).trim(),
      };
    });
}

function isAncestor(repoRoot, ancestorRef, descendantRef) {
  const res = runGit(repoRoot, ["merge-base", "--is-ancestor", ancestorRef, descendantRef], {
    allowFailure: true,
  });
  return res.status === 0;
}

export function resolveMergeTarget(
  repoRoot,
  { selection, upstreamMainRef, allowTagFallback = false },
) {
  if (!selection.needed) {
    return {
      ...selection,
      mergeRef: null,
      mergeSha: null,
      resolution: null,
      reconcileSubject: null,
      waitingForReconcile: false,
    };
  }

  if (selection.targetKind === "main") {
    const mainSha = runGit(repoRoot, ["rev-parse", `${upstreamMainRef}^{commit}`]).stdout.trim();
    return {
      ...selection,
      mergeRef: upstreamMainRef,
      mergeSha: mainSha,
      resolution: "upstream-main",
      reconcileSubject: null,
      waitingForReconcile: false,
    };
  }

  const tagSha = runGit(repoRoot, [
    "rev-parse",
    `refs/tags/${selection.targetTag}^{commit}`,
  ]).stdout.trim();
  if (isAncestor(repoRoot, tagSha, upstreamMainRef)) {
    return {
      ...selection,
      mergeRef: selection.targetTag,
      mergeSha: tagSha,
      resolution: "tag-on-main",
      reconcileSubject: null,
      waitingForReconcile: false,
    };
  }

  const recentCommits = readRecentMainCommits(repoRoot, upstreamMainRef);
  const reconcileCommit = matchReconcileCommitForVersion(recentCommits, selection.targetVersion);
  if (reconcileCommit) {
    return {
      ...selection,
      mergeRef: reconcileCommit.sha,
      mergeSha: reconcileCommit.sha,
      resolution: "reconcile-commit",
      reconcileSubject: reconcileCommit.subject,
      waitingForReconcile: false,
    };
  }

  if (allowTagFallback) {
    return {
      ...selection,
      mergeRef: selection.targetTag,
      mergeSha: tagSha,
      resolution: "tag-fallback",
      reconcileSubject: null,
      waitingForReconcile: false,
    };
  }

  return {
    ...selection,
    needed: false,
    reason: "waiting-for-reconcile",
    mergeRef: null,
    mergeSha: null,
    tagSha,
    resolution: "waiting-for-reconcile",
    reconcileSubject: null,
    waitingForReconcile: true,
  };
}

export function planUpstreamMinorMerge(options = {}) {
  const repoRoot = path.resolve(options.repoRoot ?? defaultRepoRoot());
  const baseBranch = options.baseBranch ?? DEFAULT_BASE_BRANCH;
  const originRemote = options.originRemote ?? DEFAULT_ORIGIN_REMOTE;
  const upstreamRemote = options.upstreamRemote ?? DEFAULT_UPSTREAM_REMOTE;
  const upstreamBranch = options.upstreamBranch ?? DEFAULT_UPSTREAM_BRANCH;
  const upstreamUrl = options.upstreamUrl ?? DEFAULT_UPSTREAM_URL;
  const upstreamMainRef = `${upstreamRemote}/${upstreamBranch}`;

  if (!options.noFetch) {
    fetchUpstream(repoRoot, { upstreamRemote, upstreamBranch, upstreamUrl });
  }

  if (!refExists(repoRoot, `refs/remotes/${upstreamMainRef}`)) {
    throw new Error(
      `Upstream branch ref "${upstreamMainRef}" does not exist. Run without --no-fetch or fetch ${upstreamRemote} first.`,
    );
  }

  const baseRef = resolveBaseRef(repoRoot, { baseBranch, originRemote });
  const baseSha = runGit(repoRoot, ["rev-parse", `${baseRef}^{commit}`]).stdout.trim();
  const currentVersion = readPackageVersionAtRef(repoRoot, baseRef);
  const upstreamTags = listUpstreamTags(repoRoot);

  const selection = selectNextUpstreamMinorTarget({
    currentVersion,
    upstreamTags,
    explicitTarget: options.explicitTarget ?? null,
    force: Boolean(options.force),
  });

  const resolved = resolveMergeTarget(repoRoot, {
    selection,
    upstreamMainRef,
    allowTagFallback: Boolean(options.allowTagFallback),
  });

  const alreadyMerged = Boolean(
    resolved.mergeSha && isAncestor(repoRoot, resolved.mergeSha, baseSha),
  );
  const needed = Boolean(resolved.needed && !alreadyMerged);
  const reason = alreadyMerged ? "already-merged" : resolved.reason;

  let commitCount = 0;
  if (resolved.mergeSha && !alreadyMerged) {
    const rawCount = runGit(repoRoot, [
      "rev-list",
      "--count",
      `${baseSha}..${resolved.mergeSha}`,
    ]).stdout.trim();
    commitCount = Number.parseInt(rawCount, 10) || 0;
  }

  const branchName =
    options.branchName ??
    (resolved.targetKind
      ? formatSyncBranchName({
          targetKind: resolved.targetKind,
          targetVersion: resolved.targetVersion,
        })
      : null);

  return {
    needed,
    alreadyMerged,
    waitingForReconcile: Boolean(resolved.waitingForReconcile),
    reason,
    baseBranch,
    baseRef,
    baseSha,
    currentVersion,
    latestStableTag: resolved.latestStableTag,
    targetKind: resolved.targetKind,
    targetTag: resolved.targetTag,
    targetVersion: resolved.targetVersion,
    mergeRef: resolved.mergeRef,
    mergeSha: resolved.mergeSha,
    resolution: resolved.resolution,
    reconcileSubject: resolved.reconcileSubject,
    commitCount,
    branchName,
  };
}

function getCurrentCheckoutTarget(repoRoot) {
  const branch = runGit(repoRoot, ["symbolic-ref", "--quiet", "--short", "HEAD"], {
    allowFailure: true,
  });
  if (branch.status === 0 && branch.stdout.trim()) {
    return branch.stdout.trim();
  }
  return runGit(repoRoot, ["rev-parse", "HEAD"]).stdout.trim();
}

function ensureCleanWorkingTree(repoRoot) {
  const status = runGit(repoRoot, ["status", "--porcelain"]).stdout.trim();
  if (status) {
    throw new Error(
      "Working tree has uncommitted changes. Commit, stash, or clean your working tree before running an upstream merge.",
    );
  }
}

function openOrUpdatePullRequest(repoRoot, { baseBranch, branchName, title, body }) {
  const listRes = runGh(repoRoot, [
    "pr",
    "list",
    "--base",
    baseBranch,
    "--head",
    branchName,
    "--state",
    "open",
    "--json",
    "number,url",
  ]);
  const existing = JSON.parse(listRes.stdout || "[]");
  if (Array.isArray(existing) && existing.length > 0) {
    const targetPr = existing[0];
    runGh(repoRoot, ["pr", "edit", String(targetPr.number), "--title", title, "--body", body]);
    return { action: "updated", url: targetPr.url, number: targetPr.number };
  }
  const createRes = runGh(repoRoot, [
    "pr",
    "create",
    "--base",
    baseBranch,
    "--head",
    branchName,
    "--title",
    title,
    "--body",
    body,
  ]);
  return { action: "created", url: createRes.stdout.trim(), number: null };
}

function restoreSyncBranchAfterAbort(
  repoRoot,
  { originalTarget, branchName, branchExists, previousBranchSha },
) {
  if (branchExists && previousBranchSha && originalTarget === branchName) {
    runGit(repoRoot, ["reset", "--hard", previousBranchSha], { allowFailure: true });
    return;
  }
  runGit(repoRoot, ["checkout", originalTarget], { allowFailure: true });
  if (!branchExists) {
    runGit(repoRoot, ["branch", "-D", branchName], { allowFailure: true });
  } else if (previousBranchSha) {
    runGit(repoRoot, ["branch", "-f", branchName, previousBranchSha], { allowFailure: true });
  }
}

export function executeUpstreamMinorMerge(options = {}) {
  const repoRoot = path.resolve(options.repoRoot ?? defaultRepoRoot());
  const originRemote = options.originRemote ?? DEFAULT_ORIGIN_REMOTE;
  const plan = planUpstreamMinorMerge({ ...options, repoRoot });

  if (!plan.needed) {
    return {
      status: "skipped",
      plan,
      mergeCommitSha: null,
      conflictedFiles: [],
      pullRequest: null,
    };
  }

  if (options.dryRun) {
    return {
      status: "dry-run",
      plan,
      mergeCommitSha: null,
      conflictedFiles: [],
      pullRequest: null,
    };
  }

  ensureCleanWorkingTree(repoRoot);
  const originalTarget = getCurrentCheckoutTarget(repoRoot);

  const branchExists = refExists(repoRoot, `refs/heads/${plan.branchName}`);
  if (branchExists && !options.resetBranch) {
    throw new Error(
      `Local branch "${plan.branchName}" already exists. Pass --reset-branch to reset it from "${plan.baseRef}", or continue on that branch manually.`,
    );
  }
  const previousBranchSha = branchExists
    ? runGit(repoRoot, ["rev-parse", `refs/heads/${plan.branchName}^{commit}`]).stdout.trim()
    : null;

  runGit(repoRoot, ["checkout", "-B", plan.branchName, plan.baseRef]);

  const targetLabel = plan.targetKind === "main" ? "upstream/main" : plan.targetTag;
  const commitMessage = `merge(fork): 同步上游版本 ${targetLabel}`;
  const mergeRes = runGit(
    repoRoot,
    ["merge", "--no-ff", "--no-edit", "-m", commitMessage, plan.mergeSha],
    { allowFailure: true },
  );

  if (mergeRes.status === 0) {
    const mergeCommitSha = runGit(repoRoot, ["rev-parse", "HEAD"]).stdout.trim();
    if (options.push) {
      runGit(repoRoot, ["push", "-u", originRemote, plan.branchName]);
    }

    let pullRequest = null;
    if (options.openPr) {
      if (!options.push) {
        throw new Error("--open-pr requires --push so the sync branch exists on the remote.");
      }
      const summary = buildPullRequestSummary(plan);
      pullRequest = openOrUpdatePullRequest(repoRoot, {
        baseBranch: plan.baseBranch,
        branchName: plan.branchName,
        title: summary.title,
        body: summary.body,
      });
    }

    return { status: "merged", plan, mergeCommitSha, conflictedFiles: [], pullRequest };
  }

  const conflictedFiles = runGit(repoRoot, ["diff", "--name-only", "--diff-filter=U"], {
    allowFailure: true,
  })
    .stdout.split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (conflictedFiles.length === 0) {
    runGit(repoRoot, ["merge", "--abort"], { allowFailure: true });
    restoreSyncBranchAfterAbort(repoRoot, {
      originalTarget,
      branchName: plan.branchName,
      branchExists,
      previousBranchSha,
    });
    const detail = (mergeRes.stderr || mergeRes.stdout || "").trim();
    throw new Error(`git merge failed without conflict markers: ${detail}`);
  }

  if (options.abortOnConflict) {
    runGit(repoRoot, ["merge", "--abort"]);
    restoreSyncBranchAfterAbort(repoRoot, {
      originalTarget,
      branchName: plan.branchName,
      branchExists,
      previousBranchSha,
    });
  }

  return { status: "conflicts", plan, mergeCommitSha: null, conflictedFiles, pullRequest: null };
}

function defaultRepoRoot() {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
}

function printUsage() {
  const lines = [
    "Usage: ./scripts/fork/merge-upstream-minor.sh <check|run|render-summary> [options]",
    "",
    "Commands:",
    "  check           Fetch upstream and check whether a newer minor release needs merging (default)",
    "  run             Create chore/sync-upstream-vX.Y.Z from fork and perform a regular --no-ff merge",
    "  render-summary  Read a JSON result file (--input <path>) and emit PR/Issue title & body JSON",
    "",
    "Options:",
    `  --base-branch <name>      Fork base branch to merge into (default: ${DEFAULT_BASE_BRANCH})`,
    `  --upstream-remote <name>  Upstream git remote name (default: ${DEFAULT_UPSTREAM_REMOTE})`,
    `  --upstream-url <url>      Upstream git URL if remote is missing (default: ${DEFAULT_UPSTREAM_URL})`,
    `  --upstream-branch <name>  Upstream main branch name (default: ${DEFAULT_UPSTREAM_BRANCH})`,
    `  --origin-remote <name>    Fork git remote name (default: ${DEFAULT_ORIGIN_REMOTE})`,
    "  --target <tag|main>       Explicit upstream tag (e.g. v0.19.0) or 'main'",
    "  --branch <name>           Override generated sync branch name",
    "  --no-fetch                Do not fetch upstream before checking",
    "  --allow-tag-fallback      Allow merging release tag directly if reconcile commit is not on main yet",
    "  --force                   Allow merging latest stable tag even within the same minor line",
    "  --dry-run                 Show planned merge without modifying branches or files",
    "  --reset-branch            Reset existing local sync branch from base branch before merging",
    "  --abort-on-conflict       Abort merge and restore original checkout if conflicts occur (exit 3)",
    "  --push                    Push sync branch to origin after a clean merge",
    "  --open-pr                 Open or update a PR against --base-branch after --push",
    "  --json                    Print structured JSON output",
    "  -h, --help                Show this help message",
  ];
  process.stdout.write(`${lines.join("\n")}\n`);
}

function parseCliArgs(argv) {
  const options = {
    command: "check",
    noFetch: false,
    allowTagFallback: false,
    force: false,
    dryRun: false,
    resetBranch: false,
    abortOnConflict: false,
    push: false,
    openPr: false,
    json: false,
    help: false,
  };

  const args = [...argv];
  if (args[0] && !args[0].startsWith("-")) {
    options.command = args.shift();
  }

  const valueFlags = new Map([
    ["--repo-root", "repoRoot"],
    ["--base-branch", "baseBranch"],
    ["--upstream-remote", "upstreamRemote"],
    ["--upstream-url", "upstreamUrl"],
    ["--upstream-branch", "upstreamBranch"],
    ["--origin-remote", "originRemote"],
    ["--target", "explicitTarget"],
    ["--branch", "branchName"],
    ["--input", "inputPath"],
    ["--verify-summary", "verifySummary"],
  ]);

  const booleanFlags = new Map([
    ["--no-fetch", "noFetch"],
    ["--allow-tag-fallback", "allowTagFallback"],
    ["--force", "force"],
    ["--dry-run", "dryRun"],
    ["--reset-branch", "resetBranch"],
    ["--abort-on-conflict", "abortOnConflict"],
    ["--push", "push"],
    ["--open-pr", "openPr"],
    ["--json", "json"],
    ["--help", "help"],
    ["-h", "help"],
  ]);

  for (let idx = 0; idx < args.length; idx += 1) {
    const token = args[idx];
    if (booleanFlags.has(token)) {
      options[booleanFlags.get(token)] = true;
      continue;
    }
    if (valueFlags.has(token)) {
      const value = args[idx + 1];
      if (value === undefined || value.startsWith("--")) {
        throw new Error(`Missing value for ${token}`);
      }
      options[valueFlags.get(token)] = value;
      idx += 1;
      continue;
    }
    throw new Error(`Unknown option: ${token}`);
  }

  return options;
}

function formatCheckHuman(plan) {
  const lines = [
    `Base branch: ${plan.baseRef} (${plan.baseSha.slice(0, 9)}, package.json=${plan.currentVersion})`,
    `Latest upstream stable tag: ${plan.latestStableTag ?? "(none)"}`,
    `Merge needed: ${plan.needed ? "yes" : "no"} (reason: ${plan.reason})`,
  ];
  if (plan.targetTag || plan.targetKind === "main") {
    const targetLabel = plan.targetKind === "main" ? "upstream/main" : plan.targetTag;
    lines.push(
      `Target: ${targetLabel} -> ${plan.mergeSha ? plan.mergeSha.slice(0, 9) : "pending"} (${plan.resolution ?? "n/a"})`,
    );
  }
  if (plan.needed) {
    lines.push(`Sync branch: ${plan.branchName} (+${plan.commitCount} upstream commits)`);
  }
  return `${lines.join("\n")}\n`;
}

function formatRunHuman(result) {
  const { plan } = result;
  if (result.status === "skipped") {
    return `${formatCheckHuman(plan)}No merge executed.\n`;
  }
  if (result.status === "dry-run") {
    return `${formatCheckHuman(plan)}[dry-run] Would merge ${plan.mergeSha.slice(0, 9)} into ${plan.branchName}.\n`;
  }
  if (result.status === "merged") {
    const lines = [
      `Merged ${plan.targetTag ?? "upstream/main"} (${plan.mergeSha.slice(0, 9)}) into ${plan.branchName} as ${result.mergeCommitSha.slice(0, 9)}.`,
    ];
    if (result.pullRequest?.url) {
      lines.push(`Pull Request (${result.pullRequest.action}): ${result.pullRequest.url}`);
    }
    return `${lines.join("\n")}\n`;
  }
  const lines = [
    `Merge conflicts detected when merging ${plan.targetTag ?? "upstream/main"} (${plan.mergeSha.slice(0, 9)}) into ${plan.branchName}:`,
    ...result.conflictedFiles.map((filePath) => `  - ${filePath}`),
  ];
  return `${lines.join("\n")}\n`;
}

function main(argv) {
  const options = parseCliArgs(argv);
  if (options.help) {
    printUsage();
    return 0;
  }

  if (options.command === "check") {
    const plan = planUpstreamMinorMerge(options);
    if (options.json) {
      process.stdout.write(`${JSON.stringify(plan, null, 2)}\n`);
    } else {
      process.stdout.write(formatCheckHuman(plan));
    }
    return 0;
  }

  if (options.command === "run") {
    const result = executeUpstreamMinorMerge(options);
    if (options.json) {
      process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      process.stdout.write(formatRunHuman(result));
    }
    return result.status === "conflicts" ? EXIT_CODE_CONFLICTS : 0;
  }

  if (options.command === "render-summary") {
    if (!options.inputPath) {
      throw new Error("render-summary requires --input <path-to-json>");
    }
    const payload = JSON.parse(fs.readFileSync(options.inputPath, "utf8"));
    const plan = payload.plan ?? payload;
    const summary = buildPullRequestSummary({
      ...plan,
      conflictedFiles: payload.conflictedFiles ?? [],
      verifySummary: options.verifySummary ?? null,
    });
    process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
    return 0;
  }

  throw new Error(`Unknown command "${options.command}". Expected check, run, or render-summary.`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  try {
    const exitCode = main(process.argv.slice(2));
    if (exitCode !== 0) {
      process.exitCode = exitCode;
    }
  } catch (error) {
    process.stderr.write(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
