import { FormTextInput } from "@/components/ui/form-field";
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type RefObject,
} from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, Text, View } from "react-native";
import ArrowUp from "lucide-react-native/icons/arrow-up";
import Check from "lucide-react-native/icons/check";
import ChevronDown from "lucide-react-native/icons/chevron-down";
import Copy from "lucide-react-native/icons/copy";
import GitBranch from "lucide-react-native/icons/git-branch";
import Quote from "lucide-react-native/icons/quote";
import RotateCw from "lucide-react-native/icons/rotate-cw";
import Sparkles from "lucide-react-native/icons/sparkles";
import Trash2 from "lucide-react-native/icons/trash";
import X from "lucide-react-native/icons/x";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { formatQuoteClock, stripMarkdownForQuotePreview } from "@/chat-quotes";
import { CHAT_COLUMN_RAIL_DATASET } from "@/chat-rail";
import { PressHighlight } from "@/components/ui/press-highlight";
import type { EditingTextInputHandle } from "@/components/ui/text-input";
import { MarkdownRenderer } from "@/components/markdown/renderer";
import { LoadingSpinner } from "@/components/ui/loading-spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { COMPOSER_PILL_CLEARANCE, COMPOSER_PILL_MIN_HEIGHT } from "@/composer/pill-styles";
import { useSessionStore } from "@/stores/session-store";
import type { Theme } from "@/styles/theme";
import { writeMarkdownToRichClipboard } from "@/utils/rich-clipboard";
import { getDefaultMarkdownClipboardEnvironment } from "@/utils/rich-clipboard-default-environment";
import {
  buildSideQuestionThreadKey,
  useSideQuestionStore,
  type SideQuestionSelectionQuote,
  type SideQuestionTurnEntry,
} from "./store";

const ThemedSparkles = withUnistyles(Sparkles);
const ThemedChevronDown = withUnistyles(ChevronDown);
const ThemedTrash2 = withUnistyles(Trash2);
const ThemedX = withUnistyles(X);
const ThemedCopy = withUnistyles(Copy);
const ThemedCheck = withUnistyles(Check);
const ThemedQuote = withUnistyles(Quote);
const ThemedRotateCw = withUnistyles(RotateCw);
const ThemedArrowUp = withUnistyles(ArrowUp);
const ThemedGitBranch = withUnistyles(GitBranch);
const ThemedLoadingSpinner = withUnistyles(LoadingSpinner);

const foregroundColorMapping = (theme: Theme) => ({ color: theme.colors.foreground });
const mutedColorMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

function resolveSelectionQuoteAuthor(
  role: SideQuestionSelectionQuote["role"],
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  if (role === "assistant") return t("chatQuotes.roles.assistant");
  if (role === "user") return t("chatQuotes.roles.user");
  return "";
}

function resolveSelectionQuoteSourceLabel(
  quote: SideQuestionSelectionQuote,
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  const author = resolveSelectionQuoteAuthor(quote.role, t);
  const clock = formatQuoteClock(quote.ts);
  const head = author ? t("chatQuotes.quotingFrom", { name: author }) : t("chatQuotes.quoting");
  return clock ? `${head} · ${clock}` : head;
}

const SideQuestionDraftQuoteBar = memo(function SideQuestionDraftQuoteBar({
  quote,
  withDivider,
  onClear,
}: {
  quote: SideQuestionSelectionQuote;
  withDivider: boolean;
  onClear: () => void;
}) {
  const { t } = useTranslation();
  const sourceLabel = useMemo(() => resolveSelectionQuoteSourceLabel(quote, t), [quote, t]);
  const preview = useMemo(() => stripMarkdownForQuotePreview(quote.text), [quote.text]);

  return (
    <View
      style={[
        styles.draftQuoteContainer,
        withDivider ? styles.draftQuoteContainerWithDivider : null,
      ]}
      testID="side-question-draft-quote"
    >
      <View style={styles.draftQuoteCard}>
        <View style={styles.draftQuoteAccentBar} />
        <View style={styles.draftQuoteBody}>
          <View style={styles.draftQuoteHeader}>
            <ThemedQuote size={11} uniProps={mutedColorMapping} />
            <Text style={styles.draftQuoteLabel} numberOfLines={1}>
              {sourceLabel}
            </Text>
          </View>
          {preview ? (
            <Text style={styles.draftQuoteExcerpt} numberOfLines={2}>
              {preview}
            </Text>
          ) : null}
        </View>
        <PressHighlight
          accessibilityRole="button"
          accessibilityLabel={t("chatQuotes.removeQuote")}
          onPress={onClear}
          hitSlop={6}
          style={styles.draftQuoteRemoveButton}
          testID="side-question-draft-quote-remove"
        >
          <ThemedX size={13} uniProps={mutedColorMapping} />
        </PressHighlight>
      </View>
    </View>
  );
});

const SideQuestionCardHeader = memo(function SideQuestionCardHeader({
  canClear,
  canMinimize,
  onClear,
  onMinimize,
  onClose,
}: {
  canClear: boolean;
  canMinimize: boolean;
  onClear: () => void;
  onMinimize: () => void;
  onClose: () => void;
}) {
  const { t } = useTranslation();

  return (
    <View style={styles.header}>
      <View style={styles.headerLeft}>
        <View style={styles.badge}>
          <ThemedSparkles size={12} uniProps={foregroundColorMapping} />
          <Text style={styles.badgeText}>BTW</Text>
        </View>
        <Text style={styles.subtitle} numberOfLines={1}>
          {t("sideQuestion.ephemeralHint")}
        </Text>
      </View>
      <View style={styles.headerActions}>
        {canClear ? (
          <Tooltip delayDuration={0} enabledOnDesktop enabledOnMobile={false}>
            <TooltipTrigger
              accessibilityRole="button"
              accessibilityLabel={t("sideQuestion.clearHistory")}
              onPress={onClear}
              style={styles.iconButton}
              testID="side-question-clear"
            >
              <ThemedTrash2 size={14} uniProps={mutedColorMapping} />
            </TooltipTrigger>
            <TooltipContent side="top" align="center" offset={6}>
              <Text style={styles.tooltipText}>{t("sideQuestion.clearHistory")}</Text>
            </TooltipContent>
          </Tooltip>
        ) : null}
        {canMinimize ? (
          <Tooltip delayDuration={0} enabledOnDesktop enabledOnMobile={false}>
            <TooltipTrigger
              accessibilityRole="button"
              accessibilityLabel={t("sideQuestion.minimize")}
              onPress={onMinimize}
              style={styles.iconButton}
              testID="side-question-minimize"
            >
              <ThemedChevronDown size={15} uniProps={mutedColorMapping} />
            </TooltipTrigger>
            <TooltipContent side="top" align="center" offset={6}>
              <Text style={styles.tooltipText}>{t("sideQuestion.minimize")}</Text>
            </TooltipContent>
          </Tooltip>
        ) : null}
        <Tooltip delayDuration={0} enabledOnDesktop enabledOnMobile={false}>
          <TooltipTrigger
            accessibilityRole="button"
            accessibilityLabel={t("sideQuestion.close")}
            onPress={onClose}
            style={styles.iconButton}
            testID="side-question-close"
          >
            <ThemedX size={15} uniProps={mutedColorMapping} />
          </TooltipTrigger>
          <TooltipContent side="top" align="center" offset={6}>
            <Text style={styles.tooltipText}>{t("sideQuestion.close")}</Text>
          </TooltipContent>
        </Tooltip>
      </View>
    </View>
  );
});

const SideQuestionCardFooter = memo(function SideQuestionCardFooter({
  inputRef,
  followUp,
  hasTurns,
  hasPending,
  hasDraftQuote,
  onChangeText,
  onSubmit,
}: {
  inputRef: RefObject<EditingTextInputHandle | null>;
  followUp: string;
  hasTurns: boolean;
  hasPending: boolean;
  hasDraftQuote: boolean;
  onChangeText: (text: string) => void;
  onSubmit: () => void;
}) {
  const { t } = useTranslation();
  const isSendDisabled = hasPending || followUp.trim().length === 0;

  return (
    <View style={[styles.footer, hasDraftQuote ? styles.footerWithDraftQuote : null]}>
      <FormTextInput
        ref={inputRef}
        initialValue={followUp}
        onChangeText={onChangeText}
        onSubmitEditing={onSubmit}
        placeholder={
          hasTurns ? t("sideQuestion.followUpPlaceholder") : t("sideQuestion.askPlaceholder")
        }
        returnKeyType="send"
        editable={!hasPending}
        style={styles.followUpInput}
        testID="side-question-followup-input"
      />
      <PressHighlight
        accessibilityRole="button"
        accessibilityLabel={t("sideQuestion.sendFollowUp")}
        disabled={isSendDisabled}
        onPress={onSubmit}
        style={[styles.sendButton, isSendDisabled ? styles.sendButtonDisabled : null]}
        testID="side-question-followup-send"
      >
        <ThemedArrowUp size={14} uniProps={foregroundColorMapping} />
      </PressHighlight>
    </View>
  );
});

export interface SideQuestionCardProps {
  serverId: string;
  agentId: string;
  onQuoteToComposer?: (turn: SideQuestionTurnEntry) => void;
  onForkToBranch?: (turn: SideQuestionTurnEntry) => void;
}

export const SideQuestionCard = memo(function SideQuestionCard({
  serverId,
  agentId,
  onQuoteToComposer,
  onForkToBranch,
}: SideQuestionCardProps): ReactElement | null {
  const { t } = useTranslation();
  const threadKey = buildSideQuestionThreadKey(serverId, agentId);
  const thread = useSideQuestionStore((state) => state.threads[threadKey]);
  const client = useSessionStore((state) => state.sessions[serverId]?.client ?? null);
  const [followUp, setFollowUp] = useState("");
  const scrollRef = useRef<ScrollView>(null);
  const inputRef = useRef<EditingTextInputHandle>(null);

  const isOpen = thread?.displayMode === "open";
  const turnCount = thread?.turns.length ?? 0;
  const lastTurnStatus = thread?.turns[turnCount - 1]?.status ?? null;
  const hasPending = thread?.turns.some((turn) => turn.status === "pending") ?? false;
  const draftQuote = thread?.draftQuote ?? null;
  const focusRequestId = thread?.focusRequestId ?? 0;

  useEffect(() => {
    if (!isOpen) return;
    const timer = setTimeout(() => {
      if (turnCount > 0) {
        scrollRef.current?.scrollToEnd({ animated: true });
      }
    }, 30);
    return () => clearTimeout(timer);
  }, [isOpen, lastTurnStatus, turnCount]);

  useEffect(() => {
    if (!isOpen) return;
    const timer = setTimeout(() => {
      inputRef.current?.focus();
    }, 30);
    return () => clearTimeout(timer);
  }, [focusRequestId, isOpen]);

  const handleMinimize = useCallback(() => {
    useSideQuestionStore.getState().minimize(serverId, agentId);
  }, [agentId, serverId]);

  const handleClose = useCallback(() => {
    useSideQuestionStore.getState().close(serverId, agentId);
  }, [agentId, serverId]);

  const handleClear = useCallback(() => {
    useSideQuestionStore.getState().clear(serverId, agentId);
    setTimeout(() => inputRef.current?.focus(), 20);
  }, [agentId, serverId]);

  const handleClearDraftQuote = useCallback(() => {
    useSideQuestionStore.getState().clearDraftQuote(serverId, agentId);
    setTimeout(() => inputRef.current?.focus(), 20);
  }, [agentId, serverId]);

  const handleSendFollowUp = useCallback(() => {
    const trimmed = followUp.trim();
    if (!trimmed || hasPending) return;
    inputRef.current?.reset();
    setFollowUp("");
    void useSideQuestionStore.getState().askQuestion({
      serverId,
      agentId,
      question: trimmed,
      quotedSelection: draftQuote,
      client,
      disconnectedMessage: t("workspace.terminal.hostDisconnected"),
    });
  }, [agentId, client, draftQuote, followUp, hasPending, serverId, t]);

  const handleRetry = useCallback(
    (turnId: string) => {
      void useSideQuestionStore.getState().retryTurn({
        serverId,
        agentId,
        turnId,
        client,
        disconnectedMessage: t("workspace.terminal.hostDisconnected"),
      });
    },
    [agentId, client, serverId, t],
  );

  if (!thread || !isOpen) {
    return null;
  }

  return (
    <View
      style={styles.overlay}
      dataSet={CHAT_COLUMN_RAIL_DATASET}
      pointerEvents="box-none"
      testID="side-question-card"
    >
      <View style={styles.card}>
        <SideQuestionCardHeader
          canClear={turnCount > 0 && !hasPending}
          canMinimize={turnCount > 0}
          onClear={handleClear}
          onMinimize={handleMinimize}
          onClose={handleClose}
        />

        {turnCount === 0 && !draftQuote ? (
          <View style={styles.emptyState} testID="side-question-empty">
            <Text style={styles.emptyHintText}>{t("sideQuestion.emptyHint")}</Text>
          </View>
        ) : null}

        {turnCount > 0 ? (
          <ScrollView
            ref={scrollRef}
            style={styles.bodyScroll}
            contentContainerStyle={styles.bodyContent}
            keyboardShouldPersistTaps="handled"
          >
            {thread.turns.map((turn) => (
              <SideQuestionTurnView
                key={turn.id}
                turn={turn}
                onRetry={handleRetry}
                onQuoteToComposer={onQuoteToComposer}
                onForkToBranch={onForkToBranch}
              />
            ))}
          </ScrollView>
        ) : null}

        {draftQuote ? (
          <SideQuestionDraftQuoteBar
            quote={draftQuote}
            withDivider={turnCount > 0}
            onClear={handleClearDraftQuote}
          />
        ) : null}

        <SideQuestionCardFooter
          inputRef={inputRef}
          followUp={followUp}
          hasTurns={turnCount > 0}
          hasPending={hasPending}
          hasDraftQuote={Boolean(draftQuote)}
          onChangeText={setFollowUp}
          onSubmit={handleSendFollowUp}
        />
      </View>
    </View>
  );
});

const SideQuestionTurnView = memo(function SideQuestionTurnView({
  turn,
  onRetry,
  onQuoteToComposer,
  onForkToBranch,
}: {
  turn: SideQuestionTurnEntry;
  onRetry: (turnId: string) => void;
  onQuoteToComposer?: (turn: SideQuestionTurnEntry) => void;
  onForkToBranch?: (turn: SideQuestionTurnEntry) => void;
}) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);

  const handleCopy = useCallback(async () => {
    if (!turn.response) return;
    await writeMarkdownToRichClipboard(turn.response, getDefaultMarkdownClipboardEnvironment());
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  }, [turn.response]);

  const handleQuote = useCallback(() => {
    if (!turn.response || !onQuoteToComposer) return;
    onQuoteToComposer(turn);
  }, [onQuoteToComposer, turn]);

  const handleRetryPress = useCallback(() => {
    onRetry(turn.id);
  }, [onRetry, turn.id]);

  const handleForkPress = useCallback(() => {
    onForkToBranch?.(turn);
  }, [onForkToBranch, turn]);

  const quotedSelectionLabel = useMemo(
    () => (turn.quotedSelection ? resolveSelectionQuoteSourceLabel(turn.quotedSelection, t) : ""),
    [t, turn.quotedSelection],
  );
  const quotedSelectionPreview = useMemo(
    () => (turn.quotedSelection ? stripMarkdownForQuotePreview(turn.quotedSelection.text) : ""),
    [turn.quotedSelection],
  );

  return (
    <View style={styles.turnContainer} testID={`side-question-turn-${turn.id}`}>
      {turn.quotedSelection ? (
        <View style={styles.turnQuoteCard} testID={`side-question-turn-quote-${turn.id}`}>
          <View style={styles.turnQuoteAccentBar} />
          <View style={styles.turnQuoteBody}>
            <View style={styles.draftQuoteHeader}>
              <ThemedQuote size={10} uniProps={mutedColorMapping} />
              <Text style={styles.turnQuoteLabel} numberOfLines={1}>
                {quotedSelectionLabel}
              </Text>
            </View>
            {quotedSelectionPreview ? (
              <Text style={styles.turnQuoteExcerpt} numberOfLines={2}>
                {quotedSelectionPreview}
              </Text>
            ) : null}
          </View>
        </View>
      ) : null}
      <View style={styles.questionRow}>
        <Text style={styles.questionPrefix}>/btw</Text>
        <Text style={styles.questionText} selectable>
          {turn.question}
        </Text>
      </View>

      {turn.status === "pending" ? (
        <View style={styles.pendingRow}>
          <ThemedLoadingSpinner size="small" uniProps={mutedColorMapping} />
          <Text style={styles.pendingText}>{t("sideQuestion.thinking")}</Text>
        </View>
      ) : null}

      {turn.status === "error" ? (
        <View style={styles.errorBox}>
          <Text style={styles.errorText} selectable>
            {turn.error ?? t("sideQuestion.failed")}
          </Text>
          <View style={styles.turnActions}>
            <PressHighlight
              accessibilityRole="button"
              onPress={handleRetryPress}
              style={styles.actionChip}
              testID={`side-question-retry-${turn.id}`}
            >
              <ThemedRotateCw size={12} uniProps={mutedColorMapping} />
              <Text style={styles.actionChipText}>{t("common.actions.retry")}</Text>
            </PressHighlight>
            {onForkToBranch ? (
              <PressHighlight
                accessibilityRole="button"
                onPress={handleForkPress}
                style={styles.actionChip}
                testID={`side-question-fork-${turn.id}`}
              >
                <ThemedGitBranch size={12} uniProps={mutedColorMapping} />
                <Text style={styles.actionChipText}>{t("sideQuestion.askInBranch")}</Text>
              </PressHighlight>
            ) : null}
          </View>
        </View>
      ) : null}

      {turn.status === "done" && turn.response ? (
        <View style={styles.answerBox}>
          <MarkdownRenderer text={turn.response} compact selectable />
          <View style={styles.turnActions}>
            <PressHighlight
              accessibilityRole="button"
              onPress={handleCopy}
              style={styles.actionChip}
              testID={`side-question-copy-${turn.id}`}
            >
              {copied ? (
                <ThemedCheck size={12} uniProps={foregroundColorMapping} />
              ) : (
                <ThemedCopy size={12} uniProps={mutedColorMapping} />
              )}
              <Text style={styles.actionChipText}>
                {copied ? t("message.actions.copied") : t("sideQuestion.copyAnswer")}
              </Text>
            </PressHighlight>
            {onQuoteToComposer ? (
              <PressHighlight
                accessibilityRole="button"
                onPress={handleQuote}
                style={styles.actionChip}
                testID={`side-question-quote-${turn.id}`}
              >
                <ThemedQuote size={12} uniProps={mutedColorMapping} />
                <Text style={styles.actionChipText}>{t("sideQuestion.quoteResult")}</Text>
              </PressHighlight>
            ) : null}
            {onForkToBranch ? (
              <PressHighlight
                accessibilityRole="button"
                onPress={handleForkPress}
                style={styles.actionChip}
                testID={`side-question-fork-${turn.id}`}
              >
                <ThemedGitBranch size={12} uniProps={mutedColorMapping} />
                <Text style={styles.actionChipText}>{t("sideQuestion.continueInBranch")}</Text>
              </PressHighlight>
            ) : null}
          </View>
        </View>
      ) : null}
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  overlay: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: {
      xs: COMPOSER_PILL_MIN_HEIGHT + COMPOSER_PILL_CLEARANCE.compact + 8,
      md: COMPOSER_PILL_MIN_HEIGHT + COMPOSER_PILL_CLEARANCE.wide + 10,
    },
    alignItems: "center",
    paddingHorizontal: theme.spacing[4],
    zIndex: 20,
  },
  card: {
    width: "100%",
    maxWidth: theme.contentMaxWidth,
    borderRadius: theme.borderRadius["2xl"],
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.borderAccent,
    backgroundColor: theme.colors.surface1,
    overflow: "hidden",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    borderBottomWidth: theme.borderWidth[1],
    borderBottomColor: theme.colors.border,
    backgroundColor: theme.colors.surface2,
  },
  headerLeft: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    flexShrink: 1,
    minWidth: 0,
  },
  badge: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: 2,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface1,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.borderAccent,
    flexShrink: 0,
  },
  badgeText: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
    color: theme.colors.foreground,
  },
  subtitle: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
    flexShrink: 1,
  },
  headerActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    flexShrink: 0,
  },
  iconButton: {
    width: 26,
    height: 26,
    borderRadius: theme.borderRadius.md,
    alignItems: "center",
    justifyContent: "center",
  },
  tooltipText: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.popoverForeground,
  },
  emptyState: {
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[3],
  },
  emptyHintText: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  bodyScroll: {
    maxHeight: 280,
  },
  bodyContent: {
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[3],
    gap: theme.spacing[3],
  },
  turnContainer: {
    gap: theme.spacing[2],
  },
  turnQuoteCard: {
    flexDirection: "row",
    alignItems: "stretch",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1.5],
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface2,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
  },
  turnQuoteAccentBar: {
    width: 2,
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.accent,
  },
  turnQuoteBody: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  turnQuoteLabel: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  turnQuoteExcerpt: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  draftQuoteContainer: {
    paddingHorizontal: theme.spacing[3],
    paddingTop: theme.spacing[2],
  },
  draftQuoteContainerWithDivider: {
    borderTopWidth: theme.borderWidth[1],
    borderTopColor: theme.colors.border,
  },
  draftQuoteCard: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1.5],
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface2,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
  },
  draftQuoteAccentBar: {
    width: 3,
    alignSelf: "stretch",
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.accent,
  },
  draftQuoteBody: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  draftQuoteHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
  },
  draftQuoteLabel: {
    flex: 1,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foregroundMuted,
  },
  draftQuoteExcerpt: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
  },
  draftQuoteRemoveButton: {
    width: 22,
    height: 22,
    borderRadius: theme.borderRadius.md,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  questionRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing[1.5],
  },
  questionPrefix: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
    color: theme.colors.foregroundMuted,
  },
  questionText: {
    flex: 1,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foreground,
  },
  pendingRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingVertical: theme.spacing[1],
  },
  pendingText: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  errorBox: {
    gap: theme.spacing[2],
    padding: theme.spacing[3],
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface2,
  },
  errorText: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.destructive,
  },
  answerBox: {
    gap: theme.spacing[2],
  },
  turnActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[1.5],
  },
  actionChip: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    borderRadius: theme.borderRadius.full,
    backgroundColor: theme.colors.surface2,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.border,
  },
  actionChipText: {
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  footer: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    borderTopWidth: theme.borderWidth[1],
    borderTopColor: theme.colors.border,
  },
  footerWithDraftQuote: {
    borderTopWidth: 0,
  },
  followUpInput: {
    flex: 1,
    minHeight: 30,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foreground,
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface2,
  },
  sendButton: {
    width: 28,
    height: 28,
    borderRadius: theme.borderRadius.full,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colors.surface2,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.borderAccent,
  },
  sendButtonDisabled: {
    opacity: theme.opacity[50],
  },
}));
