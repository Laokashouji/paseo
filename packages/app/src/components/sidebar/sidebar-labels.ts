import {
  normalizeWorkspaceLabelName,
  workspaceLabelKey,
  type WorkspaceLabelColor,
  type WorkspaceLabelDefinition,
} from "@getpaseo/protocol/workspace-labels";
import { compareNames } from "@/utils/collation";
import type { SidebarWorkspaceEntry } from "@/hooks/use-sidebar-workspaces-list";
import { SIDEBAR_UNLABELLED_LABEL_KEY, type SidebarLabelFilter } from "@/stores/sidebar-view-store";
import type { StatusBucket, StatusGroup } from "@/hooks/sidebar-status-view-model";

export interface SidebarWorkspaceGroup {
  key: string;
  label: string;
  rows: SidebarWorkspaceEntry[];
  statusGroups?: SidebarWorkspaceGroup[];
  /** The header's icon. Null is a group with no header, whose rows cannot be collapsed. */
  leading:
    | { kind: "status"; bucket: StatusBucket }
    | { kind: "label"; color: WorkspaceLabelColor | null }
    | null;
}

export function statusWorkspaceGroups(groups: readonly StatusGroup[]): SidebarWorkspaceGroup[] {
  return groups.map((group) => ({
    key: group.bucket,
    label: group.label,
    rows: group.rows,
    leading: { kind: "status", bucket: group.bucket },
  }));
}

export function labelWorkspaceGroups(input: {
  rows: readonly SidebarWorkspaceEntry[];
  catalog: readonly WorkspaceLabelDefinition[];
  selected: readonly string[];
  unlabelled: string;
}): SidebarWorkspaceGroup[] {
  const definitions = new Map(input.catalog.map((label) => [workspaceLabelKey(label.name), label]));
  const selected = new Set(input.selected);
  const groups = new Map<string, SidebarWorkspaceGroup>();
  for (const row of input.rows) {
    const names = new Map<string, string>();
    for (const name of row.labels ?? []) {
      const key = workspaceLabelKey(name);
      if (key) names.set(key, name);
    }
    if (names.size === 0) names.set(SIDEBAR_UNLABELLED_LABEL_KEY, input.unlabelled);
    for (const [key, name] of names) {
      // 一个工作区可同时命中多个标签，筛选后只保留选中的组。
      if (selected.size && !selected.has(key)) continue;
      let group = groups.get(key);
      if (!group) {
        const definition = definitions.get(key);
        group = {
          key: `label:${key}`,
          label: definition?.name ?? normalizeWorkspaceLabelName(name),
          leading: { kind: "label", color: definition?.color ?? null },
          rows: [],
        };
        groups.set(key, group);
      }
      group.rows.push(row);
    }
  }
  const unlabelled = groups.get(SIDEBAR_UNLABELLED_LABEL_KEY);
  groups.delete(SIDEBAR_UNLABELLED_LABEL_KEY);
  const sorted = [...groups.values()].sort((a, b) => compareNames(a.label, b.label));
  if (unlabelled) sorted.push(unlabelled);
  return sorted;
}

/**
 * Applies the Labels page's selection to the sidebar.
 *
 * `Unlabelled` is a row like any other, so it is a key in the same list rather than a boolean
 * beside it; the only thing that makes it special is what the key asks of a workspace.
 * Selecting several labels includes workspaces carrying any of them.
 */
export function filterWorkspacesByLabels(
  input: { workspaces: readonly SidebarWorkspaceEntry[] } & SidebarLabelFilter,
): SidebarWorkspaceEntry[] {
  const { workspaces, labels } = input;
  if (labels.length === 0) return [...workspaces];
  return workspaces.filter((workspace) => {
    // Whitespace-only names normalize away, so `size === 0` is exactly "carries no real label"
    // and the empty key can only ever mean Unlabelled.
    const keys = new Set((workspace.labels ?? []).map(workspaceLabelKey).filter(Boolean));
    const matches = (key: string) =>
      key === SIDEBAR_UNLABELLED_LABEL_KEY ? keys.size === 0 : keys.has(key);
    return labels.some(matches);
  });
}
