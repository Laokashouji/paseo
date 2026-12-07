import type { PluginTheme } from "@getpaseo/plugin";
import type { PluginComposerActionItemProps } from "@getpaseo/plugin/client";
import { useRpc, useSubscription, useTranslation } from "@getpaseo/plugin/client";
import {
  ComposerActionButton,
  Modal,
  useToast,
  type ComposerActionButtonBadge,
} from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactElement } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  triggerSessionArchiveRpc,
  watchSessionArchiveStateSubscription,
  type ArchiveState,
} from "../shared/contracts.js";
import { sessionArchiveMessages } from "./translations.js";

function getTooltipKey(
  archiveState: ArchiveState,
  isInProgress: boolean,
  isQueued: boolean,
): "tooltipPendingArchive" | "tooltipRunning" | "tooltipQueued" | "tooltipIdle" {
  if (archiveState === "pending_archive") return "tooltipPendingArchive";
  if (isInProgress) return "tooltipRunning";
  if (isQueued) return "tooltipQueued";
  return "tooltipIdle";
}

function getButtonBadge(isInProgress: boolean, isQueued: boolean): ComposerActionButtonBadge {
  if (isInProgress) return "running";
  if (isQueued) return "dot-warning";
  return "none";
}

function createThemedStyles(theme: PluginTheme) {
  return StyleSheet.create({
    modalMessage: {
      fontSize: 14,
      lineHeight: 20,
      color: theme.colors.foregroundMuted,
    },
    secondaryButton: {
      paddingHorizontal: 14,
      paddingVertical: 8,
      borderRadius: 8,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: theme.colors.surface2,
      borderColor: theme.colors.border,
      borderWidth: 1,
    },
    secondaryButtonLabel: {
      fontSize: 13,
      fontWeight: "600",
      color: theme.colors.foreground,
    },
    dangerButton: {
      paddingHorizontal: 14,
      paddingVertical: 8,
      borderRadius: 8,
      alignItems: "center",
      justifyContent: "center",
      backgroundColor: theme.colors.statusDanger,
    },
    dangerButtonLabel: {
      fontSize: 13,
      fontWeight: "600",
      color: theme.colors.accentForeground,
    },
  });
}

function ActiveArchiveActionButton({
  theme,
  workspaceId,
  agentId,
}: PluginComposerActionItemProps): ReactElement {
  const { t } = useTranslation(sessionArchiveMessages);
  const toast = useToast();
  const triggerArchive = useRpc(triggerSessionArchiveRpc);
  const themed = useMemo(() => createThemedStyles(theme), [theme]);

  const [archiveState, setArchiveState] = useState<ArchiveState>("idle");
  const [submitting, setSubmitting] = useState(false);
  const [cancelModalOpen, setCancelModalOpen] = useState(false);
  const submittingRef = useRef(false);

  useEffect(() => {
    setArchiveState("idle");
    setCancelModalOpen(false);
  }, [agentId]);

  const handleStateEvent = useCallback(
    (event: { agentId: string; state: ArchiveState }) => {
      if (event.agentId === agentId) {
        setArchiveState(event.state);
      }
    },
    [agentId],
  );

  useSubscription(watchSessionArchiveStateSubscription, { agentId }, handleStateEvent);

  const isInProgress =
    submitting || archiveState === "running" || archiveState === "pending_archive";
  const isQueued = archiveState === "queued";

  const handleConfirmCancelQueued = useCallback(async () => {
    if (submittingRef.current) return;
    setCancelModalOpen(false);
    submittingRef.current = true;
    setSubmitting(true);
    try {
      await triggerArchive({
        agentId,
        workspaceId,
        cancelQueue: true,
      });
      setArchiveState("idle");
      toast.show(t("toasts.canceled"), { variant: "info" });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("toasts.failed"));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }, [agentId, t, toast, triggerArchive, workspaceId]);

  const handlePress = useCallback(async () => {
    if (submittingRef.current || isInProgress) return;
    if (isQueued) {
      setCancelModalOpen(true);
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    try {
      const result = await triggerArchive({
        agentId,
        workspaceId,
      });
      setArchiveState(result.state);
      toast.show(result.status === "queued" ? t("toasts.queued") : t("toasts.sent"), {
        variant: "success",
      });
    } catch (error) {
      toast.error(error instanceof Error ? error.message : t("toasts.failed"));
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  }, [agentId, isInProgress, isQueued, t, toast, triggerArchive, workspaceId]);

  const handleTriggerPress = useCallback(() => {
    void handlePress();
  }, [handlePress]);

  const handleCloseCancelModal = useCallback(() => {
    setCancelModalOpen(false);
  }, []);

  const handleConfirmPress = useCallback(() => {
    void handleConfirmCancelQueued();
  }, [handleConfirmCancelQueued]);

  const tooltipLabel = t(getTooltipKey(archiveState, isInProgress, isQueued));
  const badge = getButtonBadge(isInProgress, isQueued);

  return (
    <>
      <ComposerActionButton
        icon="Archive"
        tone="danger"
        active={isQueued}
        badge={badge}
        disabled={isInProgress}
        tooltip={tooltipLabel}
        onPress={handleTriggerPress}
        testID="archive-conversation-button"
      />
      <Modal title={t("cancelQueueTitle")} open={cancelModalOpen} onOpenChange={setCancelModalOpen}>
        <Modal.Content>
          <View style={styles.modalBody}>
            <Text style={themed.modalMessage}>{t("cancelQueueMessage")}</Text>
            <View style={styles.modalActions}>
              <Pressable
                accessibilityRole="button"
                onPress={handleCloseCancelModal}
                style={themed.secondaryButton}
                testID="archive-cancel-queue-keep"
              >
                <Text style={themed.secondaryButtonLabel}>{t("cancelAction")}</Text>
              </Pressable>
              <Pressable
                accessibilityRole="button"
                onPress={handleConfirmPress}
                style={themed.dangerButton}
                testID="archive-cancel-queue-confirm"
              >
                <Text style={themed.dangerButtonLabel}>{t("cancelQueueConfirm")}</Text>
              </Pressable>
            </View>
          </View>
        </Modal.Content>
      </Modal>
    </>
  );
}

/** Composer toolbar button that dispatches or manages conversation archive cleanup. */
export function ArchiveActionButton(props: PluginComposerActionItemProps): ReactElement | null {
  if (props.archived || !props.agentId) {
    return null;
  }
  return <ActiveArchiveActionButton {...props} />;
}

const styles = StyleSheet.create({
  modalBody: {
    gap: 16,
  },
  modalActions: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: 8,
  },
});
