import { memo, useCallback, useMemo, useState, type ReactNode } from "react";
import { View } from "react-native";
import MessageSquareQuote from "lucide-react-native/icons/message-square-quote";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import { selectDraftQuotes, useChatQuoteStore } from "@/chat-quotes";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useIsCompactFormFactor } from "@/constants/layout";
import { isNative } from "@/constants/platform";
import { buildDraftStoreKey } from "@/stores/draft-keys";
import type { Theme } from "@/styles/theme";

const ThemedQuoteIcon = withUnistyles(MessageSquareQuote);
const mutedIconMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const accentIconMapping = (theme: Theme) => ({ color: theme.colors.accent });

export interface CardAnnotationContext {
  draftKey: string;
  cardKey: string;
  cardTitle?: string;
}

export function buildCardAnnotationContext(params: {
  serverId: string;
  agentId: string;
  cardKey: string;
  cardTitle?: string;
  interactive: boolean;
}): CardAnnotationContext | null {
  if (!params.interactive || !params.serverId || !params.agentId) return null;
  return {
    draftKey: buildDraftStoreKey({ serverId: params.serverId, agentId: params.agentId }),
    cardKey: params.cardKey,
    cardTitle: params.cardTitle,
  };
}

export function formatCardAnnotationExcerpt(
  cardTitle: string | undefined,
  summary: string,
): string {
  const cleanSummary = summary.replace(/\s+/g, " ").trim().slice(0, 320);
  const cleanTitle = cardTitle?.replace(/\s+/g, " ").trim().slice(0, 80);
  if (!cleanTitle) return cleanSummary;
  return `[${cleanTitle}] ${cleanSummary}`;
}

export const CardAnnotateButton = memo(function CardAnnotateButton({
  draftKey,
  sourceItemId,
  excerpt,
  hovered,
  testID,
}: {
  draftKey: string;
  sourceItemId: string;
  excerpt: string;
  hovered: boolean;
  testID?: string;
}) {
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  const quotes = useChatQuoteStore((state) => selectDraftQuotes(state, draftKey));
  const existing = useMemo(
    () => quotes.find((entry) => entry.comment && entry.sourceItemId === sourceItemId) ?? null,
    [quotes, sourceItemId],
  );
  const isAnnotated = existing !== null;
  const visible = isAnnotated || hovered || isNative || isCompact;

  const handlePress = useCallback(() => {
    const store = useChatQuoteStore.getState();
    if (existing) {
      store.setEditingQuoteId({ draftKey, id: existing.id });
      return;
    }
    store.addComment({
      draftKey,
      text: excerpt,
      role: "assistant",
      sourceItemId,
    });
  }, [draftKey, excerpt, existing, sourceItemId]);

  const slotStyle = useMemo(() => [styles.slot, !visible && styles.slotHidden], [visible]);
  const buttonStyle = useMemo(
    () => [styles.button, isAnnotated && styles.buttonAnnotated],
    [isAnnotated],
  );

  return (
    <View style={slotStyle}>
      <PressHighlight
        accessibilityRole="button"
        accessibilityLabel={
          isAnnotated ? t("interactiveCards.editAnnotation") : t("interactiveCards.annotateItem")
        }
        onPress={handlePress}
        testID={testID}
        style={buttonStyle}
        highlightStyle={styles.buttonHighlighted}
      >
        <ThemedQuoteIcon size={13} uniProps={isAnnotated ? accentIconMapping : mutedIconMapping} />
      </PressHighlight>
    </View>
  );
});

/**
 * Canonical hover wrapper following docs/hover.md: tracks pointer enter/leave on a plain View
 * so descendant Pressables never fight over hover state or shift row geometry.
 */
export const CardHoverableRow = memo(function CardHoverableRow({
  children,
}: {
  children: (hovered: boolean) => ReactNode;
}) {
  const [hovered, setHovered] = useState(false);
  const handleEnter = useCallback(() => setHovered(true), []);
  const handleLeave = useCallback(() => setHovered(false), []);

  return (
    <View style={styles.hoverContainer} onPointerEnter={handleEnter} onPointerLeave={handleLeave}>
      {children(hovered)}
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  hoverContainer: {
    position: "relative",
  },
  slot: {
    width: 26,
    height: 26,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    pointerEvents: "auto",
  },
  slotHidden: {
    opacity: 0,
    pointerEvents: "none",
  },
  button: {
    width: 24,
    height: 24,
    borderRadius: theme.borderRadius.md,
    alignItems: "center",
    justifyContent: "center",
  },
  buttonAnnotated: {
    backgroundColor: theme.colors.surface2,
  },
  buttonHighlighted: {
    backgroundColor: theme.colors.interactionHighlight,
  },
}));
