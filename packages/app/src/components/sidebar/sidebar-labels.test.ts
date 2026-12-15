import { describe, expect, test } from "vitest";
import type { SidebarWorkspaceEntry } from "@/hooks/use-sidebar-workspaces-list";
import { SIDEBAR_UNLABELLED_LABEL_KEY } from "@/stores/sidebar-view-store";
import { filterWorkspacesByLabels, labelWorkspaceGroups } from "./sidebar-labels";

function workspace(
  workspaceId: string,
  labels: string[],
  pinnedAt: string | null = null,
): SidebarWorkspaceEntry {
  return {
    workspaceKey: `host:${workspaceId}`,
    serverId: "host",
    workspaceId,
    projectViewKey: "project",
    projectName: "Project",
    projectRootPath: "/repo",
    workspaceDirectory: `/repo/${workspaceId}`,
    workspaceDirectoryLabel: workspaceId,
    projectKind: "git",
    workspaceKind: "worktree",
    name: workspaceId,
    title: null,
    pinnedAt,
    labels,
    currentBranch: "main",
    statusBucket: "done",
    statusEnteredAt: null,
    waitingOn: 0,
    heartbeatCount: 0,
    attentionCount: 0,
    createdAt: null,
    lastUserMessageAt: null,
    archivingAt: null,
    diffStat: null,
    prHint: null,
    archiveHasUncommittedChanges: null,
    archiveUnpushedCommitCount: null,
    scripts: [],
    hasRunningScripts: false,
  };
}

describe("sidebar label groups", () => {
  const workspaces = [
    workspace("both", [" urgent ", "Front   End", "URGENT"]),
    workspace("blank", [" "]),
    workspace("one", ["front end"]),
    workspace("offline", ["  Missing   label  "]),
  ];
  const group = (selected: string[]) =>
    labelWorkspaceGroups({
      rows: workspaces,
      catalog: [
        { name: "Urgent", color: "red" },
        { name: "Front End", color: "sky" },
        { name: "Unused", color: "pink" },
      ],
      selected,
      unlabelled: "No label",
    }).map(({ key, label, rows, leading }) => ({
      key,
      label,
      ids: rows.map((row) => row.workspaceId),
      leading,
    }));

  test("uses catalog colors and keeps sorted rows once per matching group, then unlabelled", () => {
    expect(group([])).toEqual([
      {
        key: "label:front end",
        label: "Front End",
        ids: ["both", "one"],
        leading: { kind: "label", color: "sky" },
      },
      {
        key: "label:missing label",
        label: "Missing label",
        ids: ["offline"],
        leading: { kind: "label", color: null },
      },
      {
        key: "label:urgent",
        label: "Urgent",
        ids: ["both"],
        leading: { kind: "label", color: "red" },
      },
      { key: "label:", label: "No label", ids: ["blank"], leading: { kind: "label", color: null } },
    ]);
  });

  test("a multi-label row does not bring unselected groups back into a filtered list", () => {
    expect(group(["urgent", SIDEBAR_UNLABELLED_LABEL_KEY]).map(({ label }) => label)).toEqual([
      "Urgent",
      "No label",
    ]);
  });
});

describe("sidebar label filtering", () => {
  const workspaces = [
    workspace("one", ["Backend", "Urgent"], "2026-01-01"),
    workspace("two", ["Backend"]),
    workspace("three", []),
  ];

  function filtered(labels: string[]) {
    return filterWorkspacesByLabels({ workspaces, labels }).map((entry) => entry.workspaceId);
  }

  test("includes a workspace carrying any selected label", () => {
    expect(filtered([])).toEqual(["one", "two", "three"]);
    expect(filtered(["backend"])).toEqual(["one", "two"]);
    expect(filtered(["backend", "urgent"])).toEqual(["one", "two"]);
  });

  test("models Unlabelled as a row in the same list", () => {
    expect(filtered([SIDEBAR_UNLABELLED_LABEL_KEY])).toEqual(["three"]);
    expect(filtered(["backend", SIDEBAR_UNLABELLED_LABEL_KEY])).toEqual(["one", "two", "three"]);
  });

  test("reads whitespace-only label names as no label rather than as the Unlabelled key", () => {
    expect(
      filterWorkspacesByLabels({
        workspaces: [workspace("blank", ["   "])],
        labels: [SIDEBAR_UNLABELLED_LABEL_KEY],
      }).map((entry) => entry.workspaceId),
    ).toEqual(["blank"]);
  });
});
