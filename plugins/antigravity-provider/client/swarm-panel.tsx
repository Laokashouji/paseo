import { useRpc, useSubscription, type PluginAgentPanelProps } from "@getpaseo/plugin/client";
import { Icon, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  readWorkerTranscriptRpc,
  watchSwarmStateSubscription,
  type SwarmMember,
  type SwarmMemberState,
  type SwarmSnapshot,
  type WorkerTranscriptStep,
} from "../shared/contracts.js";

type SwarmTab = "board" | "members" | "overview";
type TagTone = "success" | "warning" | "danger" | "accent" | "muted";

export function SwarmPanel({ params, theme, layout }: PluginAgentPanelProps) {
  const styles = useStyles(theme, layout.compact);
  const toast = useToast();
  const [snapshot, setSnapshot] = useState<SwarmSnapshot | null>(null);
  const [activeTab, setActiveTab] = useState<SwarmTab>("board");
  const [memberFilter, setMemberFilter] = useState<string | null>(null);
  const [selectedWorker, setSelectedWorker] = useState<{
    name: string;
    conversationId: string;
  } | null>(null);
  const [workerSteps, setWorkerSteps] = useState<WorkerTranscriptStep[] | null>(null);
  const [loadingWorker, setLoadingWorker] = useState(false);

  const readTranscript = useRpc(readWorkerTranscriptRpc);
  const subscription = useSubscription(
    watchSwarmStateSubscription,
    { agentId: params.agentId },
    (event) => {
      setSnapshot(event);
    },
  );

  const loadWorkerSteps = useCallback(
    (workerConversationId: string) => {
      setLoadingWorker(true);
      void readTranscript({
        agentId: params.agentId,
        workerConversationId,
        limit: 40,
      })
        .then((res) => {
          setWorkerSteps(res.steps);
          return undefined;
        })
        .catch((error: unknown) => {
          toast.error(error instanceof Error ? error.message : "读取成员日志失败");
        })
        .finally(() => {
          setLoadingWorker(false);
        });
    },
    [params.agentId, readTranscript, toast],
  );

  const handleSelectWorker = useCallback(
    (member: SwarmMember) => {
      if (!member.conversationId) {
        toast.show("该成员暂无可读取的子会话日志", { variant: "info" });
        return;
      }
      if (selectedWorker?.conversationId === member.conversationId) {
        setSelectedWorker(null);
        setWorkerSteps(null);
        return;
      }
      setSelectedWorker({ name: member.name, conversationId: member.conversationId });
      setWorkerSteps(null);
      loadWorkerSteps(member.conversationId);
    },
    [loadWorkerSteps, selectedWorker, toast],
  );

  const handleRefreshWorker = useCallback(() => {
    if (!selectedWorker) return;
    loadWorkerSteps(selectedWorker.conversationId);
  }, [loadWorkerSteps, selectedWorker]);

  const handleToggleFilter = useCallback((name: string | null) => {
    setMemberFilter((prev) => (prev === name ? null : name));
  }, []);

  const handleClearFilter = useCallback(() => setMemberFilter(null), []);

  const activeCount = useMemo(
    () => snapshot?.members.filter((m) => m.state === "working").length ?? 0,
    [snapshot],
  );
  const aliveCount = useMemo(
    () => snapshot?.members.filter((m) => m.state !== "killed").length ?? 0,
    [snapshot],
  );

  const filteredPosts = useMemo(() => {
    if (!snapshot) return [];
    if (!memberFilter) return snapshot.posts;
    const target = memberFilter.toLowerCase();
    return snapshot.posts.filter(
      (post) => post.agent.toLowerCase() === target || post.mentions.includes(target),
    );
  }, [memberFilter, snapshot]);

  if (subscription.status === "error") {
    return (
      <View style={styles.emptyWrap}>
        <Text style={styles.emptyTitle}>Swarm 状态连接失败</Text>
        <Text style={styles.muted}>{subscription.error.message}</Text>
      </View>
    );
  }

  if (!snapshot) {
    return (
      <View style={styles.emptyWrap}>
        <Text style={styles.muted}>正在读取 Swarm 状态…</Text>
      </View>
    );
  }

  if (!snapshot.active) {
    return (
      <View style={styles.emptyWrap}>
        <Icon name="Network" size={24} color={theme.colors.foregroundMuted} />
        <Text style={styles.emptyTitle}>当前对话尚未启动 Swarm</Text>
        <Text style={styles.muted}>
          在输入框运行 /swarm &lt;任务描述&gt; 后，消息板、成员花名册与分组概览将在此实时更新。
        </Text>
      </View>
    );
  }

  return (
    <View style={styles.screen}>
      <SwarmHeader
        snapshot={snapshot}
        activeCount={activeCount}
        aliveCount={aliveCount}
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        styles={styles}
      />

      {activeTab === "board" ? (
        <SwarmBoardTab
          members={snapshot.members}
          posts={filteredPosts}
          memberFilter={memberFilter}
          onClearFilter={handleClearFilter}
          onToggleFilter={handleToggleFilter}
          styles={styles}
        />
      ) : null}

      {activeTab === "members" ? (
        <SwarmMembersTab
          members={snapshot.members}
          selectedConversationId={selectedWorker?.conversationId ?? null}
          workerSteps={workerSteps}
          loadingWorker={loadingWorker}
          onSelectWorker={handleSelectWorker}
          onRefreshWorker={handleRefreshWorker}
          theme={theme}
          styles={styles}
        />
      ) : null}

      {activeTab === "overview" ? <SwarmOverviewTab snapshot={snapshot} styles={styles} /> : null}
    </View>
  );
}

function SwarmHeader({
  snapshot,
  activeCount,
  aliveCount,
  activeTab,
  onSelectTab,
  styles,
}: {
  snapshot: SwarmSnapshot;
  activeCount: number;
  aliveCount: number;
  activeTab: SwarmTab;
  onSelectTab: (tab: SwarmTab) => void;
  styles: ReturnType<typeof useStyles>;
}) {
  const selectBoard = useCallback(() => onSelectTab("board"), [onSelectTab]);
  const selectMembers = useCallback(() => onSelectTab("members"), [onSelectTab]);
  const selectOverview = useCallback(() => onSelectTab("overview"), [onSelectTab]);

  return (
    <View style={styles.header}>
      <View style={styles.headerTop}>
        <Text style={styles.title} numberOfLines={1}>
          {snapshot.title ?? "Swarm"}
        </Text>
        <View style={styles.headerTags}>
          <StatusTag
            label={activeCount > 0 ? `运行中 ${activeCount}/${aliveCount}` : `待命 ${aliveCount}`}
            tone={activeCount > 0 ? "success" : "muted"}
            styles={styles}
          />
          <StatusTag label={`${snapshot.totalPosts} 条消息`} tone="muted" styles={styles} />
        </View>
      </View>
      <View style={styles.tabs}>
        <Pressable
          onPress={selectBoard}
          style={activeTab === "board" ? styles.tabButtonActive : styles.tabButton}
        >
          <Text style={activeTab === "board" ? styles.tabTextActive : styles.tabText}>消息板</Text>
        </Pressable>
        <Pressable
          onPress={selectMembers}
          style={activeTab === "members" ? styles.tabButtonActive : styles.tabButton}
        >
          <Text style={activeTab === "members" ? styles.tabTextActive : styles.tabText}>
            成员 ({snapshot.members.length})
          </Text>
        </Pressable>
        <Pressable
          onPress={selectOverview}
          style={activeTab === "overview" ? styles.tabButtonActive : styles.tabButton}
        >
          <Text style={activeTab === "overview" ? styles.tabTextActive : styles.tabText}>概览</Text>
        </Pressable>
      </View>
    </View>
  );
}

function SwarmBoardTab({
  members,
  posts,
  memberFilter,
  onClearFilter,
  onToggleFilter,
  styles,
}: {
  members: SwarmSnapshot["members"];
  posts: SwarmSnapshot["posts"];
  memberFilter: string | null;
  onClearFilter: () => void;
  onToggleFilter: (name: string | null) => void;
  styles: ReturnType<typeof useStyles>;
}) {
  return (
    <View style={styles.body}>
      {members.length > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.filterBar}
          contentContainerStyle={styles.filterContent}
        >
          <Pressable
            onPress={onClearFilter}
            style={memberFilter === null ? styles.filterChipActive : styles.filterChip}
          >
            <Text
              style={memberFilter === null ? styles.filterChipTextActive : styles.filterChipText}
            >
              全部
            </Text>
          </Pressable>
          {members.map((member) => (
            <MemberFilterChip
              key={member.name}
              name={member.name}
              selected={memberFilter === member.name}
              onToggle={onToggleFilter}
              styles={styles}
            />
          ))}
        </ScrollView>
      ) : null}

      <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
        {posts.length === 0 ? (
          <Text style={styles.muted}>暂无符合筛选条件的消息。</Text>
        ) : (
          posts.map((post) => (
            <View key={post.seq} style={styles.card}>
              <View style={styles.cardHeader}>
                <View style={styles.cardTitleRow}>
                  <Text style={styles.seqLabel}>#{post.seq}</Text>
                  <Text style={styles.agentName}>@{post.agent}</Text>
                  {post.mentions.length > 0 ? (
                    <Text style={styles.mentionsText} numberOfLines={1}>
                      → {post.mentions.map((m) => `@${m}`).join(" ")}
                    </Text>
                  ) : null}
                </View>
                {post.time ? (
                  <Text style={styles.timeText}>{formatShortTime(post.time)}</Text>
                ) : null}
              </View>
              <Text style={styles.postText} selectable>
                {post.text}
              </Text>
            </View>
          ))
        )}
      </ScrollView>
    </View>
  );
}

function MemberFilterChip({
  name,
  selected,
  onToggle,
  styles,
}: {
  name: string;
  selected: boolean;
  onToggle: (name: string) => void;
  styles: ReturnType<typeof useStyles>;
}) {
  const onPress = useCallback(() => onToggle(name), [name, onToggle]);
  return (
    <Pressable onPress={onPress} style={selected ? styles.filterChipActive : styles.filterChip}>
      <Text style={selected ? styles.filterChipTextActive : styles.filterChipText}>@{name}</Text>
    </Pressable>
  );
}

function SwarmMembersTab({
  members,
  selectedConversationId,
  workerSteps,
  loadingWorker,
  onSelectWorker,
  onRefreshWorker,
  theme,
  styles,
}: {
  members: SwarmSnapshot["members"];
  selectedConversationId: string | null;
  workerSteps: WorkerTranscriptStep[] | null;
  loadingWorker: boolean;
  onSelectWorker: (member: SwarmMember) => void;
  onRefreshWorker: () => void;
  theme: PluginAgentPanelProps["theme"];
  styles: ReturnType<typeof useStyles>;
}) {
  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
      {members.map((member) => (
        <SwarmMemberCard
          key={member.name}
          member={member}
          selected={
            selectedConversationId !== null && selectedConversationId === member.conversationId
          }
          workerSteps={workerSteps}
          loadingWorker={loadingWorker}
          onSelect={onSelectWorker}
          onRefresh={onRefreshWorker}
          theme={theme}
          styles={styles}
        />
      ))}
    </ScrollView>
  );
}

function SwarmMemberCard({
  member,
  selected,
  workerSteps,
  loadingWorker,
  onSelect,
  onRefresh,
  theme,
  styles,
}: {
  member: SwarmMember;
  selected: boolean;
  workerSteps: WorkerTranscriptStep[] | null;
  loadingWorker: boolean;
  onSelect: (member: SwarmMember) => void;
  onRefresh: () => void;
  theme: PluginAgentPanelProps["theme"];
  styles: ReturnType<typeof useStyles>;
}) {
  const onPress = useCallback(() => onSelect(member), [member, onSelect]);

  return (
    <View style={styles.card}>
      <Pressable onPress={onPress} style={styles.memberRow}>
        <View style={styles.memberMain}>
          <View style={styles.cardTitleRow}>
            <Text style={styles.agentName}>@{member.name}</Text>
            <StatusTag
              label={formatMemberState(member.state)}
              tone={memberStateTone(member.state)}
              styles={styles}
            />
            {member.model ? <Text style={styles.modelText}>{member.model}</Text> : null}
          </View>
          {member.taskSummary ? <Text style={styles.taskText}>{member.taskSummary}</Text> : null}
          {member.lastPostPreview ? (
            <Text style={styles.muted} numberOfLines={2}>
              #{member.lastPostSeq} · {member.lastPostPreview}
            </Text>
          ) : null}
        </View>
        {member.conversationId ? (
          <Icon
            name={selected ? "ChevronUp" : "ChevronDown"}
            size={16}
            color={theme.colors.foregroundMuted}
          />
        ) : null}
      </Pressable>

      {selected ? (
        <WorkerStepsView
          workerSteps={workerSteps}
          loadingWorker={loadingWorker}
          onRefresh={onRefresh}
          styles={styles}
        />
      ) : null}
    </View>
  );
}

function WorkerStepsView({
  workerSteps,
  loadingWorker,
  onRefresh,
  styles,
}: {
  workerSteps: WorkerTranscriptStep[] | null;
  loadingWorker: boolean;
  onRefresh: () => void;
  styles: ReturnType<typeof useStyles>;
}) {
  return (
    <View style={styles.transcriptBox}>
      <View style={styles.transcriptHeader}>
        <Text style={styles.sectionLabel}>成员近期步骤</Text>
        <Pressable onPress={onRefresh}>
          <Text style={styles.linkText}>{loadingWorker ? "刷新中…" : "刷新"}</Text>
        </Pressable>
      </View>
      {loadingWorker && !workerSteps ? <Text style={styles.muted}>正在读取日志…</Text> : null}
      {!loadingWorker && (!workerSteps || workerSteps.length === 0) ? (
        <Text style={styles.muted}>暂无可展示的步骤日志。</Text>
      ) : null}
      {workerSteps && workerSteps.length > 0
        ? workerSteps.map((step) => (
            <View key={`${step.stepIndex}-${step.kind}`} style={styles.stepRow}>
              <Text style={styles.stepTitle}>
                [{step.stepIndex}] {step.title}
              </Text>
              <Text style={styles.stepSummary} selectable>
                {step.summary}
              </Text>
            </View>
          ))
        : null}
    </View>
  );
}

function SwarmOverviewTab({
  snapshot,
  styles,
}: {
  snapshot: SwarmSnapshot;
  styles: ReturnType<typeof useStyles>;
}) {
  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
      {snapshot.plan?.goalTitle || snapshot.plan?.goalLine ? (
        <View style={styles.card}>
          <Text style={styles.sectionLabel}>目标</Text>
          {snapshot.plan.goalTitle ? (
            <Text style={styles.goalTitle}>{snapshot.plan.goalTitle}</Text>
          ) : null}
          {snapshot.plan.goalLine ? (
            <Text style={styles.postText}>{snapshot.plan.goalLine}</Text>
          ) : null}
        </View>
      ) : null}

      {snapshot.plan && snapshot.plan.threads.length > 0 ? (
        <View style={styles.card}>
          <Text style={styles.sectionLabel}>工作分组</Text>
          {snapshot.plan.threads.map((thread) => (
            <View key={thread.id} style={styles.threadItem}>
              <Text style={styles.agentName}>{thread.title}</Text>
              {thread.goal ? <Text style={styles.muted}>{thread.goal}</Text> : null}
              <Text style={styles.mentionsText}>
                成员：{thread.tasks.map((name) => `@${name}`).join("、")}
              </Text>
            </View>
          ))}
        </View>
      ) : null}

      <View style={styles.card}>
        <Text style={styles.sectionLabel}>协作关系（@mention 频次）</Text>
        {snapshot.edges.length === 0 ? (
          <Text style={styles.muted}>尚未出现成员间的 @mention 交互。</Text>
        ) : (
          snapshot.edges.map((edge) => (
            <View key={`${edge.from}->${edge.to}`} style={styles.edgeRow}>
              <Text style={styles.postText}>
                @{edge.from} → @{edge.to}
              </Text>
              <StatusTag label={`${edge.count} 次`} tone="accent" styles={styles} />
            </View>
          ))
        )}
      </View>
    </ScrollView>
  );
}

function statusTagStyles(
  tone: TagTone,
  styles: ReturnType<typeof useStyles>,
): {
  pill: ReturnType<typeof useStyles>["tagMuted"];
  text: ReturnType<typeof useStyles>["tagTextMuted"];
} {
  switch (tone) {
    case "success":
      return { pill: styles.tagSuccess, text: styles.tagTextSuccess };
    case "warning":
      return { pill: styles.tagWarning, text: styles.tagTextWarning };
    case "danger":
      return { pill: styles.tagDanger, text: styles.tagTextDanger };
    case "accent":
      return { pill: styles.tagAccent, text: styles.tagTextAccent };
    case "muted":
      return { pill: styles.tagMuted, text: styles.tagTextMuted };
  }
}

function StatusTag({
  label,
  tone,
  styles,
}: {
  label: string;
  tone: TagTone;
  styles: ReturnType<typeof useStyles>;
}) {
  const { pill, text } = statusTagStyles(tone, styles);
  return (
    <View style={pill}>
      <Text style={text}>{label}</Text>
    </View>
  );
}

function formatMemberState(state: SwarmMemberState): string {
  switch (state) {
    case "working":
      return "运行中";
    case "waiting":
      return "待命";
    case "stopped":
      return "已停止";
    case "killed":
      return "已移除";
  }
}

function memberStateTone(state: SwarmMemberState): TagTone {
  switch (state) {
    case "working":
      return "success";
    case "waiting":
      return "muted";
    case "stopped":
      return "warning";
    case "killed":
      return "danger";
  }
}

function formatShortTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return date.toTimeString().slice(0, 8);
}

function useStyles(theme: PluginAgentPanelProps["theme"], compact: boolean) {
  return useMemo(() => {
    const tagBase = {
      borderWidth: 1,
      borderRadius: 999,
      paddingHorizontal: 8,
      paddingVertical: 2,
    } as const;
    const tagTextBase = { fontSize: 11, fontWeight: "600" } as const;

    return StyleSheet.create({
      screen: { flex: 1, backgroundColor: theme.colors.surface0 },
      body: { flex: 1 },
      header: {
        paddingHorizontal: compact ? 12 : 16,
        paddingTop: 12,
        paddingBottom: 10,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border,
        gap: 10,
      },
      headerTop: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
      },
      headerTags: { flexDirection: "row", alignItems: "center", gap: 6 },
      title: { color: theme.colors.foreground, fontSize: 15, fontWeight: "600", flex: 1 },
      tabs: { flexDirection: "row", gap: 6 },
      tabButton: {
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 6,
        backgroundColor: theme.colors.surface1,
      },
      tabButtonActive: {
        paddingHorizontal: 10,
        paddingVertical: 5,
        borderRadius: 6,
        backgroundColor: theme.colors.accent,
      },
      tabText: { color: theme.colors.foregroundMuted, fontSize: 12, fontWeight: "500" },
      tabTextActive: { color: theme.colors.accentForeground, fontSize: 12, fontWeight: "600" },
      filterBar: {
        maxHeight: 40,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border,
      },
      filterContent: {
        paddingHorizontal: compact ? 12 : 16,
        paddingVertical: 6,
        gap: 6,
        alignItems: "center",
      },
      filterChip: {
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: theme.colors.border,
      },
      filterChipActive: {
        paddingHorizontal: 8,
        paddingVertical: 3,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: theme.colors.accent,
        backgroundColor: theme.colors.surface2,
      },
      filterChipText: { color: theme.colors.foregroundMuted, fontSize: 11 },
      filterChipTextActive: { color: theme.colors.foreground, fontSize: 11, fontWeight: "600" },
      scroll: { flex: 1 },
      scrollContent: { padding: compact ? 12 : 16, gap: 10 },
      card: {
        backgroundColor: theme.colors.surface1,
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: 10,
        padding: 12,
        gap: 6,
      },
      cardHeader: {
        flexDirection: "row",
        justifyContent: "space-between",
        alignItems: "center",
        gap: 8,
      },
      cardTitleRow: {
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        flex: 1,
        flexWrap: "wrap",
      },
      seqLabel: { color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" },
      agentName: { color: theme.colors.foreground, fontSize: 13, fontWeight: "600" },
      mentionsText: { color: theme.colors.accent, fontSize: 12 },
      timeText: { color: theme.colors.foregroundMuted, fontSize: 11 },
      postText: { color: theme.colors.foreground, fontSize: 13, lineHeight: 19 },
      muted: { color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 },
      memberRow: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
      },
      memberMain: { flex: 1, gap: 4 },
      modelText: { color: theme.colors.foregroundMuted, fontSize: 11 },
      taskText: { color: theme.colors.foreground, fontSize: 12, lineHeight: 17 },
      transcriptBox: {
        marginTop: 8,
        paddingTop: 8,
        borderTopWidth: 1,
        borderTopColor: theme.colors.border,
        gap: 6,
      },
      transcriptHeader: {
        flexDirection: "row",
        justifyContent: "space-between",
        alignItems: "center",
      },
      sectionLabel: { color: theme.colors.foregroundMuted, fontSize: 11, fontWeight: "600" },
      linkText: { color: theme.colors.accent, fontSize: 12, fontWeight: "500" },
      stepRow: { gap: 2, paddingVertical: 4 },
      stepTitle: { color: theme.colors.foreground, fontSize: 12, fontWeight: "600" },
      stepSummary: { color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 17 },
      goalTitle: { color: theme.colors.foreground, fontSize: 14, fontWeight: "600" },
      threadItem: {
        paddingTop: 6,
        borderTopWidth: 1,
        borderTopColor: theme.colors.border,
        gap: 3,
      },
      edgeRow: {
        flexDirection: "row",
        justifyContent: "space-between",
        alignItems: "center",
        paddingVertical: 4,
      },
      emptyWrap: {
        flex: 1,
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
        gap: 8,
        backgroundColor: theme.colors.surface0,
      },
      emptyTitle: { color: theme.colors.foreground, fontSize: 14, fontWeight: "600" },
      tagSuccess: { ...tagBase, borderColor: theme.colors.statusSuccess },
      tagWarning: { ...tagBase, borderColor: theme.colors.statusWarning },
      tagDanger: { ...tagBase, borderColor: theme.colors.statusDanger },
      tagAccent: { ...tagBase, borderColor: theme.colors.accent },
      tagMuted: { ...tagBase, borderColor: theme.colors.foregroundMuted },
      tagTextSuccess: { ...tagTextBase, color: theme.colors.statusSuccess },
      tagTextWarning: { ...tagTextBase, color: theme.colors.statusWarning },
      tagTextDanger: { ...tagTextBase, color: theme.colors.statusDanger },
      tagTextAccent: { ...tagTextBase, color: theme.colors.accent },
      tagTextMuted: { ...tagTextBase, color: theme.colors.foregroundMuted },
    });
  }, [theme, compact]);
}
