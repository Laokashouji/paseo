import { execFile } from "node:child_process";
import { mkdir, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { resolveCardSource } from "./sources.js";

const execFileAsync = promisify(execFile);

describe("resolveCardSource", () => {
  const tempDirs: string[] = [];

  async function makeTempDir(prefix: string): Promise<string> {
    const dir = await mkdtemp(path.join(os.tmpdir(), prefix));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("reads confined code snippets with line slicing and language inference", async () => {
    const workspace = await makeTempDir("paseo-card-src-ws-");
    await mkdir(path.join(workspace, "src"), { recursive: true });
    await writeFile(
      path.join(workspace, "src", "auth.ts"),
      ["line 1", "line 2", "export const ok = true;", "line 4", "line 5"].join("\n"),
    );

    const outcome = await resolveCardSource({
      agentId: "agent-1",
      itemType: "code",
      source: { kind: "file", path: "src/auth.ts", fromLine: 2, toLine: 4 },
      agentCwd: workspace,
    });

    expect(outcome.ok).toBe(true);
    if (!outcome.ok) return;
    expect(outcome.resolved).toEqual({
      kind: "code",
      code: "line 2\nexport const ok = true;\nline 4",
      language: "ts",
      totalLines: 5,
    });
    expect(outcome.sourceLabel).toBe("src/auth.ts:2-4");
  });

  it("blocks path traversal, disallowed absolute paths, and escaping symlinks", async () => {
    const workspace = await makeTempDir("paseo-card-src-ws-");
    const outsideDir = await mkdtemp(path.join(os.homedir(), ".paseo-card-escape-test-"));
    tempDirs.push(outsideDir);
    const secretFile = path.join(outsideDir, "secret.txt");
    await writeFile(secretFile, "top secret");
    await symlink(secretFile, path.join(workspace, "escape-link.txt"));

    const traversal = await resolveCardSource({
      agentId: "agent-1",
      itemType: "code",
      source: { kind: "file", path: "../outside.txt" },
      agentCwd: workspace,
    });
    expect(traversal.ok).toBe(false);

    const absoluteOutside = await resolveCardSource({
      agentId: "agent-1",
      itemType: "code",
      source: { kind: "file", path: secretFile },
      agentCwd: workspace,
    });
    expect(absoluteOutside.ok).toBe(false);

    const symlinkEscape = await resolveCardSource({
      agentId: "agent-1",
      itemType: "code",
      source: { kind: "file", path: "escape-link.txt" },
      agentCwd: workspace,
    });
    expect(symlinkEscape.ok).toBe(false);
  });

  it("parses CSV, JSON, and JSONL files into tables and charts with row limits", async () => {
    const workspace = await makeTempDir("paseo-card-src-data-");
    await writeFile(
      path.join(workspace, "metrics.csv"),
      'Service,Latency,Note\n"API, v1",42,"Fast"\nWorker,120,"Queued"\nCron,18,"Idle"\n',
    );
    await writeFile(
      path.join(workspace, "bench.json"),
      JSON.stringify([
        { suite: "cold", before: 420, after: 180 },
        { suite: "warm", before: 90, after: 35 },
      ]),
    );
    await writeFile(
      path.join(workspace, "events.jsonl"),
      `${JSON.stringify({ kind: "pass", count: 14 })}\n${JSON.stringify({ kind: "fail", count: 2 })}\n`,
    );

    const tableRes = await resolveCardSource({
      agentId: "agent-1",
      itemType: "table",
      source: { kind: "file", path: "metrics.csv", maxRows: 2 },
      agentCwd: workspace,
    });
    expect(tableRes.ok).toBe(true);
    if (!tableRes.ok || tableRes.resolved.kind !== "table") return;
    expect(tableRes.truncated).toBe(true);
    expect(tableRes.resolved.columns.map((c) => c.key)).toEqual(["Service", "Latency", "Note"]);
    expect(tableRes.resolved.rows).toEqual([
      { Service: "API, v1", Latency: "42", Note: "Fast" },
      { Service: "Worker", Latency: "120", Note: "Queued" },
    ]);

    const barChartRes = await resolveCardSource({
      agentId: "agent-1",
      itemType: "chart",
      chartType: "bar",
      source: {
        kind: "file",
        path: "bench.json",
        categoryKey: "suite",
        valueKeys: ["before", "after"],
      },
      agentCwd: workspace,
    });
    expect(barChartRes.ok).toBe(true);
    if (!barChartRes.ok || barChartRes.resolved.kind !== "chart") return;
    expect(barChartRes.resolved.categories).toEqual(["cold", "warm"]);
    expect(barChartRes.resolved.series).toEqual([
      { name: "before", values: [420, 90] },
      { name: "after", values: [180, 35] },
    ]);

    const pieChartRes = await resolveCardSource({
      agentId: "agent-1",
      itemType: "chart",
      chartType: "donut",
      source: { kind: "file", path: "events.jsonl" },
      agentCwd: workspace,
    });
    expect(pieChartRes.ok).toBe(true);
    if (!pieChartRes.ok || pieChartRes.resolved.kind !== "chart") return;
    expect(pieChartRes.resolved.slices).toEqual([
      { label: "pass", value: 14 },
      { label: "fail", value: 2 },
    ]);
  });

  it("loads local images as data URIs and rejects unsupported formats", async () => {
    const tmpDir = await makeTempDir("paseo-card-src-img-");
    const pngPath = path.join(tmpDir, "shot.png");
    const txtPath = path.join(tmpDir, "notes.txt");
    await writeFile(pngPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    await writeFile(txtPath, "not an image");

    const okImg = await resolveCardSource({
      agentId: "agent-1",
      itemType: "image",
      source: { kind: "file", path: pngPath },
      agentCwd: null,
    });
    expect(okImg.ok).toBe(true);
    if (okImg.ok && okImg.resolved.kind === "image") {
      expect(okImg.resolved.mimeType).toBe("image/png");
      expect(okImg.resolved.dataUri.startsWith("data:image/png;base64,")).toBe(true);
    }

    const badImg = await resolveCardSource({
      agentId: "agent-1",
      itemType: "image",
      source: { kind: "file", path: txtPath },
      agentCwd: null,
    });
    expect(badImg.ok).toBe(false);
  });

  it("resolves live git diffs safely and rejects unsafe refs", async () => {
    const repo = await makeTempDir("paseo-card-src-git-");
    await execFileAsync("git", ["init"], { cwd: repo });
    await execFileAsync("git", ["config", "user.email", "test@example.com"], { cwd: repo });
    await execFileAsync("git", ["config", "user.name", "Tester"], { cwd: repo });
    await writeFile(path.join(repo, "hello.txt"), "hello\nworld\n");
    await execFileAsync("git", ["add", "hello.txt"], { cwd: repo });
    await execFileAsync("git", ["commit", "-m", "init"], { cwd: repo });
    await writeFile(path.join(repo, "hello.txt"), "hello\npaseo\n");

    const workingDiff = await resolveCardSource({
      agentId: "agent-1",
      itemType: "diff",
      source: { kind: "git_diff", path: "hello.txt" },
      agentCwd: repo,
    });
    expect(workingDiff.ok).toBe(true);
    if (workingDiff.ok && workingDiff.resolved.kind === "diff") {
      expect(workingDiff.resolved.diff).toContain("-world");
      expect(workingDiff.resolved.diff).toContain("+paseo");
    }

    const injectedRef = await resolveCardSource({
      agentId: "agent-1",
      itemType: "diff",
      source: { kind: "git_diff", ref: "--output=/tmp/pwn" },
      agentCwd: repo,
    });
    expect(injectedRef.ok).toBe(false);
  });
});
