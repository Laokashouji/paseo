import type { ComposerStatusItemProps, ComposerStatusItemTone } from "@getpaseo/plugin/client/ui";
import { createContext, useCallback, useContext, useMemo } from "react";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { PressHighlight as Pressable } from "@/components/ui/press-highlight";
import type { Theme } from "@/styles/theme";
import { parsePluginIcon, PluginIconView } from "../icons";

/** The item's title, used as accessible fallback when the badge has no label or explicit a11y label. */
export const ComposerStatusItemTitleContext = createContext<string | undefined>(undefined);

const STATUS_ITEM_ICON_SIZE = 12;

const ThemedPluginIconView = withUnistyles(PluginIconView);

function toneColor(theme: Theme, tone: ComposerStatusItemTone): string {
  if (tone === "success") return theme.colors.statusSuccess;
  if (tone === "warning") return theme.colors.statusWarning;
  if (tone === "danger") return theme.colors.statusDanger;
  if (tone === "info") return theme.colors.statusDotRunning;
  return theme.colors.foregroundMuted;
}

const TONE_MAPPINGS: Record<ComposerStatusItemTone, (theme: Theme) => { color: string }> = {
  muted: (theme) => ({ color: toneColor(theme, "muted") }),
  success: (theme) => ({ color: toneColor(theme, "success") }),
  warning: (theme) => ({ color: toneColor(theme, "warning") }),
  danger: (theme) => ({ color: toneColor(theme, "danger") }),
  info: (theme) => ({ color: toneColor(theme, "info") }),
};

/**
 * A plugin's status segment below the chat composer, aligned with Paseo's built-in status items.
 */
export function ComposerStatusItem({
  icon,
  label,
  tone = "muted",
  onPress,
  accessibilityLabel,
}: ComposerStatusItemProps) {
  const itemTitle = useContext(ComposerStatusItemTitleContext);
  const parsedIcon = useMemo(
    () => (icon === undefined ? null : parsePluginIcon("Composer status item", icon)),
    [icon],
  );
  const resolvedLabel = accessibilityLabel ?? (label || itemTitle);

  const pressStyle = useCallback(
    ({ hovered, pressed }: { hovered?: boolean; pressed: boolean }) => [
      styles.item,
      styles.pressable,
      (hovered || pressed) && styles.itemActive,
    ],
    [],
  );

  if (!parsedIcon && !label) return null;

  const content = (
    <>
      {parsedIcon ? (
        <ThemedPluginIconView
          icon={parsedIcon}
          size={STATUS_ITEM_ICON_SIZE}
          uniProps={TONE_MAPPINGS[tone]}
        />
      ) : null}
      {label ? (
        <Text style={[styles.text, textToneStyle(tone)]} numberOfLines={1}>
          {label}
        </Text>
      ) : null}
    </>
  );

  if (onPress) {
    return (
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={resolvedLabel}
        onPress={onPress}
        style={pressStyle}
        hitSlop={4}
      >
        {content}
      </Pressable>
    );
  }

  return (
    <View style={styles.item} accessibilityLabel={resolvedLabel}>
      {content}
    </View>
  );
}

// Read inside render, never into a module-scope table — see docs/unistyles.md.
function textToneStyle(tone: ComposerStatusItemTone) {
  if (tone === "success") return styles.success;
  if (tone === "warning") return styles.warning;
  if (tone === "danger") return styles.danger;
  if (tone === "info") return styles.info;
  return styles.muted;
}

const styles = StyleSheet.create((theme) => ({
  item: {
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    paddingHorizontal: theme.spacing[1.5],
    paddingVertical: 2,
    borderRadius: theme.borderRadius.sm,
    minWidth: 0,
    flexShrink: 1,
  },
  pressable: {
    flexShrink: 0,
  },
  itemActive: {
    backgroundColor: theme.colors.surface2,
  },
  text: {
    fontSize: theme.fontSize.sm,
    lineHeight: 16,
    fontFamily: theme.fontFamily.mono,
    flexShrink: 1,
  },
  muted: { color: toneColor(theme, "muted") },
  success: { color: toneColor(theme, "success") },
  warning: { color: toneColor(theme, "warning") },
  danger: { color: toneColor(theme, "danger") },
  info: { color: toneColor(theme, "info") },
}));
