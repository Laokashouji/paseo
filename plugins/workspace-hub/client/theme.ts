import type { PluginTheme } from "@getpaseo/plugin";
import type {
  PluginButtonRegistration,
  PluginHostNavigationActions,
  PluginWorkspaceLayout,
  PluginWorkspaceLayoutState,
} from "@getpaseo/plugin/client";
import type { HubSnapshot, HubSummaryBadge, TaskStatus } from "../shared/schema.js";

export const TASKS_PANEL_ID = "tasks";
export const SUMMARY_STALE_MESSAGE = "概览未更新，请以当前任务列表为准。";

export function summaryRefreshMessage(snapshot: HubSnapshot): string {
  if (snapshot.summaryGenerating) return "正在生成工作项概览…";
  if (snapshot.tasks.length === 0) return "当前暂无可总结的任务";
  return snapshot.summaryStale || !snapshot.goal ? SUMMARY_STALE_MESSAGE : "已更新工作项概览";
}

const QUALIFIED_TASKS_PANEL_ID = `workspace-hub/${TASKS_PANEL_ID}`;

function parseRgb(color: string): [number, number, number] | null {
  const trimmed = color.trim();
  if (trimmed.startsWith("#")) {
    const hex = trimmed.slice(1);
    if (hex.length === 3) {
      return [
        Number.parseInt(hex[0]! + hex[0]!, 16),
        Number.parseInt(hex[1]! + hex[1]!, 16),
        Number.parseInt(hex[2]! + hex[2]!, 16),
      ];
    }
    if (hex.length === 6 || hex.length === 8) {
      return [
        Number.parseInt(hex.slice(0, 2), 16),
        Number.parseInt(hex.slice(2, 4), 16),
        Number.parseInt(hex.slice(4, 6), 16),
      ];
    }
  }
  const rgbMatch = /^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i.exec(trimmed);
  if (rgbMatch) {
    return [
      Number.parseInt(rgbMatch[1]!, 10),
      Number.parseInt(rgbMatch[2]!, 10),
      Number.parseInt(rgbMatch[3]!, 10),
    ];
  }
  return null;
}

export function isDarkTheme(theme: PluginTheme): boolean {
  const rgb = parseRgb(theme.colors.surface0);
  if (!rgb) return true;
  const luminance = 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
  return luminance < 128;
}

export function withAlpha(color: string, alpha: number): string {
  const clamped = Math.max(0, Math.min(1, alpha));
  const rgb = parseRgb(color);
  if (rgb) {
    return `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, ${clamped})`;
  }
  return color.trim();
}

/**
 * 为「进行中」提供独立于主题强调色的蓝色语义色，
 * 避免绿色主题下「进行中」与绿色「已完成」撞色。
 */
export function statusColor(theme: PluginTheme, status: TaskStatus): string {
  switch (status) {
    case "in_progress":
      return isDarkTheme(theme) ? "#60a5fa" : "#2563eb";
    case "blocked":
      return theme.colors.statusDanger;
    case "watching":
      return isDarkTheme(theme) ? "#94a3b8" : "#64748b";
    case "done":
      return theme.colors.statusSuccess;
    case "todo":
    default:
      return theme.colors.foregroundMuted;
  }
}

export function statusIconName(status: TaskStatus): string {
  switch (status) {
    case "in_progress":
      return "CircleDot";
    case "blocked":
      return "Ban";
    case "watching":
      return "Eye";
    case "done":
      return "CheckCircle2";
    case "todo":
    default:
      return "Circle";
  }
}

export function pickDefaultFilterTab(summary: HubSummaryBadge): TaskStatus {
  if (summary.inProgressCount > 0) return "in_progress";
  if (summary.blockedCount > 0) return "blocked";
  if (summary.todoCount > 0) return "todo";
  if (summary.watchingCount > 0) return "watching";
  if (summary.doneCount > 0) return "done";
  return "in_progress";
}

export function codeColumnMinWidth(prefix: string): number {
  const clean = prefix.trim();
  if (clean.length <= 1) return 26;
  return Math.min(54, clean.length * 8 + 18);
}

export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const time = Date.parse(iso);
  if (!Number.isFinite(time)) return "";
  const diffSec = Math.max(0, Math.floor((Date.now() - time) / 1000));
  if (diffSec < 45) return "刚刚";
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour} 小时前`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 30) return `${diffDay} 天前`;
  return iso.slice(0, 10);
}

export function truncateText(text: string, maxLen: number): string {
  if (text.length <= maxLen) return text;
  return `${text.slice(0, Math.max(1, maxLen - 1))}…`;
}

export function selectFocusedAgentId(state: PluginWorkspaceLayoutState): string | null {
  if (!state.focusedTabId) return null;
  const tab = state.tabs.find((item) => item.id === state.focusedTabId);
  if (!tab || tab.panelId !== "paseo/agent") return null;
  const agentId = tab.params.agentId;
  return typeof agentId === "string" && agentId.length > 0 ? agentId : null;
}

export function isExplorerShowingTasks(state: PluginWorkspaceLayoutState): boolean {
  if (!state.explorer.visible) return false;
  const explorerPane = state.panes.find((pane) => pane.kind === "explorer");
  if (!explorerPane?.activeTabId) return false;
  const activeTab = state.tabs.find((tab) => tab.id === explorerPane.activeTabId);
  return activeTab?.panelId === QUALIFIED_TASKS_PANEL_ID;
}

export function openExplorerTasks(layout: PluginWorkspaceLayout): void {
  layout.open({ panelId: TASKS_PANEL_ID }, { placement: { type: "explorer" } });
  layout.explorer.show();
}

export function toggleExplorerTasks(layout: PluginWorkspaceLayout): void {
  if (isExplorerShowingTasks(layout.get())) {
    layout.explorer.hide();
    return;
  }
  openExplorerTasks(layout);
}

/**
 * 优先在当前工作空间的主对话区原地切换对话，保持右侧 Explorer 伴随栏不关闭；
 * 仅当对话属于其他子 worktree 时走全局导航切换。
 */
export function openAgentInMainPane(
  layout: PluginWorkspaceLayout | null,
  currentWorkspaceId: string,
  agentId: string,
  agentWorkspaceId: string,
  navigation?: PluginHostNavigationActions | null,
): boolean {
  if (layout && agentWorkspaceId === currentWorkspaceId) {
    try {
      layout.open(
        { panelId: "paseo/agent", params: { agentId } },
        { placement: { type: "focused" } },
      );
      return true;
    } catch {
      // 回退到全局导航
    }
  }
  const nav = navigation ?? getLatestNavigation();
  if (nav) {
    nav.openAgent({ agentId });
    return true;
  }
  if (layout) {
    try {
      layout.open(
        { panelId: "paseo/agent", params: { agentId } },
        { placement: { type: "focused" } },
      );
      return true;
    } catch {
      return false;
    }
  }
  return false;
}

// 供脱离 Panel 上下文的入口复用最近活跃面板的导航句柄
let latestNavigation: PluginHostNavigationActions | null = null;

export function setLatestNavigation(nav: PluginHostNavigationActions | undefined): void {
  if (nav) {
    latestNavigation = nav;
  }
}

export function getLatestNavigation(): PluginHostNavigationActions | null {
  return latestNavigation;
}

// 供顶部入口、侧边栏与输入框胶囊同步各工作空间按钮标签（纯事件驱动，无轮询）
export const activeHeaderButtons = new Map<string, PluginButtonRegistration<string>>();

type HubEnabledListener = (workspaceId: string, enabled: boolean) => void;
const hubEnabledListeners = new Set<HubEnabledListener>();

export function subscribeHubEnabledChanges(listener: HubEnabledListener): () => void {
  hubEnabledListeners.add(listener);
  return () => {
    hubEnabledListeners.delete(listener);
  };
}

export function resolveCoordinatorWorkspaceId(
  snapshot: HubSnapshot,
  fallbackWorkspaceId: string,
): string {
  if (snapshot.coordinatorAgentId) {
    const coord = snapshot.activeAgents.find((a) => a.id === snapshot.coordinatorAgentId);
    if (coord?.workspaceId) return coord.workspaceId;
  }
  return (
    snapshot.homeWorkspaceId ?? snapshot.workspaces.find((w) => w.isRoot)?.id ?? fallbackWorkspaceId
  );
}

function resolveHeaderLabelFromBadge(badge: HubSummaryBadge): string {
  if (!badge.enabled || badge.badgeKind === "none") return "任务";
  if (badge.badgeKind === "member") {
    return badge.blockedCount > 0 ? "任务 · 阻塞中" : "任务";
  }
  if (badge.blockedCount > 0) return `任务 · ${badge.blockedCount} 阻塞中`;
  if (badge.inProgressCount > 0) return `任务 · ${badge.inProgressCount} 进行中`;
  if (badge.todoCount > 0) return `任务 · ${badge.todoCount} 待推进`;
  if (badge.watchingCount > 0) return `任务 · ${badge.watchingCount} 观察中`;
  return "任务";
}

export function syncHeaderLabelsFromBadge(
  workspaceId: string,
  badge: HubSummaryBadge | null,
): void {
  const reg = activeHeaderButtons.get(workspaceId);
  if (reg) {
    reg.update({ label: badge ? resolveHeaderLabelFromBadge(badge) : "任务" });
  }
}

export function syncHeaderLabelsFromSnapshot(snapshot: HubSnapshot): void {
  const targetWsIds = new Set<string>();
  if (snapshot.homeWorkspaceId && snapshot.summary.badgeKind === "home") {
    const reg = activeHeaderButtons.get(snapshot.homeWorkspaceId);
    if (reg) {
      reg.update({ label: resolveHeaderLabelFromBadge(snapshot.summary) });
    }
    targetWsIds.add(snapshot.homeWorkspaceId);
  }
  if (snapshot.currentWorkspaceId) {
    targetWsIds.add(snapshot.currentWorkspaceId);
  }
  for (const wsId of targetWsIds) {
    for (const listener of hubEnabledListeners) {
      listener(wsId, snapshot.enabled);
    }
  }
}
