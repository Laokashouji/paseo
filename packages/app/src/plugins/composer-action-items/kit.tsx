import type {
  ComposerActionButtonBadge,
  ComposerActionButtonProps,
  ComposerActionButtonTone,
} from "@getpaseo/plugin/client/ui";
import { createContext, useCallback, useContext, useMemo, type ReactElement } from "react";
import { Text, View, type PressableStateCallbackType } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { toolbarSlot } from "@/components/ui/control-geometry";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { ComposerTrackMark } from "@/composer/tracks";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import { parsePluginIcon, PluginIconView } from "../icons";

/** Fallback accessible label and tooltip from the registered item's `title`. */
export const ComposerActionItemTitleContext = createContext<string | undefined>(undefined);

const ThemedPluginIconView = withUnistyles(PluginIconView);

type ColorMapping = (theme: Theme) => { color: string };

const IDLE_ICON_MAPPINGS: Record<ComposerActionButtonTone, ColorMapping> = {
  muted: (theme) => ({ color: theme.colors.foregroundMuted }),
  accent: (theme) => ({ color: theme.colors.accent }),
  danger: (theme) => ({ color: theme.colors.statusDanger }),
  warning: (theme) => ({ color: theme.colors.statusWarning }),
  success: (theme) => ({ color: theme.colors.statusSuccess }),
};

const ACTIVE_ICON_MAPPINGS: Record<ComposerActionButtonTone, ColorMapping> = {
  muted: (theme) => ({ color: theme.colors.foreground }),
  accent: (theme) => ({ color: theme.colors.accentBright }),
  danger: (theme) => ({ color: theme.colors.destructive }),
  warning: (theme) => ({ color: theme.colors.statusWarning }),
  success: (theme) => ({ color: theme.colors.statusSuccess }),
};

// Read inside render, never into a module-scope table — see docs/unistyles.md.
function toneBackgroundStyle(tone: ComposerActionButtonTone) {
  if (tone === "danger") return styles.toneDanger;
  if (tone === "warning") return styles.toneWarning;
  if (tone === "success") return styles.toneSuccess;
  if (tone === "accent") return styles.toneAccent;
  return styles.toneMuted;
}

function toneActiveBorderStyle(tone: ComposerActionButtonTone) {
  if (tone === "danger") return styles.borderDanger;
  if (tone === "warning") return styles.borderWarning;
  if (tone === "success") return styles.borderSuccess;
  if (tone === "accent") return styles.borderAccent;
  return styles.borderMuted;
}

function renderBadge(badge: ComposerActionButtonBadge): ReactElement | null {
  if (badge === "running") {
    return (
      <View style={styles.statusCorner}>
        <ComposerTrackMark bucket="running" />
      </View>
    );
  }
  if (badge === "dot-warning") return <View style={[styles.dot, styles.dotWarning]} />;
  if (badge === "dot-accent") return <View style={[styles.dot, styles.dotAccent]} />;
  if (badge === "dot-danger") return <View style={[styles.dot, styles.dotDanger]} />;
  return null;
}

/**
 * Circular icon action button on the right side of the chat composer toolbar.
 * Render it from a composer action item's `Component`.
 */
export function ComposerActionButton({
  icon,
  tooltip,
  accessibilityLabel,
  tone = "muted",
  active = false,
  badge = "none",
  disabled = false,
  onPress,
  testID,
}: ComposerActionButtonProps): ReactElement | null {
  const itemTitle = useContext(ComposerActionItemTitleContext);
  const parsedIcon = useMemo(() => parsePluginIcon("Composer action button", icon), [icon]);
  const resolvedTooltip = tooltip ?? itemTitle;
  const resolvedLabel = accessibilityLabel ?? resolvedTooltip;

  const buttonStyle = useCallback(
    ({ pressed, hovered }: PressableStateCallbackType & { hovered?: boolean }) => [
      styles.button,
      toneBackgroundStyle(tone),
      hovered || active ? toneActiveBorderStyle(tone) : null,
      pressed ? styles.buttonPressed : null,
      disabled ? styles.buttonDisabled : null,
    ],
    [active, disabled, tone],
  );

  const renderContent = useCallback(
    ({ hovered }: PressableStateCallbackType & { hovered?: boolean }) => (
      <View style={styles.iconContainer}>
        <ThemedPluginIconView
          icon={parsedIcon}
          size={ICON_SIZE.md}
          uniProps={hovered || active ? ACTIVE_ICON_MAPPINGS[tone] : IDLE_ICON_MAPPINGS[tone]}
        />
        {renderBadge(badge)}
      </View>
    ),
    [active, badge, parsedIcon, tone],
  );

  const trigger = (
    <TooltipTrigger
      onPress={onPress}
      disabled={disabled}
      style={buttonStyle}
      accessibilityRole="button"
      accessibilityLabel={resolvedLabel}
      testID={testID}
    >
      {renderContent}
    </TooltipTrigger>
  );

  if (!resolvedTooltip) {
    return (
      <Tooltip delayDuration={0} enabledOnDesktop={false} enabledOnMobile={false}>
        {trigger}
      </Tooltip>
    );
  }

  return (
    <Tooltip delayDuration={0} enabledOnDesktop enabledOnMobile={false}>
      {trigger}
      <TooltipContent side="top" align="center" offset={8}>
        <Text style={styles.tooltipText}>{resolvedTooltip}</Text>
      </TooltipContent>
    </Tooltip>
  );
}

const styles = StyleSheet.create((theme) => ({
  button: {
    ...toolbarSlot(),
    borderRadius: theme.borderRadius.full,
    // Keep borderWidth constant so hovering never changes trigger geometry (see docs/hover.md).
    borderWidth: theme.borderWidth[1],
    borderColor: "transparent",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  toneMuted: {
    backgroundColor: theme.colors.surface2,
  },
  toneAccent: {
    backgroundColor: theme.colors.surface2,
  },
  toneDanger: {
    backgroundColor: theme.colors.statusDangerTint,
  },
  toneWarning: {
    backgroundColor: theme.colors.statusWarningTint,
  },
  toneSuccess: {
    backgroundColor: theme.colors.statusSuccessTint,
  },
  borderMuted: {
    borderColor: theme.colors.border,
  },
  borderAccent: {
    borderColor: theme.colors.accent,
  },
  borderDanger: {
    borderColor: theme.colors.statusDanger,
  },
  borderWarning: {
    borderColor: theme.colors.statusWarning,
  },
  borderSuccess: {
    borderColor: theme.colors.statusSuccess,
  },
  buttonPressed: {
    opacity: 0.72,
  },
  buttonDisabled: {
    opacity: 0.6,
  },
  iconContainer: {
    alignItems: "center",
    justifyContent: "center",
  },
  statusCorner: {
    position: "absolute",
    top: -3,
    right: -4,
  },
  dot: {
    position: "absolute",
    top: -2,
    right: -3,
    width: 5,
    height: 5,
    borderRadius: theme.borderRadius.full,
  },
  dotWarning: {
    backgroundColor: theme.colors.statusWarning,
  },
  dotAccent: {
    backgroundColor: theme.colors.accent,
  },
  dotDanger: {
    backgroundColor: theme.colors.statusDanger,
  },
  tooltipText: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.popoverForeground,
  },
}));
