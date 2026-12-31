import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  EXIT_CODE_CONFLICTS,
  buildPullRequestSummary,
  executeUpstreamMinorMerge,
  formatSyncBranchName,
  isNewerMinorOrMajor,
  matchReconcileCommitForVersion,
  parseStableReleaseTag,
  planUpstreamMinorMerge,
  selectNextUpstreamMinorTarget,
} from "./upstream-minor-merge.mjs";

const CLI_SCRIPT = fileURLToPath(new URL("./upstream-minor-merge.mjs", import.meta.url));

function git(cwd, args) {
  return execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
}

function writeJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`);
}

function initGitRepo(dir, branch = "main") {
  git(dir, ["init", "-b", branch]);
  git(dir, ["config", "user.name", "Test User"]);
  git(dir, ["config", "user.email", "test@example.com"]);
}

function createFixtureRepos(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "paseo-upstream-minor-merge-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));

  const upstreamDir = path.join(root, "upstream");
  const forkDir = path.join(root, "fork");
  fs.mkdirSync(upstreamDir, { recursive: true });
  fs.mkdirSync(forkDir, { recursive: true });

  initGitRepo(upstreamDir, "main");
  writeJson(path.join(upstreamDir, "package.json"), { name: "paseo", version: "0.18.0" });
  fs.writeFileSync(path.join(upstreamDir, "shared.txt"), "base-line\n");
  git(upstreamDir, ["add", "."]);
  git(upstreamDir, ["commit", "-m", "chore: initial 0.18.0"]);
  git(upstreamDir, ["tag", "v0.18.0"]);

  // Clone into forkDir and create fork branch with custom fork file
  git(root, ["clone", upstreamDir, forkDir]);
  git(forkDir, ["config", "user.name", "Test User"]);
  git(forkDir, ["config", "user.email", "test@example.com"]);
  git(forkDir, ["remote", "rename", "origin", "upstream"]);
  git(forkDir, ["checkout", "-b", "fork"]);
  fs.writeFileSync(path.join(forkDir, "fork-only.txt"), "fork feature\n");
  git(forkDir, ["add", "."]);
  git(forkDir, ["commit", "-m", "feat(fork): add fork feature"]);

  return { root, upstreamDir, forkDir };
}

test("parseStableReleaseTag accepts stable vX.Y.Z tags and ignores prereleases and fork tags", () => {
  assert.deepEqual(parseStableReleaseTag("v0.19.0"), {
    tag: "v0.19.0",
    version: "0.19.0",
    major: 0,
    minor: 19,
    patch: 0,
  });
  assert.deepEqual(parseStableReleaseTag("refs/tags/v1.2.3"), {
    tag: "v1.2.3",
    version: "1.2.3",
    major: 1,
    minor: 2,
    patch: 3,
  });
  assert.equal(parseStableReleaseTag("v0.19.0-beta.1"), null);
  assert.equal(parseStableReleaseTag("fork-v0.18.501"), null);
  assert.equal(parseStableReleaseTag("release/0.19"), null);
});

test("isNewerMinorOrMajor triggers on minor/major bumps only, never patch-only bumps", () => {
  const current = { major: 0, minor: 18, patch: 1 };
  assert.equal(isNewerMinorOrMajor({ major: 0, minor: 18, patch: 2 }, current), false);
  assert.equal(isNewerMinorOrMajor({ major: 0, minor: 18, patch: 99 }, current), false);
  assert.equal(isNewerMinorOrMajor({ major: 0, minor: 19, patch: 0 }, current), true);
  assert.equal(isNewerMinorOrMajor({ major: 0, minor: 19, patch: 3 }, current), true);
  assert.equal(isNewerMinorOrMajor({ major: 1, minor: 0, patch: 0 }, current), true);
  assert.equal(isNewerMinorOrMajor({ major: 0, minor: 17, patch: 6 }, current), false);
});

test("selectNextUpstreamMinorTarget skips patch-only updates and picks highest stable tag in newer minor line", () => {
  const patchOnly = selectNextUpstreamMinorTarget({
    currentVersion: "0.18.1",
    upstreamTags: ["v0.18.0", "v0.18.1", "v0.18.2", "v0.19.0-beta.1", "fork-v0.18.501"],
  });
  assert.equal(patchOnly.needed, false);
  assert.equal(patchOnly.reason, "same-or-older-minor");
  assert.equal(patchOnly.latestStableTag, "v0.18.2");

  const newerMinor = selectNextUpstreamMinorTarget({
    currentVersion: "0.18.1",
    upstreamTags: ["v0.18.2", "v0.19.0", "v0.19.1", "v0.20.0-beta.1"],
  });
  assert.equal(newerMinor.needed, true);
  assert.equal(newerMinor.reason, "new-minor-release");
  assert.equal(newerMinor.targetTag, "v0.19.1");
  assert.equal(newerMinor.targetVersion, "0.19.1");

  const forcedPatch = selectNextUpstreamMinorTarget({
    currentVersion: "0.18.1",
    upstreamTags: ["v0.18.1", "v0.18.2"],
    force: true,
  });
  assert.equal(forcedPatch.needed, true);
  assert.equal(forcedPatch.reason, "forced-latest-stable");
  assert.equal(forcedPatch.targetTag, "v0.18.2");

  const explicitMain = selectNextUpstreamMinorTarget({
    currentVersion: "0.18.1",
    upstreamTags: ["v0.18.1"],
    explicitTarget: "main",
  });
  assert.equal(explicitMain.needed, true);
  assert.equal(explicitMain.targetKind, "main");
  assert.equal(formatSyncBranchName(explicitMain), "chore/sync-upstream-main");
});

test("matchReconcileCommitForVersion matches reconcile commits and rejects prerelease prefixes", () => {
  const commits = [
    { sha: "aaa111", subject: "feat: unrelated change" },
    { sha: "bbb222", subject: "chore(release): reconcile v0.19.0-beta.1 (#12000)" },
    { sha: "ccc333", subject: "chore(release): reconcile v0.19.0 (#12050)" },
    { sha: "ddd444", subject: "chore(release): reconcile main with 0.16.2 (#10132)" },
  ];

  assert.equal(matchReconcileCommitForVersion(commits, "0.19.0")?.sha, "ccc333");
  assert.equal(matchReconcileCommitForVersion(commits, "0.16.2")?.sha, "ddd444");
  assert.equal(matchReconcileCommitForVersion(commits, "0.19.1"), null);
});

test("buildPullRequestSummary produces Chinese PR and conflict issue copy without bare numbers", () => {
  const summary = buildPullRequestSummary({
    currentVersion: "0.18.1",
    targetKind: "tag",
    targetTag: "v0.19.0",
    mergeSha: "1234567890abcdef",
    resolution: "reconcile-commit",
    reconcileSubject: "chore(release): reconcile v0.19.0",
    commitCount: 42,
    branchName: "chore/sync-upstream-v0.19.0",
    conflictedFiles: ["packages/app/src/composer/index.tsx"],
    verifySummary: "- [x] `npm run typecheck` 通过",
  });

  assert.equal(summary.title, "merge(fork): 同步上游版本 v0.19.0");
  assert.match(summary.body, /0\.18\.1/);
  assert.match(summary.body, /123456789/);
  assert.match(summary.body, /npm run typecheck/);
  assert.match(summary.issueTitle, /v0\.19\.0.*冲突/);
  assert.match(summary.issueBody, /packages\/app\/src\/composer\/index\.tsx/);
  assert.match(summary.issueBody, /--target v0\.19\.0/);
});

test("resolves release-branch tag to reconcile commit on upstream/main and performs clean --no-ff merge", (t) => {
  const { upstreamDir, forkDir } = createFixtureRepos(t);

  // Add a normal upstream feature on main
  fs.writeFileSync(path.join(upstreamDir, "upstream-feature.txt"), "new upstream feature\n");
  git(upstreamDir, ["add", "."]);
  git(upstreamDir, ["commit", "-m", "feat: add upstream feature"]);

  // Simulate upstream short-lived release branch for v0.19.0 (NOT an ancestor of main)
  git(upstreamDir, ["checkout", "-b", "release/0.19.0"]);
  writeJson(path.join(upstreamDir, "package.json"), { name: "paseo", version: "0.19.0" });
  git(upstreamDir, ["add", "."]);
  git(upstreamDir, ["commit", "-m", "chore(release): cut 0.19.0"]);
  git(upstreamDir, ["tag", "v0.19.0"]);

  // Before reconcile lands on main, default mode waits for reconcile
  git(upstreamDir, ["checkout", "main"]);
  const waitingPlan = planUpstreamMinorMerge({
    repoRoot: forkDir,
    baseBranch: "fork",
    upstreamRemote: "upstream",
  });
  assert.equal(waitingPlan.needed, false);
  assert.equal(waitingPlan.waitingForReconcile, true);
  assert.equal(waitingPlan.reason, "waiting-for-reconcile");

  // Now upstream merges the reconcile commit onto main
  writeJson(path.join(upstreamDir, "package.json"), { name: "paseo", version: "0.19.0" });
  git(upstreamDir, ["add", "."]);
  git(upstreamDir, ["commit", "-m", "chore(release): reconcile v0.19.0"]);
  const reconcileSha = git(upstreamDir, ["rev-parse", "HEAD"]);

  // Add another post-release commit on main so reconcileSha !== upstream/main tip
  fs.writeFileSync(path.join(upstreamDir, "after-release.txt"), "post 0.19.0 work\n");
  git(upstreamDir, ["add", "."]);
  git(upstreamDir, ["commit", "-m", "feat: post-release work"]);

  const plan = planUpstreamMinorMerge({
    repoRoot: forkDir,
    baseBranch: "fork",
    upstreamRemote: "upstream",
  });
  assert.equal(plan.needed, true);
  assert.equal(plan.targetTag, "v0.19.0");
  assert.equal(plan.resolution, "reconcile-commit");
  assert.equal(plan.mergeSha, reconcileSha);
  assert.equal(plan.branchName, "chore/sync-upstream-v0.19.0");

  const result = executeUpstreamMinorMerge({
    repoRoot: forkDir,
    baseBranch: "fork",
    upstreamRemote: "upstream",
    noFetch: true,
  });
  assert.equal(result.status, "merged");
  assert.equal(git(forkDir, ["symbolic-ref", "--short", "HEAD"]), "chore/sync-upstream-v0.19.0");
  assert.equal(fs.existsSync(path.join(forkDir, "fork-only.txt")), true);
  assert.equal(fs.existsSync(path.join(forkDir, "upstream-feature.txt")), true);
  assert.equal(fs.existsSync(path.join(forkDir, "after-release.txt")), false);
  assert.equal(
    JSON.parse(fs.readFileSync(path.join(forkDir, "package.json"), "utf8")).version,
    "0.19.0",
  );

  // Verify the merge commit has two parents (regular --no-ff merge) and second parent is reconcileSha
  const parents = git(forkDir, ["rev-list", "--parents", "-n", "1", "HEAD"]).split(" ");
  assert.equal(parents.length, 3);
  assert.equal(parents[2], reconcileSha);
});

test("reports conflicted files and restores original branch cleanly under --abort-on-conflict", (t) => {
  const { upstreamDir, forkDir } = createFixtureRepos(t);

  // Diverge shared.txt in both fork and upstream v0.19.0
  fs.writeFileSync(path.join(forkDir, "shared.txt"), "fork-edited-line\n");
  git(forkDir, ["add", "shared.txt"]);
  git(forkDir, ["commit", "-m", "feat(fork): edit shared.txt"]);

  writeJson(path.join(upstreamDir, "package.json"), { name: "paseo", version: "0.19.0" });
  fs.writeFileSync(path.join(upstreamDir, "shared.txt"), "upstream-edited-line\n");
  git(upstreamDir, ["add", "."]);
  git(upstreamDir, ["commit", "-m", "chore(release): reconcile v0.19.0"]);
  git(upstreamDir, ["tag", "v0.19.0"]);

  const result = executeUpstreamMinorMerge({
    repoRoot: forkDir,
    baseBranch: "fork",
    upstreamRemote: "upstream",
    abortOnConflict: true,
  });

  assert.equal(result.status, "conflicts");
  assert.deepEqual(result.conflictedFiles, ["shared.txt"]);
  assert.equal(EXIT_CODE_CONFLICTS, 3);
  // Restored cleanly to fork branch with no lingering merge state or temporary sync branch
  assert.equal(git(forkDir, ["symbolic-ref", "--short", "HEAD"]), "fork");
  assert.equal(git(forkDir, ["status", "--porcelain"]), "");
  assert.equal(git(forkDir, ["branch", "--list", "chore/sync-upstream-v0.19.0"]), "");

  // CLI exits with EXIT_CODE_CONFLICTS (3) and render-summary consumes the JSON result
  const cliRun = spawnSync(
    process.execPath,
    [
      CLI_SCRIPT,
      "run",
      "--repo-root",
      forkDir,
      "--base-branch",
      "HEAD",
      "--upstream-remote",
      "upstream",
      "--no-fetch",
      "--abort-on-conflict",
      "--json",
    ],
    { encoding: "utf8" },
  );
  assert.equal(cliRun.status, EXIT_CODE_CONFLICTS);
  const parsedResult = JSON.parse(cliRun.stdout);
  assert.equal(parsedResult.status, "conflicts");
  assert.equal(parsedResult.plan.baseRef, "HEAD");
  assert.deepEqual(parsedResult.conflictedFiles, ["shared.txt"]);

  const resultPath = path.join(forkDir, ".tmp-conflict-result.json");
  fs.writeFileSync(resultPath, cliRun.stdout);
  const summaryRun = spawnSync(
    process.execPath,
    [CLI_SCRIPT, "render-summary", "--input", resultPath],
    { encoding: "utf8" },
  );
  assert.equal(summaryRun.status, 0, summaryRun.stderr);
  const summary = JSON.parse(summaryRun.stdout);
  assert.match(summary.issueTitle, /v0\.19\.0/);
  assert.match(summary.issueBody, /shared\.txt/);
});

test("skips merge when target commit is already merged into fork", (t) => {
  const { upstreamDir, forkDir } = createFixtureRepos(t);

  writeJson(path.join(upstreamDir, "package.json"), { name: "paseo", version: "0.19.0" });
  git(upstreamDir, ["add", "."]);
  git(upstreamDir, ["commit", "-m", "chore(release): reconcile v0.19.0"]);
  git(upstreamDir, ["tag", "v0.19.0"]);

  const first = executeUpstreamMinorMerge({
    repoRoot: forkDir,
    baseBranch: "fork",
    upstreamRemote: "upstream",
  });
  assert.equal(first.status, "merged");

  // Fast-forward fork to include the merge, then re-check with --force
  git(forkDir, ["checkout", "fork"]);
  git(forkDir, ["merge", "--ff-only", "chore/sync-upstream-v0.19.0"]);

  const second = planUpstreamMinorMerge({
    repoRoot: forkDir,
    baseBranch: "fork",
    upstreamRemote: "upstream",
    noFetch: true,
    force: true,
  });
  assert.equal(second.alreadyMerged, true);
  assert.equal(second.needed, false);
  assert.equal(second.reason, "already-merged");
});

test("restores existing sync branch SHA on --reset-branch --abort-on-conflict and handles re-tagged upstream v* tags", (t) => {
  const { upstreamDir, forkDir } = createFixtureRepos(t);

  // Diverge shared.txt in fork and upstream v0.19.0-beta.1 -> re-tagged v0.19.0-beta.1 + v0.19.0
  fs.writeFileSync(path.join(forkDir, "shared.txt"), "fork-line\n");
  git(forkDir, ["add", "shared.txt"]);
  git(forkDir, ["commit", "-m", "feat(fork): edit shared"]);

  // Pre-existing local sync branch with an unpushed local commit that must not be lost on conflict abort
  git(forkDir, ["checkout", "-b", "chore/sync-upstream-v0.19.0"]);
  fs.writeFileSync(path.join(forkDir, "wip-resolution.txt"), "precious work\n");
  git(forkDir, ["add", "wip-resolution.txt"]);
  git(forkDir, ["commit", "-m", "wip: manual conflict resolution"]);
  const preservedSha = git(forkDir, ["rev-parse", "HEAD"]);
  git(forkDir, ["checkout", "fork"]);

  // Upstream creates a beta tag, fork fetches it, then upstream re-tags that beta tag on a newer commit
  git(upstreamDir, ["tag", "v0.19.0-beta.1"]);
  planUpstreamMinorMerge({ repoRoot: forkDir, baseBranch: "fork", upstreamRemote: "upstream" });

  writeJson(path.join(upstreamDir, "package.json"), { name: "paseo", version: "0.19.0" });
  fs.writeFileSync(path.join(upstreamDir, "shared.txt"), "upstream-line\n");
  git(upstreamDir, ["add", "."]);
  git(upstreamDir, ["commit", "-m", "chore(release): reconcile v0.19.0"]);
  git(upstreamDir, ["tag", "-f", "v0.19.0-beta.1"]);
  git(upstreamDir, ["tag", "v0.19.0"]);

  const result = executeUpstreamMinorMerge({
    repoRoot: forkDir,
    baseBranch: "fork",
    upstreamRemote: "upstream",
    resetBranch: true,
    abortOnConflict: true,
  });

  assert.equal(result.status, "conflicts");
  assert.deepEqual(result.conflictedFiles, ["shared.txt"]);
  assert.equal(git(forkDir, ["symbolic-ref", "--short", "HEAD"]), "fork");
  assert.equal(git(forkDir, ["rev-parse", "refs/heads/chore/sync-upstream-v0.19.0"]), preservedSha);
});

test("conflict tracking stays on the fork and survives disabled Issues or denied labels", (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fork-conflict-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const report = fileURLToPath(new URL("./report-upstream-conflict.sh", import.meta.url));
  const body = path.join(dir, "body");
  fs.writeFileSync(body, "Conflicts in shared.txt");
  fs.writeFileSync(
    path.join(dir, "gh"),
    `#!/bin/bash
set -eu
[[ "$GH_REPO" == owner/fork ]] || exit 50
echo "$*" >> calls
case "$1 $2" in
  "api repos/owner/fork") echo "$ISSUES";;
  "issue list") echo "$EXISTING";;
  "issue create"|"issue view") echo "https://example.com/issue/7";;
  "issue edit") [[ "$4" == "--body-file" ]];;
  *) exit 1;;
esac
`,
    { mode: 0o755 },
  );
  for (const [enabled, existing] of [
    [false, false],
    [true, false],
    [true, true],
  ]) {
    fs.writeFileSync(path.join(dir, "calls"), "");
    fs.writeFileSync(path.join(dir, "summary"), "");
    const run = spawnSync("bash", [report, "Sync", body], {
      cwd: dir,
      encoding: "utf8",
      env: {
        PATH: dir + path.delimiter + process.env.PATH,
        GITHUB_REPOSITORY: "owner/fork",
        GH_REPO: "upstream/main",
        GITHUB_STEP_SUMMARY: path.join(dir, "summary"),
        ISSUES: String(enabled),
        EXISTING: JSON.stringify(existing ? [{ title: "Sync", number: 7 }] : []),
      },
    });
    assert.equal(run.status, 1, run.stderr);
    assert.match(run.stdout, /::error::Upstream merge hit conflicts/);
    const summary = fs.readFileSync(path.join(dir, "summary"), "utf8");
    const calls = fs.readFileSync(path.join(dir, "calls"), "utf8");
    assert.match(summary, /shared.txt/);
    assert.match(calls, /api repos\/owner\/fork /);
    if (!enabled) {
      assert.doesNotMatch(calls, /issue |label /);
      continue;
    }
    assert.match(summary, /example.com\/issue\/7/);
    assert.match(run.stdout, /::warning::Could not label/);
    if (existing) {
      assert.match(calls, /issue edit 7 --body-file/);
      assert.doesNotMatch(calls, /issue create/);
    } else {
      assert.equal(calls.match(/issue create/g)?.length, 1);
      assert.doesNotMatch(calls, /issue create .*--label/);
    }
  }
});
