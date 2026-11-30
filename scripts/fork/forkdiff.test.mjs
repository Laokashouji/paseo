import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  computeCoverage,
  matchGlob,
  parseCliArgs,
  parseForkYamlMetadata,
  parseForkYamlStructure,
  renderResolvedForkYaml,
} from "./forkdiff.mjs";
import { buildGitHubCompareUrl, enhanceForkDiffHtml } from "./forkdiff-theme.mjs";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

describe("matchGlob", () => {
  it("supports single-segment *, recursive **, and character classes", () => {
    assert.equal(matchGlob("scripts/fork/**", "scripts/fork/release.sh"), true);
    assert.equal(matchGlob("scripts/fork/**", "scripts/fork/nested/a.mjs"), true);
    assert.equal(
      matchGlob(
        "packages/server/src/server/agent/mcp-server*",
        "packages/server/src/server/agent/mcp-server.ts",
      ),
      true,
    );
    assert.equal(
      matchGlob(
        "packages/server/src/server/agent/mcp-server*",
        "packages/server/src/server/agent/mcp-server.test.ts",
      ),
      true,
    );
    assert.equal(
      matchGlob("packages/app/src/i18n/resources/*.ts", "packages/app/src/i18n/resources/zh-CN.ts"),
      true,
    );
    assert.equal(
      matchGlob(
        "packages/app/src/i18n/resources/*.ts",
        "packages/app/src/i18n/resources/nested/zh-CN.ts",
      ),
      false,
    );
    assert.equal(
      matchGlob(".github/workflows/fork-*.yml", ".github/workflows/fork-diff-pages.yml"),
      true,
    );
    assert.equal(matchGlob(".github/workflows/fork-*.yml", ".github/workflows/ci.yml"), false);
  });
});

describe("parseCliArgs", () => {
  it("parses space-separated and inline flag values", () => {
    const parsed = parseCliArgs([
      "--out",
      "_site/index.html",
      "--fork-ref=fork-v0.18.502",
      "--check-coverage",
      "--strict-coverage",
    ]);
    assert.equal(parsed.out, "_site/index.html");
    assert.equal(parsed.forkRef, "fork-v0.18.502");
    assert.equal(parsed.checkCoverage, true);
    assert.equal(parsed.strictCoverage, true);
  });

  it("rejects missing option values and flags consumed as values", () => {
    assert.throws(() => parseCliArgs(["--out"]), /Missing value for --out/);
    assert.throws(() => parseCliArgs(["--out", "--check-coverage"]), /Missing value for --out/);
    assert.throws(() => parseCliArgs(["--fork-yaml="]), /Missing value for --fork-yaml/);
    assert.throws(() => parseCliArgs(["--unknown-flag"]), /Unknown argument: --unknown-flag/);
  });
});

describe("renderResolvedForkYaml", () => {
  it("replaces base.ref and fork.ref with pinned commit hashes", () => {
    const sample = [
      'title: "Demo"',
      "base:",
      "  name: upstream/repo",
      "  url: https://github.com/upstream/repo",
      "  ref: refs/remotes/upstream/main",
      "fork:",
      "  name: me/repo",
      "  url: https://github.com/me/repo",
      "  ref: refs/heads/fork",
      "def:",
      '  title: "Diff"',
    ].join("\n");

    const rendered = renderResolvedForkYaml(sample, {
      baseHash: "1111111111111111111111111111111111111111",
      forkHash: "2222222222222222222222222222222222222222",
    });

    assert.match(
      rendered,
      /base:\n  name: upstream\/repo\n  url: https:\/\/github\.com\/upstream\/repo\n  hash: 1111111111111111111111111111111111111111/,
    );
    assert.match(
      rendered,
      /fork:\n  name: me\/repo\n  url: https:\/\/github\.com\/me\/repo\n  hash: 2222222222222222222222222222222222222222/,
    );
    assert.doesNotMatch(rendered, /\bref:/);
  });
});

describe("parseForkYamlStructure and computeCoverage", () => {
  it("ignores markdown bullets inside block scalars, strips inline comments, and respects ordered subsections", () => {
    const sample = [
      'title: "Demo"',
      "base:",
      "  name: upstream/repo",
      "  url: https://github.com/upstream/repo",
      "  ref: refs/remotes/upstream/main",
      "fork:",
      "  name: me/repo",
      "  url: https://github.com/me/repo",
      "  ref: refs/heads/fork",
      "def:",
      '  title: "Root"',
      "  description: |",
      "    - title: not a real section",
      "    globs:",
      '      - "not/a/glob.ts"',
      "  sub:",
      '    - title: "Cards"',
      "      description: |",
      "        - bullet inside prose",
      "      globs:",
      '        - "packages/app/src/i18n/resources/interactive-cards.ts" # inline comment',
      '    - title: "Other i18n"',
      "      globs:",
      '        - "packages/app/src/i18n/resources/**"',
      "ignore:",
      '- ".artifacts/**"',
    ].join("\n");

    const structure = parseForkYamlStructure(sample);
    assert.equal(structure.sections.length, 2);

    const coverage = computeCoverage(
      [
        ".artifacts/metrics.json",
        "packages/app/src/i18n/resources/interactive-cards.ts",
        "packages/app/src/i18n/resources/en.ts",
        "unclassified/foo.ts",
      ],
      structure,
    );

    assert.deepEqual(coverage.ignored, [".artifacts/metrics.json"]);
    assert.deepEqual(coverage.grouped[0].files, [
      "packages/app/src/i18n/resources/interactive-cards.ts",
    ]);
    assert.deepEqual(coverage.grouped[1].files, ["packages/app/src/i18n/resources/en.ts"]);
    assert.deepEqual(coverage.unmatched, ["unclassified/foo.ts"]);
  });

  it("parses the repository fork.yaml with feature modules and header metadata", () => {
    const yamlText = fs.readFileSync(path.join(REPO_ROOT, "fork.yaml"), "utf8");
    const structure = parseForkYamlStructure(yamlText);
    assert.ok(structure.sections.length >= 10);
    assert.ok(structure.sections.every((s) => s.title.length > 0 && s.globs.length > 0));
    assert.ok(structure.globalIgnore.includes(".artifacts/diff-subscription/**"));

    const metadata = parseForkYamlMetadata(yamlText);
    assert.equal(metadata.title, "Paseo Fork Diff — Laokashouji/paseo vs getpaseo/paseo");
    assert.equal(metadata.logo, "logo.png");
    assert.equal(metadata.baseName, "getpaseo/paseo");
    assert.equal(metadata.baseUrl, "https://github.com/getpaseo/paseo");
    assert.equal(metadata.forkName, "Laokashouji/paseo");
    assert.equal(metadata.forkUrl, "https://github.com/Laokashouji/paseo");
  });
});

describe("buildGitHubCompareUrl", () => {
  it("builds compare URLs from base/fork URLs and rejects unsafe schemes", () => {
    assert.equal(
      buildGitHubCompareUrl({
        baseUrl: "https://github.com/getpaseo/paseo/",
        forkUrl: "https://github.com/Laokashouji/paseo/",
        forkName: "custom-fork-label",
        baseHash: "d63f0204e5298836dd6d1b4412d0a3a739146e03",
        forkHash: "c407a667e0000000000000000000000000000000",
      }),
      "https://github.com/getpaseo/paseo/compare/d63f0204e5298836dd6d1b4412d0a3a739146e03...Laokashouji:paseo:c407a667e0000000000000000000000000000000",
    );

    assert.equal(
      buildGitHubCompareUrl({
        baseUrl: "javascript:alert(1)",
        forkUrl: "https://github.com/Laokashouji/paseo",
        baseHash: "abc1234",
        forkHash: "def5678",
      }),
      "",
    );
  });
});

describe("enhanceForkDiffHtml", () => {
  it("injects modern CSS theme and enhancement script idempotently with escaped metadata", () => {
    const sampleHtml = [
      "<!doctype html>",
      "<html><head><title>Demo</title></head>",
      '<body><main class="container-fluid"></main></body></html>',
    ].join("\n");

    const enhanced = enhanceForkDiffHtml(sampleHtml, {
      title: "Paseo </script> Diff",
      logo: "javascript:alert(1)",
      baseUrl: "https://github.com/getpaseo/paseo",
      forkUrl: "https://github.com/Laokashouji/paseo",
      baseHash: "d63f0204e5298836dd6d1b4412d0a3a739146e03",
      forkHash: "c407a667e0000000000000000000000000000000",
    });

    assert.match(enhanced, /<style id="paseo-forkdiff-theme">/);
    assert.match(enhanced, /<script id="paseo-forkdiff-enhance">/);
    assert.match(enhanced, /scroll-margin-top: 88px/);
    assert.match(enhanced, /:scope > \.row:first-child h4/);
    assert.doesNotMatch(enhanced, /Paseo <\/script> Diff/);
    assert.match(enhanced, /Paseo \\u003c\/script\\u003e Diff/);
    assert.doesNotMatch(enhanced, /javascript:alert/);
    assert.equal(enhanceForkDiffHtml(enhanced), enhanced);
  });
});
