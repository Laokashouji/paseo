import {
  useAgent,
  useRpc,
  useWorkspaceLayout,
  type PluginTimelineItemProps,
  type PluginTimelineTransformerContribution,
} from "@getpaseo/plugin/client";
import { Icon, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { z } from "zod";
import {
  ARTIFACT_TIMELINE_KIND,
  ARTIFACTS_PANEL_ID,
  submitArtifactFeedbackRpc,
  type ArtifactCardData,
} from "../shared/contracts.js";
import {
  recordArtifactFeedbackDecision,
  useArtifactFeedbackDecision,
} from "./artifact-feedback-state.js";

const toolArtifactMetaSchema = z.object({
  path: z.string().min(1),
  fileName: z.string().min(1),
  summary: z.string(),
  userFacing: z.boolean(),
  requestFeedback: z.boolean(),
});

type ToolCallTransformer = PluginTimelineTransformerContribution<"tool_call">["transform"];

export const transformAntigravityArtifactToolCall: ToolCallTransformer = ({ item }) => {
  if (item.name !== "write_file" && item.name !== "edit_file") return;
  const metadata = item.metadata;
  if (!metadata || typeof metadata !== "object") return;
  const parsed = toolArtifactMetaSchema.safeParse(Reflect.get(metadata, "antigravityArtifact"));
  if (!parsed.success || !parsed.data.userFacing) return;
  return {
    items: [
      {
        type: "plugin" as const,
        kind: ARTIFACT_TIMELINE_KIND,
        version: 1,
        data: {
          ...parsed.data,
          toolName: item.name,
        },
      },
    ],
  };
};

export function AntigravityArtifactCard({
  agentId,
  item,
  theme,
}: PluginTimelineItemProps<ArtifactCardData>) {
  const styles = useStyles(theme);
  const toast = useToast();
  const workspaceId = useAgent(agentId, (agent) => agent.workspaceId);
  const submitFeedback = useRpc(submitArtifactFeedbackRpc);
  const sharedDecision = useArtifactFeedbackDecision(agentId, item.data.fileName);
  const approved = sharedDecision === "approve";
  const revised = sharedDecision === "revise";
  const resolved = approved || revised;
  const [submitting, setSubmitting] = useState(false);

  const onApprovePress = useCallback(() => {
    if (submitting || resolved) return;
    setSubmitting(true);
    void submitFeedback({
      agentId,
      fileName: item.data.fileName,
      decision: "approve",
    })
      .then(() => {
        recordArtifactFeedbackDecision(agentId, item.data.fileName, "approve");
        toast.show("已批准并继续执行", { variant: "success" });
        return undefined;
      })
      .catch((error: unknown) => {
        toast.error(error instanceof Error ? error.message : "发送批准失败");
      })
      .finally(() => {
        setSubmitting(false);
      });
  }, [agentId, item.data.fileName, resolved, submitFeedback, submitting, toast]);

  const approveBtnStyle = submitting ? styles.primaryBtnDisabled : styles.primaryBtn;

  return (
    <View style={styles.card}>
      <View style={styles.header}>
        <View style={styles.titleRow}>
          <Icon name="FileText" size={14} color={theme.colors.accent} />
          <Text style={styles.title} numberOfLines={1}>
            {item.data.fileName}
          </Text>
          {item.data.requestFeedback && !resolved ? (
            <View style={styles.pendingTag}>
              <Text style={styles.pendingTagText}>待确认</Text>
            </View>
          ) : null}
          {approved ? (
            <View style={styles.approvedTag}>
              <Text style={styles.approvedTagText}>已批准</Text>
            </View>
          ) : null}
          {revised ? (
            <View style={styles.approvedTag}>
              <Text style={styles.approvedTagText}>已提意见</Text>
            </View>
          ) : null}
        </View>
        <View style={styles.actions}>
          {workspaceId ? (
            <OpenArtifactButton
              workspaceId={workspaceId}
              agentId={agentId}
              filePath={item.data.path}
              styles={styles}
            />
          ) : null}
          {item.data.requestFeedback && !resolved ? (
            <Pressable disabled={submitting} onPress={onApprovePress} style={approveBtnStyle}>
              <Text style={styles.primaryBtnText}>{submitting ? "发送中…" : "批准并继续"}</Text>
            </Pressable>
          ) : null}
        </View>
      </View>
      {item.data.summary ? (
        <Text style={styles.summary} numberOfLines={3}>
          {item.data.summary}
        </Text>
      ) : null}
    </View>
  );
}

function OpenArtifactButton({
  workspaceId,
  agentId,
  filePath,
  styles,
}: {
  workspaceId: string;
  agentId: string;
  filePath: string;
  styles: ReturnType<typeof useStyles>;
}) {
  const layout = useWorkspaceLayout(workspaceId);
  const handleOpen = useCallback(() => {
    layout.open({
      panelId: ARTIFACTS_PANEL_ID,
      params: { agentId, path: filePath },
    });
  }, [agentId, filePath, layout]);

  return (
    <Pressable onPress={handleOpen} style={styles.secondaryBtn}>
      <Text style={styles.secondaryBtnText}>打开审阅</Text>
    </Pressable>
  );
}

function useStyles(theme: PluginTimelineItemProps["theme"]) {
  return useMemo(
    () =>
      StyleSheet.create({
        card: {
          backgroundColor: theme.colors.surface1,
          borderWidth: 1,
          borderColor: theme.colors.border,
          borderRadius: 10,
          padding: 12,
          gap: 6,
          marginVertical: 4,
        },
        header: {
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          flexWrap: "wrap",
        },
        titleRow: {
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          flex: 1,
          minWidth: 140,
        },
        title: { color: theme.colors.foreground, fontSize: 13, fontWeight: "600", flexShrink: 1 },
        pendingTag: {
          borderWidth: 1,
          borderColor: theme.colors.statusWarning,
          borderRadius: 999,
          paddingHorizontal: 7,
          paddingVertical: 1,
        },
        pendingTagText: { color: theme.colors.statusWarning, fontSize: 11, fontWeight: "600" },
        approvedTag: {
          borderWidth: 1,
          borderColor: theme.colors.statusSuccess,
          borderRadius: 999,
          paddingHorizontal: 7,
          paddingVertical: 1,
        },
        approvedTagText: { color: theme.colors.statusSuccess, fontSize: 11, fontWeight: "600" },
        actions: { flexDirection: "row", alignItems: "center", gap: 6 },
        secondaryBtn: {
          borderWidth: 1,
          borderColor: theme.colors.border,
          borderRadius: 6,
          paddingHorizontal: 9,
          paddingVertical: 4,
        },
        secondaryBtnText: { color: theme.colors.foreground, fontSize: 12, fontWeight: "500" },
        primaryBtn: {
          backgroundColor: theme.colors.accent,
          borderRadius: 6,
          paddingHorizontal: 10,
          paddingVertical: 4,
        },
        primaryBtnDisabled: {
          backgroundColor: theme.colors.accent,
          borderRadius: 6,
          paddingHorizontal: 10,
          paddingVertical: 4,
          opacity: 0.5,
        },
        primaryBtnText: {
          color: theme.colors.accentForeground,
          fontSize: 12,
          fontWeight: "600",
        },
        summary: { color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 },
      }),
    [theme],
  );
}
