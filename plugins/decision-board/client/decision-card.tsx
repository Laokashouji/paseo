import type { PluginTheme } from "@getpaseo/plugin";
import { useRpc, type PluginChatDockedItemProps } from "@getpaseo/plugin/client";
import {
  ExternalLink,
  Icon,
  Markdown,
  ScrollView,
  TextInput,
  useToast,
} from "@getpaseo/plugin/client/ui";
import { memo, useCallback, useMemo, useState, type ReactElement } from "react";
import { Pressable, Text, useWindowDimensions, View } from "react-native";
import { dismissDecisionsRpc, submitDecisionsRpc } from "../shared/rpc.js";
import {
  DECISION_CUSTOM_OPTION_VALUE,
  isSafeDecisionUrl,
  type DecisionBoardSnapshot,
  type DecisionItem,
  type DecisionLink,
  type DecisionOption,
  type DecisionSelectionInput,
} from "../shared/schema.js";
import {
  applySubmittedCleanup,
  clearDecisionDrafts,
  isDecisionDraftReady,
  markDecisionItemsStale,
  prefillRecommendedDrafts,
  publishDecisionSnapshot,
  resolveChosenLabel,
  selectDecisionOption,
  setDecisionCardExpanded,
  setDecisionCustomText,
  setDecisionNote,
  setDecisionNoteOpen,
  setDecisionSubmitting,
  toggleDecisionItemExpanded,
  useAgentDecisionState,
  type DecisionDraft,
} from "./decision-store.js";
import { createDecisionCardStyles, type DecisionCardStyles } from "./styles.js";
import { formatDecisionTime, readableAccentColor, runningDotColor } from "./theme.js";

const EMPTY_ITEMS: readonly DecisionItem[] = [];

function resolveDotColor(snapshot: DecisionBoardSnapshot, theme: PluginTheme): string {
  if (snapshot.urgentCount > 0) return theme.colors.statusDanger;
  if (snapshot.pendingCount > 0) return theme.colors.statusWarning;
  return runningDotColor(theme);
}

function resolveCollapsedPreview(
  pendingItems: readonly DecisionItem[],
  submittedItems: readonly DecisionItem[],
): string {
  const top = pendingItems[0];
  if (pendingItems.length > 1 && top) return `${top.title} 等 ${pendingItems.length} 项`;
  if (pendingItems.length === 1 && top) return top.title;
  return `${submittedItems.length} 项已提交，执行中…`;
}

function resolveSubmitLabel(submitting: boolean, readyCount: number): string {
  if (submitting) return "提交中…";
  if (readyCount > 0) return `提交已选 (${readyCount})`;
  return "提交已选";
}

const OptionRowView = memo(function OptionRowView({
  option,
  index,
  isFirst,
  selected,
  disabled,
  theme,
  styles,
  onSelect,
}: {
  option: DecisionOption;
  index: number;
  isFirst: boolean;
  selected: boolean;
  disabled: boolean;
  theme: PluginTheme;
  styles: DecisionCardStyles;
  onSelect: (value: string) => void;
}): ReactElement {
  const handlePress = useCallback(() => onSelect(option.value), [onSelect, option.value]);
  const accentText = readableAccentColor(theme);
  const a11yState = useMemo(() => ({ checked: selected, disabled }), [disabled, selected]);
  const resolveStyle = useCallback(
    ({ pressed }: { pressed: boolean }) => [
      styles.optionRow,
      isFirst ? styles.optionRowFirst : null,
      selected ? styles.optionRowSelected : null,
      pressed && !selected ? styles.barPressed : null,
    ],
    [
      isFirst,
      selected,
      styles.barPressed,
      styles.optionRow,
      styles.optionRowFirst,
      styles.optionRowSelected,
    ],
  );

  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={a11yState}
      disabled={disabled}
      onPress={handlePress}
      style={resolveStyle}
      testID={`decision-option-${option.value}`}
    >
      <Text style={selected ? styles.optIndexSelected : styles.optIndex}>{index + 1}.</Text>
      <View style={styles.optBody}>
        <View style={styles.optLabelRow}>
          <Text style={styles.optLabel}>{option.label}</Text>
          {option.recommended ? (
            <View style={styles.tagAccent}>
              <Text style={styles.tagAccentText}>推荐</Text>
            </View>
          ) : null}
        </View>
        {option.description ? <Text style={styles.optDesc}>{option.description}</Text> : null}
      </View>
      <View style={styles.optCheck}>
        {selected ? <Icon name="Check" size={14} color={accentText} /> : null}
      </View>
    </Pressable>
  );
});

const CustomOptionRow = memo(function CustomOptionRow({
  itemId,
  optionNumber,
  selected,
  customText,
  disabled,
  theme,
  styles,
  onSelectCustom,
  onChangeText,
}: {
  itemId: string;
  optionNumber: number;
  selected: boolean;
  customText: string;
  disabled: boolean;
  theme: PluginTheme;
  styles: DecisionCardStyles;
  onSelectCustom: () => void;
  onChangeText: (text: string) => void;
}): ReactElement {
  const accentText = readableAccentColor(theme);
  const a11yState = useMemo(() => ({ checked: selected, disabled }), [disabled, selected]);
  const resolveStyle = useCallback(
    ({ pressed }: { pressed: boolean }) => [
      styles.optionRow,
      selected ? styles.optionRowSelected : null,
      pressed && !selected ? styles.barPressed : null,
    ],
    [selected, styles.barPressed, styles.optionRow, styles.optionRowSelected],
  );

  return (
    <>
      <Pressable
        accessibilityRole="radio"
        accessibilityState={a11yState}
        disabled={disabled}
        onPress={onSelectCustom}
        style={resolveStyle}
        testID={`decision-option-custom-${itemId}`}
      >
        <Text style={selected ? styles.optIndexSelected : styles.optIndex}>{optionNumber}.</Text>
        <View style={styles.optBody}>
          <Text style={styles.optLabel}>其他（自定义指令）</Text>
        </View>
        <View style={styles.optCheck}>
          {selected ? <Icon name="Check" size={14} color={accentText} /> : null}
        </View>
      </Pressable>
      {selected ? (
        <View style={styles.customInputWrap}>
          <TextInput
            value={customText}
            editable={!disabled}
            onChangeText={onChangeText}
            placeholder="输入你的决定或具体要求…"
            placeholderTextColor={theme.colors.foregroundMuted}
            style={styles.textInput}
            testID={`decision-custom-input-${itemId}`}
          />
        </View>
      ) : null}
    </>
  );
});

const DecisionDetailBox = memo(function DecisionDetailBox({
  detail,
  links,
  theme,
  styles,
}: {
  detail: string;
  links: readonly DecisionLink[];
  theme: PluginTheme;
  styles: DecisionCardStyles;
}): ReactElement | null {
  const safeLinks = useMemo(() => links.filter((link) => isSafeDecisionUrl(link.url)), [links]);
  const trimmedDetail = detail.trim();
  if (!trimmedDetail && safeLinks.length === 0) return null;
  const accentText = readableAccentColor(theme);

  return (
    <View style={styles.detailBox}>
      {trimmedDetail ? <Markdown>{trimmedDetail}</Markdown> : null}
      {safeLinks.length > 0 ? (
        <View style={styles.linksRow}>
          {safeLinks.map((link) => (
            <ExternalLink key={`${link.label}:${link.url}`} href={link.url}>
              <View style={styles.linkChip}>
                <Text style={styles.linkText}>{link.label}</Text>
                <Icon name="ArrowUpRight" size={12} color={accentText} />
              </View>
            </ExternalLink>
          ))}
        </View>
      ) : null}
    </View>
  );
});

const DecisionNoteSection = memo(function DecisionNoteSection({
  itemId,
  note,
  noteOpen,
  disabled,
  theme,
  styles,
  onOpenNote,
  onChangeNote,
}: {
  itemId: string;
  note: string;
  noteOpen: boolean;
  disabled: boolean;
  theme: PluginTheme;
  styles: DecisionCardStyles;
  onOpenNote: () => void;
  onChangeNote: (text: string) => void;
}): ReactElement {
  if (noteOpen) {
    return (
      <TextInput
        value={note}
        editable={!disabled}
        onChangeText={onChangeNote}
        placeholder="补充备注（可选，会随该项决定一并发给 Agent）"
        placeholderTextColor={theme.colors.foregroundMuted}
        style={styles.textInput}
        testID={`decision-note-input-${itemId}`}
      />
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onOpenNote}
      style={styles.noteTrigger}
      testID={`decision-note-trigger-${itemId}`}
    >
      <Text style={styles.noteTriggerText}>+ 添加补充备注</Text>
    </Pressable>
  );
});

const DecisionItemBody = memo(function DecisionItemBody({
  agentId,
  item,
  draft,
  submitting,
  dismissing,
  onDismissItem,
  theme,
  styles,
}: {
  agentId: string;
  item: DecisionItem;
  draft: DecisionDraft | undefined;
  submitting: boolean;
  dismissing: boolean;
  onDismissItem: (itemId: string) => void;
  theme: PluginTheme;
  styles: DecisionCardStyles;
}): ReactElement {
  const handleSelectOption = useCallback(
    (value: string) => {
      if (submitting) return;
      selectDecisionOption(agentId, item, value);
    },
    [agentId, item, submitting],
  );
  const handleSelectCustom = useCallback(() => {
    if (submitting) return;
    selectDecisionOption(agentId, item, DECISION_CUSTOM_OPTION_VALUE);
  }, [agentId, item, submitting]);
  const handleCustomTextChange = useCallback(
    (text: string) => setDecisionCustomText(agentId, item, text),
    [agentId, item],
  );
  const handleOpenNote = useCallback(
    () => setDecisionNoteOpen(agentId, item.id, true),
    [agentId, item.id],
  );
  const handleNoteChange = useCallback(
    (text: string) => setDecisionNote(agentId, item.id, text),
    [agentId, item.id],
  );
  const handleDismiss = useCallback(() => {
    if (dismissing) return;
    onDismissItem(item.id);
  }, [dismissing, item.id, onDismissItem]);
  const resolveDismissStyle = useCallback(
    ({ pressed }: { pressed: boolean }) => [
      styles.dismissBtn,
      dismissing ? styles.dismissBtnDisabled : null,
      pressed && !dismissing ? styles.barPressed : null,
    ],
    [dismissing, styles.barPressed, styles.dismissBtn, styles.dismissBtnDisabled],
  );

  if (item.status === "submitted") {
    return (
      <View style={styles.itemBody} testID={`decision-item-body-${item.id}`}>
        <View style={styles.submittedBox}>
          <View style={styles.submittedBoxInfo}>
            <Text style={styles.submittedBoxText}>
              已提交选择：<Text style={styles.submittedBoxStrong}>{item.submittedChoice}</Text>
              {item.submittedNote ? ` · 备注：${item.submittedNote}` : ""}
            </Text>
            <Text style={styles.submittedBoxWait}>本轮回复完成后自动移除</Text>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`移除决策项 ${item.title}`}
            disabled={dismissing}
            onPress={handleDismiss}
            style={resolveDismissStyle}
            testID={`decision-item-dismiss-${item.id}`}
          >
            <Text style={styles.dismissBtnText}>{dismissing ? "移除中…" : "移除"}</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  const isStale = Boolean(draft?.stale);
  const activeChoice = draft && !draft.stale ? draft.optionValue : null;
  const isCustomSelected = activeChoice === DECISION_CUSTOM_OPTION_VALUE;
  const showNote = Boolean(activeChoice && !isCustomSelected);

  return (
    <View style={styles.itemBody} testID={`decision-item-body-${item.id}`}>
      {isStale ? (
        <View style={styles.staleNotice} testID={`decision-stale-${item.id}`}>
          <Text style={styles.staleNoticeText}>Agent 刚刚更新了此项背景与选项，请重新确认选择</Text>
        </View>
      ) : null}

      <Text style={styles.summaryFull}>{item.summary}</Text>
      <DecisionDetailBox detail={item.detail} links={item.links} theme={theme} styles={styles} />

      <View style={styles.optionsBox}>
        {item.options.map((opt, idx) => (
          <OptionRowView
            key={opt.value}
            option={opt}
            index={idx}
            isFirst={idx === 0}
            selected={activeChoice === opt.value}
            disabled={submitting}
            theme={theme}
            styles={styles}
            onSelect={handleSelectOption}
          />
        ))}
        {item.allowCustom ? (
          <CustomOptionRow
            itemId={item.id}
            optionNumber={item.options.length + 1}
            selected={isCustomSelected}
            customText={draft?.customText ?? ""}
            disabled={submitting}
            theme={theme}
            styles={styles}
            onSelectCustom={handleSelectCustom}
            onChangeText={handleCustomTextChange}
          />
        ) : null}
      </View>

      {showNote ? (
        <DecisionNoteSection
          itemId={item.id}
          note={draft?.note ?? ""}
          noteOpen={Boolean(draft?.noteOpen)}
          disabled={submitting}
          theme={theme}
          styles={styles}
          onOpenNote={handleOpenNote}
          onChangeNote={handleNoteChange}
        />
      ) : null}
    </View>
  );
});

const DecisionRowSubline = memo(function DecisionRowSubline({
  item,
  draft,
  isReady,
  styles,
}: {
  item: DecisionItem;
  draft: DecisionDraft | undefined;
  isReady: boolean;
  styles: DecisionCardStyles;
}): ReactElement {
  if (item.status === "submitted") {
    return (
      <Text numberOfLines={1} style={styles.itemSubline}>
        已提交：{item.submittedChoice ?? "已确认"} · 本轮完成后自动移除
      </Text>
    );
  }
  if (isReady) {
    const noteSuffix = draft?.note.trim() ? `（备注：${draft.note.trim()}）` : "";
    return (
      <Text numberOfLines={1} style={styles.itemSublinePicked}>
        已选：{resolveChosenLabel(item, draft)}
        {noteSuffix}
      </Text>
    );
  }
  return (
    <Text numberOfLines={1} style={styles.itemSubline}>
      {item.summary}
    </Text>
  );
});

const DecisionRowRail = memo(function DecisionRowRail({
  isSubmitted,
  isReady,
  pendingIndex,
  theme,
  styles,
}: {
  isSubmitted: boolean;
  isReady: boolean;
  pendingIndex: number;
  theme: PluginTheme;
  styles: DecisionCardStyles;
}): ReactElement {
  if (isSubmitted) {
    return <Icon name="Clock" size={13} color={runningDotColor(theme)} />;
  }
  if (isReady) {
    return <Icon name="CheckCircle2" size={14} color={readableAccentColor(theme)} />;
  }
  return <Text style={styles.itemRailNumber}>{pendingIndex}</Text>;
});

const DecisionRowView = memo(function DecisionRowView({
  agentId,
  item,
  pendingIndex,
  isFirst,
  isOpen,
  isUpdated,
  draft,
  submitting,
  dismissing,
  onDismissItem,
  compact,
  theme,
  styles,
}: {
  agentId: string;
  item: DecisionItem;
  pendingIndex: number;
  isFirst: boolean;
  isOpen: boolean;
  isUpdated: boolean;
  draft: DecisionDraft | undefined;
  submitting: boolean;
  dismissing: boolean;
  onDismissItem: (itemId: string) => void;
  compact: boolean;
  theme: PluginTheme;
  styles: DecisionCardStyles;
}): ReactElement {
  const isSubmitted = item.status === "submitted";
  const isReady = isDecisionDraftReady(item, draft);
  const showUpdated = !isSubmitted && (isUpdated || Boolean(draft?.stale));
  const timeLabel = useMemo(() => formatDecisionTime(item.updatedAt), [item.updatedAt]);

  const containerStyle = useMemo(
    () => [styles.itemContainer, isFirst ? styles.itemContainerFirst : null],
    [isFirst, styles.itemContainer, styles.itemContainerFirst],
  );
  const handleToggle = useCallback(
    () => toggleDecisionItemExpanded(agentId, item.id),
    [agentId, item.id],
  );
  const resolveHeaderStyle = useCallback(
    ({ pressed }: { pressed: boolean }) => [styles.itemHeader, pressed ? styles.barPressed : null],
    [styles.barPressed, styles.itemHeader],
  );

  return (
    <View style={containerStyle} testID={`decision-item-${item.id}`}>
      <Pressable
        accessibilityRole="button"
        onPress={handleToggle}
        style={resolveHeaderStyle}
        testID={`decision-item-toggle-${item.id}`}
      >
        <View style={styles.itemRail}>
          <DecisionRowRail
            isSubmitted={isSubmitted}
            isReady={isReady}
            pendingIndex={pendingIndex}
            theme={theme}
            styles={styles}
          />
        </View>
        <View style={styles.itemHeadContent}>
          <View style={styles.itemTitleRow}>
            <Text style={isSubmitted ? styles.itemTitleSubmitted : styles.itemTitle}>
              {item.title}
            </Text>
            {item.priority === "urgent" && !isSubmitted ? (
              <View style={styles.tagDanger}>
                <Text style={styles.tagDangerText}>紧急</Text>
              </View>
            ) : null}
            {showUpdated ? (
              <View style={styles.tagWarning}>
                <Text style={styles.tagWarningText}>已更新</Text>
              </View>
            ) : null}
            {isSubmitted ? (
              <View style={styles.tagMuted}>
                <Text style={styles.tagMutedText}>执行中</Text>
              </View>
            ) : null}
          </View>
          {isOpen ? null : (
            <DecisionRowSubline item={item} draft={draft} isReady={isReady} styles={styles} />
          )}
        </View>
        <View style={styles.itemTrailing}>
          {!compact && timeLabel ? <Text style={styles.itemTime}>{timeLabel}</Text> : null}
          <Icon
            name={isOpen ? "ChevronDown" : "ChevronRight"}
            size={14}
            color={theme.colors.foregroundMuted}
          />
        </View>
      </Pressable>

      {isOpen ? (
        <DecisionItemBody
          agentId={agentId}
          item={item}
          draft={draft}
          submitting={submitting}
          dismissing={dismissing}
          onDismissItem={onDismissItem}
          theme={theme}
          styles={styles}
        />
      ) : null}
    </View>
  );
});

const DecisionCollapsedBar = memo(function DecisionCollapsedBar({
  snapshot,
  readyCount,
  preview,
  dotColor,
  compact,
  theme,
  styles,
  onExpand,
}: {
  snapshot: DecisionBoardSnapshot;
  readyCount: number;
  preview: string;
  dotColor: string;
  compact: boolean;
  theme: PluginTheme;
  styles: DecisionCardStyles;
  onExpand: () => void;
}): ReactElement {
  const dotStyle = useMemo(
    () => [styles.dot, { backgroundColor: dotColor }],
    [dotColor, styles.dot],
  );
  const resolveBarStyle = useCallback(
    ({ pressed }: { pressed: boolean }) => [
      styles.collapsedBar,
      pressed ? styles.barPressed : null,
    ],
    [styles.barPressed, styles.collapsedBar],
  );

  return (
    <View style={styles.wrapper} testID="decision-board-collapsed">
      <View style={styles.card}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={`展开待决策卡片，共 ${snapshot.pendingCount} 项`}
          onPress={onExpand}
          style={resolveBarStyle}
          testID="decision-board-expand-btn"
        >
          <View style={styles.titleGroup}>
            <View style={dotStyle} />
            <Text style={styles.heading}>待决策</Text>
            <Text style={styles.countText}>{snapshot.pendingCount}</Text>
            {snapshot.urgentCount > 0 ? (
              <View style={styles.tagDanger}>
                <Text style={styles.tagDangerText}>{snapshot.urgentCount} 紧急</Text>
              </View>
            ) : null}
            {readyCount > 0 ? (
              <View style={styles.tagAccent}>
                <Text style={styles.tagAccentText}>已选 {readyCount}</Text>
              </View>
            ) : null}
            {snapshot.pendingCount === 0 && snapshot.submittedCount > 0 ? (
              <View style={styles.tagMuted}>
                <Text style={styles.tagMutedText}>{snapshot.submittedCount} 执行中</Text>
              </View>
            ) : null}
          </View>
          {compact ? (
            <View style={styles.collapsedSpacer} />
          ) : (
            <Text numberOfLines={1} style={styles.collapsedPreview}>
              {preview}
            </Text>
          )}
          <View style={styles.toggleBtn}>
            <Text style={styles.toggleText}>展开</Text>
            <Icon name="ChevronDown" size={14} color={theme.colors.foregroundMuted} />
          </View>
        </Pressable>
      </View>
    </View>
  );
});

const DecisionCardHeader = memo(function DecisionCardHeader({
  snapshot,
  dotColor,
  theme,
  styles,
  onCollapse,
}: {
  snapshot: DecisionBoardSnapshot;
  dotColor: string;
  theme: PluginTheme;
  styles: DecisionCardStyles;
  onCollapse: () => void;
}): ReactElement {
  const dotStyle = useMemo(
    () => [styles.dot, { backgroundColor: dotColor }],
    [dotColor, styles.dot],
  );
  const resolveToggleStyle = useCallback(
    ({ pressed }: { pressed: boolean }) => [styles.toggleBtn, pressed ? styles.barPressed : null],
    [styles.barPressed, styles.toggleBtn],
  );

  return (
    <View style={styles.header}>
      <View style={styles.headerLeft}>
        <View style={dotStyle} />
        <Text style={styles.heading}>待决策</Text>
        <Text style={styles.countText}>{snapshot.pendingCount}</Text>
        {snapshot.submittedCount > 0 ? (
          <Text style={styles.headerSub}>· {snapshot.submittedCount} 执行中</Text>
        ) : null}
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel="收起待决策卡片"
        onPress={onCollapse}
        style={resolveToggleStyle}
        testID="decision-board-collapse-btn"
      >
        <Text style={styles.toggleText}>收起</Text>
        <Icon name="ChevronUp" size={14} color={theme.colors.foregroundMuted} />
      </Pressable>
    </View>
  );
});

const DecisionCardFooter = memo(function DecisionCardFooter({
  readyCount,
  pendingCount,
  hasAnyRecommended,
  submitting,
  styles,
  onClear,
  onPrefill,
  onSubmit,
}: {
  readyCount: number;
  pendingCount: number;
  hasAnyRecommended: boolean;
  submitting: boolean;
  styles: DecisionCardStyles;
  onClear: () => void;
  onPrefill: () => void;
  onSubmit: () => void;
}): ReactElement {
  const disabled = submitting || readyCount === 0;
  const primaryStyle = useMemo(
    () => [styles.primaryBtn, disabled ? styles.primaryBtnDisabled : null],
    [disabled, styles.primaryBtn, styles.primaryBtnDisabled],
  );
  const resolveGhostStyle = useCallback(
    ({ pressed }: { pressed: boolean }) => [styles.ghostBtn, pressed ? styles.barPressed : null],
    [styles.barPressed, styles.ghostBtn],
  );

  let leftSlot: ReactElement | null = null;
  if (readyCount > 0) {
    leftSlot = (
      <>
        <Text style={styles.footerHint}>
          已选 {readyCount} / {pendingCount} 项
        </Text>
        <Pressable
          accessibilityRole="button"
          disabled={submitting}
          onPress={onClear}
          style={resolveGhostStyle}
          testID="decision-board-clear-btn"
        >
          <Text style={styles.ghostBtnText}>清空</Text>
        </Pressable>
      </>
    );
  } else if (hasAnyRecommended) {
    leftSlot = (
      <Pressable
        accessibilityRole="button"
        disabled={submitting}
        onPress={onPrefill}
        style={resolveGhostStyle}
        testID="decision-board-prefill-btn"
      >
        <Text style={styles.ghostBtnText}>按推荐预选</Text>
      </Pressable>
    );
  }

  return (
    <View style={styles.footer}>
      <View style={styles.footerLeft}>{leftSlot}</View>
      <Pressable
        accessibilityRole="button"
        disabled={disabled}
        onPress={onSubmit}
        style={primaryStyle}
        testID="decision-board-submit-btn"
      >
        <Text style={styles.primaryBtnText}>{resolveSubmitLabel(submitting, readyCount)}</Text>
      </Pressable>
    </View>
  );
});

export function DecisionDockedCard({ agentId, theme, layout }: PluginChatDockedItemProps) {
  const ui = useAgentDecisionState(agentId);
  const submitDecisions = useRpc(submitDecisionsRpc);
  const dismissDecisions = useRpc(dismissDecisionsRpc);
  const [dismissingIds, setDismissingIds] = useState<Readonly<Record<string, true>>>({});
  const toast = useToast();
  const { height: windowHeight } = useWindowDimensions();
  const styles = useMemo(
    () => createDecisionCardStyles(theme, layout.compact),
    [theme, layout.compact],
  );

  const snapshot = ui.snapshot;
  const items = snapshot?.items ?? EMPTY_ITEMS;

  const pendingItems = useMemo(() => items.filter((item) => item.status === "pending"), [items]);
  const submittedItems = useMemo(
    () => items.filter((item) => item.status === "submitted"),
    [items],
  );
  const readyItems = useMemo(
    () => pendingItems.filter((item) => isDecisionDraftReady(item, ui.drafts[item.id])),
    [pendingItems, ui.drafts],
  );
  const hasAnyRecommended = useMemo(
    () => pendingItems.some((item) => item.options.some((opt) => opt.recommended)),
    [pendingItems],
  );

  const handleExpand = useCallback(() => setDecisionCardExpanded(agentId, true), [agentId]);
  const handleCollapse = useCallback(() => setDecisionCardExpanded(agentId, false), [agentId]);
  const handlePrefill = useCallback(() => prefillRecommendedDrafts(agentId), [agentId]);
  const handleClear = useCallback(() => clearDecisionDrafts(agentId), [agentId]);

  const handleDismissItem = useCallback(
    (itemId: string) => {
      if (dismissingIds[itemId]) return;
      const run = async () => {
        setDismissingIds((prev) => ({ ...prev, [itemId]: true }));
        try {
          const res = await dismissDecisions({ agentId, ids: [itemId] });
          publishDecisionSnapshot(res.snapshot);
        } catch (err) {
          toast.error(err instanceof Error ? err.message : String(err));
        } finally {
          setDismissingIds((prev) => {
            if (!(itemId in prev)) return prev;
            const next = { ...prev };
            delete next[itemId];
            return next;
          });
        }
      };
      void run();
    },
    [agentId, dismissDecisions, dismissingIds, toast],
  );

  const handleSubmit = useCallback(() => {
    if (ui.submitting || readyItems.length === 0) return;
    const selections: DecisionSelectionInput[] = readyItems.map((item) => {
      const draft = ui.drafts[item.id]!;
      return {
        itemId: item.id,
        expectedRevision: item.revision,
        optionValue: draft.optionValue!,
        ...(draft.optionValue === DECISION_CUSTOM_OPTION_VALUE
          ? { customText: draft.customText.trim() }
          : {}),
        ...(draft.note.trim() ? { note: draft.note.trim() } : {}),
      };
    });

    const run = async () => {
      setDecisionSubmitting(agentId, true);
      try {
        const res = await submitDecisions({ agentId, selections });
        if (res.ok) {
          applySubmittedCleanup(agentId, res.submittedIds, res.snapshot);
          toast.show(`已提交 ${res.submittedIds.length} 项决策`, { variant: "success" });
        } else if (res.staleIds.length > 0) {
          markDecisionItemsStale(agentId, res.staleIds, res.snapshot);
          toast.show(res.error ?? "部分决策已更新，请重新确认", { variant: "warning" });
        } else {
          markDecisionItemsStale(agentId, [], res.snapshot);
          toast.error(res.error ?? "提交决策失败");
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setDecisionSubmitting(agentId, false);
      }
    };
    void run();
  }, [agentId, readyItems, submitDecisions, toast, ui.drafts, ui.submitting]);

  const listMaxHeight = layout.compact
    ? Math.max(200, Math.round(windowHeight * 0.44))
    : Math.max(240, Math.min(Math.round(windowHeight * 0.54), 500));
  const scrollStyle = useMemo(
    () => [styles.listScroll, { maxHeight: listMaxHeight }],
    [listMaxHeight, styles.listScroll],
  );

  // 零待决策且零执行中条目时完全隐藏，零空间占用
  if (!snapshot || items.length === 0) {
    return null;
  }

  const dotColor = resolveDotColor(snapshot, theme);

  if (!ui.expanded) {
    return (
      <DecisionCollapsedBar
        snapshot={snapshot}
        readyCount={readyItems.length}
        preview={resolveCollapsedPreview(pendingItems, submittedItems)}
        dotColor={dotColor}
        compact={layout.compact}
        theme={theme}
        styles={styles}
        onExpand={handleExpand}
      />
    );
  }

  let pendingCounter = 0;

  return (
    <View style={styles.wrapper} testID="decision-board-expanded">
      <View style={styles.card}>
        <DecisionCardHeader
          snapshot={snapshot}
          dotColor={dotColor}
          theme={theme}
          styles={styles}
          onCollapse={handleCollapse}
        />

        <ScrollView style={scrollStyle} keyboardShouldPersistTaps="handled">
          {items.map((item, idx) => {
            if (item.status === "pending") {
              pendingCounter += 1;
            }
            return (
              <DecisionRowView
                key={item.id}
                agentId={agentId}
                item={item}
                pendingIndex={pendingCounter}
                isFirst={idx === 0}
                isOpen={ui.expandedItemId === item.id}
                isUpdated={ui.updatedIds[item.id] === item.revision}
                draft={ui.drafts[item.id]}
                submitting={ui.submitting}
                dismissing={Boolean(dismissingIds[item.id])}
                onDismissItem={handleDismissItem}
                compact={layout.compact}
                theme={theme}
                styles={styles}
              />
            );
          })}
        </ScrollView>

        {pendingItems.length > 0 ? (
          <DecisionCardFooter
            readyCount={readyItems.length}
            pendingCount={pendingItems.length}
            hasAnyRecommended={hasAnyRecommended}
            submitting={ui.submitting}
            styles={styles}
            onClear={handleClear}
            onPrefill={handlePrefill}
            onSubmit={handleSubmit}
          />
        ) : null}
      </View>
    </View>
  );
}
