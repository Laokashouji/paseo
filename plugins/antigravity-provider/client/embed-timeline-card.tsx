import {
  useAgent,
  useRpc,
  useWorkspaceLayout,
  type PluginTimelineItemProps,
  type PluginTimelineTransformerContribution,
} from "@getpaseo/plugin/client";
import { HtmlFrame, Icon, Markdown } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import {
  ARTIFACTS_PANEL_ID,
  EMBED_TIMELINE_KIND,
  readArtifactContentRpc,
  type ArtifactContentKind,
  type EmbedCardData,
  type EmbedSegment,
} from "../shared/contracts.js";
import {
  GENERATIVE_UI_CSP,
  injectAntigravityThemeVars,
  parseAgentEmbedSegments,
} from "./artifact-html.js";

type AssistantMessageTransformer =
  PluginTimelineTransformerContribution<"assistant_message">["transform"];

const EMBED_AUTO_HEIGHT = { min: 140, max: 720 } as const;

export const transformAntigravityEmbedMessage: AssistantMessageTransformer = ({ item }) => {
  const segments = parseAgentEmbedSegments(item.text);
  if (!segments) return undefined;
  return {
    items: [
      {
        type: "plugin" as const,
        kind: EMBED_TIMELINE_KIND,
        version: 1,
        data: { segments },
      },
    ],
  };
};

function buildKeyedSegments(segments: readonly EmbedSegment[]) {
  const counts = new Map<string, number>();
  return segments.map((segment) => {
    const base =
      segment.type === "markdown"
        ? `md:${segment.text.slice(0, 32)}:${segment.text.length}`
        : `embed:${segment.src}`;
    const seen = counts.get(base) ?? 0;
    counts.set(base, seen + 1);
    return { key: `${base}#${seen}`, segment };
  });
}

export function AntigravityEmbedCard({
  agentId,
  item,
  theme,
}: PluginTimelineItemProps<EmbedCardData>) {
  const styles = useStyles(theme);
  const workspaceId = useAgent(agentId, (agent) => agent.workspaceId);
  const keyedSegments = useMemo(() => buildKeyedSegments(item.data.segments), [item.data.segments]);

  return (
    <View style={styles.root}>
      {keyedSegments.map(({ key, segment }) =>
        segment.type === "markdown" ? (
          <View key={key} style={styles.markdownWrap}>
            <Markdown>{segment.text}</Markdown>
          </View>
        ) : (
          <InlineEmbedWidget
            key={key}
            agentId={agentId}
            workspaceId={workspaceId ?? null}
            segment={segment}
            theme={theme}
            styles={styles}
          />
        ),
      )}
    </View>
  );
}

interface LoadedEmbed {
  resolvedPath: string;
  kind: ArtifactContentKind;
  content: string;
  dataUri: string | null;
  truncated: boolean;
  error: string | null;
  loading: boolean;
}

function InlineEmbedWidget({
  agentId,
  workspaceId,
  segment,
  theme,
  styles,
}: {
  agentId: string;
  workspaceId: string | null;
  segment: Extract<EmbedSegment, { type: "embed" }>;
  theme: PluginTimelineItemProps["theme"];
  styles: ReturnType<typeof useStyles>;
}) {
  const readArtifact = useRpc(readArtifactContentRpc);
  const [loaded, setLoaded] = useState<LoadedEmbed>({
    resolvedPath: segment.src,
    kind: segment.kind,
    content: "",
    dataUri: null,
    truncated: false,
    error: null,
    loading: true,
  });

  useEffect(() => {
    let cancelled = false;
    void readArtifact({ agentId, path: segment.src })
      .then((res) => {
        if (cancelled) return undefined;
        setLoaded({
          resolvedPath: res.path,
          kind: res.kind ?? segment.kind,
          content: res.content,
          dataUri: res.dataUri ?? null,
          truncated: res.truncated,
          error: null,
          loading: false,
        });
        return undefined;
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setLoaded({
          resolvedPath: segment.src,
          kind: segment.kind,
          content: "",
          dataUri: null,
          truncated: false,
          error: error instanceof Error ? error.message : "加载内嵌组件失败",
          loading: false,
        });
      });
    return () => {
      cancelled = true;
    };
  }, [agentId, readArtifact, segment.kind, segment.src]);

  const themedHtml = useMemo(
    () =>
      loaded.kind === "html" && loaded.content
        ? injectAntigravityThemeVars(loaded.content, theme)
        : "",
    [loaded.content, loaded.kind, theme],
  );
  const imageSource = useMemo(
    () => (loaded.dataUri ? { uri: loaded.dataUri } : null),
    [loaded.dataUri],
  );

  return (
    <View style={styles.embedCard}>
      <View style={styles.embedHeader}>
        <View style={styles.embedTitleRow}>
          <Icon
            name={loaded.kind === "image" ? "Image" : "Code2"}
            size={13}
            color={theme.colors.foregroundMuted}
          />
          <Text style={styles.embedTitle} numberOfLines={1}>
            {segment.fileName}
          </Text>
        </View>
        {workspaceId ? (
          <OpenInArtifactsButton
            workspaceId={workspaceId}
            agentId={agentId}
            filePath={loaded.resolvedPath}
            styles={styles}
          />
        ) : null}
      </View>

      <InlineEmbedBody
        loaded={loaded}
        themedHtml={themedHtml}
        imageSource={imageSource}
        styles={styles}
      />
    </View>
  );
}

function InlineEmbedBody({
  loaded,
  themedHtml,
  imageSource,
  styles,
}: {
  loaded: LoadedEmbed;
  themedHtml: string;
  imageSource: { uri: string } | null;
  styles: ReturnType<typeof useStyles>;
}) {
  if (loaded.loading) {
    return (
      <View style={styles.embedMessageBox}>
        <Text style={styles.muted}>正在加载组件…</Text>
      </View>
    );
  }
  if (loaded.error) {
    return (
      <View style={styles.embedMessageBox}>
        <Text style={styles.errorText}>{loaded.error}</Text>
      </View>
    );
  }
  if (loaded.kind === "html" && themedHtml) {
    if (typeof HtmlFrame === "function") {
      return <HtmlFrame html={themedHtml} csp={GENERATIVE_UI_CSP} autoHeight={EMBED_AUTO_HEIGHT} />;
    }
    return (
      <View style={styles.embedMessageBox}>
        <Text style={styles.muted}>当前客户端版本暂不支持 HtmlFrame 内嵌渲染。</Text>
      </View>
    );
  }
  if (loaded.kind === "image") {
    if (imageSource) {
      return (
        <View style={styles.imageWrap}>
          <Image source={imageSource} resizeMode="contain" style={styles.image} />
        </View>
      );
    }
    return (
      <View style={styles.embedMessageBox}>
        <Text style={styles.muted}>图片超过预览上限，请在 Artifacts 面板查看。</Text>
      </View>
    );
  }
  if (loaded.content) {
    return (
      <View style={styles.embedMessageBox}>
        <Markdown>{loaded.content}</Markdown>
      </View>
    );
  }
  return null;
}

function OpenInArtifactsButton({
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
    <Pressable onPress={handleOpen} style={styles.openBtn}>
      <Text style={styles.openBtnText}>在面板中打开</Text>
    </Pressable>
  );
}

function useStyles(theme: PluginTimelineItemProps["theme"]) {
  return useMemo(
    () =>
      StyleSheet.create({
        root: { gap: 10 },
        markdownWrap: { minWidth: 0 },
        embedCard: {
          backgroundColor: theme.colors.surface1,
          borderWidth: 1,
          borderColor: theme.colors.border,
          borderRadius: 10,
          overflow: "hidden",
        },
        embedHeader: {
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          paddingHorizontal: 10,
          paddingVertical: 7,
          borderBottomWidth: 1,
          borderBottomColor: theme.colors.border,
        },
        embedTitleRow: {
          flexDirection: "row",
          alignItems: "center",
          gap: 6,
          flex: 1,
          minWidth: 0,
        },
        embedTitle: {
          color: theme.colors.foreground,
          fontSize: 12,
          fontWeight: "500",
          flexShrink: 1,
        },
        openBtn: {
          paddingHorizontal: 8,
          paddingVertical: 3,
          borderRadius: 5,
          borderWidth: 1,
          borderColor: theme.colors.border,
        },
        openBtnText: { color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "500" },
        embedMessageBox: { padding: 12 },
        imageWrap: { padding: 10, alignItems: "center", justifyContent: "center" },
        image: { width: "100%", height: 340 },
        muted: { color: theme.colors.foregroundMuted, fontSize: 12 },
        errorText: { color: theme.colors.statusDanger, fontSize: 12 },
      }),
    [theme],
  );
}
