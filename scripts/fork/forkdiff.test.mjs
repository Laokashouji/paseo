import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import {
  computeCoverage,
  matchGlob,
  parseForkYamlStructure,
  renderResolvedForkYaml,
} from "./forkdiff.mjs";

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
  it("respects global ignore and ordered subsection matching", () => {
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
      "  sub:",
      '    - title: "Cards"',
      "      globs:",
      '        - "packages/app/src/i18n/resources/interactive-cards.ts"',
      '    - title: "Other i18n"',
      "      globs:",
      '        - "packages/app/src/i18n/resources/**"',
      "ignore:",
      '  - ".artifacts/**"',
    ].join("\n");

    const structure = parseForkYamlStructure(sample);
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

  it("parses the repository fork.yaml with all 10 feature modules", () => {
    const yamlText = fs.readFileSync(path.join(REPO_ROOT, "fork.yaml"), "utf8");
    const structure = parseForkYamlStructure(yamlText);
    assert.equal(structure.sections.length, 10);
    assert.ok(structure.globalIgnore.includes(".artifacts/diff-subscription/**"));
  });
});
