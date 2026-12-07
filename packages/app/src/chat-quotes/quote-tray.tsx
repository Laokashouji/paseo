import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from "react";
import { useTranslation } from "react-i18next";
import { ScrollView, Text, View } from "react-native";
import MessageSquareQuote from "lucide-react-native/icons/message-square-quote";
import Quote from "lucide-react-native/icons/quote";
import X from "lucide-react-native/icons/x";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { PressHighlight } from "@/components/ui/press-highlight";
import { isWeb } from "@/constants/platform";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import { QuoteCommentInput } from "./comment-input";
import { formatQuoteClock, stripMarkdownForQuotePreview } from "./format";
import { selectDraftQuotes, selectEditingQuoteId, useChatQuoteStore } from "./store";
import { MAX_COMMENT_CHARS, type DraftQuote } from "./types";

const ThemedQuoteIcon = withUnistyles(Quote);
const ThemedCommentIcon = withUnistyles(MessageSquareQuote);
const ThemedCloseIcon = withUnistyles(X);

const mutedIconMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });

const TRAY_MAX_HEIGHT = 196;

function resolveQuoteAuthor(
  quote: DraftQuote,
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  const explicit = quote.from?.trim();
  if (explicit) return explicit;
  if (quote.role === "assistant") return t("chatQuotes.roles.assistant");
  if (quote.role === "user") return t("chatQuotes.roles.user");
  return "";
}

function resolveSourceLabel(
  quote: DraftQuote,
  t: (key: string, options?: Record<string, unknown>) => string,
): string {
  const author = resolveQuoteAuthor(quote, t);
  const clock = formatQuoteClock(quote.ts);
  const head = author ? t("chatQuotes.quotingFrom", { name: author }) : t("chatQuotes.quoting");
  return clock ? `${head} · ${clock}` : head;
}

interface QuoteCardRowProps {
  quote: DraftQuote;
  onRemove: (id: string) => void;
}

const QuoteCardRow = memo(function QuoteCardRow({ quote, onRemove }: QuoteCardRowProps) {
  const { t } = useTranslation();
  const sourceLabel = useMemo(() => resolveSourceLabel(quote, t), [quote, t]);
  const summary = useMemo(() => stripMarkdownForQuotePreview(quote.text), [quote.text]);
  const handleRemove = useCallback(() => onRemove(quote.id), [onRemove, quote.id]);

  return (
    <View style={styles.card} testID="composer-quote-item">
      <View style={styles.quoteAccentBar} />
      <View style={styles.cardBody}>
        <View style={styles.cardHeader}>
          <ThemedQuoteIcon size={12} uniProps={mutedIconMapping} />
          <Text style={styles.headerText} numberOfLines={1}>
            {sourceLabel}
          </Text>
        </View>
        {summary ? (
          <Text style={styles.excerptText} numberOfLines={2}>
            {summary}
          </Text>
        ) : null}
      </View>
      <PressHighlight
        onPress={handleRemove}
        accessibilityRole="button"
        accessibilityLabel={t("chatQuotes.removeQuote")}
        hitSlop={6}
        style={styles.removeButton}
        testID={`composer-quote-remove-${quote.id}`}
      >
        <ThemedCloseIcon size={ICON_SIZE.xs} uniProps={mutedIconMapping} />
      </PressHighlight>
    </View>
  );
});

interface CommentCardRowProps {
  draftKey: string;
  quote: DraftQuote;
  commentNumber: number;
  editing: boolean;
  onBeginEdit: (id: string) => void;
  onRemove: (id: string) => void;
  onRequestComposerFocus?: () => void;
}

const CommentCardRow = memo(function CommentCardRow({
  draftKey,
  quote,
  commentNumber,
  editing,
  onBeginEdit,
  onRemove,
  onRequestComposerFocus,
}: CommentCardRowProps) {
  const { t } = useTranslation();
  const updateCommentBody = useChatQuoteStore((state) => state.updateCommentBody);
  const finishCommentEdit = useChatQuoteStore((state) => state.finishCommentEdit);

  const commentBody = quote.comment?.body ?? "";
  const excerpt = useMemo(() => stripMarkdownForQuotePreview(quote.text), [quote.text]);
  const clock = useMemo(() => formatQuoteClock(quote.ts), [quote.ts]);
  const authorLabel = useMemo(() => {
    if (quote.from?.trim()) return quote.from.trim();
    if (quote.role === "assistant") return t("chatQuotes.roles.assistant");
    if (quote.role === "user") return t("chatQuotes.roles.user");
    return "";
  }, [quote.from, quote.role, t]);
  const metaSuffix = useMemo(
    () => [authorLabel, clock].filter(Boolean).join(" · "),
    [authorLabel, clock],
  );

  const handleChangeText = useCallback(
    (nextBody: string) => {
      updateCommentBody({ draftKey, id: quote.id, body: nextBody });
    },
    [draftKey, quote.id, updateCommentBody],
  );

  const handleCommit = useCallback(() => {
    finishCommentEdit({ draftKey, id: quote.id, cancel: false });
    onRequestComposerFocus?.();
  }, [draftKey, finishCommentEdit, onRequestComposerFocus, quote.id]);

  const handleCancel = useCallback(() => {
    finishCommentEdit({ draftKey, id: quote.id, cancel: true });
    onRequestComposerFocus?.();
  }, [draftKey, finishCommentEdit, onRequestComposerFocus, quote.id]);

  const handleBeginEdit = useCallback(() => {
    onBeginEdit(quote.id);
  }, [onBeginEdit, quote.id]);

  const handleRemove = useCallback(() => onRemove(quote.id), [onRemove, quote.id]);

  return (
    <View style={styles.card} testID="composer-comment-item">
      <View style={styles.commentAccentBar} />
      <View style={styles.cardBody}>
        <View style={styles.cardHeader}>
          <View style={styles.commentBadge}>
            <Text style={styles.commentBadgeText}>{commentNumber}</Text>
          </View>
          <ThemedCommentIcon size={12} uniProps={mutedIconMapping} />
          <Text style={styles.headerText} numberOfLines={1}>
            {t("chatQuotes.commentNumber", { n: commentNumber })}
            {metaSuffix ? ` · ${metaSuffix}` : ""}
          </Text>
        </View>
        {excerpt ? (
          <View style={styles.commentExcerptBox}>
            <Text style={styles.commentExcerptText} numberOfLines={2}>
              {excerpt}
            </Text>
          </View>
        ) : null}
        {editing ? (
          <View style={styles.commentEditorWrap}>
            <QuoteCommentInput
              value={commentBody}
              placeholder={t("chatQuotes.commentPlaceholder")}
              accessibilityLabel={t("chatQuotes.commentInputLabel", { n: commentNumber })}
              testID={`composer-comment-input-${commentNumber}`}
              onChangeText={handleChangeText}
              onCommit={handleCommit}
              onCancel={handleCancel}
            />
            <View style={styles.commentEditorFooter}>
              <Text style={styles.commentHintText} numberOfLines={1}>
                {t("chatQuotes.commentHint")}
              </Text>
              {commentBody.length > MAX_COMMENT_CHARS * 0.8 ? (
                <Text style={styles.commentCounterText}>
                  {t("chatQuotes.commentCounter", {
                    count: commentBody.length,
                    max: MAX_COMMENT_CHARS,
                  })}
                </Text>
              ) : null}
            </View>
          </View>
        ) : (
          <PressHighlight
            onPress={handleBeginEdit}
            accessibilityRole="button"
            accessibilityLabel={t("chatQuotes.editComment", { n: commentNumber })}
            style={styles.commentBodyPreviewButton}
            testID={`composer-comment-preview-${commentNumber}`}
          >
            <Text
              style={
                commentBody.trim().length > 0
                  ? styles.commentBodyPreviewText
                  : styles.commentBodyPlaceholderText
              }
              numberOfLines={3}
            >
              {commentBody.trim().length > 0 ? commentBody : t("chatQuotes.commentPlaceholder")}
            </Text>
          </PressHighlight>
        )}
      </View>
      <PressHighlight
        onPress={handleRemove}
        accessibilityRole="button"
        accessibilityLabel={t("chatQuotes.removeComment")}
        hitSlop={6}
        style={styles.removeButton}
        testID={`composer-quote-remove-${quote.id}`}
      >
        <ThemedCloseIcon size={ICON_SIZE.xs} uniProps={mutedIconMapping} />
      </PressHighlight>
    </View>
  );
});

export interface ChatQuoteTrayProps {
  draftKey: string;
  onRequestComposerFocus?: () => void;
}

interface QuoteListSnapshot {
  draftKey: string;
  ids: ReadonlySet<string>;
}

interface TrailingQuoteCheckInput {
  previous: QuoteListSnapshot;
  draftKey: string;
  quotes: readonly DraftQuote[];
}

function buildQuoteListSnapshot(
  draftKey: string,
  quotes: readonly DraftQuote[],
): QuoteListSnapshot {
  return {
    draftKey,
    ids: new Set(quotes.map((quote) => quote.id)),
  };
}

interface ScrollFramePair {
  first: number | null;
  second: number | null;
}

interface ScrollSettleSchedule {
  frames: ScrollFramePair;
  onFrame: () => boolean;
  onSettled: () => void;
}

function scheduleScrollSettleFrames({ frames, onFrame, onSettled }: ScrollSettleSchedule): void {
  frames.first = requestAnimationFrame(() => {
    frames.first = null;
    if (!onFrame()) return;
    frames.second = requestAnimationFrame(() => {
      frames.second = null;
      onSettled();
    });
  });
}

function hasNewTrailingQuote({ previous, draftKey, quotes }: TrailingQuoteCheckInput): boolean {
  if (previous.draftKey !== draftKey || quotes.length === 0) {
    return false;
  }
  const latestQuote = quotes[quotes.length - 1];
  return !previous.ids.has(latestQuote.id);
}

/**
 * Bounded, vertically scrollable stack of queued message quotes and selection comments
 * rendered directly above the composer input.
 */
export const ChatQuoteTray = memo(function ChatQuoteTray({
  draftKey,
  onRequestComposerFocus,
}: ChatQuoteTrayProps) {
  const { t } = useTranslation();
  const quotes = useChatQuoteStore((state) => selectDraftQuotes(state, draftKey));
  const editingQuoteId = useChatQuoteStore((state) => selectEditingQuoteId(state, draftKey));
  const setEditingQuoteId = useChatQuoteStore((state) => state.setEditingQuoteId);
  const removeQuote = useChatQuoteStore((state) => state.removeQuote);
  const scrollViewRef = useRef<ScrollView>(null);
  const previousQuotesRef = useRef<QuoteListSnapshot | null>(null);
  const pendingScrollQuoteIdRef = useRef<string | null>(null);
  const scrollFramesRef = useRef<ScrollFramePair>({
    first: null,
    second: null,
  });

  const cancelScrollFrames = useCallback(() => {
    const { first, second } = scrollFramesRef.current;
    if (first !== null) {
      cancelAnimationFrame(first);
      scrollFramesRef.current.first = null;
    }
    if (second !== null) {
      cancelAnimationFrame(second);
      scrollFramesRef.current.second = null;
    }
  }, []);

  const clearPendingScroll = useCallback(() => {
    pendingScrollQuoteIdRef.current = null;
    cancelScrollFrames();
  }, [cancelScrollFrames]);

  const scrollToLatest = useCallback(() => {
    scrollViewRef.current?.scrollToEnd({ animated: false });
  }, []);

  const handleRemove = useCallback(
    (id: string) => {
      removeQuote({ draftKey, id });
    },
    [draftKey, removeQuote],
  );

  const handleBeginEdit = useCallback(
    (id: string) => {
      clearPendingScroll();
      setEditingQuoteId({ draftKey, id });
    },
    [clearPendingScroll, draftKey, setEditingQuoteId],
  );

  const handleContentSizeChange = useCallback(() => {
    if (pendingScrollQuoteIdRef.current === null) return;
    clearPendingScroll();
    scrollToLatest();
  }, [clearPendingScroll, scrollToLatest]);

  const handleScrollBeginDrag = useCallback(() => {
    clearPendingScroll();
  }, [clearPendingScroll]);

  useEffect(() => clearPendingScroll, [clearPendingScroll]);

  useLayoutEffect(() => {
    const previous = previousQuotesRef.current;
    previousQuotesRef.current = buildQuoteListSnapshot(draftKey, quotes);

    if (previous === null) {
      return;
    }

    const latestQuoteId = quotes.length > 0 ? quotes[quotes.length - 1].id : null;
    const didAppendQuote = hasNewTrailingQuote({ previous, draftKey, quotes });
    if (!didAppendQuote) {
      const lostPendingTarget =
        previous.draftKey !== draftKey ||
        latestQuoteId === null ||
        pendingScrollQuoteIdRef.current !== latestQuoteId;
      if (lostPendingTarget) {
        clearPendingScroll();
      }
      return;
    }

    // Hold the pending target across two frames so async native layout (onContentSizeChange)
    // still catches it while same-height replacements at MAX_QUOTE_STACK_ITEMS cannot leak.
    cancelScrollFrames();
    pendingScrollQuoteIdRef.current = latestQuoteId;
    scrollToLatest();

    scheduleScrollSettleFrames({
      frames: scrollFramesRef.current,
      onFrame: () => {
        if (pendingScrollQuoteIdRef.current !== latestQuoteId) return false;
        scrollToLatest();
        return true;
      },
      onSettled: () => {
        if (pendingScrollQuoteIdRef.current === latestQuoteId) {
          pendingScrollQuoteIdRef.current = null;
        }
      },
    });
  }, [cancelScrollFrames, clearPendingScroll, draftKey, quotes, scrollToLatest]);

  if (quotes.length === 0) {
    return null;
  }

  let commentCounter = 0;

  return (
    <View
      style={styles.trayContainer}
      testID="composer-quote-tray"
      accessibilityLabel={t("chatQuotes.trayLabel")}
    >
      <ScrollView
        ref={scrollViewRef}
        style={styles.scrollView}
        contentContainerStyle={styles.scrollContent}
        onContentSizeChange={handleContentSizeChange}
        onScrollBeginDrag={handleScrollBeginDrag}
        nestedScrollEnabled
        keyboardShouldPersistTaps="handled"
        showsVerticalScrollIndicator
        testID="composer-quote-tray-scroll"
      >
        {quotes.map((quote) => {
          if (quote.comment) {
            commentCounter += 1;
            return (
              <CommentCardRow
                key={quote.id}
                draftKey={draftKey}
                quote={quote}
                commentNumber={commentCounter}
                editing={editingQuoteId === quote.id}
                onBeginEdit={handleBeginEdit}
                onRemove={handleRemove}
                onRequestComposerFocus={onRequestComposerFocus}
              />
            );
          }
          return <QuoteCardRow key={quote.id} quote={quote} onRemove={handleRemove} />;
        })}
      </ScrollView>
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  trayContainer: {
    width: "100%",
    marginBottom: theme.spacing[2],
    maxHeight: TRAY_MAX_HEIGHT,
    minWidth: 0,
  },
  scrollView: {
    maxHeight: TRAY_MAX_HEIGHT,
    ...(isWeb
      ? ({
          overscrollBehavior: "contain",
        } as Record<string, string>)
      : {}),
  },
  scrollContent: {
    gap: theme.spacing[1.5],
    paddingVertical: 1,
  },
  card: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing[2],
    backgroundColor: theme.colors.surface2,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    paddingVertical: theme.spacing[1.5],
    paddingLeft: theme.spacing[2],
    paddingRight: theme.spacing[1.5],
    minWidth: 0,
  },
  quoteAccentBar: {
    width: 3,
    alignSelf: "stretch",
    borderRadius: 2,
    backgroundColor: theme.colors.foregroundExtraMuted,
    flexShrink: 0,
  },
  commentAccentBar: {
    width: 3,
    alignSelf: "stretch",
    borderRadius: 2,
    backgroundColor: theme.colors.accent,
    flexShrink: 0,
  },
  cardBody: {
    flex: 1,
    minWidth: 0,
    gap: theme.spacing[1],
  },
  cardHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1.5],
    minWidth: 0,
  },
  headerText: {
    flex: 1,
    minWidth: 0,
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foregroundMuted,
  },
  excerptText: {
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.sm,
    lineHeight: Math.round(theme.fontSize.sm * 1.5),
    color: theme.colors.foreground,
    ...(isWeb ? { overflowWrap: "anywhere" as const } : {}),
  },
  commentBadge: {
    minWidth: 16,
    height: 16,
    paddingHorizontal: 4,
    borderRadius: 8,
    backgroundColor: theme.colors.accent,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  commentBadgeText: {
    color: "#ffffff",
    fontFamily: theme.fontFamily.ui,
    fontSize: Math.max(10, theme.fontSize.sm - 2),
    fontWeight: theme.fontWeight.semibold,
    lineHeight: Math.max(12, theme.fontSize.sm),
  },
  commentExcerptBox: {
    backgroundColor: theme.colors.surface1,
    borderRadius: theme.borderRadius.sm,
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
    minWidth: 0,
  },
  commentExcerptText: {
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.sm,
    lineHeight: Math.round(theme.fontSize.sm * 1.45),
    color: theme.colors.foregroundMuted,
    ...(isWeb ? { overflowWrap: "anywhere" as const } : {}),
  },
  commentEditorWrap: {
    gap: 4,
    minWidth: 0,
  },
  commentEditorFooter: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[2],
  },
  commentHintText: {
    flex: 1,
    minWidth: 0,
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  commentCounterText: {
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  commentBodyPreviewButton: {
    borderRadius: theme.borderRadius.sm,
    paddingVertical: 2,
    paddingHorizontal: 2,
    minWidth: 0,
  },
  commentBodyPreviewText: {
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.sm,
    lineHeight: Math.round(theme.fontSize.sm * 1.5),
    color: theme.colors.foreground,
    ...(isWeb ? { overflowWrap: "anywhere" as const } : {}),
  },
  commentBodyPlaceholderText: {
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.sm,
    lineHeight: Math.round(theme.fontSize.sm * 1.5),
    color: theme.colors.foregroundMuted,
    fontStyle: "italic",
  },
  removeButton: {
    width: 24,
    height: 24,
    borderRadius: 12,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
}));
