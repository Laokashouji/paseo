import { memo, useMemo, type ReactElement, type ReactNode } from "react";
import { ScrollView, Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import Svg, { Circle } from "react-native-svg";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import ArrowUp from "lucide-react-native/icons/arrow-up";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import Clock from "lucide-react-native/icons/clock";
import Folder from "lucide-react-native/icons/folder";
import GitBranch from "lucide-react-native/icons/git-branch";
import Plus from "lucide-react-native/icons/plus";
import Sparkles from "lucide-react-native/icons/sparkles";
import { DiffStat } from "@/components/diff-stat";
import { CheckIndicator } from "@/components/sidebar/workspace-meta-row/check-indicator";
import type { CheckSummary } from "@/components/sidebar/workspace-meta-row/check-summary";
import { PullRequestStateIcon } from "@/git/pull-request-state-icon";
import type { HostBadgeModel } from "@/hosts/appearance";
import { HostBadge } from "@/hosts/host-badge";
import { PluginIconView } from "@/plugins/icons";
import { inlineUnistylesStyle } from "@/styles/unistyles-inline-style";
import type { Theme } from "@/styles/theme";
import {
  formatElapsedSeconds,
  formatSessionCostUsd,
  formatStatusLineCwd,
  partitionStatusLineItems,
  shouldHideToolbarContextRing,
  shouldHideTrackDiffPill,
  type BuiltinComposerStatusItemId,
  type ComposerStatusLinePreferences,
  type ResolvedComposerStatusLineItem,
} from "./model";

const ICON_SIZE = 12;
const SEGMENT_BAR_CELLS = 8;
const PREVIEW_CONTEXT_PCT = 42;
const PREVIEW_CONTEXT_FILLED = Math.round((PREVIEW_CONTEXT_PCT / 100) * SEGMENT_BAR_CELLS);
const PREVIEW_QUOTA_PCT = 26;
const PREVIEW_CWD = formatStatusLineCwd("/data00/home/dev/paseo") ?? "~/paseo";
const PREVIEW_COST = formatSessionCostUsd(0.42) ?? "$0.42";
const PREVIEW_ELAPSED = formatElapsedSeconds(84) ?? "1m24s";
const PREVIEW_CHECK_SUMMARY: CheckSummary = {
  state: "passed",
  completed: 4,
  total: 4,
};
const PREVIEW_HOST_BADGE: HostBadgeModel = {
  serverId: "preview-host",
  label: "DevBox",
  color: "sky",
  icon: "cloud",
  showLabel: true,
};

const RING_SIZE = 14;
const RING_STROKE = 2;
const RING_RADIUS = (RING_SIZE - RING_STROKE) / 2;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const RING_DASH_OFFSET = RING_CIRCUMFERENCE * (1 - PREVIEW_CONTEXT_PCT / 100);

const ThemedFolder = withUnistyles(Folder);
const ThemedGitBranch = withUnistyles(GitBranch);
const ThemedClock = withUnistyles(Clock);
const ThemedSparkles = withUnistyles(Sparkles);
const ThemedPlus = withUnistyles(Plus);
const ThemedChevronDown = withUnistyles(ChevronDown);
const ThemedArrowUp = withUnistyles(ArrowUp);
const ThemedPluginIconView = withUnistyles(PluginIconView);

const mutedIconMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const runningIconMapping = (theme: Theme) => ({ color: theme.colors.statusDotRunning });
const sendIconMapping = (theme: Theme) => ({ color: theme.colors.primaryForeground });

function PreviewContextRingGlyph({
  trackColor = "",
  progressColor = "",
}: {
  trackColor?: string;
  progressColor?: string;
}) {
  return (
    <Svg width={RING_SIZE} height={RING_SIZE} viewBox={`0 0 ${RING_SIZE} ${RING_SIZE}`}>
      <Circle
        cx={RING_SIZE / 2}
        cy={RING_SIZE / 2}
        r={RING_RADIUS}
        stroke={trackColor}
        strokeWidth={RING_STROKE}
        fill="none"
      />
      <Circle
        cx={RING_SIZE / 2}
        cy={RING_SIZE / 2}
        r={RING_RADIUS}
        stroke={progressColor}
        strokeWidth={RING_STROKE}
        strokeDasharray={`${RING_CIRCUMFERENCE} ${RING_CIRCUMFERENCE}`}
        strokeDashoffset={RING_DASH_OFFSET}
        strokeLinecap="round"
        fill="none"
        rotation={-90}
        origin={`${RING_SIZE / 2}, ${RING_SIZE / 2}`}
      />
    </Svg>
  );
}

const ThemedPreviewContextRing = withUnistyles(PreviewContextRingGlyph, (theme) => ({
  trackColor: theme.colors.surface3,
  progressColor: theme.colors.foregroundMuted,
}));

function renderBuiltinPreviewSegment(
  id: BuiltinComposerStatusItemId,
  t: (key: string, options?: Record<string, unknown>) => string,
): ReactNode {
  switch (id) {
    case "cwd":
      return (
        <View style={styles.segment} testID="composer-statusline-preview-item-cwd">
          <ThemedFolder size={ICON_SIZE} uniProps={mutedIconMapping} />
          <Text style={styles.monoText} numberOfLines={1}>
            {PREVIEW_CWD}
          </Text>
        </View>
      );
    case "branch":
      return (
        <View style={styles.segment} testID="composer-statusline-preview-item-branch">
          <ThemedGitBranch size={ICON_SIZE} uniProps={mutedIconMapping} />
          <Text style={styles.monoText} numberOfLines={1}>
            feat/ui
          </Text>
        </View>
      );
    case "diff":
      return (
        <View style={styles.segment} testID="composer-statusline-preview-item-diff">
          <DiffStat additions={142} deletions={28} />
        </View>
      );
    case "pr":
      return (
        <View style={styles.segment} testID="composer-statusline-preview-item-pr">
          <PullRequestStateIcon state="open" size={ICON_SIZE} />
          <Text style={styles.monoText} numberOfLines={1}>
            #42
          </Text>
          <CheckIndicator summary={PREVIEW_CHECK_SUMMARY} size={ICON_SIZE} />
        </View>
      );
    case "host":
      return (
        <View style={styles.segment} testID="composer-statusline-preview-item-host">
          <HostBadge badge={PREVIEW_HOST_BADGE} preserveLabel />
        </View>
      );
    case "model":
      return (
        <View style={styles.segment} testID="composer-statusline-preview-item-model">
          <ThemedSparkles size={ICON_SIZE} uniProps={mutedIconMapping} />
          <Text style={styles.monoText} numberOfLines={1}>
            Claude Opus · High
          </Text>
        </View>
      );
    case "context":
      return (
        <View style={styles.segment} testID="composer-statusline-preview-item-context">
          <View style={styles.ctxBar}>
            {Array.from({ length: SEGMENT_BAR_CELLS }, (_, idx) => (
              <View
                key={idx}
                style={[styles.ctxCell, idx < PREVIEW_CONTEXT_FILLED && styles.ctxCellNormal]}
              />
            ))}
          </View>
          <Text style={styles.emphasisMonoText} numberOfLines={1}>
            {PREVIEW_CONTEXT_PCT}%
          </Text>
          <Text style={styles.mutedDetailMono} numberOfLines={1}>
            (84k/200k)
          </Text>
        </View>
      );
    case "quota":
      return (
        <View style={styles.segment} testID="composer-statusline-preview-item-quota">
          <View style={styles.quotaTrack}>
            <View
              style={[
                styles.quotaFill,
                inlineUnistylesStyle({ width: `${PREVIEW_QUOTA_PCT}%` as `${number}%` }),
              ]}
            />
          </View>
          <Text style={styles.monoText} numberOfLines={1}>
            5h {PREVIEW_QUOTA_PCT}%
          </Text>
        </View>
      );
    case "cache":
      return (
        <View style={styles.segment} testID="composer-statusline-preview-item-cache">
          <Text style={styles.monoText} numberOfLines={1}>
            {t("composerStatusLine.cacheLabel", { percentage: "98.9" })}
          </Text>
        </View>
      );
    case "cost":
      return (
        <View style={styles.segment} testID="composer-statusline-preview-item-cost">
          <Text style={styles.monoText} numberOfLines={1}>
            {PREVIEW_COST}
          </Text>
        </View>
      );
    case "elapsed":
      return (
        <View style={styles.segment} testID="composer-statusline-preview-item-elapsed">
          <ThemedClock size={ICON_SIZE} uniProps={runningIconMapping} />
          <Text style={styles.runningMonoText} numberOfLines={1}>
            {PREVIEW_ELAPSED}
          </Text>
        </View>
      );
  }
}

function renderPreviewItem(
  item: ResolvedComposerStatusLineItem,
  t: (key: string, options?: Record<string, unknown>) => string,
): ReactNode {
  if (item.kind === "plugin") {
    return (
      <View
        key={item.key}
        style={styles.segment}
        testID={`composer-statusline-preview-item-${item.key}`}
      >
        <ThemedPluginIconView icon={item.group.icon} size={ICON_SIZE} uniProps={mutedIconMapping} />
        <Text style={styles.monoText} numberOfLines={1}>
          {item.group.title}
        </Text>
      </View>
    );
  }
  return <View key={item.key}>{renderBuiltinPreviewSegment(item.id, t)}</View>;
}

export interface StatusLinePreviewProps {
  preferences: ComposerStatusLinePreferences;
  items: readonly ResolvedComposerStatusLineItem[];
}

function renderPreviewStatusBody({
  enabled,
  lines,
  line1,
  line2,
  t,
}: {
  enabled: boolean;
  lines: ComposerStatusLinePreferences["lines"];
  line1: readonly ResolvedComposerStatusLineItem[];
  line2: readonly ResolvedComposerStatusLineItem[];
  t: (key: string, options?: Record<string, unknown>) => string;
}): ReactElement {
  if (!enabled) {
    return (
      <Text
        style={styles.statusPlaceholder}
        numberOfLines={1}
        testID="composer-statusline-preview-disabled"
      >
        {t("composerStatusLine.settings.previewHiddenHint")}
      </Text>
    );
  }
  if (line1.length === 0 && line2.length === 0) {
    return (
      <Text
        style={styles.statusPlaceholder}
        numberOfLines={1}
        testID="composer-statusline-preview-empty"
      >
        {t("composerStatusLine.settings.previewEmptyHint")}
      </Text>
    );
  }
  if (lines === 2) {
    return (
      <View style={styles.twoLines} testID="composer-statusline-preview-strip">
        {line1.length > 0 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.lineRowContent}
            testID="composer-statusline-preview-row-1"
          >
            {line1.map((item) => renderPreviewItem(item, t))}
          </ScrollView>
        ) : null}
        {line2.length > 0 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.lineRowContent}
            testID="composer-statusline-preview-row-2"
          >
            {line2.map((item) => renderPreviewItem(item, t))}
          </ScrollView>
        ) : null}
      </View>
    );
  }
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      contentContainerStyle={styles.singleLineContent}
      testID="composer-statusline-preview-strip"
    >
      <View style={styles.leftCluster} testID="composer-statusline-preview-left">
        {line1.map((item) => renderPreviewItem(item, t))}
      </View>
      <View style={styles.rightCluster} testID="composer-statusline-preview-right">
        {line2.map((item) => renderPreviewItem(item, t))}
      </View>
    </ScrollView>
  );
}

/**
 * Interactive-free live mockup of the chat composer and status line inside Settings > Chat.
 * Reflects enabled state, 1-line/2-line layout, toolbar/track deduplication, item toggles,
 * group assignment, ordering, and installed plugin status slots in real time.
 */
export const StatusLinePreview = memo(function StatusLinePreview({
  preferences,
  items,
}: StatusLinePreviewProps): ReactElement {
  const { t } = useTranslation();
  const { line1, line2 } = useMemo(() => partitionStatusLineItems(items), [items]);

  const showTrackDiffPill = !shouldHideTrackDiffPill(preferences);
  const showToolbarContextRing = !shouldHideToolbarContextRing(preferences);

  const summaryBadge = useMemo(() => {
    if (!preferences.enabled) {
      return t("composerStatusLine.settings.previewStatusOff");
    }
    if (preferences.lines === 2) {
      return t("composerStatusLine.settings.previewSummaryTwoLines", {
        line1: line1.length,
        line2: line2.length,
      });
    }
    return t("composerStatusLine.settings.previewSummaryOneLine", {
      left: line1.length,
      right: line2.length,
    });
  }, [line1.length, line2.length, preferences.enabled, preferences.lines, t]);

  return (
    <View
      style={styles.card}
      testID="composer-statusline-preview"
      accessibilityLabel={t("composerStatusLine.settings.previewTitle")}
    >
      <View style={styles.header}>
        <Text style={styles.headerTitle} numberOfLines={1}>
          {t("composerStatusLine.settings.previewTitle")}
        </Text>
        <Text
          style={styles.headerMeta}
          numberOfLines={1}
          testID="composer-statusline-preview-summary"
        >
          {summaryBadge}
        </Text>
      </View>

      <View style={styles.stage}>
        {showTrackDiffPill ? (
          <View style={styles.trackRow}>
            <View style={styles.trackDiffPill} testID="composer-statusline-preview-track-diff">
              <DiffStat additions={142} deletions={28} />
            </View>
          </View>
        ) : null}

        <View style={styles.composerBox}>
          <Text style={styles.composerPlaceholder} numberOfLines={1}>
            {t("composerStatusLine.settings.previewPlaceholder")}
          </Text>
          <View style={styles.composerToolbar}>
            <View style={styles.toolbarLeft}>
              <View style={styles.toolbarIconSlot}>
                <ThemedPlus size={13} uniProps={mutedIconMapping} />
              </View>
              <View style={styles.toolbarChip}>
                <ThemedSparkles size={11} uniProps={mutedIconMapping} />
                <Text style={styles.toolbarChipText} numberOfLines={1}>
                  Claude Opus
                </Text>
                <ThemedChevronDown size={11} uniProps={mutedIconMapping} />
              </View>
            </View>

            <View style={styles.toolbarRight}>
              {showToolbarContextRing ? (
                <View
                  style={styles.toolbarContextRing}
                  testID="composer-statusline-preview-toolbar-ring"
                >
                  <ThemedPreviewContextRing />
                </View>
              ) : null}
              <View style={styles.sendButton}>
                <ThemedArrowUp size={12} uniProps={sendIconMapping} />
              </View>
            </View>
          </View>
        </View>

        <View style={styles.statusSlot}>
          {renderPreviewStatusBody({
            enabled: preferences.enabled,
            lines: preferences.lines,
            line1,
            line2,
            t,
          })}
        </View>
      </View>
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  card: {
    backgroundColor: theme.colors.surface1,
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    overflow: "hidden",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    borderBottomWidth: theme.borderWidth[1],
    borderBottomColor: theme.colors.border,
  },
  headerTitle: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  headerMeta: {
    color: theme.colors.foregroundExtraMuted,
    fontSize: theme.fontSize.sm,
    fontFamily: theme.fontFamily.mono,
  },
  stage: {
    backgroundColor: theme.colors.surface0,
    paddingHorizontal: theme.spacing[3],
    paddingTop: theme.spacing[3],
    paddingBottom: theme.spacing[2],
    gap: theme.spacing[1.5],
  },
  trackRow: {
    flexDirection: "row",
    justifyContent: "flex-end",
    paddingHorizontal: theme.spacing[1],
  },
  trackDiffPill: {
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: theme.spacing[2],
    paddingVertical: 2,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface1,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
  },
  composerBox: {
    backgroundColor: theme.colors.surface1,
    borderRadius: theme.borderRadius.xl,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    paddingHorizontal: theme.spacing[3],
    paddingTop: theme.spacing[2],
    paddingBottom: theme.spacing[2],
    gap: theme.spacing[2],
  },
  composerPlaceholder: {
    color: theme.colors.foregroundExtraMuted,
    fontSize: theme.fontSize.sm,
  },
  composerToolbar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  toolbarLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
    minWidth: 0,
    flexShrink: 1,
  },
  toolbarRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    flexShrink: 0,
  },
  toolbarIconSlot: {
    width: 22,
    height: 22,
    borderRadius: theme.borderRadius.full,
    alignItems: "center",
    justifyContent: "center",
  },
  toolbarChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: theme.spacing[1.5],
    paddingVertical: 2,
    borderRadius: theme.borderRadius.sm,
  },
  toolbarChipText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  toolbarContextRing: {
    width: 22,
    height: 22,
    borderRadius: theme.borderRadius.full,
    alignItems: "center",
    justifyContent: "center",
  },
  sendButton: {
    width: 22,
    height: 22,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.primary,
    alignItems: "center",
    justifyContent: "center",
  },
  statusSlot: {
    minHeight: 20,
    justifyContent: "center",
    paddingHorizontal: theme.spacing[0.5],
  },
  statusPlaceholder: {
    color: theme.colors.foregroundExtraMuted,
    fontSize: theme.fontSize.sm,
    paddingHorizontal: theme.spacing[1],
  },
  singleLineContent: {
    flexGrow: 1,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[3],
    minHeight: 20,
  },
  twoLines: {
    flexDirection: "column",
    gap: 2,
    width: "100%",
  },
  lineRowContent: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
    minHeight: 18,
  },
  leftCluster: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
    flexShrink: 0,
  },
  rightCluster: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "flex-end",
    gap: theme.spacing[1.5],
    flexShrink: 0,
  },
  segment: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: 4,
    paddingVertical: 1,
    flexShrink: 0,
  },
  monoText: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: 16,
    fontFamily: theme.fontFamily.mono,
    flexShrink: 0,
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
  runningMonoText: {
    color: theme.colors.statusDotRunning,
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
    backgroundColor: theme.colors.statusDotRunning,
  },
}));
