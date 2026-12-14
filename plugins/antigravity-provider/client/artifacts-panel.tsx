import { useRpc, useSubscription, type PluginAgentPanelProps } from "@getpaseo/plugin/client";
import {
  copyText,
  Icon,
  Markdown,
  ScrollView,
  TextInput,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  readArtifactContentRpc,
  submitArtifactFeedbackRpc,
  watchArtifactsSubscription,
  type ArtifactsSnapshot,
  type ArtifactSummary,
} from "../shared/contracts.js";
import { recordArtifactFeedbackDecision } from "./artifact-feedback-state.js";

export interface ArtifactsPanelExtraParams {
  readonly path?: string;
}

interface ArtifactContentState {
  path: string;
  content: string;
  truncated: boolean;
  loading: boolean;
  error: string | null;
}

const MARKDOWN_EXT_PATTERN = /\.(?:md|markdown|mdx)$/i;

export function isMarkdownArtifact(fileName: string): boolean {
  return MARKDOWN_EXT_PATTERN.test(fileName.trim());
}

export function ArtifactsPanel({
  params,
  theme,
  layout,
}: PluginAgentPanelProps<ArtifactsPanelExtraParams>) {
  const styles = useStyles(theme, layout.compact);
  const toast = useToast();
  const [snapshot, setSnapshot] = useState<ArtifactsSnapshot | null>(null);
  const [selectedPath, setSelectedPath] = useState<string | null>(params.path ?? null);
  const [contentState, setContentState] = useState<ArtifactContentState | null>(null);
  const [showRaw, setShowRaw] = useState(false);
  const [showReviseInput, setShowReviseInput] = useState(false);
  const [reviseComment, setReviseComment] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const readContent = useRpc(readArtifactContentRpc);
  const submitFeedback = useRpc(submitArtifactFeedbackRpc);

  const subscription = useSubscription(
    watchArtifactsSubscription,
    { agentId: params.agentId },
    (event) => {
      setSnapshot(event);
    },
  );

  useEffect(() => {
    if (params.path) setSelectedPath(params.path);
  }, [params.path]);

  const activeArtifact = useMemo(() => {
    const list = snapshot?.artifacts ?? [];
    if (list.length === 0) return null;
    if (selectedPath) {
      const matched = list.find((item) => item.path === selectedPath);
      if (matched) return matched;
    }
    return list[0]!;
  }, [selectedPath, snapshot]);

  const activePath = activeArtifact?.path ?? null;
  const activeUpdatedAt = activeArtifact?.updatedAt ?? null;

  useEffect(() => {
    if (!activePath) {
      setContentState(null);
      return;
    }
    let cancelled = false;
    setContentState((prev) => ({
      path: activePath,
      content: prev?.path === activePath ? prev.content : "",
      truncated: false,
      loading: true,
      error: null,
    }));
    void readContent({ agentId: params.agentId, path: activePath })
      .then((res) => {
        if (cancelled) return undefined;
        setContentState({
          path: res.path,
          content: res.content,
          truncated: res.truncated,
          loading: false,
          error: null,
        });
        return undefined;
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setContentState({
          path: activePath,
          content: "",
          truncated: false,
          loading: false,
          error: error instanceof Error ? error.message : "读取 Artifact 失败",
        });
      });
    return () => {
      cancelled = true;
    };
  }, [activePath, activeUpdatedAt, params.agentId, readContent]);

  const handleSelectArtifact = useCallback((targetPath: string) => {
    setSelectedPath(targetPath);
    setShowRaw(false);
    setShowReviseInput(false);
  }, []);

  const handleToggleRaw = useCallback(() => {
    setShowRaw((prev) => !prev);
  }, []);

  const handleCopyPath = useCallback(() => {
    if (!activePath) return;
    void copyText(activePath)
      .then(() => {
        toast.show("已复制文件路径", { variant: "success" });
        return undefined;
      })
      .catch(() => {
        toast.error("复制失败");
      });
  }, [activePath, toast]);

  const handleCopyTeamworkDir = useCallback(() => {
    const dir = snapshot?.teamworkDir;
    if (!dir) return;
    void copyText(dir)
      .then(() => {
        toast.show("已复制 Teamwork 目录路径", { variant: "success" });
        return undefined;
      })
      .catch(() => {
        toast.error("复制失败");
      });
  }, [snapshot?.teamworkDir, toast]);

  const runDecision = useCallback(
    (decision: "approve" | "revise") => {
      if (!activeArtifact || submitting) return;
      if (decision === "revise" && !showReviseInput) {
        setShowReviseInput(true);
        return;
      }
      setSubmitting(true);
      void submitFeedback({
        agentId: params.agentId,
        fileName: activeArtifact.fileName,
        decision,
        comment: reviseComment.trim() || undefined,
      })
        .then(() => {
          recordArtifactFeedbackDecision(params.agentId, activeArtifact.fileName, decision);
          toast.show(decision === "approve" ? "已发送批准并继续指令" : "已发送修改意见", {
            variant: "success",
          });
          setShowReviseInput(false);
          setReviseComment("");
          return undefined;
        })
        .catch((error: unknown) => {
          toast.error(error instanceof Error ? error.message : "发送反馈失败");
        })
        .finally(() => {
          setSubmitting(false);
        });
    },
    [
      activeArtifact,
      params.agentId,
      reviseComment,
      showReviseInput,
      submitFeedback,
      submitting,
      toast,
    ],
  );

  const handleApprovePress = useCallback(() => runDecision("approve"), [runDecision]);
  const handleRevisePress = useCallback(() => runDecision("revise"), [runDecision]);
  const handleCancelRevise = useCallback(() => setShowReviseInput(false), []);

  if (subscription.status === "error") {
    return (
      <View style={styles.emptyWrap}>
        <Text style={styles.emptyTitle}>Artifact 状态连接失败</Text>
        <Text style={styles.muted}>{subscription.error.message}</Text>
      </View>
    );
  }

  if (!snapshot) {
    return (
      <View style={styles.emptyWrap}>
        <Text style={styles.muted}>正在读取 Artifact 列表…</Text>
      </View>
    );
  }

  if (snapshot.artifacts.length === 0) {
    return (
      <View style={styles.emptyWrap}>
        <Icon name="FileText" size={24} color={theme.colors.foregroundMuted} />
        <Text style={styles.emptyTitle}>当前对话暂无 Artifact</Text>
        <Text style={styles.muted}>
          当 Antigravity 在 /teamwork
          或复杂任务中生成计划书、方案或验收报告时，将自动出现在此面板中供审阅与批准。
        </Text>
      </View>
    );
  }

  return (
    <View style={styles.screen}>
      <View style={styles.header}>
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.tabRow}
        >
          {snapshot.artifacts.map((artifact) => (
            <ArtifactFileTab
              key={artifact.path}
              artifact={artifact}
              selected={artifact.path === activeArtifact?.path}
              onSelect={handleSelectArtifact}
              styles={styles}
            />
          ))}
        </ScrollView>

        {snapshot.teamworkDir ? (
          <Pressable onPress={handleCopyTeamworkDir} style={styles.teamworkBar}>
            <Icon name="Folder" size={13} color={theme.colors.foregroundMuted} />
            <Text style={styles.teamworkText} numberOfLines={1}>
              Teamwork 目录：{snapshot.teamworkDir}
            </Text>
          </Pressable>
        ) : null}
      </View>

      {activeArtifact ? (
        <ArtifactBody
          artifact={activeArtifact}
          contentState={contentState}
          theme={theme}
          styles={styles}
          showRaw={showRaw}
          showReviseInput={showReviseInput}
          reviseComment={reviseComment}
          submitting={submitting}
          onToggleRaw={handleToggleRaw}
          onChangeReviseComment={setReviseComment}
          onCopyPath={handleCopyPath}
          onApprove={handleApprovePress}
          onRevise={handleRevisePress}
          onCancelRevise={handleCancelRevise}
        />
      ) : null}
    </View>
  );
}

function ArtifactFileTab({
  artifact,
  selected,
  onSelect,
  styles,
}: {
  artifact: ArtifactSummary;
  selected: boolean;
  onSelect: (path: string) => void;
  styles: ReturnType<typeof useStyles>;
}) {
  const onPress = useCallback(() => onSelect(artifact.path), [artifact.path, onSelect]);
  return (
    <Pressable onPress={onPress} style={selected ? styles.fileTabActive : styles.fileTab}>
      <Text style={selected ? styles.fileTabTextActive : styles.fileTabText} numberOfLines={1}>
        {artifact.fileName}
      </Text>
      {artifact.requestFeedback ? <View style={styles.pendingDot} /> : null}
    </Pressable>
  );
}

function ArtifactBody({
  artifact,
  contentState,
  theme,
  styles,
  showRaw,
  showReviseInput,
  reviseComment,
  submitting,
  onToggleRaw,
  onChangeReviseComment,
  onCopyPath,
  onApprove,
  onRevise,
  onCancelRevise,
}: {
  artifact: ArtifactSummary;
  contentState: ArtifactContentState | null;
  theme: PluginAgentPanelProps["theme"];
  styles: ReturnType<typeof useStyles>;
  showRaw: boolean;
  showReviseInput: boolean;
  reviseComment: string;
  submitting: boolean;
  onToggleRaw: () => void;
  onChangeReviseComment: (text: string) => void;
  onCopyPath: () => void;
  onApprove: () => void;
  onRevise: () => void;
  onCancelRevise: () => void;
}) {
  const primaryStyle = submitting ? styles.primaryBtnDisabled : styles.primaryBtn;
  const isMarkdown = isMarkdownArtifact(artifact.fileName);

  return (
    <>
      <View style={styles.metaBar}>
        <View style={styles.metaHeader}>
          <Text style={styles.fileTitle} numberOfLines={1}>
            {artifact.fileName}
          </Text>
          <View style={styles.metaActions}>
            {artifact.requestFeedback ? (
              <View style={styles.feedbackBadge}>
                <Text style={styles.feedbackBadgeText}>待确认</Text>
              </View>
            ) : null}
            {isMarkdown ? (
              <Pressable onPress={onToggleRaw}>
                <Text style={styles.linkText}>{showRaw ? "预览" : "原文"}</Text>
              </Pressable>
            ) : null}
            <Pressable onPress={onCopyPath}>
              <Text style={styles.linkText}>复制路径</Text>
            </Pressable>
          </View>
        </View>
        {artifact.summary ? <Text style={styles.muted}>{artifact.summary}</Text> : null}
      </View>

      <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
        <ArtifactContentView
          contentState={contentState}
          renderMarkdown={isMarkdown && !showRaw}
          styles={styles}
        />
      </ScrollView>

      <View style={styles.footer}>
        {showReviseInput ? (
          <View style={styles.reviseBox}>
            <TextInput
              value={reviseComment}
              onChangeText={onChangeReviseComment}
              placeholder="输入要调整的内容或补充要求…"
              placeholderTextColor={theme.colors.foregroundMuted}
              multiline
              style={styles.reviseInput}
            />
            <View style={styles.footerButtons}>
              <Pressable onPress={onCancelRevise} style={styles.secondaryBtn}>
                <Text style={styles.secondaryBtnText}>取消</Text>
              </Pressable>
              <Pressable disabled={submitting} onPress={onRevise} style={primaryStyle}>
                <Text style={styles.primaryBtnText}>{submitting ? "发送中…" : "发送修改意见"}</Text>
              </Pressable>
            </View>
          </View>
        ) : (
          <View style={styles.footerButtons}>
            <Pressable disabled={submitting} onPress={onRevise} style={styles.secondaryBtn}>
              <Text style={styles.secondaryBtnText}>提修改意见</Text>
            </Pressable>
            <Pressable disabled={submitting} onPress={onApprove} style={primaryStyle}>
              <Text style={styles.primaryBtnText}>{submitting ? "发送中…" : "批准并继续"}</Text>
            </Pressable>
          </View>
        )}
      </View>
    </>
  );
}

function ArtifactContentView({
  contentState,
  renderMarkdown,
  styles,
}: {
  contentState: ArtifactContentState | null;
  renderMarkdown: boolean;
  styles: ReturnType<typeof useStyles>;
}) {
  if (contentState?.loading && !contentState.content) {
    return <Text style={styles.muted}>正在加载正文…</Text>;
  }
  if (contentState?.error) {
    return <Text style={styles.errorText}>{contentState.error}</Text>;
  }
  const content = contentState?.content ?? "";
  return (
    <>
      {renderMarkdown && content ? (
        <View style={styles.markdownWrap}>
          <Markdown>{content}</Markdown>
        </View>
      ) : (
        <Text style={styles.bodyText} selectable>
          {content}
        </Text>
      )}
      {contentState?.truncated ? (
        <Text style={styles.muted}>（文档超过 512 KiB，仅展示前段内容）</Text>
      ) : null}
    </>
  );
}

function useStyles(theme: PluginAgentPanelProps["theme"], compact: boolean) {
  return useMemo(
    () =>
      StyleSheet.create({
        screen: { flex: 1, backgroundColor: theme.colors.surface0 },
        header: {
          borderBottomWidth: 1,
          borderBottomColor: theme.colors.border,
          paddingVertical: 8,
          gap: 6,
        },
        tabRow: { paddingHorizontal: compact ? 12 : 16, gap: 6, alignItems: "center" },
        fileTab: {
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingHorizontal: 10,
          paddingVertical: 5,
          borderRadius: 6,
          backgroundColor: theme.colors.surface1,
          maxWidth: 220,
        },
        fileTabActive: {
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingHorizontal: 10,
          paddingVertical: 5,
          borderRadius: 6,
          backgroundColor: theme.colors.accent,
          maxWidth: 220,
        },
        fileTabText: { color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "500" },
        fileTabTextActive: {
          color: theme.colors.accentForeground,
          fontSize: 12,
          fontWeight: "600",
        },
        pendingDot: {
          width: 6,
          height: 6,
          borderRadius: 999,
          backgroundColor: theme.colors.statusWarning,
        },
        teamworkBar: {
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          paddingHorizontal: compact ? 12 : 16,
        },
        teamworkText: { color: theme.colors.foregroundMuted, fontSize: 11, flex: 1 },
        metaBar: {
          paddingHorizontal: compact ? 12 : 16,
          paddingVertical: 10,
          borderBottomWidth: 1,
          borderBottomColor: theme.colors.border,
          backgroundColor: theme.colors.surface1,
          gap: 4,
        },
        metaHeader: {
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
        },
        metaActions: { flexDirection: "row", alignItems: "center", gap: 8 },
        fileTitle: { color: theme.colors.foreground, fontSize: 13, fontWeight: "600", flex: 1 },
        feedbackBadge: {
          borderWidth: 1,
          borderColor: theme.colors.statusWarning,
          borderRadius: 999,
          paddingHorizontal: 7,
          paddingVertical: 1,
        },
        feedbackBadgeText: { color: theme.colors.statusWarning, fontSize: 11, fontWeight: "600" },
        linkText: { color: theme.colors.accent, fontSize: 12, fontWeight: "500" },
        scroll: { flex: 1 },
        scrollContent: { padding: compact ? 12 : 16, gap: 10 },
        markdownWrap: { width: "100%", minWidth: 0 },
        bodyText: { color: theme.colors.foreground, fontSize: 13, lineHeight: 20 },
        muted: { color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 },
        errorText: { color: theme.colors.statusDanger, fontSize: 12 },
        footer: {
          borderTopWidth: 1,
          borderTopColor: theme.colors.border,
          padding: compact ? 12 : 14,
          backgroundColor: theme.colors.surface1,
        },
        reviseBox: { gap: 8 },
        reviseInput: {
          minHeight: 64,
          maxHeight: 140,
          borderWidth: 1,
          borderColor: theme.colors.border,
          borderRadius: 8,
          padding: 10,
          color: theme.colors.foreground,
          backgroundColor: theme.colors.surface0,
          fontSize: 13,
        },
        footerButtons: { flexDirection: "row", justifyContent: "flex-end", gap: 8 },
        primaryBtn: {
          backgroundColor: theme.colors.accent,
          paddingHorizontal: 14,
          paddingVertical: 8,
          borderRadius: 8,
        },
        primaryBtnDisabled: {
          backgroundColor: theme.colors.accent,
          paddingHorizontal: 14,
          paddingVertical: 8,
          borderRadius: 8,
          opacity: 0.5,
        },
        primaryBtnText: {
          color: theme.colors.accentForeground,
          fontSize: 12,
          fontWeight: "600",
        },
        secondaryBtn: {
          borderWidth: 1,
          borderColor: theme.colors.border,
          paddingHorizontal: 12,
          paddingVertical: 8,
          borderRadius: 8,
        },
        secondaryBtnText: { color: theme.colors.foreground, fontSize: 12, fontWeight: "500" },
        emptyWrap: {
          flex: 1,
          alignItems: "center",
          justifyContent: "center",
          padding: 24,
          gap: 8,
          backgroundColor: theme.colors.surface0,
        },
        emptyTitle: { color: theme.colors.foreground, fontSize: 14, fontWeight: "600" },
      }),
    [theme, compact],
  );
}
