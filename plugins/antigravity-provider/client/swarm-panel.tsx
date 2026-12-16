import { useRpc, useSubscription, type PluginAgentPanelProps } from "@getpaseo/plugin/client";
import { Icon, Markdown, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useMemo, useState } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  readWorkerTranscriptRpc,
  watchSwarmStateSubscription,
  type SwarmMember,
  type SwarmMemberState,
  type SwarmPost,
  type SwarmSnapshot,
  type WorkerTranscriptStep,
} from "../shared/contracts.js";
import {
  buildPostDisplayModel,
  formatPostClock,
  formatRoleLabel,
  memberAvatarColor,
  memberInitial,
} from "./swarm-format.js";

type SwarmTab = "board" | "members" | "overview";
type SortOrder = "newest" | "oldest";

const EMPTY_EXPANDED: ReadonlySet<number> = new Set();

export function SwarmPanel({ params, theme, layout }: PluginAgentPanelProps) {
  const styles = useStyles(theme, layout.compact);
  const toast = useToast();
  const [snapshot, setSnapshot] = useState<SwarmSnapshot | null>(null);
  const [activeTab, setActiveTab] = useState<SwarmTab>("board");
  const [memberFilter, setMemberFilter] = useState<string | null>(null);
  const [sortOrder, setSortOrder] = useState<SortOrder>("newest");
  const [hideBriefs, setHideBriefs] = useState(false);
  const [expandedSeqs, setExpandedSeqs] = useState<ReadonlySet<number>>(EMPTY_EXPANDED);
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
  const handleToggleSort = useCallback(() => {
    setSortOrder((prev) => (prev === "newest" ? "oldest" : "newest"));
  }, []);
  const handleToggleHideBriefs = useCallback(() => {
    setHideBriefs((prev) => !prev);
  }, []);
  const handleTogglePostExpand = useCallback((seq: number) => {
    setExpandedSeqs((prev) => {
      const next = new Set(prev);
      if (next.has(seq)) next.delete(seq);
      else next.add(seq);
      return next;
    });
  }, []);

  const { activeCount, aliveCount } = useMemo(() => {
    const alive = snapshot?.members.filter((m) => m.state !== "killed") ?? [];
    const workers = alive.filter((m) => !m.isSupportRole);
    const pool = workers.length > 0 ? workers : alive;
    return {
      activeCount: pool.filter((m) => m.state === "working").length,
      aliveCount: pool.length,
    };
  }, [snapshot]);

  const briefCount = useMemo(
    () => snapshot?.posts.filter((post) => post.kind === "brief").length ?? 0,
    [snapshot],
  );

  const visiblePosts = useMemo(() => {
    if (!snapshot) return [];
    let list = snapshot.posts;
    if (hideBriefs) {
      list = list.filter((post) => post.kind !== "brief");
    }
    if (memberFilter) {
      const target = memberFilter.toLowerCase();
      list = list.filter(
        (post) => post.agent.toLowerCase() === target || post.mentions.includes(target),
      );
    }
    return sortOrder === "newest" ? list.toReversed() : list;
  }, [hideBriefs, memberFilter, snapshot, sortOrder]);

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
        <Icon name="Network" size={22} color={theme.colors.foregroundMuted} />
        <Text style={styles.emptyTitle}>当前对话尚未启动 Swarm</Text>
        <Text style={styles.emptyDesc}>
          在输入框运行 /swarm &lt;任务描述&gt; 后，消息板、成员状态与工作概览将在此实时同步。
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
          posts={visiblePosts}
          briefCount={briefCount}
          hideBriefs={hideBriefs}
          sortOrder={sortOrder}
          memberFilter={memberFilter}
          expandedSeqs={expandedSeqs}
          onClearFilter={handleClearFilter}
          onToggleFilter={handleToggleFilter}
          onToggleSort={handleToggleSort}
          onToggleHideBriefs={handleToggleHideBriefs}
          onToggleExpand={handleTogglePostExpand}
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
    <View style={styles.headerOuter}>
      <View style={styles.column}>
        <View style={styles.headerTop}>
          <Text style={styles.title} numberOfLines={1}>
            {snapshot.title ?? "Swarm"}
          </Text>
          <View style={styles.liveRow}>
            <View style={activeCount > 0 ? styles.liveDotActive : styles.liveDotIdle} />
            <Text style={styles.liveText}>
              {activeCount > 0 ? `${activeCount}/${aliveCount} 运行中` : `${aliveCount} 待命`}
            </Text>
          </View>
        </View>
        <View style={styles.tabs}>
          <HeaderTab
            label="消息板"
            count={snapshot.totalPosts}
            active={activeTab === "board"}
            onPress={selectBoard}
            styles={styles}
          />
          <HeaderTab
            label="成员"
            count={snapshot.members.length}
            active={activeTab === "members"}
            onPress={selectMembers}
            styles={styles}
          />
          <HeaderTab
            label="概览"
            active={activeTab === "overview"}
            onPress={selectOverview}
            styles={styles}
          />
        </View>
      </View>
    </View>
  );
}

function HeaderTab({
  label,
  count,
  active,
  onPress,
  styles,
}: {
  label: string;
  count?: number;
  active: boolean;
  onPress: () => void;
  styles: ReturnType<typeof useStyles>;
}) {
  return (
    <Pressable onPress={onPress} style={active ? styles.tabActive : styles.tab}>
      <Text style={active ? styles.tabTextActive : styles.tabText}>{label}</Text>
      {count !== undefined && count > 0 ? <Text style={styles.tabCount}>{count}</Text> : null}
    </Pressable>
  );
}

function SwarmBoardTab({
  members,
  posts,
  briefCount,
  hideBriefs,
  sortOrder,
  memberFilter,
  expandedSeqs,
  onClearFilter,
  onToggleFilter,
  onToggleSort,
  onToggleHideBriefs,
  onToggleExpand,
  styles,
}: {
  members: SwarmSnapshot["members"];
  posts: readonly SwarmPost[];
  briefCount: number;
  hideBriefs: boolean;
  sortOrder: SortOrder;
  memberFilter: string | null;
  expandedSeqs: ReadonlySet<number>;
  onClearFilter: () => void;
  onToggleFilter: (name: string | null) => void;
  onToggleSort: () => void;
  onToggleHideBriefs: () => void;
  onToggleExpand: (seq: number) => void;
  styles: ReturnType<typeof useStyles>;
}) {
  return (
    <View style={styles.body}>
      <View style={styles.toolbarOuter}>
        <View style={styles.toolbarColumn}>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            style={styles.filterScroll}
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
                member={member}
                selected={memberFilter === member.name}
                onToggle={onToggleFilter}
                styles={styles}
              />
            ))}
          </ScrollView>
          <View style={styles.toolbarControls}>
            {briefCount > 0 ? (
              <Pressable
                onPress={onToggleHideBriefs}
                style={hideBriefs ? styles.controlBtnActive : styles.controlBtn}
              >
                <Text style={hideBriefs ? styles.controlTextActive : styles.controlText}>
                  {hideBriefs ? `已隐藏派工 (${briefCount})` : "仅看进展"}
                </Text>
              </Pressable>
            ) : null}
            <Pressable onPress={onToggleSort} style={styles.controlBtn}>
              <Text style={styles.controlText}>
                {sortOrder === "newest" ? "最新在前" : "时间正序"}
              </Text>
            </Pressable>
          </View>
        </View>
      </View>

      <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
        <View style={styles.column}>
          {posts.length === 0 ? (
            <View style={styles.emptyInline}>
              <Text style={styles.muted}>暂无符合筛选条件的消息。</Text>
            </View>
          ) : (
            posts.map((post, index) => (
              <SwarmPostRow
                key={post.seq}
                post={post}
                isFirst={index === 0}
                expanded={expandedSeqs.has(post.seq)}
                onToggleExpand={onToggleExpand}
                styles={styles}
              />
            ))
          )}
        </View>
      </ScrollView>
    </View>
  );
}

function MemberAvatar({ name, styles }: { name: string; styles: ReturnType<typeof useStyles> }) {
  const color = useMemo(() => memberAvatarColor(name), [name]);
  const initial = useMemo(() => memberInitial(name), [name]);
  const boxStyle = useMemo(
    () => [styles.avatar, { backgroundColor: `${color}22` }],
    [color, styles.avatar],
  );
  const textStyle = useMemo(() => [styles.avatarText, { color }], [color, styles.avatarText]);
  return (
    <View style={boxStyle}>
      <Text style={textStyle}>{initial}</Text>
    </View>
  );
}

function formatExpandLabel(expanded: boolean, isBrief: boolean, totalLines: number): string {
  if (expanded) return "收起";
  if (isBrief) return `展开派工全文（${totalLines} 行）`;
  return `展开全文（共 ${totalLines} 行）`;
}

function SwarmPostRow({
  post,
  isFirst,
  expanded,
  onToggleExpand,
  styles,
}: {
  post: SwarmPost;
  isFirst: boolean;
  expanded: boolean;
  onToggleExpand: (seq: number) => void;
  styles: ReturnType<typeof useStyles>;
}) {
  const display = useMemo(() => buildPostDisplayModel(post), [post]);
  const clock = useMemo(() => formatPostClock(post.time), [post.time]);
  const handleToggle = useCallback(() => onToggleExpand(post.seq), [onToggleExpand, post.seq]);

  const showCollapsedBrief = display.isBrief && display.collapsible && !expanded;
  const showCollapsedPost = !display.isBrief && display.collapsible && !expanded;

  return (
    <View style={isFirst ? styles.postRowFirst : styles.postRow}>
      <MemberAvatar name={post.agent} styles={styles} />

      <View style={styles.postContent}>
        <View style={styles.postHead}>
          <View style={styles.postWho}>
            <Text style={styles.agentName}>@{post.agent}</Text>
            {display.isBrief ? (
              <View style={styles.badgeMuted}>
                <Text style={styles.badgeMutedText}>派工</Text>
              </View>
            ) : null}
            {display.statusTag === "done" ? (
              <View style={styles.badgeSuccess}>
                <Text style={styles.badgeSuccessText}>已完成</Text>
              </View>
            ) : null}
            {display.statusTag === "stall" ? (
              <View style={styles.badgeWarning}>
                <Text style={styles.badgeWarningText}>阻塞</Text>
              </View>
            ) : null}
            {post.mentions.length > 0 ? (
              <Text style={styles.recipients} numberOfLines={1}>
                → {post.mentions.map((m) => `@${m}`).join(" ")}
              </Text>
            ) : null}
          </View>
          <Text style={styles.postMeta}>{clock ? `#${post.seq} · ${clock}` : `#${post.seq}`}</Text>
        </View>

        {showCollapsedBrief ? (
          <View style={styles.briefPreviewBox}>
            <Text style={styles.briefPreviewText} numberOfLines={2}>
              {display.previewText}
            </Text>
          </View>
        ) : (
          <View style={styles.markdownWrap}>
            <Markdown>
              {showCollapsedPost && display.previewMarkdown
                ? display.previewMarkdown
                : display.bodyMarkdown}
            </Markdown>
          </View>
        )}

        {display.collapsible ? (
          <Pressable onPress={handleToggle} style={styles.expandBtn}>
            <Text style={styles.expandBtnText}>
              {formatExpandLabel(expanded, display.isBrief, display.totalLines)}
            </Text>
          </Pressable>
        ) : null}
      </View>
    </View>
  );
}

function MemberFilterChip({
  member,
  selected,
  onToggle,
  styles,
}: {
  member: SwarmMember;
  selected: boolean;
  onToggle: (name: string) => void;
  styles: ReturnType<typeof useStyles>;
}) {
  const onPress = useCallback(() => onToggle(member.name), [member.name, onToggle]);
  return (
    <Pressable onPress={onPress} style={selected ? styles.filterChipActive : styles.filterChip}>
      {member.state === "working" ? <View style={styles.chipDotActive} /> : null}
      <Text style={selected ? styles.filterChipTextActive : styles.filterChipText}>
        @{member.name}
      </Text>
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
      <View style={styles.column}>
        <View style={styles.cardGroup}>
          {members.map((member, index) => (
            <SwarmMemberRow
              key={member.name}
              member={member}
              isFirst={index === 0}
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
        </View>
      </View>
    </ScrollView>
  );
}

function SwarmMemberRow({
  member,
  isFirst,
  selected,
  workerSteps,
  loadingWorker,
  onSelect,
  onRefresh,
  theme,
  styles,
}: {
  member: SwarmMember;
  isFirst: boolean;
  selected: boolean;
  workerSteps: WorkerTranscriptStep[] | null;
  loadingWorker: boolean;
  onSelect: (member: SwarmMember) => void;
  onRefresh: () => void;
  theme: PluginAgentPanelProps["theme"];
  styles: ReturnType<typeof useStyles>;
}) {
  const onPress = useCallback(() => onSelect(member), [member, onSelect]);
  const roleLabel = useMemo(() => formatRoleLabel(member.name, member.role), [member]);
  const metaLine = useMemo(() => formatMemberMeta(member), [member]);

  return (
    <View style={isFirst ? styles.groupRowFirst : styles.groupRow}>
      <Pressable onPress={onPress} style={styles.memberRow}>
        <MemberAvatar name={member.name} styles={styles} />
        <View style={styles.memberMain}>
          <View style={styles.memberTopRow}>
            <Text style={styles.agentName}>@{member.name}</Text>
            {roleLabel ? (
              <View style={styles.badgeMuted}>
                <Text style={styles.badgeMutedText}>{roleLabel}</Text>
              </View>
            ) : null}
            <View style={styles.stateInline}>
              <View style={memberDotStyle(member.state, styles)} />
              <Text style={memberStateTextStyle(member.state, styles)}>
                {formatMemberState(member.state)}
              </Text>
            </View>
          </View>
          {metaLine ? <Text style={styles.memberMeta}>{metaLine}</Text> : null}
          {member.activity ? (
            <Text style={styles.activityText} numberOfLines={1}>
              当前：{member.activity}
            </Text>
          ) : null}
          {!member.activity && member.taskSummary ? (
            <Text style={styles.taskText} numberOfLines={2}>
              {member.taskSummary}
            </Text>
          ) : null}
          {member.lastPostPreview ? (
            <Text style={styles.muted} numberOfLines={1}>
              #{member.lastPostSeq} · {member.lastPostPreview}
            </Text>
          ) : null}
        </View>
        {member.conversationId ? (
          <Icon
            name={selected ? "ChevronUp" : "ChevronDown"}
            size={15}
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

function formatMemberMeta(member: SwarmMember): string {
  const parts: string[] = [];
  if (member.model) parts.push(member.model);
  if (typeof member.stepCount === "number" && member.stepCount > 0) {
    parts.push(`${member.stepCount} 步`);
  }
  if (typeof member.unreadCount === "number" && member.unreadCount > 0) {
    parts.push(`${member.unreadCount} 条未读`);
  }
  return parts.join(" · ");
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
  const memberStateByName = useMemo(
    () => new Map(snapshot.members.map((m) => [m.name, m.state])),
    [snapshot.members],
  );

  return (
    <ScrollView style={styles.scroll} contentContainerStyle={styles.scrollContent}>
      <View style={styles.overviewColumn}>
        {snapshot.plan?.goalTitle || snapshot.plan?.goalLine ? (
          <View style={styles.overviewCard}>
            <Text style={styles.sectionLabel}>目标</Text>
            {snapshot.plan.goalTitle ? (
              <Text style={styles.goalTitle}>{snapshot.plan.goalTitle}</Text>
            ) : null}
            {snapshot.plan.goalLine ? (
              <Text style={styles.taskText}>{snapshot.plan.goalLine}</Text>
            ) : null}
          </View>
        ) : null}

        {snapshot.plan && snapshot.plan.threads.length > 0 ? (
          <View style={styles.overviewCard}>
            <Text style={styles.sectionLabel}>工作分组</Text>
            {snapshot.plan.threads.map((thread, index) => (
              <View
                key={thread.id}
                style={index === 0 ? styles.threadItemFirst : styles.threadItem}
              >
                <Text style={styles.agentName}>{thread.title}</Text>
                {thread.goal ? <Text style={styles.muted}>{thread.goal}</Text> : null}
                <View style={styles.ownerRow}>
                  {thread.tasks.map((name) => {
                    const state = memberStateByName.get(name);
                    return (
                      <View key={name} style={styles.ownerChip}>
                        {state ? <View style={memberDotStyle(state, styles)} /> : null}
                        <Text style={styles.ownerText}>@{name}</Text>
                      </View>
                    );
                  })}
                </View>
              </View>
            ))}
          </View>
        ) : null}

        <View style={styles.overviewCard}>
          <Text style={styles.sectionLabel}>协作频次（@mention）</Text>
          {snapshot.edges.length === 0 ? (
            <Text style={styles.muted}>尚未出现成员间的 @mention 交互。</Text>
          ) : (
            snapshot.edges.map((edge) => (
              <View key={`${edge.from}->${edge.to}`} style={styles.edgeRow}>
                <Text style={styles.edgeText}>
                  @{edge.from} → @{edge.to}
                </Text>
                <Text style={styles.edgeCount}>{edge.count} 次</Text>
              </View>
            ))
          )}
        </View>
      </View>
    </ScrollView>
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

function memberDotStyle(state: SwarmMemberState, styles: ReturnType<typeof useStyles>) {
  switch (state) {
    case "working":
      return styles.dotWorking;
    case "waiting":
      return styles.dotWaiting;
    case "stopped":
      return styles.dotWarning;
    case "killed":
      return styles.dotDanger;
  }
}

function memberStateTextStyle(state: SwarmMemberState, styles: ReturnType<typeof useStyles>) {
  switch (state) {
    case "working":
      return styles.stateWorkingText;
    case "waiting":
      return styles.stateMutedText;
    case "stopped":
      return styles.stateWarningText;
    case "killed":
      return styles.stateDangerText;
  }
}

function useStyles(theme: PluginAgentPanelProps["theme"], compact: boolean) {
  return useMemo(() => {
    const padX = compact ? 12 : 20;
    const dotBase = { width: 6, height: 6, borderRadius: 999 } as const;

    return StyleSheet.create({
      screen: { flex: 1, backgroundColor: theme.colors.surface0 },
      body: { flex: 1 },
      column: { width: "100%", maxWidth: 780, alignSelf: "center" },
      headerOuter: {
        paddingHorizontal: padX,
        paddingTop: 12,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border,
      },
      headerTop: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 12,
      },
      title: { color: theme.colors.foreground, fontSize: 15, fontWeight: "600", flex: 1 },
      liveRow: { flexDirection: "row", alignItems: "center", gap: 6 },
      liveDotActive: { ...dotBase, backgroundColor: theme.colors.statusSuccess },
      liveDotIdle: {
        ...dotBase,
        borderWidth: 1.5,
        borderColor: theme.colors.foregroundMuted,
      },
      liveText: { color: theme.colors.foregroundMuted, fontSize: 12 },
      tabs: { flexDirection: "row", gap: 20, marginTop: 8 },
      tab: {
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        paddingBottom: 9,
        borderBottomWidth: 2,
        borderBottomColor: "transparent",
      },
      tabActive: {
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        paddingBottom: 9,
        borderBottomWidth: 2,
        borderBottomColor: theme.colors.foreground,
      },
      tabText: { color: theme.colors.foregroundMuted, fontSize: 13, fontWeight: "500" },
      tabTextActive: { color: theme.colors.foreground, fontSize: 13, fontWeight: "600" },
      tabCount: { color: theme.colors.foregroundMuted, fontSize: 11 },
      toolbarOuter: {
        paddingHorizontal: padX,
        paddingVertical: 8,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border,
      },
      toolbarColumn: {
        width: "100%",
        maxWidth: 780,
        alignSelf: "center",
        flexDirection: compact ? "column" : "row",
        alignItems: compact ? "stretch" : "center",
        gap: compact ? 6 : 8,
      },
      filterScroll: { flex: compact ? 0 : 1, minWidth: 0 },
      filterContent: { gap: 4, alignItems: "center", paddingRight: 8 },
      filterChip: {
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        paddingHorizontal: 9,
        paddingVertical: 4,
        borderRadius: 999,
      },
      filterChipActive: {
        flexDirection: "row",
        alignItems: "center",
        gap: 5,
        paddingHorizontal: 9,
        paddingVertical: 4,
        borderRadius: 999,
        backgroundColor: theme.colors.surface2,
      },
      chipDotActive: { ...dotBase, backgroundColor: theme.colors.statusSuccess },
      filterChipText: { color: theme.colors.foregroundMuted, fontSize: 12 },
      filterChipTextActive: { color: theme.colors.foreground, fontSize: 12, fontWeight: "500" },
      toolbarControls: { flexDirection: "row", alignItems: "center", gap: 4 },
      controlBtn: {
        paddingHorizontal: 8,
        paddingVertical: 4,
        borderRadius: 6,
      },
      controlBtnActive: {
        paddingHorizontal: 8,
        paddingVertical: 4,
        borderRadius: 6,
        backgroundColor: theme.colors.surface2,
      },
      controlText: { color: theme.colors.foregroundMuted, fontSize: 11 },
      controlTextActive: { color: theme.colors.foreground, fontSize: 11, fontWeight: "500" },
      scroll: { flex: 1 },
      scrollContent: { paddingHorizontal: padX, paddingVertical: 14 },
      postRowFirst: {
        flexDirection: "row",
        alignItems: "flex-start",
        gap: 10,
        paddingBottom: 14,
      },
      postRow: {
        flexDirection: "row",
        alignItems: "flex-start",
        gap: 10,
        paddingVertical: 14,
        borderTopWidth: 1,
        borderTopColor: theme.colors.border,
      },
      avatar: {
        width: 24,
        height: 24,
        borderRadius: 12,
        alignItems: "center",
        justifyContent: "center",
        marginTop: 1,
      },
      avatarText: { fontSize: 11, fontWeight: "700" },
      postContent: { flex: 1, minWidth: 0, gap: 6 },
      postHead: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        gap: 8,
      },
      postWho: {
        flexDirection: "row",
        alignItems: "center",
        gap: 6,
        flex: 1,
        minWidth: 0,
        flexWrap: "wrap",
      },
      agentName: { color: theme.colors.foreground, fontSize: 13, fontWeight: "600" },
      recipients: { color: theme.colors.foregroundMuted, fontSize: 12, flexShrink: 1 },
      postMeta: { color: theme.colors.foregroundMuted, fontSize: 11 },
      badgeMuted: {
        paddingHorizontal: 6,
        paddingVertical: 1,
        borderRadius: 4,
        backgroundColor: theme.colors.surface2,
      },
      badgeMutedText: { color: theme.colors.foregroundMuted, fontSize: 10, fontWeight: "500" },
      badgeSuccess: {
        paddingHorizontal: 6,
        paddingVertical: 1,
        borderRadius: 4,
        borderWidth: 1,
        borderColor: theme.colors.statusSuccess,
      },
      badgeSuccessText: { color: theme.colors.statusSuccess, fontSize: 10, fontWeight: "600" },
      badgeWarning: {
        paddingHorizontal: 6,
        paddingVertical: 1,
        borderRadius: 4,
        borderWidth: 1,
        borderColor: theme.colors.statusWarning,
      },
      badgeWarningText: { color: theme.colors.statusWarning, fontSize: 10, fontWeight: "600" },
      briefPreviewBox: {
        backgroundColor: theme.colors.surface1,
        borderRadius: 8,
        paddingHorizontal: 10,
        paddingVertical: 8,
      },
      briefPreviewText: {
        color: theme.colors.foregroundMuted,
        fontSize: 12,
        lineHeight: 18,
      },
      markdownWrap: { minWidth: 0 },
      expandBtn: { alignSelf: "flex-start", paddingVertical: 2 },
      expandBtnText: { color: theme.colors.accent, fontSize: 12, fontWeight: "500" },
      cardGroup: {
        backgroundColor: theme.colors.surface1,
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: 10,
        overflow: "hidden",
      },
      groupRowFirst: { paddingHorizontal: 14, paddingVertical: 12 },
      groupRow: {
        paddingHorizontal: 14,
        paddingVertical: 12,
        borderTopWidth: 1,
        borderTopColor: theme.colors.border,
      },
      memberRow: {
        flexDirection: "row",
        alignItems: "flex-start",
        gap: 10,
      },
      memberMain: { flex: 1, minWidth: 0, gap: 3 },
      memberTopRow: {
        flexDirection: "row",
        alignItems: "center",
        gap: 7,
        flexWrap: "wrap",
      },
      stateInline: { flexDirection: "row", alignItems: "center", gap: 5 },
      dotWorking: { ...dotBase, backgroundColor: theme.colors.statusSuccess },
      dotWaiting: { ...dotBase, borderWidth: 1.5, borderColor: theme.colors.foregroundMuted },
      dotWarning: { ...dotBase, backgroundColor: theme.colors.statusWarning },
      dotDanger: { ...dotBase, backgroundColor: theme.colors.statusDanger },
      stateWorkingText: { color: theme.colors.statusSuccess, fontSize: 11, fontWeight: "500" },
      stateMutedText: { color: theme.colors.foregroundMuted, fontSize: 11 },
      stateWarningText: { color: theme.colors.statusWarning, fontSize: 11, fontWeight: "500" },
      stateDangerText: { color: theme.colors.statusDanger, fontSize: 11, fontWeight: "500" },
      memberMeta: { color: theme.colors.foregroundMuted, fontSize: 11 },
      activityText: { color: theme.colors.foreground, fontSize: 12, lineHeight: 17 },
      taskText: { color: theme.colors.foreground, fontSize: 12, lineHeight: 18 },
      muted: { color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 18 },
      transcriptBox: {
        marginTop: 10,
        marginLeft: 34,
        paddingTop: 10,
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
      stepRow: { gap: 2, paddingVertical: 3 },
      stepTitle: { color: theme.colors.foreground, fontSize: 12, fontWeight: "500" },
      stepSummary: { color: theme.colors.foregroundMuted, fontSize: 12, lineHeight: 17 },
      overviewColumn: { width: "100%", maxWidth: 780, alignSelf: "center", gap: 12 },
      overviewCard: {
        backgroundColor: theme.colors.surface1,
        borderWidth: 1,
        borderColor: theme.colors.border,
        borderRadius: 10,
        padding: 14,
        gap: 8,
      },
      goalTitle: { color: theme.colors.foreground, fontSize: 14, fontWeight: "600" },
      threadItemFirst: { gap: 4 },
      threadItem: {
        paddingTop: 10,
        borderTopWidth: 1,
        borderTopColor: theme.colors.border,
        gap: 4,
      },
      ownerRow: { flexDirection: "row", flexWrap: "wrap", gap: 6, marginTop: 2 },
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
      edgeRow: {
        flexDirection: "row",
        justifyContent: "space-between",
        alignItems: "center",
        paddingVertical: 3,
      },
      edgeText: { color: theme.colors.foreground, fontSize: 12 },
      edgeCount: { color: theme.colors.foregroundMuted, fontSize: 12 },
      emptyInline: { paddingVertical: 28, alignItems: "center" },
      emptyWrap: {
        flex: 1,
        alignItems: "center",
        justifyContent: "center",
        padding: 24,
        gap: 8,
        backgroundColor: theme.colors.surface0,
      },
      emptyTitle: { color: theme.colors.foreground, fontSize: 14, fontWeight: "600" },
      emptyDesc: {
        color: theme.colors.foregroundMuted,
        fontSize: 12,
        lineHeight: 18,
        textAlign: "center",
        maxWidth: 360,
      },
    });
  }, [theme, compact]);
}
