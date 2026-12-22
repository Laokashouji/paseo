import { useRpc, type PluginAgentPanelProps } from "@getpaseo/plugin/client";
import { HtmlFrame, ScrollView } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useState } from "react";
import { Image, Pressable, StyleSheet, Text, View } from "react-native";
import {
  readSwarmMediaRpc,
  readSwarmViewHtmlRpc,
  type SwarmMemberState,
  type SwarmNarratorAction,
  type SwarmNarratorAttention,
  type SwarmNarratorAttentionKind,
  type SwarmNarratorRef,
  type SwarmNarratorReelFrame,
  type SwarmNarratorView,
  type SwarmNarratorWorkstream,
  type SwarmNarratorWorkstreamState,
  type SwarmSnapshot,
} from "../shared/contracts.js";
import { injectAntigravityThemeVars } from "./artifact-html.js";

const CUSTOM_VIEW_AUTO_HEIGHT = { min: 260, max: 1200 } as const;

export function buildNarratorCustomHtmlDocument(
  rawHtml: string,
  view: SwarmNarratorView,
  theme: PluginAgentPanelProps["theme"],
): string {
  const safeJson = JSON.stringify(view).replace(/</g, "\\u003c");
  const bridge = [
    "<script>",
    `(function(){const data=${safeJson};const listeners=[];`,
    "window.narrator={",
    "onData:function(fn){if(typeof fn==='function'){listeners.push(fn);try{fn(data);}catch(_){}}},",
    "navigate:function(payload){try{window.parent.postMessage({__paseoSwarmNav:true,payload:payload},'*');}catch(_){}}",
    "};})();",
    "</script>",
  ].join("");
  const themed = injectAntigravityThemeVars(rawHtml, theme);
  const headClose = /<\/head>/i.exec(themed);
  if (headClose) {
    return `${themed.slice(0, headClose.index)}${bridge}${themed.slice(headClose.index)}`;
  }
  return `${bridge}${themed}`;
}

export function SwarmOverviewTab({
  agentId,
  snapshot,
  onJumpToPost,
  onSelectMember,
  theme,
  compact,
}: {
  agentId: string;
  snapshot: SwarmSnapshot;
  onJumpToPost: (seq: number) => void;
  onSelectMember: (name: string) => void;
  theme: PluginAgentPanelProps["theme"];
  compact: boolean;
}) {
  const styles = useStyles(theme, compact);
  const view = snapshot.view ?? null;
  const [useCustomHtml, setUseCustomHtml] = useState(false);
  const [customHtml, setCustomHtml] = useState<string | null>(null);
  const [loadingCustomHtml, setLoadingCustomHtml] = useState(false);
  const readViewHtml = useRpc(readSwarmViewHtmlRpc);

  const handleToggleCustomHtml = useCallback(() => {
    setUseCustomHtml((prev) => !prev);
  }, []);

  useEffect(() => {
    if (!useCustomHtml || !view?.hasCustomViewHtml) return;
    let cancelled = false;
    setLoadingCustomHtml(true);
    void readViewHtml({ agentId })
      .then((res) => {
        if (!cancelled) setCustomHtml(res.html);
        return undefined;
      })
      .catch(() => {
        if (!cancelled) setCustomHtml(null);
      })
      .finally(() => {
        if (!cancelled) setLoadingCustomHtml(false);
      });
    return () => {
      cancelled = true;
    };
  }, [agentId, readViewHtml, useCustomHtml, view?.hasCustomViewHtml, snapshot.updatedAt]);

  const handleFrameMessage = useCallback(
    (message: unknown) => {
      if (!message || typeof message !== "object") return;
      const rec = message as Record<string, unknown>;
      if (rec.__paseoSwarmNav !== true || !rec.payload || typeof rec.payload !== "object") return;
      const payload = rec.payload as Record<string, unknown>;
      if (payload.type === "board_post" && typeof payload.target === "number") {
        onJumpToPost(payload.target);
      } else if (payload.type === "open_conv" && typeof payload.target === "string") {
        onSelectMember(payload.target);
      }
    },
    [onJumpToPost, onSelectMember],
  );

  const customHtmlDoc = useMemo(
    () =>
      useCustomHtml && customHtml && view
        ? buildNarratorCustomHtmlDocument(customHtml, view, theme)
        : "",
    [customHtml, theme, useCustomHtml, view],
  );

  if (!view) {
    return (
      <LegacyPlanOverview snapshot={snapshot} onSelectMember={onSelectMember} styles={styles} />
    );
  }

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
      <View style={styles.column}>
        <NarratorHeadlineCard
          view={view}
          useCustomHtml={useCustomHtml}
          onToggleCustomHtml={handleToggleCustomHtml}
          styles={styles}
        />

        {useCustomHtml && view.hasCustomViewHtml ? (
          <CustomNarratorViewCard
            loadingCustomHtml={loadingCustomHtml}
            customHtmlDoc={customHtmlDoc}
            onFrameMessage={handleFrameMessage}
            styles={styles}
          />
        ) : (
          <>
            {view.attention.length > 0 ? (
              <NarratorAttentionSection
                items={view.attention}
                onJumpToPost={onJumpToPost}
                onSelectMember={onSelectMember}
                styles={styles}
              />
            ) : null}

            {view.workstreams.length > 0 ? (
              <NarratorWorkstreamsSection
                view={view}
                onJumpToPost={onJumpToPost}
                onSelectMember={onSelectMember}
                styles={styles}
              />
            ) : null}

            {view.reel.length > 0 ? (
              <NarratorReelSection
                agentId={agentId}
                frames={view.reel}
                onJumpToPost={onJumpToPost}
                styles={styles}
              />
            ) : null}

            {view.milestones.length > 0 ? (
              <NarratorNotesCard
                title="里程碑"
                items={view.milestones}
                onJumpToPost={onJumpToPost}
                onSelectMember={onSelectMember}
                styles={styles}
              />
            ) : null}

            {view.risks.length > 0 ? (
              <NarratorNotesCard
                title="风险与提示"
                items={view.risks}
                onJumpToPost={onJumpToPost}
                onSelectMember={onSelectMember}
                styles={styles}
              />
            ) : null}

            <EdgesCard snapshot={snapshot} styles={styles} />
          </>
        )}
      </View>
    </ScrollView>
  );
}

function NarratorHeadlineCard({
  view,
  useCustomHtml,
  onToggleCustomHtml,
  styles,
}: {
  view: SwarmNarratorView;
  useCustomHtml: boolean;
  onToggleCustomHtml: () => void;
  styles: ReturnType<typeof useStyles>;
}) {
  return (
    <View style={styles.card}>
      <View style={styles.cardTopRow}>
        <View style={styles.metaRow}>
          <Text style={styles.sectionLabel}>Narrator 概览</Text>
          {view.phase ? (
            <View style={styles.phasePill}>
              <Text style={styles.phasePillText}>
                阶段 {view.phase.index}/{view.phase.total} · {view.phase.label}
              </Text>
            </View>
          ) : null}
          {view.asOfSeq !== null ? <Text style={styles.metaText}>截至 #{view.asOfSeq}</Text> : null}
        </View>
        {view.hasCustomViewHtml ? (
          <Pressable onPress={onToggleCustomHtml}>
            <Text style={styles.linkText}>{useCustomHtml ? "标准视图" : "自定义视图"}</Text>
          </Pressable>
        ) : null}
      </View>

      {view.goal?.title ? <Text style={styles.goalTitle}>{view.goal.title}</Text> : null}
      {view.headline ? <Text style={styles.bodyText}>{view.headline}</Text> : null}
      {!view.headline && view.goal?.line ? (
        <Text style={styles.bodyText}>{view.goal.line}</Text>
      ) : null}
      {view.runningSummary ? (
        <Text style={styles.muted}>当前进展：{view.runningSummary}</Text>
      ) : null}
      {view.feedbackAck ? (
        <View style={styles.ackBanner}>
          <Text style={styles.muted}>已响应反馈：{view.feedbackAck.text}</Text>
        </View>
      ) : null}
    </View>
  );
}

function NarratorAttentionSection({
  items,
  onJumpToPost,
  onSelectMember,
  styles,
}: {
  items: readonly SwarmNarratorAttention[];
  onJumpToPost: (seq: number) => void;
  onSelectMember: (name: string) => void;
  styles: ReturnType<typeof useStyles>;
}) {
  return (
    <View style={styles.card}>
      <Text style={styles.sectionLabel}>需关注 ({items.length})</Text>
      {items.map((item, index) => (
        <View key={item.id} style={index === 0 ? styles.itemFirst : styles.itemBorder}>
          <View style={styles.itemHead}>
            <View style={attentionBadgeStyle(item.kind, styles)}>
              <Text style={attentionBadgeTextStyle(item.kind, styles)}>
                {formatAttentionKind(item.kind)}
              </Text>
            </View>
            <Text style={styles.itemTitle}>{item.short?.title ?? item.title}</Text>
          </View>
          {item.short?.line || item.why ? (
            <Text style={styles.muted}>{item.short?.line || item.why}</Text>
          ) : null}
          <RefsAndActionsRow
            refs={item.refs}
            actions={item.actions}
            onJumpToPost={onJumpToPost}
            onSelectMember={onSelectMember}
            styles={styles}
          />
        </View>
      ))}
    </View>
  );
}

function NarratorWorkstreamsSection({
  view,
  onJumpToPost,
  onSelectMember,
  styles,
}: {
  view: SwarmNarratorView;
  onJumpToPost: (seq: number) => void;
  onSelectMember: (name: string) => void;
  styles: ReturnType<typeof useStyles>;
}) {
  const wsById = useMemo(
    () => new Map(view.workstreams.map((ws) => [ws.id, ws])),
    [view.workstreams],
  );
  const groupedIds = useMemo(
    () => new Set(view.threads.flatMap((t) => t.workstreams)),
    [view.threads],
  );
  const ungrouped = useMemo(
    () => view.workstreams.filter((ws) => !groupedIds.has(ws.id)),
    [groupedIds, view.workstreams],
  );

  return (
    <View style={styles.card}>
      <Text style={styles.sectionLabel}>工作流进展 ({view.workstreams.length})</Text>
      {view.threads.map((thread, tIndex) => {
        const children = thread.workstreams
          .map((id) => wsById.get(id))
          .filter((ws): ws is SwarmNarratorWorkstream => ws !== undefined);
        return (
          <View key={thread.id} style={tIndex === 0 ? styles.itemFirst : styles.itemBorder}>
            <View style={styles.threadHeader}>
              <Text style={styles.threadTitle}>{thread.title}</Text>
              {thread.now ? <Text style={styles.metaText}>{thread.now}</Text> : null}
            </View>
            {thread.goal ? <Text style={styles.muted}>{thread.goal}</Text> : null}
            <View style={styles.wsList}>
              {children.map((ws) => (
                <WorkstreamRow
                  key={ws.id}
                  ws={ws}
                  onJumpToPost={onJumpToPost}
                  onSelectMember={onSelectMember}
                  styles={styles}
                />
              ))}
            </View>
          </View>
        );
      })}
      {ungrouped.length > 0 ? (
        <View style={view.threads.length === 0 ? styles.itemFirst : styles.itemBorder}>
          <View style={styles.wsList}>
            {ungrouped.map((ws) => (
              <WorkstreamRow
                key={ws.id}
                ws={ws}
                onJumpToPost={onJumpToPost}
                onSelectMember={onSelectMember}
                styles={styles}
              />
            ))}
          </View>
        </View>
      ) : null}
    </View>
  );
}

function WorkstreamRow({
  ws,
  onJumpToPost,
  onSelectMember,
  styles,
}: {
  ws: SwarmNarratorWorkstream;
  onJumpToPost: (seq: number) => void;
  onSelectMember: (name: string) => void;
  styles: ReturnType<typeof useStyles>;
}) {
  return (
    <View style={styles.wsRow}>
      <View style={styles.itemHead}>
        <View style={workstreamDotStyle(ws.state, styles)} />
        <Text style={styles.itemTitle}>{ws.short?.title ?? ws.title}</Text>
        <Text style={styles.metaText}>{formatWorkstreamState(ws.state)}</Text>
        {ws.progress ? (
          <Text style={styles.metaText}>
            {ws.progress.done}/{ws.progress.total}
          </Text>
        ) : null}
      </View>
      {ws.short?.line || ws.note ? (
        <Text style={styles.muted}>{ws.short?.line || ws.note}</Text>
      ) : null}
      <View style={styles.chipRow}>
        {ws.owners.map((owner) => (
          <MemberJumpChip key={owner} name={owner} onSelect={onSelectMember} styles={styles} />
        ))}
        {ws.refs.map((ref) => (
          <RefChip
            key={refKey(ref)}
            itemRef={ref}
            onJumpToPost={onJumpToPost}
            onSelectMember={onSelectMember}
            styles={styles}
          />
        ))}
      </View>
    </View>
  );
}

function NarratorReelSection({
  agentId,
  frames,
  onJumpToPost,
  styles,
}: {
  agentId: string;
  frames: readonly SwarmNarratorReelFrame[];
  onJumpToPost: (seq: number) => void;
  styles: ReturnType<typeof useStyles>;
}) {
  const readMedia = useRpc(readSwarmMediaRpc);
  const [selectedIndex, setSelectedIndex] = useState(frames.length - 1);
  const activeIndex = Math.min(selectedIndex, Math.max(0, frames.length - 1));
  const activeFrame = frames[activeIndex]!;
  const [mediaState, setMediaState] = useState<{
    path: string;
    dataUri: string | null;
    loading: boolean;
    error: string | null;
  }>({ path: "", dataUri: null, loading: false, error: null });

  useEffect(() => {
    let cancelled = false;
    setMediaState({ path: activeFrame.path, dataUri: null, loading: true, error: null });
    void readMedia({ agentId, path: activeFrame.path })
      .then((res) => {
        if (!cancelled) {
          setMediaState({
            path: activeFrame.path,
            dataUri: res.dataUri,
            loading: false,
            error: res.truncated ? "截图超过 8 MiB 预览上限" : null,
          });
        }
        return undefined;
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setMediaState({
            path: activeFrame.path,
            dataUri: null,
            loading: false,
            error: error instanceof Error ? error.message : "读取截图失败",
          });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeFrame.path, agentId, readMedia]);

  const imageSource = useMemo(
    () => (mediaState.dataUri ? { uri: mediaState.dataUri } : null),
    [mediaState.dataUri],
  );
  const handleJumpFrameSeq = useCallback(() => {
    if (activeFrame.seq) onJumpToPost(activeFrame.seq);
  }, [activeFrame.seq, onJumpToPost]);

  return (
    <View style={styles.card}>
      <View style={styles.cardTopRow}>
        <Text style={styles.sectionLabel}>界面演进 ({frames.length})</Text>
        <View style={styles.chipRow}>
          {frames.map((frame, index) => (
            <ReelFrameButton
              key={`${frame.path}|${frame.seq ?? ""}|${frame.caption}`}
              index={index}
              total={frames.length}
              active={index === activeIndex}
              onSelect={setSelectedIndex}
              styles={styles}
            />
          ))}
        </View>
      </View>

      {mediaState.loading ? <Text style={styles.muted}>正在加载截图…</Text> : null}
      {mediaState.error ? <Text style={styles.errorText}>{mediaState.error}</Text> : null}
      {imageSource ? (
        <View style={styles.reelImageBox}>
          <Image source={imageSource} resizeMode="contain" style={styles.reelImage} />
        </View>
      ) : null}

      <View style={styles.cardTopRow}>
        <Text style={styles.muted}>{activeFrame.caption}</Text>
        {activeFrame.seq ? (
          <Pressable onPress={handleJumpFrameSeq} style={styles.refPill}>
            <Text style={styles.refPillText}>#{activeFrame.seq}</Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

function ReelFrameButton({
  index,
  total,
  active,
  onSelect,
  styles,
}: {
  index: number;
  total: number;
  active: boolean;
  onSelect: (index: number) => void;
  styles: ReturnType<typeof useStyles>;
}) {
  const onPress = useCallback(() => onSelect(index), [index, onSelect]);
  return (
    <Pressable onPress={onPress} style={active ? styles.refPillActive : styles.refPill}>
      <Text style={active ? styles.refPillTextActive : styles.refPillText}>
        {index === total - 1 ? "最新" : `#${index + 1}`}
      </Text>
    </Pressable>
  );
}

function NarratorNotesCard({
  title,
  items,
  onJumpToPost,
  onSelectMember,
  styles,
}: {
  title: string;
  items: readonly { id: string; text: string; refs: readonly SwarmNarratorRef[] }[];
  onJumpToPost: (seq: number) => void;
  onSelectMember: (name: string) => void;
  styles: ReturnType<typeof useStyles>;
}) {
  return (
    <View style={styles.card}>
      <Text style={styles.sectionLabel}>{title}</Text>
      {items.map((item) => (
        <View key={item.id} style={styles.noteRow}>
          <Text style={styles.bodyText}>• {item.text}</Text>
          {item.refs.length > 0 ? (
            <View style={styles.chipRow}>
              {item.refs.map((ref) => (
                <RefChip
                  key={`${item.id}|${refKey(ref)}`}
                  itemRef={ref}
                  onJumpToPost={onJumpToPost}
                  onSelectMember={onSelectMember}
                  styles={styles}
                />
              ))}
            </View>
          ) : null}
        </View>
      ))}
    </View>
  );
}

function refKey(ref: SwarmNarratorRef): string {
  return `${ref.seq ?? ""}|${ref.member ?? ""}`;
}

function actionKey(action: SwarmNarratorAction): string {
  return `${action.type}|${String(action.target ?? "")}|${action.label}`;
}

function CustomNarratorViewCard({
  loadingCustomHtml,
  customHtmlDoc,
  onFrameMessage,
  styles,
}: {
  loadingCustomHtml: boolean;
  customHtmlDoc: string;
  onFrameMessage: (message: unknown) => void;
  styles: ReturnType<typeof useStyles>;
}) {
  if (loadingCustomHtml && !customHtmlDoc) {
    return (
      <View style={styles.card}>
        <Text style={styles.muted}>正在加载自定义概览视图…</Text>
      </View>
    );
  }
  if (customHtmlDoc && typeof HtmlFrame === "function") {
    return (
      <View style={styles.card}>
        <HtmlFrame
          html={customHtmlDoc}
          autoHeight={CUSTOM_VIEW_AUTO_HEIGHT}
          onMessage={onFrameMessage}
        />
      </View>
    );
  }
  return (
    <View style={styles.card}>
      <Text style={styles.muted}>暂无可用的自定义概览 HTML。</Text>
    </View>
  );
}

function RefsAndActionsRow({
  refs,
  actions,
  onJumpToPost,
  onSelectMember,
  styles,
}: {
  refs: readonly SwarmNarratorRef[];
  actions: readonly SwarmNarratorAction[];
  onJumpToPost: (seq: number) => void;
  onSelectMember: (name: string) => void;
  styles: ReturnType<typeof useStyles>;
}) {
  if (refs.length === 0 && actions.length === 0) return null;
  return (
    <View style={styles.chipRow}>
      {refs.map((ref) => (
        <RefChip
          key={refKey(ref)}
          itemRef={ref}
          onJumpToPost={onJumpToPost}
          onSelectMember={onSelectMember}
          styles={styles}
        />
      ))}
      {actions.map((action) => (
        <ActionChip
          key={actionKey(action)}
          action={action}
          onJumpToPost={onJumpToPost}
          onSelectMember={onSelectMember}
          styles={styles}
        />
      ))}
    </View>
  );
}

function RefChip({
  itemRef,
  onJumpToPost,
  onSelectMember,
  styles,
}: {
  itemRef: SwarmNarratorRef;
  onJumpToPost: (seq: number) => void;
  onSelectMember: (name: string) => void;
  styles: ReturnType<typeof useStyles>;
}) {
  const onPress = useCallback(() => {
    if (itemRef.seq !== undefined) onJumpToPost(itemRef.seq);
    else if (itemRef.member) onSelectMember(itemRef.member);
  }, [itemRef.member, itemRef.seq, onJumpToPost, onSelectMember]);

  if (itemRef.seq === undefined && !itemRef.member) return null;
  return (
    <Pressable onPress={onPress} style={styles.refPill}>
      <Text style={styles.refPillText}>
        {itemRef.seq !== undefined ? `#${itemRef.seq}` : `@${itemRef.member}`}
      </Text>
    </Pressable>
  );
}

function ActionChip({
  action,
  onJumpToPost,
  onSelectMember,
  styles,
}: {
  action: SwarmNarratorAction;
  onJumpToPost: (seq: number) => void;
  onSelectMember: (name: string) => void;
  styles: ReturnType<typeof useStyles>;
}) {
  const onPress = useCallback(() => {
    if (action.type === "board_post" && typeof action.target === "number") {
      onJumpToPost(action.target);
    } else if (action.type === "open_conv" && typeof action.target === "string") {
      onSelectMember(action.target);
    }
  }, [action, onJumpToPost, onSelectMember]);

  if (action.type !== "board_post" && action.type !== "open_conv") return null;
  return (
    <Pressable onPress={onPress} style={styles.actionPill}>
      <Text style={styles.actionPillText}>{action.label}</Text>
    </Pressable>
  );
}

function MemberJumpChip({
  name,
  onSelect,
  styles,
}: {
  name: string;
  onSelect: (name: string) => void;
  styles: ReturnType<typeof useStyles>;
}) {
  const onPress = useCallback(() => onSelect(name), [name, onSelect]);
  return (
    <Pressable onPress={onPress} style={styles.ownerChip}>
      <Text style={styles.ownerText}>@{name}</Text>
    </Pressable>
  );
}

function LegacyPlanOverview({
  snapshot,
  onSelectMember,
  styles,
}: {
  snapshot: SwarmSnapshot;
  onSelectMember: (name: string) => void;
  styles: ReturnType<typeof useStyles>;
}) {
  const memberStateByName = useMemo(
    () => new Map(snapshot.members.map((m) => [m.name, m.state])),
    [snapshot.members],
  );

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
      <View style={styles.column}>
        {snapshot.plan?.goalTitle || snapshot.plan?.goalLine ? (
          <View style={styles.card}>
            <Text style={styles.sectionLabel}>目标</Text>
            {snapshot.plan.goalTitle ? (
              <Text style={styles.goalTitle}>{snapshot.plan.goalTitle}</Text>
            ) : null}
            {snapshot.plan.goalLine ? (
              <Text style={styles.bodyText}>{snapshot.plan.goalLine}</Text>
            ) : null}
          </View>
        ) : null}

        {snapshot.plan && snapshot.plan.threads.length > 0 ? (
          <View style={styles.card}>
            <Text style={styles.sectionLabel}>工作分组</Text>
            {snapshot.plan.threads.map((thread, index) => (
              <View key={thread.id} style={index === 0 ? styles.itemFirst : styles.itemBorder}>
                <Text style={styles.itemTitle}>{thread.title}</Text>
                {thread.goal ? <Text style={styles.muted}>{thread.goal}</Text> : null}
                <View style={styles.chipRow}>
                  {thread.tasks.map((name) => (
                    <LegacyOwnerChip
                      key={name}
                      name={name}
                      state={memberStateByName.get(name)}
                      onSelect={onSelectMember}
                      styles={styles}
                    />
                  ))}
                </View>
              </View>
            ))}
          </View>
        ) : null}

        <EdgesCard snapshot={snapshot} styles={styles} />
      </View>
    </ScrollView>
  );
}

function LegacyOwnerChip({
  name,
  state,
  onSelect,
  styles,
}: {
  name: string;
  state: SwarmMemberState | undefined;
  onSelect: (name: string) => void;
  styles: ReturnType<typeof useStyles>;
}) {
  const onPress = useCallback(() => onSelect(name), [name, onSelect]);
  return (
    <Pressable onPress={onPress} style={styles.ownerChip}>
      {state ? <View style={legacyDotStyle(state, styles)} /> : null}
      <Text style={styles.ownerText}>@{name}</Text>
    </Pressable>
  );
}

function EdgesCard({
  snapshot,
  styles,
}: {
  snapshot: SwarmSnapshot;
  styles: ReturnType<typeof useStyles>;
}) {
  return (
    <View style={styles.card}>
      <Text style={styles.sectionLabel}>协作频次（@mention）</Text>
      {snapshot.edges.length === 0 ? (
        <Text style={styles.muted}>尚未出现成员间的 @mention 交互。</Text>
      ) : (
        snapshot.edges.map((edge) => (
          <View key={`${edge.from}->${edge.to}`} style={styles.edgeRow}>
            <Text style={styles.bodyText}>
              @{edge.from} → @{edge.to}
            </Text>
            <Text style={styles.metaText}>{edge.count} 次</Text>
          </View>
        ))
      )}
    </View>
  );
}

function formatAttentionKind(kind: SwarmNarratorAttentionKind): string {
  switch (kind) {
    case "decision":
      return "待拍板";
    case "failure":
      return "失败";
    case "review":
      return "待审阅";
    case "stuck":
      return "阻塞";
    case "quota":
      return "额度";
    case "error":
      return "异常";
    case "fyi":
      return "提示";
  }
}

function attentionBadgeStyle(
  kind: SwarmNarratorAttentionKind,
  styles: ReturnType<typeof useStyles>,
) {
  if (kind === "failure" || kind === "error") return styles.badgeDanger;
  if (kind === "decision" || kind === "stuck" || kind === "quota") return styles.badgeWarning;
  if (kind === "review") return styles.badgeAccent;
  return styles.badgeMuted;
}

function attentionBadgeTextStyle(
  kind: SwarmNarratorAttentionKind,
  styles: ReturnType<typeof useStyles>,
) {
  if (kind === "failure" || kind === "error") return styles.badgeDangerText;
  if (kind === "decision" || kind === "stuck" || kind === "quota") return styles.badgeWarningText;
  if (kind === "review") return styles.badgeAccentText;
  return styles.badgeMutedText;
}

function formatWorkstreamState(state: SwarmNarratorWorkstreamState): string {
  switch (state) {
    case "active":
      return "进行中";
    case "review":
      return "审阅中";
    case "blocked":
      return "阻塞";
    case "done":
      return "已完成";
    case "failed":
      return "失败";
    case "queued":
      return "待开始";
  }
}

function workstreamDotStyle(
  state: SwarmNarratorWorkstreamState,
  styles: ReturnType<typeof useStyles>,
) {
  if (state === "active" || state === "done") return styles.dotSuccess;
  if (state === "blocked") return styles.dotWarning;
  if (state === "failed") return styles.dotDanger;
  if (state === "review") return styles.dotAccent;
  return styles.dotMuted;
}

function legacyDotStyle(state: SwarmMemberState, styles: ReturnType<typeof useStyles>) {
  if (state === "working") return styles.dotSuccess;
  if (state === "stopped") return styles.dotWarning;
  if (state === "killed") return styles.dotDanger;
  return styles.dotMuted;
}

function useStyles(theme: PluginAgentPanelProps["theme"], compact: boolean) {
  return useMemo(() => {
    const padX = compact ? 12 : 20;
    const dotBase = { width: 6, height: 6, borderRadius: 999 } as const;
    return StyleSheet.create({
      scroll: { flex: 1 },
      scrollContent: { paddingHorizontal: padX, paddingVertical: 14 },
      column: { width: "100%", maxWidth: 780, alignSelf: "center", gap: 12 },
      card: {
        backgroundColor: theme.colors.surface1,
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: 10,
        padding: 14,
        gap: 8,
      },
      cardTopRow: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
        flexWrap: "wrap",
      },
      metaRow: { flexDirection: "row", alignItems: "center", gap: 8, flexWrap: "wrap" },
      sectionLabel: { color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" },
      phasePill: {
        paddingHorizontal: 7,
        paddingVertical: 1,
        borderRadius: 999,
        backgroundColor: theme.colors.surface2,
      },
      phasePillText: { color: theme.colors.foreground, fontSize: 11, fontWeight: "500" },
      goalTitle: { color: theme.colors.foreground, fontSize: 15, fontWeight: "600" },
      bodyText: { color: theme.colors.foreground, fontSize: 13, lineHeight: 19 },
      muted: { color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 },
      metaText: { color: theme.colors.foregroundMuted, fontSize: 11 },
      errorText: { color: theme.colors.statusDanger, fontSize: 12 },
      linkText: { color: theme.colors.accent, fontSize: 12, fontWeight: "500" },
      ackBanner: {
        paddingHorizontal: 10,
        paddingVertical: 6,
        borderRadius: 6,
        backgroundColor: theme.colors.surface2,
      },
      itemFirst: { gap: 5 },
      itemBorder: {
        paddingTop: 10,
        borderTopWidth: 1,
        borderTopColor: theme.colors.border,
        gap: 5,
      },
      itemHead: { flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" },
      itemTitle: { color: theme.colors.foreground, fontSize: 13, fontWeight: "600", flexShrink: 1 },
      threadHeader: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
        flexWrap: "wrap",
      },
      threadTitle: { color: theme.colors.foreground, fontSize: 13, fontWeight: "600" },
      wsList: { gap: 8, marginTop: 4 },
      wsRow: {
        paddingLeft: 10,
        borderLeftWidth: 2,
        borderLeftColor: theme.colors.border,
        gap: 4,
      },
      chipRow: {
        flexDirection: "row",
        alignItems: "center",
        flexWrap: "wrap",
        gap: 6,
        marginTop: 2,
      },
      refPill: {
        paddingHorizontal: 7,
        paddingVertical: 2,
        borderRadius: 5,
        backgroundColor: theme.colors.surface2,
      },
      refPillActive: {
        paddingHorizontal: 7,
        paddingVertical: 2,
        borderRadius: 5,
        backgroundColor: theme.colors.accent,
      },
      refPillText: { color: theme.colors.foreground, fontSize: 11, fontWeight: "500" },
      refPillTextActive: { color: theme.colors.accentForeground, fontSize: 11, fontWeight: "600" },
      actionPill: {
        paddingHorizontal: 8,
        paddingVertical: 2,
        borderRadius: 5,
        borderWidth: 1,
        borderColor: theme.colors.border,
      },
      actionPillText: { color: theme.colors.accent, fontSize: 11, fontWeight: "500" },
      ownerChip: {
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        paddingHorizontal: 7,
        paddingVertical: 2,
        borderRadius: 999,
        backgroundColor: theme.colors.surface2,
      },
      ownerText: { color: theme.colors.foreground, fontSize: 11 },
      noteRow: { gap: 4 },
      reelImageBox: {
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: 8,
        overflow: "hidden",
        backgroundColor: theme.colors.surface0,
      },
      reelImage: { width: "100%", height: 320 },
      edgeRow: {
        flexDirection: "row",
        justifyContent: "space-between",
        alignItems: "center",
        paddingVertical: 3,
      },
      badgeMuted: {
        paddingHorizontal: 6,
        paddingVertical: 1,
        borderRadius: 4,
        backgroundColor: theme.colors.surface2,
      },
      badgeMutedText: { color: theme.colors.foregroundMuted, fontSize: 10, fontWeight: "500" },
      badgeWarning: {
        paddingHorizontal: 6,
        paddingVertical: 1,
        borderRadius: 4,
        borderWidth: 1,
        borderColor: theme.colors.statusWarning,
      },
      badgeWarningText: { color: theme.colors.statusWarning, fontSize: 10, fontWeight: "600" },
      badgeDanger: {
        paddingHorizontal: 6,
        paddingVertical: 1,
        borderRadius: 4,
        borderWidth: 1,
        borderColor: theme.colors.statusDanger,
      },
      badgeDangerText: { color: theme.colors.statusDanger, fontSize: 10, fontWeight: "600" },
      badgeAccent: {
        paddingHorizontal: 6,
        paddingVertical: 1,
        borderRadius: 4,
        borderWidth: 1,
        borderColor: theme.colors.accent,
      },
      badgeAccentText: { color: theme.colors.accent, fontSize: 10, fontWeight: "600" },
      dotSuccess: { ...dotBase, backgroundColor: theme.colors.statusSuccess },
      dotWarning: { ...dotBase, backgroundColor: theme.colors.statusWarning },
      dotDanger: { ...dotBase, backgroundColor: theme.colors.statusDanger },
      dotAccent: { ...dotBase, backgroundColor: theme.colors.accent },
      dotMuted: { ...dotBase, borderWidth: 1.5, borderColor: theme.colors.foregroundMuted },
    });
  }, [theme, compact]);
}
