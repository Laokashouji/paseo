import type { PluginTheme } from "@getpaseo/plugin";
import { StyleSheet } from "react-native";
import { isDarkTheme, readableAccentColor, withAlpha } from "./theme.js";

export function createDecisionCardStyles(theme: PluginTheme, compact: boolean) {
  const dark = isDarkTheme(theme);
  const tintAlpha = dark ? 0.16 : 0.11;
  const fg = theme.colors.foreground;
  const muted = theme.colors.foregroundMuted;
  const extraMuted = withAlpha(muted, 0.72);
  const border = theme.colors.border;
  const borderSoft = withAlpha(border, 0.75);
  const accentText = readableAccentColor(theme);
  const accentTint = withAlpha(theme.colors.accent, dark ? 0.2 : 0.11);
  const dangerTint = withAlpha(theme.colors.statusDanger, tintAlpha);
  const warningTint = withAlpha(theme.colors.statusWarning, tintAlpha);
  const hoverBg = withAlpha(fg, dark ? 0.045 : 0.035);

  return StyleSheet.create({
    wrapper: {
      width: "100%",
      marginTop: 4,
      marginBottom: 8,
    },
    card: {
      backgroundColor: theme.colors.surface1,
      borderWidth: 1,
      borderColor: border,
      borderRadius: 12,
      overflow: "hidden",
    },
    collapsedBar: {
      flexDirection: "row",
      alignItems: "center",
      gap: 10,
      paddingHorizontal: compact ? 12 : 14,
      paddingVertical: compact ? 10 : 11,
      minHeight: compact ? 44 : 40,
    },
    barPressed: {
      backgroundColor: hoverBg,
    },
    titleGroup: {
      flexDirection: "row",
      alignItems: "center",
      gap: 7,
      flexShrink: 0,
    },
    dot: {
      width: 6,
      height: 6,
      borderRadius: 3,
      flexShrink: 0,
    },
    heading: {
      fontSize: 13.5,
      fontWeight: "500",
      color: fg,
    },
    countText: {
      fontSize: 12.5,
      color: muted,
    },
    collapsedPreview: {
      flex: 1,
      minWidth: 0,
      fontSize: 12.5,
      color: muted,
    },
    collapsedSpacer: {
      flex: 1,
    },
    toggleBtn: {
      flexDirection: "row",
      alignItems: "center",
      gap: 4,
      paddingHorizontal: 6,
      paddingVertical: 3,
      borderRadius: 6,
      flexShrink: 0,
    },
    toggleText: {
      fontSize: 12.5,
      color: muted,
    },
    header: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 10,
      paddingHorizontal: compact ? 12 : 14,
      paddingVertical: 10,
      borderBottomWidth: 1,
      borderBottomColor: border,
    },
    headerLeft: {
      flexDirection: "row",
      alignItems: "center",
      gap: 7,
      flexShrink: 1,
      minWidth: 0,
    },
    headerSub: {
      fontSize: 12,
      color: extraMuted,
    },
    tagDanger: {
      paddingHorizontal: 7,
      paddingVertical: 1,
      borderRadius: 999,
      backgroundColor: dangerTint,
    },
    tagDangerText: {
      fontSize: 11,
      lineHeight: 16,
      color: theme.colors.statusDanger,
    },
    tagWarning: {
      paddingHorizontal: 7,
      paddingVertical: 1,
      borderRadius: 999,
      backgroundColor: warningTint,
    },
    tagWarningText: {
      fontSize: 11,
      lineHeight: 16,
      color: theme.colors.statusWarning,
    },
    tagAccent: {
      paddingHorizontal: 7,
      paddingVertical: 1,
      borderRadius: 999,
      backgroundColor: accentTint,
    },
    tagAccentText: {
      fontSize: 11,
      lineHeight: 16,
      color: accentText,
    },
    tagMuted: {
      paddingHorizontal: 7,
      paddingVertical: 1,
      borderRadius: 999,
      backgroundColor: theme.colors.surface2,
    },
    tagMutedText: {
      fontSize: 11,
      lineHeight: 16,
      color: muted,
    },
    listScroll: {
      flexShrink: 1,
    },
    itemContainer: {
      borderTopWidth: 1,
      borderTopColor: border,
    },
    itemContainerFirst: {
      borderTopWidth: 0,
    },
    itemHeader: {
      flexDirection: "row",
      alignItems: "flex-start",
      gap: 10,
      paddingHorizontal: compact ? 12 : 14,
      paddingVertical: compact ? 12 : 11,
    },
    itemRail: {
      width: 18,
      height: 20,
      alignItems: "center",
      justifyContent: "center",
      flexShrink: 0,
    },
    itemRailNumber: {
      fontSize: 12,
      color: extraMuted,
    },
    itemHeadContent: {
      flex: 1,
      minWidth: 0,
      gap: 2,
    },
    itemTitleRow: {
      flexDirection: "row",
      alignItems: "center",
      flexWrap: "wrap",
      gap: 6,
    },
    itemTitle: {
      fontSize: 14,
      lineHeight: 20,
      color: fg,
      flexShrink: 1,
    },
    itemTitleSubmitted: {
      fontSize: 14,
      lineHeight: 20,
      color: muted,
      flexShrink: 1,
    },
    itemSubline: {
      fontSize: 12.5,
      lineHeight: 18,
      color: muted,
    },
    itemSublinePicked: {
      fontSize: 12.5,
      lineHeight: 18,
      color: accentText,
    },
    itemTrailing: {
      flexDirection: "row",
      alignItems: "center",
      gap: 6,
      height: 20,
      flexShrink: 0,
    },
    itemTime: {
      fontSize: 11.5,
      color: extraMuted,
    },
    itemBody: {
      paddingLeft: compact ? 12 : 42,
      paddingRight: compact ? 12 : 14,
      paddingBottom: 12,
      gap: 8,
    },
    staleNotice: {
      paddingHorizontal: 10,
      paddingVertical: 7,
      borderRadius: 7,
      backgroundColor: warningTint,
    },
    staleNoticeText: {
      fontSize: 12,
      lineHeight: 17,
      color: theme.colors.statusWarning,
    },
    summaryFull: {
      fontSize: 13,
      lineHeight: 20,
      color: muted,
    },
    detailBox: {
      backgroundColor: theme.colors.surface2,
      borderRadius: 8,
      paddingHorizontal: 11,
      paddingVertical: 9,
      gap: 6,
    },
    linksRow: {
      flexDirection: "row",
      flexWrap: "wrap",
      gap: 10,
      paddingTop: 2,
    },
    linkChip: {
      flexDirection: "row",
      alignItems: "center",
      gap: 3,
    },
    linkText: {
      fontSize: 12,
      color: accentText,
    },
    optionsBox: {
      backgroundColor: theme.colors.surface0,
      borderWidth: 1,
      borderColor: border,
      borderRadius: 8,
      overflow: "hidden",
    },
    optionRow: {
      flexDirection: "row",
      alignItems: "flex-start",
      gap: 9,
      paddingHorizontal: 11,
      paddingVertical: compact ? 11 : 9,
      minHeight: compact ? 44 : undefined,
      borderTopWidth: 1,
      borderTopColor: border,
    },
    optionRowFirst: {
      borderTopWidth: 0,
    },
    optionRowSelected: {
      backgroundColor: theme.colors.surface2,
    },
    optIndex: {
      width: 16,
      fontSize: 12.5,
      lineHeight: 20,
      color: extraMuted,
      flexShrink: 0,
    },
    optIndexSelected: {
      width: 16,
      fontSize: 12.5,
      lineHeight: 20,
      fontWeight: "500",
      color: accentText,
      flexShrink: 0,
    },
    optBody: {
      flex: 1,
      minWidth: 0,
      gap: 2,
    },
    optLabelRow: {
      flexDirection: "row",
      alignItems: "center",
      flexWrap: "wrap",
      gap: 6,
    },
    optLabel: {
      fontSize: 13.5,
      lineHeight: 20,
      color: fg,
    },
    optDesc: {
      fontSize: 12,
      lineHeight: 17,
      color: muted,
    },
    optCheck: {
      width: 16,
      height: 20,
      alignItems: "center",
      justifyContent: "center",
      flexShrink: 0,
    },
    customInputWrap: {
      paddingLeft: 36,
      paddingRight: 11,
      paddingBottom: 10,
      backgroundColor: theme.colors.surface2,
    },
    textInput: {
      borderWidth: 1,
      borderColor: borderSoft,
      borderRadius: 7,
      backgroundColor: theme.colors.surface0,
      color: fg,
      paddingHorizontal: 10,
      paddingVertical: compact ? 9 : 7,
      fontSize: 13,
    },
    noteTrigger: {
      alignSelf: "flex-start",
      paddingVertical: 2,
    },
    noteTriggerText: {
      fontSize: 12,
      color: muted,
    },
    submittedBox: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 10,
      paddingHorizontal: 11,
      paddingVertical: 9,
      borderRadius: 8,
      backgroundColor: theme.colors.surface2,
    },
    submittedBoxInfo: {
      flex: 1,
      minWidth: 0,
      gap: 2,
    },
    submittedBoxText: {
      fontSize: 12.5,
      lineHeight: 18,
      color: muted,
    },
    submittedBoxStrong: {
      color: fg,
    },
    submittedBoxWait: {
      fontSize: 12,
      lineHeight: 16,
      color: extraMuted,
    },
    dismissBtn: {
      paddingHorizontal: 9,
      paddingVertical: 5,
      borderRadius: 6,
      borderWidth: 1,
      borderColor: borderSoft,
      flexShrink: 0,
    },
    dismissBtnDisabled: {
      opacity: 0.45,
    },
    dismissBtnText: {
      fontSize: 12,
      color: muted,
    },
    footer: {
      flexDirection: "row",
      alignItems: "center",
      justifyContent: "space-between",
      gap: 12,
      paddingHorizontal: compact ? 12 : 14,
      paddingVertical: 10,
      borderTopWidth: 1,
      borderTopColor: border,
      backgroundColor: theme.colors.surface1,
    },
    footerLeft: {
      flexDirection: "row",
      alignItems: "center",
      gap: 8,
      flexShrink: 1,
      minWidth: 0,
    },
    footerHint: {
      fontSize: 12.5,
      color: muted,
    },
    ghostBtn: {
      paddingHorizontal: 8,
      paddingVertical: 5,
      borderRadius: 6,
    },
    ghostBtnText: {
      fontSize: 12.5,
      color: muted,
    },
    primaryBtn: {
      height: compact ? 36 : 32,
      paddingHorizontal: compact ? 16 : 14,
      borderRadius: 999,
      backgroundColor: theme.colors.accent,
      alignItems: "center",
      justifyContent: "center",
      flexShrink: 0,
    },
    primaryBtnDisabled: {
      opacity: 0.45,
    },
    primaryBtnText: {
      fontSize: 13,
      fontWeight: "500",
      color: theme.colors.accentForeground,
    },
  });
}

export type DecisionCardStyles = ReturnType<typeof createDecisionCardStyles>;
