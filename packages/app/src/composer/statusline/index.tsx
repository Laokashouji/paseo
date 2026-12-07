import type { AgentMetric, AgentUsage } from "@getpaseo/protocol/agent-types";
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ReactElement,
  type ReactNode,
} from "react";
import { ScrollView, Text, View, useWindowDimensions } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useShallow } from "zustand/shallow";
import Clock from "lucide-react-native/icons/clock";
import Folder from "lucide-react-native/icons/folder";
import GitBranch from "lucide-react-native/icons/git-branch";
import Sparkles from "lucide-react-native/icons/sparkles";
import { PressHighlight as Pressable } from "@/components/ui/press-highlight";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ContextWindowDetails } from "@/components/context-window-details";
import { DetailsSheet } from "@/components/details-sheet";
import { formatContextPercentage, formatTokenCount } from "@/components/context-window-meter.utils";
import { DiffStat } from "@/components/diff-stat";
import { CheckIndicator } from "@/components/sidebar/workspace-meta-row/check-indicator";
import { selectCheckSummary } from "@/components/sidebar/workspace-meta-row/check-summary";
import { useIsCompactFormFactor } from "@/constants/layout";
import { isNative } from "@/constants/platform";
import { useToast } from "@/contexts/toast-context";
import { selectPrHintFromStatus, type PrHint } from "@/git/pr-hint";
import { PullRequestStateIcon } from "@/git/pull-request-state-icon";
import { useSettings } from "@/hooks/use-settings";
import { HostBadge } from "@/hosts/host-badge";
import { useHostBadges } from "@/hosts/use-host-badges";
import { useAgentFactsLine } from "@/panels/agent-facts-line";
import {
  PluginComposerStatusItemHost,
  usePluginComposerStatusItemsByKey,
} from "@/plugins/composer-status-items";
import { useSessionStore, type WorkspaceDescriptor } from "@/stores/session-store";
import { inlineUnistylesStyle } from "@/styles/unistyles-inline-style";
import type { Theme } from "@/styles/theme";
import { useHostReportsUsage } from "@/usage";
import { useAgentUsage } from "@/usage/queries";
import { formatPct, formatProviderUsageLabel } from "@/usage/format";
import { displayPercent, resolveUsageSnapshot } from "@/usage/model";
import { windowTone } from "@/usage/tone";
import type { UsageTone } from "@/usage/types";
import { copyToClipboard } from "@/utils/copy-to-clipboard";
import { openExternalUrl } from "@/utils/open-external-url";
import { buildWorkspaceTabPersistenceKey } from "@/workspace-tabs/model";
import { openComposerChanges } from "@/workspace-tabs/open-supporting-view";
import {
  computeCacheHitDetails,
  formatElapsedSeconds,
  formatSessionCostUsd,
  formatStatusLineCwd,
  partitionStatusLineItems,
  type BuiltinComposerStatusItemId,
  type ResolvedComposerStatusLineItem,
} from "./model";
import { useComposerStatusLine } from "./use-composer-statusline";

const ICON_SIZE = 12;
const SEGMENT_BAR_CELLS = 8;
const USAGE_POPOVER_WIDTH = 300;
const EMPTY_METRICS: AgentMetric[] = [];

const ThemedFolder = withUnistyles(Folder);
const ThemedGitBranch = withUnistyles(GitBranch);
const ThemedClock = withUnistyles(Clock);
const ThemedSparkles = withUnistyles(Sparkles);

const mutedIconMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const runningIconMapping = (theme: Theme) => ({ color: theme.colors.statusDotRunning });

export interface ComposerStatusLineProps {
  serverId: string;
  workspaceId?: string | null;
  agentId: string;
  cwd: string;
}

interface StatusLineAgentData {
  provider: string;
  isRunning: boolean;
  turnStartedAtMs: number | null;
  lastUsage: AgentUsage | null;
  sessionMetrics: AgentMetric[];
}

type WorkspacePullRequest = NonNullable<
  NonNullable<WorkspaceDescriptor["githubRuntime"]>["pullRequest"]
>;

interface StatusLineWorkspaceSnapshot {
  currentBranch: string | null;
  diffStat: WorkspaceDescriptor["diffStat"];
  pullRequest: WorkspacePullRequest | null;
  forge: string | null;
}

interface StatusLineWorkspaceData {
  currentBranch: string | null;
  diffStat: WorkspaceDescriptor["diffStat"];
  prHint: PrHint | null;
}

const EMPTY_WORKSPACE_SNAPSHOT: StatusLineWorkspaceSnapshot = {
  currentBranch: null,
  diffStat: null,
  pullRequest: null,
  forge: null,
};

function selectAgentData(
  state: ReturnType<typeof useSessionStore.getState>,
  serverId: string,
  agentId: string,
): StatusLineAgentData | null {
  const agent = state.sessions[serverId]?.agents.get(agentId);
  if (!agent) return null;
  const turnStartedAtMs =
    agent.turn.phase === "open" && agent.turn.startedAt ? agent.turn.startedAt.getTime() : null;
  return {
    provider: agent.provider,
    isRunning: agent.status === "running",
    turnStartedAtMs,
    lastUsage: agent.lastUsage ?? null,
    sessionMetrics: agent.sessionMetrics ?? EMPTY_METRICS,
  };
}

function selectWorkspaceSnapshot(
  state: ReturnType<typeof useSessionStore.getState>,
  serverId: string,
  workspaceId: string | null | undefined,
): StatusLineWorkspaceSnapshot {
  const workspace = workspaceId ? state.sessions[serverId]?.workspaces.get(workspaceId) : undefined;
  const currentBranch =
    workspace?.gitRuntime?.currentBranch ?? workspace?.gitRuntime?.headLabel ?? null;
  const diffStat = workspace?.diffStat ?? null;
  const pullRequest = workspace?.githubRuntime?.pullRequest ?? null;
  const forge = workspace?.forge ?? null;
  return { currentBranch, diffStat, pullRequest, forge };
}

/**
 * Independent Claude-Code-style status strip anchored directly beneath the chat composer.
 * Supports configurable item visibility, ordering, 1-line or 2-line layout, and plugin slots.
 */
export const ComposerStatusLine = memo(function ComposerStatusLine({
  serverId,
  workspaceId,
  agentId,
  cwd,
}: ComposerStatusLineProps): ReactElement | null {
  const { preferences, items } = useComposerStatusLine();
  const isCompact = useIsCompactFormFactor();
  const pluginTargets = usePluginComposerStatusItemsByKey(preferences.enabled ? serverId : null);

  const agentData = useSessionStore(
    useShallow((state) => (preferences.enabled ? selectAgentData(state, serverId, agentId) : null)),
  );
  // Keep raw store references in the Zustand selector; `selectPrHintFromStatus` allocates a fresh
  // object per call, which would break `useShallow` / `useSyncExternalStore` snapshot stability.
  const workspaceSnapshot = useSessionStore(
    useShallow((state) =>
      preferences.enabled
        ? selectWorkspaceSnapshot(state, serverId, workspaceId)
        : EMPTY_WORKSPACE_SNAPSHOT,
    ),
  );
  const prHint = useMemo(
    () => selectPrHintFromStatus(workspaceSnapshot.pullRequest, workspaceSnapshot.forge),
    [workspaceSnapshot.pullRequest, workspaceSnapshot.forge],
  );
  const workspaceData = useMemo<StatusLineWorkspaceData>(
    () => ({
      currentBranch: workspaceSnapshot.currentBranch,
      diffStat: workspaceSnapshot.diffStat,
      prHint,
    }),
    [workspaceSnapshot.currentBranch, workspaceSnapshot.diffStat, prHint],
  );

  const { line1, line2 } = useMemo(() => partitionStatusLineItems(items), [items]);
  const needsHost = useMemo(
    () =>
      preferences.enabled &&
      (line1.some((item) => item.kind === "builtin" && item.id === "host") ||
        line2.some((item) => item.kind === "builtin" && item.id === "host")),
    [line1, line2, preferences.enabled],
  );
  const hostBadge = useHostBadges({ enabled: needsHost }).get(serverId) ?? null;

  if (!preferences.enabled || !agentData) {
    return null;
  }

  if (line1.length === 0 && line2.length === 0) {
    return null;
  }

  const renderItem = (item: ResolvedComposerStatusLineItem): ReactNode => {
    if (item.kind === "plugin") {
      const target = pluginTargets.get(item.key);
      if (!target || !workspaceId) return null;
      return (
        <PluginComposerStatusItemHost
          key={item.key}
          target={target}
          workspaceId={workspaceId}
          agentId={agentId}
          cwd={cwd}
        />
      );
    }

    return (
      <BuiltinStatusSegment
        key={item.key}
        id={item.id}
        serverId={serverId}
        workspaceId={workspaceId}
        agentId={agentId}
        cwd={cwd}
        agentData={agentData}
        workspaceData={workspaceData}
        hostBadge={hostBadge}
        isCompact={isCompact}
      />
    );
  };

  const line1Nodes = line1.map(renderItem);
  const line2Nodes = line2.map(renderItem);

  if (preferences.lines === 2) {
    return (
      <View style={styles.twoLines} testID="composer-statusline">
        {line1.length > 0 ? (
          <StatusScrollRow testID="composer-statusline-row-1" isCompact={isCompact}>
            {line1Nodes}
          </StatusScrollRow>
        ) : null}
        {line2.length > 0 ? (
          <StatusScrollRow testID="composer-statusline-row-2" isCompact={isCompact}>
            {line2Nodes}
          </StatusScrollRow>
        ) : null}
      </View>
    );
  }

  if (isCompact) {
    return (
      <View style={styles.singleLineCompact} testID="composer-statusline">
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.compactScrollContent}
        >
          {line1Nodes}
          {line2Nodes}
        </ScrollView>
      </View>
    );
  }

  return (
    <View style={styles.singleLine} testID="composer-statusline">
      <View style={styles.leftCluster}>{line1Nodes}</View>
      <View style={styles.rightCluster}>{line2Nodes}</View>
    </View>
  );
});

function StatusScrollRow({
  children,
  isCompact,
  testID,
}: {
  children: ReactNode;
  isCompact: boolean;
  testID: string;
}) {
  if (isCompact) {
    return (
      <ScrollView
        testID={testID}
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={styles.compactScrollContent}
      >
        {children}
      </ScrollView>
    );
  }
  return (
    <View style={styles.lineRow} testID={testID}>
      {children}
    </View>
  );
}

function BuiltinStatusSegment({
  id,
  serverId,
  workspaceId,
  agentId,
  cwd,
  agentData,
  workspaceData,
  hostBadge,
  isCompact,
}: {
  id: BuiltinComposerStatusItemId;
  serverId: string;
  workspaceId?: string | null;
  agentId: string;
  cwd: string;
  agentData: StatusLineAgentData;
  workspaceData: StatusLineWorkspaceData;
  hostBadge: ReturnType<typeof useHostBadges> extends ReadonlyMap<string, infer V>
    ? V | null
    : never;
  isCompact: boolean;
}): ReactNode {
  switch (id) {
    case "cwd":
      return <CwdSegment cwd={cwd} />;
    case "branch":
      return <BranchSegment branch={workspaceData.currentBranch} />;
    case "diff":
      return (
        <DiffSegment
          serverId={serverId}
          workspaceId={workspaceId}
          diffStat={workspaceData.diffStat}
          isCompact={isCompact}
        />
      );
    case "pr":
      return <PrChecksSegment prHint={workspaceData.prHint} />;
    case "host":
      return hostBadge ? (
        <View style={styles.staticSegment} testID="composer-statusline-host">
          <HostBadge badge={hostBadge} preserveLabel />
        </View>
      ) : null;
    case "model":
      return <ModelSegment serverId={serverId} agentId={agentId} />;
    case "context":
      return (
        <ContextSegment
          serverId={serverId}
          agentId={agentId}
          agentData={agentData}
          isCompact={isCompact}
        />
      );
    case "quota":
      return (
        <QuotaSegment
          serverId={serverId}
          agentId={agentId}
          agentData={agentData}
          isCompact={isCompact}
        />
      );
    case "cache":
      return <CacheSegment usage={agentData.lastUsage} provider={agentData.provider} />;
    case "cost":
      return <CostSegment totalCostUsd={agentData.lastUsage?.totalCostUsd} />;
    case "elapsed":
      return (
        <ElapsedSegment
          isRunning={agentData.isRunning}
          turnStartedAtMs={agentData.turnStartedAtMs}
        />
      );
  }
}

function pressableSegmentStyle({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) {
  return [styles.pressableSegment, (hovered || pressed) && styles.pressableSegmentActive];
}

function CwdSegment({ cwd }: { cwd: string }) {
  const { t } = useTranslation();
  const toast = useToast();
  const label = formatStatusLineCwd(cwd);

  const handlePress = useCallback(() => {
    void copyToClipboard(cwd);
    toast.show(t("composerStatusLine.copiedPath"), { variant: "success" });
  }, [cwd, t, toast]);

  if (!label) return null;

  return (
    <Pressable
      testID="composer-statusline-cwd"
      accessibilityRole="button"
      accessibilityLabel={t("composerStatusLine.copyPathAccessibility", { path: cwd })}
      onPress={handlePress}
      style={pressableSegmentStyle}
      hitSlop={4}
    >
      <ThemedFolder size={ICON_SIZE} uniProps={mutedIconMapping} />
      <Text style={styles.monoText} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

function BranchSegment({ branch }: { branch: string | null }) {
  const { t } = useTranslation();
  const toast = useToast();

  const handlePress = useCallback(() => {
    if (!branch) return;
    void copyToClipboard(branch);
    toast.show(t("common.states.copiedLabel", { label: branch }), { variant: "success" });
  }, [branch, t, toast]);

  if (!branch) return null;

  return (
    <Pressable
      testID="composer-statusline-branch"
      accessibilityRole="button"
      accessibilityLabel={t("branchSwitcher.currentBranch", { branchName: branch })}
      onPress={handlePress}
      style={pressableSegmentStyle}
      hitSlop={4}
    >
      <ThemedGitBranch size={ICON_SIZE} uniProps={mutedIconMapping} />
      <Text style={styles.branchText} numberOfLines={1}>
        {branch}
      </Text>
    </Pressable>
  );
}

function DiffSegment({
  serverId,
  workspaceId,
  diffStat,
  isCompact,
}: {
  serverId: string;
  workspaceId?: string | null;
  diffStat: { additions: number; deletions: number } | null;
  isCompact: boolean;
}) {
  const { t } = useTranslation();
  const openInSidePane = useSettings((settings) => settings.openInSidePane);
  const workspaceKey = workspaceId
    ? buildWorkspaceTabPersistenceKey({ serverId, workspaceId })
    : null;

  const handlePress = useCallback(() => {
    if (!workspaceKey) return;
    openComposerChanges({ isCompact, workspaceKey, preferences: openInSidePane });
  }, [isCompact, openInSidePane, workspaceKey]);

  if (!diffStat || (diffStat.additions <= 0 && diffStat.deletions <= 0)) {
    return null;
  }

  return (
    <Pressable
      testID="composer-statusline-diff"
      accessibilityRole="button"
      accessibilityLabel={t("workspace.git.diff.openChangesTab")}
      onPress={handlePress}
      style={pressableSegmentStyle}
      hitSlop={4}
    >
      <DiffStat additions={diffStat.additions} deletions={diffStat.deletions} />
    </Pressable>
  );
}

function PrChecksSegment({ prHint }: { prHint: PrHint | null }) {
  const handlePress = useCallback(() => {
    if (!prHint) return;
    void openExternalUrl(prHint.url);
  }, [prHint]);

  if (!prHint) return null;
  const checkSummary = selectCheckSummary(prHint);

  return (
    <Pressable
      testID="composer-statusline-pr"
      accessibilityRole="link"
      accessibilityLabel={`#${prHint.number}`}
      onPress={handlePress}
      style={pressableSegmentStyle}
      hitSlop={4}
    >
      <PullRequestStateIcon state={prHint.state} size={ICON_SIZE} />
      <Text
        style={prHint.state === "merged" ? styles.prMergedText : styles.monoText}
        numberOfLines={1}
      >
        #{prHint.number}
      </Text>
      {checkSummary ? <CheckIndicator summary={checkSummary} size={ICON_SIZE} /> : null}
    </Pressable>
  );
}

function ModelSegment({ serverId, agentId }: { serverId: string; agentId: string }) {
  const facts = useAgentFactsLine(serverId, agentId);
  if (!facts) return null;

  return (
    <View style={styles.staticSegment} testID="composer-statusline-model">
      <ThemedSparkles size={ICON_SIZE} uniProps={mutedIconMapping} />
      <Text style={styles.monoText} numberOfLines={1}>
        {facts}
      </Text>
    </View>
  );
}

function buildContextSummary(usage: AgentUsage | null) {
  const maxTokens = usage?.contextWindowMaxTokens ?? null;
  const usedTokens = usage?.contextWindowUsedTokens ?? null;
  if (
    typeof maxTokens !== "number" ||
    typeof usedTokens !== "number" ||
    !Number.isFinite(maxTokens) ||
    !Number.isFinite(usedTokens) ||
    maxTokens <= 0 ||
    usedTokens < 0
  ) {
    return null;
  }
  const percentage = Math.round(Math.max(0, Math.min(100, (usedTokens / maxTokens) * 100)));
  return { percentage, usedTokens, maxTokens };
}

function ContextDetailsTrigger({
  serverId,
  agentId,
  agentData,
  isCompact,
  accessibilityLabel,
  testID,
  children,
}: {
  serverId: string;
  agentId: string;
  agentData: StatusLineAgentData;
  isCompact: boolean;
  accessibilityLabel: string;
  testID: string;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const { width } = useWindowDimensions();
  const showsUsage = useHostReportsUsage(serverId);
  const popoverWidth = Math.min(USAGE_POPOVER_WIDTH, width - 24);
  const [sheetOpen, setSheetOpen] = useState(false);
  const openSheet = useCallback(() => setSheetOpen(true), []);
  const closeSheet = useCallback(() => setSheetOpen(false), []);

  const context = useMemo(() => buildContextSummary(agentData.lastUsage), [agentData.lastUsage]);
  const sessionCost = formatSessionCostUsd(agentData.lastUsage?.totalCostUsd);
  const popoverStyle = showsUsage
    ? [styles.usagePopover, { width: popoverWidth }]
    : styles.plainPopover;

  if (isCompact) {
    return (
      <>
        <Pressable
          testID={testID}
          accessibilityRole="button"
          accessibilityLabel={accessibilityLabel}
          onPress={openSheet}
          style={pressableSegmentStyle}
          hitSlop={4}
        >
          {children}
        </Pressable>
        <DetailsSheet open={sheetOpen} onClose={closeSheet} title={t("contextWindow.title")}>
          <ContextWindowDetails
            serverId={serverId}
            agentId={agentId}
            context={context}
            sessionCost={sessionCost}
            sessionMetrics={agentData.sessionMetrics}
            showTitle={false}
            refreshable
          />
        </DetailsSheet>
      </>
    );
  }

  if (isNative) {
    return (
      <Tooltip delayDuration={0} enabledOnDesktop enabledOnMobile>
        <TooltipTrigger asChild triggerRefProp="ref">
          <Pressable
            testID={testID}
            accessibilityRole="button"
            accessibilityLabel={accessibilityLabel}
            style={pressableSegmentStyle}
            hitSlop={4}
          >
            {children}
          </Pressable>
        </TooltipTrigger>
        <TooltipContent
          side="top"
          align="end"
          offset={8}
          maxWidth={showsUsage ? popoverWidth : undefined}
          style={popoverStyle}
        >
          <ContextWindowDetails
            serverId={serverId}
            agentId={agentId}
            context={context}
            sessionCost={sessionCost}
            sessionMetrics={agentData.sessionMetrics}
            showTitle
            refreshable={false}
          />
        </TooltipContent>
      </Tooltip>
    );
  }

  return (
    <HoverCard>
      <HoverCardTrigger focusable accessibilityLabel={accessibilityLabel}>
        <View style={styles.hoverTriggerSegment} testID={testID}>
          {children}
        </View>
      </HoverCardTrigger>
      <HoverCardContent
        placement="top"
        offset={8}
        role="dialog"
        accessibilityLabel={t("contextWindow.title")}
        style={popoverStyle}
      >
        <ContextWindowDetails
          serverId={serverId}
          agentId={agentId}
          context={context}
          sessionCost={sessionCost}
          sessionMetrics={agentData.sessionMetrics}
          showTitle
          refreshable
        />
      </HoverCardContent>
    </HoverCard>
  );
}

function ContextSegment({
  serverId,
  agentId,
  agentData,
  isCompact,
}: {
  serverId: string;
  agentId: string;
  agentData: StatusLineAgentData;
  isCompact: boolean;
}) {
  const { t, i18n } = useTranslation();
  const context = buildContextSummary(agentData.lastUsage);

  const filledCells = context
    ? Math.max(
        context.percentage > 0 ? 1 : 0,
        Math.round((context.percentage / 100) * SEGMENT_BAR_CELLS),
      )
    : 0;

  const pctStyle = resolveContextPctStyle(context?.percentage);
  const cellFillStyle = resolveContextCellStyle(context?.percentage);

  const accessibilityLabel = context
    ? t("composerStatusLine.contextAccessibility", { percentage: context.percentage })
    : t("contextWindow.accessibilityNoData");

  return (
    <ContextDetailsTrigger
      serverId={serverId}
      agentId={agentId}
      agentData={agentData}
      isCompact={isCompact}
      accessibilityLabel={accessibilityLabel}
      testID="composer-statusline-context"
    >
      <View style={styles.ctxBar}>
        {Array.from({ length: SEGMENT_BAR_CELLS }, (_, idx) => (
          <View key={idx} style={[styles.ctxCell, idx < filledCells && cellFillStyle]} />
        ))}
      </View>
      {context ? (
        <>
          <Text style={pctStyle} numberOfLines={1}>
            {formatContextPercentage(context.percentage, i18n.resolvedLanguage)}
          </Text>
          {isCompact ? null : (
            <Text style={styles.mutedDetailMono} numberOfLines={1}>
              ({formatTokenCount(context.usedTokens)}/{formatTokenCount(context.maxTokens)})
            </Text>
          )}
        </>
      ) : (
        <Text style={styles.mutedDetailMono} numberOfLines={1}>
          --
        </Text>
      )}
    </ContextDetailsTrigger>
  );
}

function QuotaSegment({
  serverId,
  agentId,
  agentData,
  isCompact,
}: {
  serverId: string;
  agentId: string;
  agentData: StatusLineAgentData;
  isCompact: boolean;
}) {
  const { t } = useTranslation();
  const usagePrefs = useSettings((settings) => settings.usage);
  const view = useAgentUsage(serverId, agentId);

  const primaryWindow = useMemo(() => {
    if (view.kind !== "ready") return null;
    for (const entry of view.reports) {
      const snapshot = resolveUsageSnapshot(entry);
      if (!snapshot) continue;
      const candidates = snapshot.report.windows.filter(
        (window) => displayPercent(window, usagePrefs.displayAs) !== null,
      );
      if (candidates.length === 0) continue;
      const preferred =
        candidates.find((window) =>
          (window.shortLabel ?? window.id).toLowerCase().includes("5h"),
        ) ?? candidates[0];
      if (!preferred) continue;
      const percent = displayPercent(preferred, usagePrefs.displayAs);
      if (percent === null) continue;
      const shortLabel =
        preferred.shortLabel ?? formatProviderUsageLabel(preferred.id, preferred.label, t);
      return {
        shortLabel,
        percent: Math.max(0, Math.min(100, percent)),
        percentText: formatPct(percent),
        tone: windowTone(preferred),
      };
    }
    return null;
  }, [t, usagePrefs.displayAs, view]);

  if (!primaryWindow) return null;

  const fillStyle = quotaFillStyle(primaryWindow.tone);

  return (
    <ContextDetailsTrigger
      serverId={serverId}
      agentId={agentId}
      agentData={agentData}
      isCompact={isCompact}
      accessibilityLabel={`${primaryWindow.shortLabel} ${primaryWindow.percentText}`}
      testID="composer-statusline-quota"
    >
      <View style={styles.quotaTrack}>
        <View
          style={[
            styles.quotaFill,
            fillStyle,
            inlineUnistylesStyle({ width: `${primaryWindow.percent}%` as `${number}%` }),
          ]}
        />
      </View>
      <Text style={styles.monoText} numberOfLines={1}>
        {primaryWindow.shortLabel ? `${primaryWindow.shortLabel} ` : ""}
        {primaryWindow.percentText}
      </Text>
    </ContextDetailsTrigger>
  );
}

function resolveContextPctStyle(percentage: number | undefined) {
  if (percentage !== undefined && percentage >= 90) return styles.dangerMonoText;
  if (percentage !== undefined && percentage >= 70) return styles.warningMonoText;
  return styles.emphasisMonoText;
}

function resolveContextCellStyle(percentage: number | undefined) {
  if (percentage !== undefined && percentage >= 90) return styles.ctxCellDanger;
  if (percentage !== undefined && percentage >= 70) return styles.ctxCellWarning;
  return styles.ctxCellNormal;
}

function quotaFillStyle(tone: UsageTone) {
  if (tone === "danger") return styles.quotaFillDanger;
  if (tone === "warning") return styles.quotaFillWarning;
  return styles.quotaFillNormal;
}

function CacheSegment({ usage, provider }: { usage: AgentUsage | null; provider: string }) {
  const { t, i18n } = useTranslation();
  const details = computeCacheHitDetails(usage, provider);
  if (!details) return null;

  const numberFormatter = new Intl.NumberFormat(i18n.resolvedLanguage);
  const tooltipText = t("composerStatusLine.cacheTooltip", {
    cached: numberFormatter.format(Math.round(details.cachedTokens)),
    total: numberFormatter.format(Math.round(details.totalInputTokens)),
    percentage: details.percentText,
  });

  return (
    <Tooltip delayDuration={150} enabledOnDesktop enabledOnMobile>
      <TooltipTrigger asChild triggerRefProp="ref">
        <Pressable
          testID="composer-statusline-cache"
          accessibilityRole="button"
          accessibilityLabel={tooltipText}
          style={pressableSegmentStyle}
          hitSlop={4}
        >
          <Text style={styles.monoText} numberOfLines={1}>
            {t("composerStatusLine.cacheLabel", { percentage: details.percentText })}
          </Text>
        </Pressable>
      </TooltipTrigger>
      <TooltipContent side="top" align="end" offset={6} maxWidth={340}>
        <Text style={styles.tooltipText}>{tooltipText}</Text>
      </TooltipContent>
    </Tooltip>
  );
}

function CostSegment({ totalCostUsd }: { totalCostUsd: number | undefined }) {
  const formatted = formatSessionCostUsd(totalCostUsd);
  if (!formatted) return null;
  return (
    <View style={styles.staticSegment} testID="composer-statusline-cost">
      <Text style={styles.monoText} numberOfLines={1}>
        {formatted}
      </Text>
    </View>
  );
}

function ElapsedSegment({
  isRunning,
  turnStartedAtMs,
}: {
  isRunning: boolean;
  turnStartedAtMs: number | null;
}) {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    if (!isRunning || turnStartedAtMs === null) return;
    setNowMs(Date.now());
    const timer = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(timer);
  }, [isRunning, turnStartedAtMs]);

  if (!isRunning || turnStartedAtMs === null) return null;
  const elapsedSeconds = Math.max(1, Math.floor((nowMs - turnStartedAtMs) / 1000));
  const formatted = formatElapsedSeconds(elapsedSeconds);
  if (!formatted) return null;

  return (
    <View style={styles.staticSegment} testID="composer-statusline-elapsed">
      <ThemedClock size={ICON_SIZE} uniProps={runningIconMapping} />
      <Text style={styles.runningMonoText} numberOfLines={1}>
        {formatted}
      </Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  singleLine: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[1],
    minHeight: 20,
    width: "100%",
  },
  singleLineCompact: {
    width: "100%",
    minHeight: 20,
  },
  twoLines: {
    flexDirection: "column",
    gap: 2,
    paddingHorizontal: theme.spacing[1],
    width: "100%",
  },
  lineRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
    minHeight: 18,
    minWidth: 0,
    flexWrap: "nowrap",
  },
  compactScrollContent: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
    paddingHorizontal: theme.spacing[1],
  },
  leftCluster: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
    minWidth: 0,
    flexShrink: 1,
  },
  rightCluster: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: theme.spacing[1.5],
    flexShrink: 0,
  },
  staticSegment: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 4,
    paddingVertical: 1,
    minWidth: 0,
    flexShrink: 1,
  },
  hoverTriggerSegment: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: theme.borderRadius.sm,
    flexShrink: 0,
  },
  pressableSegment: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: theme.borderRadius.sm,
    minWidth: 0,
    flexShrink: 1,
  },
  pressableSegmentActive: {
    backgroundColor: theme.colors.surface2,
  },
  monoText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: 16,
    fontFamily: theme.fontFamily.mono,
    flexShrink: 1,
  },
  branchText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: 16,
    fontFamily: theme.fontFamily.mono,
    maxWidth: 160,
    flexShrink: 1,
  },
  emphasisMonoText: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    lineHeight: 16,
    fontFamily: theme.fontFamily.mono,
    flexShrink: 0,
  },
  mutedDetailMono: {
    color: theme.colors.foregroundExtraMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: 16,
    fontFamily: theme.fontFamily.mono,
    flexShrink: 0,
  },
  warningMonoText: {
    color: theme.colors.statusWarning,
    fontSize: theme.fontSize.sm,
    lineHeight: 16,
    fontFamily: theme.fontFamily.mono,
    flexShrink: 0,
  },
  dangerMonoText: {
    color: theme.colors.statusDanger,
    fontSize: theme.fontSize.sm,
    lineHeight: 16,
    fontFamily: theme.fontFamily.mono,
    flexShrink: 0,
  },
  runningMonoText: {
    color: theme.colors.statusDotRunning,
    fontSize: theme.fontSize.sm,
    lineHeight: 16,
    fontFamily: theme.fontFamily.mono,
    flexShrink: 0,
  },
  prMergedText: {
    color: theme.colors.statusMerged,
    fontSize: theme.fontSize.sm,
    lineHeight: 16,
    fontFamily: theme.fontFamily.mono,
    flexShrink: 0,
  },
  ctxBar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 1.5,
    flexShrink: 0,
  },
  ctxCell: {
    width: 3.5,
    height: 7,
    borderRadius: 1,
    backgroundColor: theme.colors.surface3,
  },
  ctxCellNormal: {
    backgroundColor: theme.colors.statusSuccess,
  },
  ctxCellWarning: {
    backgroundColor: theme.colors.statusWarning,
  },
  ctxCellDanger: {
    backgroundColor: theme.colors.statusDanger,
  },
  quotaTrack: {
    width: 24,
    height: 4,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface3,
    overflow: "hidden",
    flexShrink: 0,
  },
  quotaFill: {
    height: "100%",
    borderRadius: theme.borderRadius.full,
  },
  quotaFillNormal: {
    backgroundColor: theme.colors.statusDotRunning,
  },
  quotaFillWarning: {
    backgroundColor: theme.colors.statusWarning,
  },
  quotaFillDanger: {
    backgroundColor: theme.colors.statusDanger,
  },
  plainPopover: {
    paddingVertical: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
  },
  usagePopover: {
    padding: theme.spacing[3],
    gap: theme.spacing[3],
  },
  tooltipText: {
    color: theme.colors.popoverForeground,
    fontSize: theme.fontSize.sm,
    lineHeight: 16,
    fontFamily: theme.fontFamily.mono,
  },
}));
