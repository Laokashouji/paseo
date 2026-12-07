import { useCallback, useMemo, type ComponentType, type ReactElement } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import ArrowDown from "lucide-react-native/icons/arrow-down";
import ArrowUp from "lucide-react-native/icons/arrow-up";
import Clock from "lucide-react-native/icons/clock";
import Coins from "lucide-react-native/icons/coins";
import Database from "lucide-react-native/icons/database";
import Diff from "lucide-react-native/icons/diff";
import Folder from "lucide-react-native/icons/folder";
import Gauge from "lucide-react-native/icons/gauge";
import GitBranch from "lucide-react-native/icons/git-branch";
import GitPullRequest from "lucide-react-native/icons/git-pull-request";
import Layers from "lucide-react-native/icons/layers";
import Server from "lucide-react-native/icons/server";
import Sparkles from "lucide-react-native/icons/sparkles";
import type { LucideIcon } from "lucide-react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import {
  SettingsCard,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from "@/components/settings";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import {
  type BuiltinComposerStatusItemId,
  type ComposerStatusLineLines,
  type ComposerStatusLineRow,
  type ResolvedComposerStatusLineItem,
} from "@/composer/statusline/model";
import { StatusLinePreview } from "@/composer/statusline/preview";
import { useComposerStatusLine } from "@/composer/statusline/use-composer-statusline";
import { useToast } from "@/contexts/toast-context";
import { PluginIconView } from "@/plugins/icons";
import { settingsStyles } from "@/styles/settings";
import { ICON_SIZE, type Theme } from "@/styles/theme";

const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

const ThemedArrowUp = withUnistyles(ArrowUp);
const ThemedArrowDown = withUnistyles(ArrowDown);
const ThemedPluginIconView = withUnistyles(PluginIconView);

const moveUpIcon = <ThemedArrowUp size={ICON_SIZE.sm} uniProps={mutedColorMapping} />;
const moveDownIcon = <ThemedArrowDown size={ICON_SIZE.sm} uniProps={mutedColorMapping} />;

const BUILTIN_ICONS: Record<BuiltinComposerStatusItemId, LucideIcon> = {
  cwd: Folder,
  branch: GitBranch,
  diff: Diff,
  pr: GitPullRequest,
  host: Server,
  model: Sparkles,
  context: Layers,
  quota: Gauge,
  cache: Database,
  cost: Coins,
  elapsed: Clock,
};

type ItemIconComponent = ComponentType<{ size: number; color: string }>;

function BuiltinItemIcon({ Icon, color = "" }: { Icon: ItemIconComponent; color?: string }) {
  return <Icon size={ICON_SIZE.md} color={color} />;
}

const ThemedBuiltinItemIcon = withUnistyles(BuiltinItemIcon);

type LineCountValue = "1" | "2";

function resolveLineLabel(
  lines: ComposerStatusLineLines,
  line: ComposerStatusLineRow,
  t: (key: string) => string,
): string {
  if (lines === 2) {
    return line === 1
      ? t("composerStatusLine.settings.line1Short")
      : t("composerStatusLine.settings.line2Short");
  }
  return line === 1
    ? t("composerStatusLine.settings.leftShort")
    : t("composerStatusLine.settings.rightShort");
}

function StatusLineItemRow({
  item,
  lines,
  isFirst,
  isLast,
  onMove,
  onToggleLine,
  onSetVisible,
}: {
  item: ResolvedComposerStatusLineItem;
  lines: ComposerStatusLineLines;
  isFirst: boolean;
  isLast: boolean;
  onMove: (key: string, direction: "up" | "down") => void;
  onToggleLine: (key: string, nextLine: ComposerStatusLineRow) => void;
  onSetVisible: (key: string, visible: boolean) => void;
}): ReactElement {
  const { t } = useTranslation();
  const label =
    item.kind === "builtin" ? t(`composerStatusLine.settings.items.${item.id}`) : item.group.title;

  const lineLabel = resolveLineLabel(lines, item.line, t);

  const handleMoveUp = useCallback(() => onMove(item.key, "up"), [item.key, onMove]);
  const handleMoveDown = useCallback(() => onMove(item.key, "down"), [item.key, onMove]);
  const handleToggleLine = useCallback(
    () => onToggleLine(item.key, item.line === 1 ? 2 : 1),
    [item.key, item.line, onToggleLine],
  );
  const handleVisibleChange = useCallback(
    (visible: boolean) => onSetVisible(item.key, visible),
    [item.key, onSetVisible],
  );

  const rowStyle = useMemo(
    () => [settingsStyles.row, isFirst ? null : settingsStyles.rowBorder, styles.row],
    [isFirst],
  );

  return (
    <View style={rowStyle} testID={`composer-statusline-setting-item-${item.key}`}>
      <View style={styles.rowMain}>
        {item.kind === "builtin" ? (
          <ThemedBuiltinItemIcon Icon={BUILTIN_ICONS[item.id]} uniProps={mutedColorMapping} />
        ) : (
          <ThemedPluginIconView
            icon={item.group.icon}
            size={ICON_SIZE.md}
            uniProps={mutedColorMapping}
          />
        )}
        <Text style={settingsStyles.rowTitle} numberOfLines={1}>
          {label}
        </Text>
      </View>
      <View style={styles.rowActions}>
        <Button
          variant="outline"
          size="sm"
          onPress={handleToggleLine}
          accessibilityLabel={t("composerStatusLine.settings.switchLineAccessibility", { label })}
          testID={`composer-statusline-line-${item.key}`}
        >
          {lineLabel}
        </Button>
        <Button
          variant="ghost"
          size="sm"
          leftIcon={moveUpIcon}
          onPress={handleMoveUp}
          disabled={isFirst}
          accessibilityLabel={t("composerStatusLine.settings.moveUp")}
          testID={`composer-statusline-move-up-${item.key}`}
        />
        <Button
          variant="ghost"
          size="sm"
          leftIcon={moveDownIcon}
          onPress={handleMoveDown}
          disabled={isLast}
          accessibilityLabel={t("composerStatusLine.settings.moveDown")}
          testID={`composer-statusline-move-down-${item.key}`}
        />
        <Switch
          value={item.visible}
          onValueChange={handleVisibleChange}
          accessibilityLabel={label}
          testID={`composer-statusline-toggle-${item.key}`}
        />
      </View>
    </View>
  );
}

/** Settings > Chat: Composer StatusLine layout, deduplication, and ordered item toggles. */
export function StatusLineSection(): ReactElement {
  const { t } = useTranslation();
  const toast = useToast();
  const {
    preferences,
    items,
    setEnabled,
    setLines,
    setHideToolbarContextRing,
    setHideTrackDiffPill,
    setItemVisible,
    setItemLine,
    moveItem,
    resetDefaults,
  } = useComposerStatusLine();

  const lineOptions = useMemo(
    () => [
      { value: "1" as const, label: t("composerStatusLine.settings.linesOne") },
      { value: "2" as const, label: t("composerStatusLine.settings.linesTwo") },
    ],
    [t],
  );

  const handleLinesChange = useCallback(
    (value: LineCountValue) => {
      setLines(value === "2" ? 2 : 1);
    },
    [setLines],
  );

  const handleReset = useCallback(() => {
    resetDefaults();
    toast.show(t("composerStatusLine.settings.resetToast"), { variant: "success" });
  }, [resetDefaults, t, toast]);

  const resetTrailing = useMemo(
    () => (
      <Button variant="outline" size="sm" onPress={handleReset} testID="composer-statusline-reset">
        {t("composerStatusLine.settings.resetDefaults")}
      </Button>
    ),
    [handleReset, t],
  );

  return (
    <>
      <SettingsSection
        title={t("composerStatusLine.settings.sectionTitle")}
        info={t("composerStatusLine.settings.sectionInfo")}
        testID="composer-statusline-settings-section"
      >
        <SettingsCard>
          <SettingsSwitch
            label={t("composerStatusLine.settings.enabledLabel")}
            hint={t("composerStatusLine.settings.enabledHint")}
            value={preferences.enabled}
            onValueChange={setEnabled}
            testID="composer-statusline-enabled-switch"
          />
          {preferences.enabled ? (
            <>
              <SettingsSelect
                label={t("composerStatusLine.settings.linesLabel")}
                hint={t("composerStatusLine.settings.linesHint")}
                value={String(preferences.lines) as LineCountValue}
                options={lineOptions}
                onValueChange={handleLinesChange}
                testID="composer-statusline-lines-select"
              />
              <SettingsSwitch
                label={t("composerStatusLine.settings.hideToolbarRingLabel")}
                hint={t("composerStatusLine.settings.hideToolbarRingHint")}
                value={preferences.hideToolbarContextRing}
                onValueChange={setHideToolbarContextRing}
                testID="composer-statusline-hide-ring-switch"
              />
              <SettingsSwitch
                label={t("composerStatusLine.settings.hideTrackDiffLabel")}
                hint={t("composerStatusLine.settings.hideTrackDiffHint")}
                value={preferences.hideTrackDiffPill}
                onValueChange={setHideTrackDiffPill}
                testID="composer-statusline-hide-diff-switch"
              />
            </>
          ) : null}
        </SettingsCard>
        <View style={styles.preview}>
          <StatusLinePreview preferences={preferences} items={items} />
        </View>
      </SettingsSection>

      {preferences.enabled ? (
        <SettingsSection
          title={t("composerStatusLine.settings.itemsTitle")}
          info={t("composerStatusLine.settings.itemsInfo")}
          trailing={resetTrailing}
          testID="composer-statusline-items-section"
        >
          <View style={settingsStyles.card}>
            {items.map((item, index) => (
              <StatusLineItemRow
                key={item.key}
                item={item}
                lines={preferences.lines}
                isFirst={index === 0}
                isLast={index === items.length - 1}
                onMove={moveItem}
                onToggleLine={setItemLine}
                onSetVisible={setItemVisible}
              />
            ))}
          </View>
        </SettingsSection>
      ) : null}
    </>
  );
}

const styles = StyleSheet.create((theme) => ({
  preview: {
    marginTop: theme.spacing[3],
  },
  row: {
    gap: theme.spacing[2],
  },
  rowMain: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    minWidth: 0,
  },
  rowActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
    flexShrink: 0,
  },
}));
