import type { AgentIdleRecapPayload } from "@getpaseo/protocol/messages";
import History from "lucide-react-native/icons/rotate-ccw-clock";
import X from "lucide-react-native/icons/x";
import React, { memo, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { Text, View } from "react-native";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { ToolbarButton } from "@/components/ui/pane-content-toolbar";
import { useIsCompactFormFactor } from "@/constants/layout";
import type { Theme } from "@/styles/theme";

const ThemedHistoryIcon = withUnistyles(History);
const ThemedCloseIcon = withUnistyles(X);
const mutedIconMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

export interface IdleRecapCardProps {
  recap: AgentIdleRecapPayload;
  onDismiss: () => void;
}

export const IdleRecapCard = memo(function IdleRecapCard({ recap, onDismiss }: IdleRecapCardProps) {
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  const nextSteps = useMemo(() => {
    const cleaned = (recap.nextSteps ?? [])
      .map((step) => step.trim())
      .filter((step) => step.length > 0);
    return Array.from(new Set(cleaned));
  }, [recap.nextSteps]);

  return (
    <View style={styles.container} testID="idle-recap-card">
      <View style={styles.header}>
        <View style={styles.titleRow}>
          <ThemedHistoryIcon size={13} uniProps={mutedIconMapping} />
          <Text style={styles.title}>{t("agentStream.idleRecap.title")}</Text>
        </View>
        <ToolbarButton
          label={t("agentStream.idleRecap.dismiss")}
          compact={isCompact}
          onPress={onDismiss}
          style={isCompact ? styles.dismissCompact : undefined}
          testID="idle-recap-dismiss"
        >
          <ThemedCloseIcon size={14} uniProps={mutedIconMapping} />
        </ToolbarButton>
      </View>
      <Text style={styles.summary} testID="idle-recap-summary">
        {recap.summary}
      </Text>
      {nextSteps.length > 0 ? (
        <View style={styles.nextSteps} testID="idle-recap-next-steps">
          {nextSteps.map((step) => (
            <View key={step} style={styles.nextStepRow}>
              <Text style={styles.nextStepBullet}>•</Text>
              <Text style={styles.nextStepText}>{step}</Text>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  container: {
    borderRadius: theme.borderRadius.lg,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    gap: theme.spacing[1],
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  titleRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1] + 2,
  },
  title: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  dismissCompact: {
    marginVertical: -10,
    marginRight: -10,
  },
  summary: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.base,
    lineHeight: 20,
  },
  nextSteps: {
    gap: theme.spacing[0.5],
    paddingTop: 2,
  },
  nextStepRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing[1] + 2,
  },
  nextStepBullet: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: 17,
  },
  nextStepText: {
    flex: 1,
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    lineHeight: 17,
  },
}));
