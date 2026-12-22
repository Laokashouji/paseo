import { useRpc, useSubscription, type PluginAgentPanelProps } from "@getpaseo/plugin/client";
import { Icon, Markdown, ScrollView, useToast } from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
  type ScrollView as NativeScrollView,
} from "react-native";
import {
  readWorkerTranscriptRpc,
  watchSwarmStateSubscription,
  type SwarmChannel,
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
import { SwarmOverviewTab } from "./swarm-overview.js";

type SwarmTab = "board" | "members" | "overview";
type SortOrder = "newest" | "oldest";

const EMPTY_EXPANDED: ReadonlySet<number> = new Set();
const EMPTY_CHANNELS: readonly SwarmChannel[] = [];

export function SwarmPanel({ params, theme, layout }: PluginAgentPanelProps) {
  const styles = useStyles(theme, layout.compact);
  const toast = useToast();
  const [snapshot, setSnapshot] = useState<SwarmSnapshot | null>(null);
  const [activeTab, setActiveTab] = useState<SwarmTab>("board");
  const tabChosenRef = useRef(false);
  const [memberFilter, setMemberFilter] = useState<string | null>(null);
  const [channelFilter, setChannelFilter] = useState<string | null>(null);
  const [highlightedSeq, setHighlightedSeq] = useState<number | null>(null);
  const pendingScrollSeqRef = useRef<number | null>(null);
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

  // Default to the Narrator Overview tab once structured view.json appears, unless user picked a tab.
  useEffect(() => {
    if (snapshot?.view && !tabChosenRef.current) {
      setActiveTab("overview");
    }
  }, [snapshot?.view]);

  const handleSelectTab = useCallback((tab: SwarmTab) => {
    tabChosenRef.current = true;
    setActiveTab(tab);
  }, []);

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
  const handleToggleChannel = useCallback((channel: string) => {
    setChannelFilter((prev) => (prev === channel ? null : channel));
  }, []);
  const handleClearChannel = useCallback(() => setChannelFilter(null), []);
  const handleClearHighlight = useCallback(() => {
    pendingScrollSeqRef.current = null;
    setHighlightedSeq(null);
  }, []);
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

  const handleJumpToPost = useCallback(
    (seq: number) => {
      tabChosenRef.current = true;
      setActiveTab("board");
      setMemberFilter(null);
      setChannelFilter(null);
      const target = snapshot?.posts.find((post) => post.seq === seq);
      if (target?.kind === "brief") {
        setHideBriefs(false);
      }
      setExpandedSeqs((prev) => {
        if (prev.has(seq)) return prev;
        const next = new Set(prev);
        next.add(seq);
        return next;
      });
      pendingScrollSeqRef.current = seq;
      setHighlightedSeq(seq);
    },
    [snapshot],
  );

  const handleSelectMemberFromOverview = useCallback((name: string) => {
    tabChosenRef.current = true;
    setActiveTab("board");
    setChannelFilter(null);
    pendingScrollSeqRef.current = null;
    setHighlightedSeq(null);
    setMemberFilter(name);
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
    if (channelFilter) {
      list = list.filter((post) => (post.channel ?? "main") === channelFilter);
    }
    if (memberFilter) {
      const target = memberFilter.toLowerCase();
      list = list.filter(
        (post) => post.agent.toLowerCase() === target || post.mentions.includes(target),
      );
    }
    return sortOrder === "newest" ? list.toReversed() : list;
  }, [channelFilter, hideBriefs, memberFilter, snapshot, sortOrder]);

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
        onSelectTab={handleSelectTab}
        styles={styles}
      />

      {activeTab === "board" ? (
        <SwarmBoardTab
          members={snapshot.members}
          channels={snapshot.channels ?? EMPTY_CHANNELS}
          posts={visiblePosts}
          briefCount={briefCount}
          hideBriefs={hideBriefs}
          sortOrder={sortOrder}
          memberFilter={memberFilter}
          channelFilter={channelFilter}
          highlightedSeq={highlightedSeq}
          pendingScrollSeqRef={pendingScrollSeqRef}
          expandedSeqs={expandedSeqs}
          onClearFilter={handleClearFilter}
          onToggleFilter={handleToggleFilter}
          onClearChannel={handleClearChannel}
          onToggleChannel={handleToggleChannel}
          onClearHighlight={handleClearHighlight}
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

      {activeTab === "overview" ? (
        <SwarmOverviewTab
          agentId={params.agentId}
          snapshot={snapshot}
          onJumpToPost={handleJumpToPost}
          onSelectMember={handleSelectMemberFromOverview}
          theme={theme}
          compact={layout.compact}
        />
      ) : null}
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
            count={snapshot.view?.attention.length}
            alert={(snapshot.view?.attention.length ?? 0) > 0}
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
  alert,
  active,
  onPress,
  styles,
}: {
  label: string;
  count?: number;
  alert?: boolean;
  active: boolean;
  onPress: () => void;
  styles: ReturnType<typeof useStyles>;
}) {
  return (
    <Pressable onPress={onPress} style={active ? styles.tabActive : styles.tab}>
      <Text style={active ? styles.tabTextActive : styles.tabText}>{label}</Text>
      {count !== undefined && count > 0 ? (
        <Text style={alert ? styles.tabCountAlert : styles.tabCount}>{count}</Text>
      ) : null}
    </Pressable>
  );
}

function SwarmBoardTab({
  members,
  channels,
  posts,
  briefCount,
  hideBriefs,
  sortOrder,
  memberFilter,
  channelFilter,
  highlightedSeq,
  pendingScrollSeqRef,
  expandedSeqs,
  onClearFilter,
  onToggleFilter,
  onClearChannel,
  onToggleChannel,
  onClearHighlight,
  onToggleSort,
  onToggleHideBriefs,
  onToggleExpand,
  styles,
}: {
  members: SwarmSnapshot["members"];
  channels: readonly SwarmChannel[];
  posts: readonly SwarmPost[];
  briefCount: number;
  hideBriefs: boolean;
  sortOrder: SortOrder;
  memberFilter: string | null;
  channelFilter: string | null;
  highlightedSeq: number | null;
  pendingScrollSeqRef: MutableRefObject<number | null>;
  expandedSeqs: ReadonlySet<number>;
  onClearFilter: () => void;
  onToggleFilter: (name: string | null) => void;
  onClearChannel: () => void;
  onToggleChannel: (channel: string) => void;
  onClearHighlight: () => void;
  onToggleSort: () => void;
  onToggleHideBriefs: () => void;
  onToggleExpand: (seq: number) => void;
  styles: ReturnType<typeof useStyles>;
}) {
  const scrollRef = useRef<NativeScrollView | null>(null);
  const postOffsetsRef = useRef<Map<number, number>>(new Map());

  const scrollToSeq = useCallback(
    (seq: number) => {
      const y = postOffsetsRef.current.get(seq);
      if (y === undefined) return;
      pendingScrollSeqRef.current = null;
      scrollRef.current?.scrollTo({ y: Math.max(0, y - 16), animated: true });
    },
    [pendingScrollSeqRef],
  );

  useEffect(() => {
    const targetSeq = pendingScrollSeqRef.current;
    if (targetSeq !== null) {
      scrollToSeq(targetSeq);
    }
  }, [highlightedSeq, pendingScrollSeqRef, posts, scrollToSeq]);

  const handlePostLayout = useCallback(
    (seq: number, y: number) => {
      postOffsetsRef.current.set(seq, y);
      if (pendingScrollSeqRef.current === seq) {
        scrollToSeq(seq);
      }
    },
    [pendingScrollSeqRef, scrollToSeq],
  );

  return (
    <View style={styles.body}>
      <View style={styles.toolbarOuter}>
        {channels.length > 0 ? (
          <View style={styles.channelBarColumn}>
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              contentContainerStyle={styles.filterContent}
            >
              <Pressable
                onPress={onClearChannel}
                style={channelFilter === null ? styles.filterChipActive : styles.filterChip}
              >
                <Text
                  style={
                    channelFilter === null ? styles.filterChipTextActive : styles.filterChipText
                  }
                >
                  全部频道
                </Text>
              </Pressable>
              {channels.map((channel) => (
                <ChannelFilterChip
                  key={channel.name}
                  channel={channel}
                  selected={channelFilter === channel.name}
                  onToggle={onToggleChannel}
                  styles={styles}
                />
              ))}
            </ScrollView>
          </View>
        ) : null}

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

      <ScrollView
        ref={scrollRef}
        style={styles.scroll}
        contentContainerStyle={styles.scrollContent}
      >
        <View style={styles.column}>
          {highlightedSeq !== null ? (
            <View style={styles.jumpBanner}>
              <Text style={styles.jumpBannerText}>已定位到消息 #{highlightedSeq}</Text>
              <Pressable onPress={onClearHighlight} style={styles.jumpBannerBtn}>
                <Text style={styles.jumpBannerBtnText}>清除高亮</Text>
              </Pressable>
            </View>
          ) : null}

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
                highlighted={highlightedSeq === post.seq}
                expanded={expandedSeqs.has(post.seq)}
                onToggleExpand={onToggleExpand}
                onSelectChannel={onToggleChannel}
                onReportLayout={handlePostLayout}
                styles={styles}
              />
            ))
          )}
        </View>
      </ScrollView>
    </View>
  );
}

function resolveChannelChipTextStyle(
  selected: boolean,
  archived: boolean,
  styles: ReturnType<typeof useStyles>,
) {
  if (selected) return styles.filterChipTextActive;
  if (archived) return styles.channelChipArchived;
  return styles.filterChipText;
}

function ChannelFilterChip({
  channel,
  selected,
  onToggle,
  styles,
}: {
  channel: SwarmChannel;
  selected: boolean;
  onToggle: (name: string) => void;
  styles: ReturnType<typeof useStyles>;
}) {
  const onPress = useCallback(() => onToggle(channel.name), [channel.name, onToggle]);
  return (
    <Pressable onPress={onPress} style={selected ? styles.filterChipActive : styles.filterChip}>
      <Text style={resolveChannelChipTextStyle(selected, channel.archived, styles)}>
        #{channel.name}
      </Text>
      {channel.postCount > 0 ? <Text style={styles.tabCount}>{channel.postCount}</Text> : null}
    </Pressable>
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

function resolveControlRowStyle(
  highlighted: boolean,
  isFirst: boolean,
  styles: ReturnType<typeof useStyles>,
) {
  if (highlighted) return styles.controlRowHighlighted;
  if (isFirst) return styles.controlRowFirst;
  return styles.controlRow;
}

function resolvePostRowStyle(
  highlighted: boolean,
  isFirst: boolean,
  styles: ReturnType<typeof useStyles>,
) {
  if (highlighted) return styles.postRowHighlighted;
  if (isFirst) return styles.postRowFirst;
  return styles.postRow;
}

function SwarmPostBadges({
  isBrief,
  statusTag,
  styles,
}: {
  isBrief: boolean;
  statusTag: "done" | "stall" | null;
  styles: ReturnType<typeof useStyles>;
}) {
  return (
    <>
      {isBrief ? (
        <View style={styles.badgeMuted}>
          <Text style={styles.badgeMutedText}>派工</Text>
        </View>
      ) : null}
      {statusTag === "done" ? (
        <View style={styles.badgeSuccess}>
          <Text style={styles.badgeSuccessText}>已完成</Text>
        </View>
      ) : null}
      {statusTag === "stall" ? (
        <View style={styles.badgeWarning}>
          <Text style={styles.badgeWarningText}>阻塞</Text>
        </View>
      ) : null}
    </>
  );
}

function SwarmControlPostRow({
  post,
  clock,
  isFirst,
  highlighted,
  onLayout,
  onChannelPress,
  styles,
}: {
  post: SwarmPost;
  clock: string;
  isFirst: boolean;
  highlighted: boolean;
  onLayout: (event: LayoutChangeEvent) => void;
  onChannelPress: () => void;
  styles: ReturnType<typeof useStyles>;
}) {
  return (
    <View onLayout={onLayout} style={resolveControlRowStyle(highlighted, isFirst, styles)}>
      {post.channel && post.channel !== "main" ? (
        <Pressable onPress={onChannelPress} style={styles.channelBadge}>
          <Text style={styles.channelBadgeText}>#{post.channel}</Text>
        </Pressable>
      ) : null}
      <Text style={styles.controlRowText} numberOfLines={2}>
        {post.text}
      </Text>
      <Text style={styles.postMeta}>{clock ? `#${post.seq} · ${clock}` : `#${post.seq}`}</Text>
    </View>
  );
}

function SwarmPostRow({
  post,
  isFirst,
  highlighted,
  expanded,
  onToggleExpand,
  onSelectChannel,
  onReportLayout,
  styles,
}: {
  post: SwarmPost;
  isFirst: boolean;
  highlighted: boolean;
  expanded: boolean;
  onToggleExpand: (seq: number) => void;
  onSelectChannel: (channel: string) => void;
  onReportLayout: (seq: number, y: number) => void;
  styles: ReturnType<typeof useStyles>;
}) {
  const display = useMemo(() => buildPostDisplayModel(post), [post]);
  const clock = useMemo(() => formatPostClock(post.time), [post.time]);
  const handleToggle = useCallback(() => onToggleExpand(post.seq), [onToggleExpand, post.seq]);
  const handleLayout = useCallback(
    (event: LayoutChangeEvent) => onReportLayout(post.seq, event.nativeEvent.layout.y),
    [onReportLayout, post.seq],
  );
  const handleChannelPress = useCallback(() => {
    if (post.channel) onSelectChannel(post.channel);
  }, [onSelectChannel, post.channel]);

  const recipientsLabel = useMemo(() => {
    const items = [
      ...post.mentions.map((m) => `@${m}`),
      ...(post.channelMentions ?? []).map((ch) => `@#${ch}`),
    ];
    return items.length > 0 ? `→ ${items.join(" ")}` : null;
  }, [post.channelMentions, post.mentions]);

  if (post.isControl) {
    return (
      <SwarmControlPostRow
        post={post}
        clock={clock}
        isFirst={isFirst}
        highlighted={highlighted}
        onLayout={handleLayout}
        onChannelPress={handleChannelPress}
        styles={styles}
      />
    );
  }

  const showCollapsedBrief = display.isBrief && display.collapsible && !expanded;
  const showCollapsedPost = !display.isBrief && display.collapsible && !expanded;
  const markdownBody =
    showCollapsedPost && display.previewMarkdown ? display.previewMarkdown : display.bodyMarkdown;

  return (
    <View onLayout={handleLayout} style={resolvePostRowStyle(highlighted, isFirst, styles)}>
      <MemberAvatar name={post.agent} styles={styles} />

      <View style={styles.postContent}>
        <View style={styles.postHead}>
          <View style={styles.postWho}>
            <Text style={styles.agentName}>@{post.agent}</Text>
            {post.channel && post.channel !== "main" ? (
              <Pressable onPress={handleChannelPress} style={styles.channelBadge}>
                <Text style={styles.channelBadgeText}>#{post.channel}</Text>
              </Pressable>
            ) : null}
            <SwarmPostBadges
              isBrief={display.isBrief}
              statusTag={display.statusTag}
              styles={styles}
            />
            {recipientsLabel ? (
              <Text style={styles.recipients} numberOfLines={1}>
                {recipientsLabel}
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
            <Markdown>{markdownBody}</Markdown>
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
          {member.activity || member.narratorNow ? (
            <Text style={styles.activityText} numberOfLines={1}>
              当前：{member.activity ?? member.narratorNow}
            </Text>
          ) : null}
          {!member.activity && !member.narratorNow && member.taskSummary ? (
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
      tabCountAlert: {
        color: theme.colors.statusWarning,
        fontSize: 11,
        fontWeight: "700",
      },
      toolbarOuter: {
        paddingHorizontal: padX,
        paddingVertical: 8,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.border,
        gap: 6,
      },
      channelBarColumn: {
        width: "100%",
        maxWidth: 780,
        alignSelf: "center",
      },
      channelChipArchived: {
        color: theme.colors.foregroundMuted,
        fontSize: 12,
        fontStyle: "italic",
        opacity: 0.65,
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
      postRowHighlighted: {
        flexDirection: "row",
        alignItems: "flex-start",
        gap: 10,
        paddingVertical: 14,
        paddingHorizontal: 10,
        marginHorizontal: -10,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: theme.colors.accent,
        backgroundColor: theme.colors.surface1,
      },
      controlRowFirst: {
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingVertical: 6,
      },
      controlRow: {
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingVertical: 8,
        borderTopWidth: 1,
        borderTopColor: theme.colors.border,
      },
      controlRowHighlighted: {
        flexDirection: "row",
        alignItems: "center",
        gap: 8,
        paddingVertical: 8,
        paddingHorizontal: 10,
        marginHorizontal: -10,
        borderRadius: 8,
        borderWidth: 1,
        borderColor: theme.colors.accent,
        backgroundColor: theme.colors.surface1,
      },
      controlRowText: {
        flex: 1,
        color: theme.colors.foregroundMuted,
        fontSize: 12,
        fontStyle: "italic",
      },
      channelBadge: {
        paddingHorizontal: 6,
        paddingVertical: 1,
        borderRadius: 4,
        backgroundColor: theme.colors.surface2,
      },
      channelBadgeText: {
        color: theme.colors.accent,
        fontSize: 11,
        fontWeight: "500",
      },
      jumpBanner: {
        flexDirection: "row",
        alignItems: "center",
        justifyContent: "space-between",
        paddingHorizontal: 10,
        paddingVertical: 6,
        marginBottom: 10,
        borderRadius: 8,
        backgroundColor: theme.colors.surface1,
        borderWidth: 1,
        borderColor: theme.colors.border,
      },
      jumpBannerText: { color: theme.colors.foreground, fontSize: 12, fontWeight: "500" },
      jumpBannerBtn: { paddingHorizontal: 6, paddingVertical: 2 },
      jumpBannerBtnText: { color: theme.colors.accent, fontSize: 12, fontWeight: "500" },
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
