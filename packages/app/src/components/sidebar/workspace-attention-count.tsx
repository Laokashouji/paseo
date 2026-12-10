import { memo } from "react";
import { View } from "react-native";
import { useTranslation } from "react-i18next";
import { StyleSheet } from "react-native-unistyles";
import { WorkspaceRowBadgeView } from "@/components/sidebar/workspace-row-badge";
import { getStatusDotColor } from "@/utils/status-dot-color";
import { STATUS_INDICATOR_FILLED_DOT_SIZE } from "@/utils/status-indicator-geometry";

function renderAttentionDot() {
  return <View style={styles.dot} />;
}

/**
 * How many finished, unread conversations or terminals are masked behind a higher-priority
 * workspace status (such as another conversation still running): a green dot and count in the
 * row badge strip.
 */
export const WorkspaceAttentionCount = memo(function WorkspaceAttentionCount({
  count,
  testID,
}: {
  count: number;
  testID?: string;
}) {
  const { t } = useTranslation();
  return (
    <WorkspaceRowBadgeView
      icon={renderAttentionDot}
      label={String(count)}
      tone="success"
      accessibilityLabel={t("sidebar.readyToReviewCount", { count })}
      testID={testID}
    />
  );
});

const styles = StyleSheet.create((theme) => ({
  dot: {
    width: STATUS_INDICATOR_FILLED_DOT_SIZE,
    height: STATUS_INDICATOR_FILLED_DOT_SIZE,
    borderRadius: theme.borderRadius.full,
    backgroundColor:
      getStatusDotColor({ theme, bucket: "attention" }) ?? theme.colors.statusSuccess,
  },
}));
