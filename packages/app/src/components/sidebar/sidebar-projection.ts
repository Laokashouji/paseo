import type { TFunction } from "i18next";
import type { WorkspaceLabelDefinition } from "@getpaseo/protocol/workspace-labels";
import { buildStatusGroups } from "@/hooks/sidebar-status-view-model";
import { sortUngroupedWorkspaces } from "@/hooks/sidebar-ungrouped-view-model";
import {
  splitPinnedSidebarGroups,
  type PinnedSidebarGroups,
  type PinnedSidebarKeys,
} from "@/hooks/use-sidebar-pins";
import type {
  SidebarProjectEntry,
  SidebarWorkspaceEntry,
  SidebarWorkspacePlacement,
} from "@/hooks/use-sidebar-workspaces-list";
import type { SidebarGroupMode } from "@/stores/sidebar-view-store";
import {
  resolveSidebarProjectIconTargets,
  type SidebarProjectIconTarget,
} from "@/utils/sidebar-project-row-model";
import {
  buildSidebarShortcutSections,
  type SidebarShortcutModel,
  type SidebarShortcutSection,
} from "@/utils/sidebar-shortcuts";
import {
  labelWorkspaceGroups,
  statusWorkspaceGroups,
  type SidebarWorkspaceGroup,
} from "./sidebar-labels";
import { resolveUngroupedSortForHosts, type SidebarSort } from "./sidebar-sort";

const UNGROUPED_GROUP_KEY = "all";
const EMPTY_WORKSPACE_GROUPS: SidebarWorkspaceGroup[] = [];

export interface SidebarStructuralProjection {
  pinnedGroups: PinnedSidebarGroups;
  projectIconTargets: SidebarProjectIconTarget[];
}

export interface SidebarProjection {
  pinnedGroups: PinnedSidebarGroups;
  workspaceGroups: SidebarWorkspaceGroup[];
  /**
   * The project icons this projection needs fetched, keyed by `projectViewKey` — one per project,
   * whatever the mode groups by. It sits here rather than beside `useProjectIcons` in the list
   * because it is the same `projects` the rows above are projected from: a mode that renders a
   * row can only ever ask for an icon this list already covers. It used to be derived in the
   * list, under a `groupMode === "status"` gate written when status was the only mode that put
   * icons on rows.
   */
  projectIconTargets: SidebarProjectIconTarget[];
  shortcutModel: SidebarShortcutModel;
}

export interface SidebarProjectionInput {
  projects: SidebarProjectEntry[];
  pinnedKeys: PinnedSidebarKeys;
  pinnedWorkspaceOrder: string[];
  workspaceEntriesByKey: ReadonlyMap<string, SidebarWorkspaceEntry>;
  projectNamesByViewKey: Map<string, string>;
  groupMode: SidebarGroupMode;
  groupByLabel?: boolean;
  labelCatalog?: readonly WorkspaceLabelDefinition[];
  selectedLabels?: readonly string[];
  workspaceSort: SidebarSort;
  /** False when a host predates the Created and Last prompt times. */
  workspaceSortSupported: boolean;
  pinnedCollapsed: boolean;
  /** The Workspaces section is folded to its header, so none of its rows are reachable. */
  workspacesCollapsed: boolean;
  collapsedProjectKeys: ReadonlySet<string>;
  collapsedWorkspaceGroupKeys: ReadonlySet<string>;
  t: TFunction;
}

type WorkspaceGroupOptions = Pick<
  SidebarProjectionInput,
  | "groupMode"
  | "groupByLabel"
  | "labelCatalog"
  | "selectedLabels"
  | "projectNamesByViewKey"
  | "workspaceSort"
  | "workspaceSortSupported"
  | "t"
>;

export function buildSidebarStructuralProjection(input: {
  projects: SidebarProjectEntry[];
  pinnedKeys: PinnedSidebarKeys;
  pinnedWorkspaceOrder: string[];
}): SidebarStructuralProjection {
  return {
    pinnedGroups: splitPinnedSidebarGroups({
      projects: input.projects,
      keys: input.pinnedKeys,
      pinnedWorkspaceOrder: input.pinnedWorkspaceOrder,
    }),
    projectIconTargets: resolveSidebarProjectIconTargets(input.projects),
  };
}

export function buildSidebarWorkspaceGroups(
  input: WorkspaceGroupOptions & {
    pinnedKeys: PinnedSidebarKeys;
    workspaceEntriesByKey: ReadonlyMap<string, SidebarWorkspaceEntry>;
  },
): SidebarWorkspaceGroup[] {
  if (input.groupMode === "project" && !input.groupByLabel) {
    return EMPTY_WORKSPACE_GROUPS;
  }
  const pinnedWorkspaceKeys = new Set(input.pinnedKeys.pinnedWorkspaceKeys);
  const unpinnedWorkspaces = Array.from(input.workspaceEntriesByKey.values()).filter(
    (workspace) => !pinnedWorkspaceKeys.has(workspace.workspaceKey),
  );
  const rows =
    input.groupMode === "none"
      ? sortUngroupedWorkspaces(
          unpinnedWorkspaces,
          resolveUngroupedSortForHosts(input.workspaceSort, input.workspaceSortSupported),
          input.projectNamesByViewKey,
        )
      : unpinnedWorkspaces;
  const byStatus = (entries: SidebarWorkspaceEntry[]) =>
    statusWorkspaceGroups(buildStatusGroups(entries, input.projectNamesByViewKey, input.t));
  if (input.groupByLabel) {
    const groups = labelWorkspaceGroups({
      rows,
      catalog: input.labelCatalog ?? [],
      selected: input.selectedLabels ?? [],
      unlabelled: input.t("workspaceLabels.unlabelled"),
    });
    if (input.groupMode !== "status") return groups;
    for (const group of groups) {
      group.statusGroups = byStatus(group.rows);
      for (const status of group.statusGroups) {
        status.key = scopedGroupKey(group.key, status.key);
      }
    }
    return groups;
  }
  if (input.groupMode === "status") return byStatus(rows);
  return rows.length
    ? [{ key: UNGROUPED_GROUP_KEY, label: "", rows, leading: null }]
    : EMPTY_WORKSPACE_GROUPS;
}

// 标签名和项目名都可能包含分隔符。
export function scopedGroupKey(labelKey: string | undefined, key: string): string {
  return labelKey === undefined ? key : JSON.stringify([labelKey, key]);
}

export function visibleWorkspaceGroups(
  groups: SidebarWorkspaceGroup[],
  collapsed: ReadonlySet<string>,
): SidebarWorkspaceGroup[] {
  return groups.flatMap((group) => {
    if (!group.statusGroups) return [group];
    return collapsed.has(group.key) ? [] : group.statusGroups;
  });
}

export type SidebarSectionProject = SidebarProjectEntry & { groupKey?: string };

export interface SidebarProjectSection {
  label: SidebarWorkspaceGroup | null;
  projects: SidebarSectionProject[];
}

export function sidebarProjectSections(
  pinned: PinnedSidebarGroups,
  labels: SidebarWorkspaceGroup[],
): SidebarProjectSection[] {
  if (!labels.length) {
    return [
      {
        label: null,
        projects: pinned.unpinnedProjects,
      },
    ];
  }
  const sections: SidebarProjectSection[] = labels.map((label) => ({
    label,
    projects: [],
  }));
  // 按原项目和工作区顺序分发，保留手动排序，也避免为每个标签重扫所有项目。
  const byWorkspace = new Map<string, SidebarProjectSection[]>();
  for (const section of sections) {
    for (const row of section.label?.rows ?? []) {
      const targets = byWorkspace.get(row.workspaceKey) ?? [];
      targets.push(section);
      byWorkspace.set(row.workspaceKey, targets);
    }
  }
  for (const project of pinned.unpinnedProjects) {
    for (const row of project.workspaces) {
      for (const section of byWorkspace.get(row.workspaceKey) ?? []) {
        const last = section.projects.at(-1);
        if (last?.viewKey === project.viewKey) last.workspaces.push(row);
        else
          section.projects.push({
            ...project,
            groupKey: scopedGroupKey(section.label?.key, project.viewKey),
            workspaces: [row],
          });
      }
    }
  }
  return sections;
}

export function buildSidebarShortcutModel(input: {
  groupMode: SidebarGroupMode;
  pinnedGroups: PinnedSidebarGroups;
  workspaceGroups: SidebarWorkspaceGroup[];
  pinnedCollapsed: boolean;
  workspacesCollapsed: boolean;
  collapsedProjectKeys: ReadonlySet<string>;
  collapsedWorkspaceGroupKeys: ReadonlySet<string>;
}): SidebarShortcutModel {
  const sections: SidebarShortcutSection[] = [];
  if (!input.pinnedCollapsed) {
    sections.push({ workspaces: input.pinnedGroups.pinnedChats });
  }
  // Nothing under a folded Workspaces header is on screen to walk to.
  if (!input.workspacesCollapsed) {
    sections.push(...workspaceSections(input, input.pinnedGroups, input.workspaceGroups));
  }
  return buildSidebarShortcutSections({ sections });
}

export function buildSidebarProjection(input: SidebarProjectionInput): SidebarProjection {
  const structural = buildSidebarStructuralProjection({
    projects: input.projects,
    pinnedKeys: input.pinnedKeys,
    pinnedWorkspaceOrder: input.pinnedWorkspaceOrder,
  });
  const workspaceGroups = buildSidebarWorkspaceGroups(input);
  const shortcutModel = buildSidebarShortcutModel({
    groupMode: input.groupMode,
    pinnedGroups: structural.pinnedGroups,
    workspaceGroups,
    pinnedCollapsed: input.pinnedCollapsed,
    workspacesCollapsed: input.workspacesCollapsed,
    collapsedProjectKeys: input.collapsedProjectKeys,
    collapsedWorkspaceGroupKeys: input.collapsedWorkspaceGroupKeys,
  });

  return {
    pinnedGroups: structural.pinnedGroups,
    workspaceGroups,
    projectIconTargets: structural.projectIconTargets,
    shortcutModel,
  };
}

function workspaceSections(
  input: {
    groupMode: SidebarGroupMode;
    collapsedProjectKeys: ReadonlySet<string>;
    collapsedWorkspaceGroupKeys: ReadonlySet<string>;
  },
  pinnedGroups: PinnedSidebarGroups,
  workspaceGroups: SidebarWorkspaceGroup[],
): SidebarShortcutSection[] {
  if (input.groupMode === "project") {
    return projectWorkspaceGroups(sidebarProjectSections(pinnedGroups, workspaceGroups), input);
  }
  return visibleWorkspaceGroups(workspaceGroups, input.collapsedWorkspaceGroupKeys).map(
    (group) => ({
      workspaces: group.rows,
      collapsed: group.leading !== null && input.collapsedWorkspaceGroupKeys.has(group.key),
    }),
  );
}

export function projectWorkspaceGroups(
  sections: SidebarProjectSection[],
  state: Pick<SidebarProjectionInput, "collapsedWorkspaceGroupKeys" | "collapsedProjectKeys">,
) {
  const groups: { key: string; workspaces: SidebarWorkspacePlacement[]; collapsed: boolean }[] = [];
  for (const { label, projects } of sections) {
    if (label && state.collapsedWorkspaceGroupKeys.has(label.key)) continue;
    for (const project of projects) {
      const key = project.groupKey ?? project.viewKey;
      groups.push({
        key,
        workspaces: project.workspaces,
        collapsed: state.collapsedProjectKeys.has(key),
      });
    }
  }
  return groups;
}
