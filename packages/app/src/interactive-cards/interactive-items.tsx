import { FormTextInput } from "@/components/ui/form-field";
import { createElement, memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Text, View } from "react-native";
import Check from "lucide-react-native/icons/check";
import ChevronRight from "lucide-react-native/icons/chevron-right";
import ExternalLink from "lucide-react-native/icons/external-link";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import { useTranslation } from "react-i18next";
import type { z } from "zod";
import type {
  CardAction,
  CardButtonItemSchema,
  CardFieldItemSchema,
  CardFieldOption,
  CardLinkItemSchema,
  CardRowItemSchema,
  CardSegmentedItemSchema,
  CardTone,
} from "@getpaseo/protocol/interactive-cards";
import { Button } from "@/components/ui/button";
import { PressHighlight } from "@/components/ui/press-highlight";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Switch } from "@/components/ui/switch";
import type { EditingTextInputHandle, EditingTextInputProps } from "@/components/ui/text-input";
import { isWeb } from "@/constants/platform";
import { baseColors, type Theme } from "@/styles/theme";
import {
  CardAnnotateButton,
  CardHoverableRow,
  formatCardAnnotationExcerpt,
  type CardAnnotationContext,
} from "./annotations";
import { SparklineChart } from "./charts";
import { CardBadgePill } from "./display-items";
import { ThemedCardIcon, toneTintForTheme } from "./icons";

const ThemedChevron = withUnistyles(ChevronRight);
const ThemedCheck = withUnistyles(Check);
const ThemedExternal = withUnistyles(ExternalLink);

const SyncedCardTextInput = memo(function SyncedCardTextInput({
  value,
  onChangeText,
  ...rest
}: Omit<EditingTextInputProps, "initialValue" | "onChangeText"> & {
  value: string;
  onChangeText: (text: string) => void;
}) {
  const inputRef = useRef<EditingTextInputHandle>(null);

  useEffect(() => {
    if (inputRef.current && inputRef.current.getText() !== value) {
      inputRef.current.replaceText(value);
    }
  }, [value]);

  return (
    <FormTextInput ref={inputRef} initialValue={value} onChangeText={onChangeText} {...rest} />
  );
});

const blueCheckMapping = () => ({ color: baseColors.blue[500] });
const extraMutedMapping = (theme: Theme) => ({ color: theme.colors.foregroundExtraMuted });
const mutedMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const accentMapping = (theme: Theme) => ({ color: theme.colors.accent });
const primaryFgMapping = (theme: Theme) => ({ color: theme.colors.primaryForeground });

const TONE_TINT_MAPPINGS: Record<CardTone | "none", (theme: Theme) => { bg: string }> = {
  none: (theme) => ({ bg: toneTintForTheme(theme, undefined) }),
  default: (theme) => ({ bg: toneTintForTheme(theme, "default") }),
  muted: (theme) => ({ bg: toneTintForTheme(theme, "muted") }),
  accent: (theme) => ({ bg: toneTintForTheme(theme, "accent") }),
  success: (theme) => ({ bg: toneTintForTheme(theme, "success") }),
  warning: (theme) => ({ bg: toneTintForTheme(theme, "warning") }),
  danger: (theme) => ({ bg: toneTintForTheme(theme, "danger") }),
};

const webDateInputNormalMapping = (theme: Theme) => ({
  color: theme.colors.foreground,
  backgroundColor: theme.colors.surface1,
  borderColor: theme.colors.border,
  fontFamily: theme.fontFamily.ui,
  fontSize: theme.fontSize.base,
});

const webDateInputErrorMapping = (theme: Theme) => ({
  color: theme.colors.foreground,
  backgroundColor: theme.colors.surface1,
  borderColor: theme.colors.statusDanger,
  fontFamily: theme.fontFamily.ui,
  fontSize: theme.fontSize.base,
});

const IconBadge = memo(function IconBadge({
  name,
  tone,
  bg,
}: {
  name: string;
  tone?: CardTone;
  bg: string;
}) {
  const wrapStyle = useMemo(() => [styles.rowIconWrap, { backgroundColor: bg }], [bg]);
  return (
    <View style={wrapStyle}>
      <ThemedCardIcon name={name} tone={tone} size={15} />
    </View>
  );
});
const ThemedIconBadge = withUnistyles(IconBadge);

type CardRowItem = z.infer<typeof CardRowItemSchema>;
type CardButtonItem = z.infer<typeof CardButtonItemSchema>;
type CardLinkItem = z.infer<typeof CardLinkItemSchema>;
type CardSegmentedItem = z.infer<typeof CardSegmentedItemSchema>;
type CardFieldItem = z.infer<typeof CardFieldItemSchema>;

const CardRowInner = memo(function CardRowInner({
  item,
  isChosen,
}: {
  item: CardRowItem;
  isChosen: boolean;
}) {
  const titleStyle = useMemo(
    () => [styles.rowTitle, isChosen && styles.rowTitleChosen],
    [isChosen],
  );
  return (
    <View style={styles.rowInner}>
      {item.icon ? (
        <ThemedIconBadge
          name={item.icon}
          tone={item.iconTone}
          uniProps={TONE_TINT_MAPPINGS[item.iconTone ?? "none"]}
        />
      ) : null}
      <View style={styles.rowTextCol}>
        <Text style={titleStyle} numberOfLines={2}>
          {item.title}
        </Text>
        {item.subtitle ? (
          <Text style={styles.rowSubtitle} numberOfLines={2}>
            {item.subtitle}
          </Text>
        ) : null}
      </View>
      {item.sparkline && item.sparkline.length >= 2 ? (
        <SparklineChart values={item.sparkline} width={52} height={18} />
      ) : null}
      {item.value ? <Text style={styles.rowValue}>{item.value}</Text> : null}
      <CardBadgePill badge={item.badge} />
      {isChosen ? <ThemedCheck size={16} strokeWidth={2.4} uniProps={blueCheckMapping} /> : null}
      {!isChosen && item.action ? <ThemedChevron size={15} uniProps={extraMutedMapping} /> : null}
    </View>
  );
});

export const CardRowView = memo(function CardRowView({
  item,
  disabled,
  chosenActionId,
  busyActionId,
  annotation,
  itemScopeKey = "row",
  onAction,
}: {
  item: CardRowItem;
  disabled: boolean;
  chosenActionId?: string;
  busyActionId?: string;
  annotation?: CardAnnotationContext | null;
  itemScopeKey?: string;
  onAction: (action: CardAction) => void;
}) {
  const isChosen = Boolean(chosenActionId && item.action?.id === chosenActionId);
  const isBusy = Boolean(busyActionId && item.action?.id === busyActionId);
  const canPress = Boolean(item.action) && !disabled && !isBusy;
  const allowAnnotate = Boolean(annotation && (item.annotatable ?? !item.action));

  const handlePress = useCallback(() => {
    if (item.action) onAction(item.action);
  }, [item.action, onAction]);

  const containerStyle = useMemo(
    () => [
      styles.rowContainer,
      isChosen && styles.rowChosen,
      !canPress && !isChosen && styles.rowDisabled,
    ],
    [canPress, isChosen],
  );
  const pressWithAnnotateStyle = useMemo(
    () => [
      styles.rowPressableFlex,
      isChosen && styles.rowChosen,
      !canPress && !isChosen && styles.rowDisabled,
    ],
    [canPress, isChosen],
  );
  const staticStyle = useMemo(
    () => [styles.rowContainer, isChosen && styles.rowChosen],
    [isChosen],
  );
  const staticAnnotateStyle = useMemo(
    () => [styles.rowContainer, isChosen && styles.rowChosen, styles.rowWithAnnotate],
    [isChosen],
  );
  const a11yState = useMemo(
    () => ({ selected: isChosen, disabled: !canPress }),
    [canPress, isChosen],
  );

  const rowKeyToken = item.key ?? itemScopeKey;
  const sourceItemId = annotation ? `${annotation.cardKey}:row:${rowKeyToken}` : "";
  const annotationSummary = useMemo(() => {
    if (!annotation) return "";
    const parts = [item.title, item.subtitle, item.value].filter(Boolean);
    return formatCardAnnotationExcerpt(annotation.cardTitle, parts.join(" — "));
  }, [annotation, item.subtitle, item.title, item.value]);

  const renderStaticAnnotateRow = useCallback(
    (hovered: boolean) => (
      <View style={staticAnnotateStyle}>
        <View style={styles.rowContentFlex}>
          <CardRowInner item={item} isChosen={isChosen} />
        </View>
        {annotation ? (
          <CardAnnotateButton
            draftKey={annotation.draftKey}
            sourceItemId={sourceItemId}
            excerpt={annotationSummary}
            hovered={hovered}
            testID={`interactive-card-annotate-row-${rowKeyToken}`}
          />
        ) : null}
      </View>
    ),
    [annotation, annotationSummary, isChosen, item, rowKeyToken, sourceItemId, staticAnnotateStyle],
  );

  const renderActionAnnotateRow = useCallback(
    (hovered: boolean) => (
      <View style={styles.rowActionOuterWithAnnotate}>
        <PressHighlight
          onPress={handlePress}
          disabled={!canPress}
          accessibilityRole="button"
          accessibilityLabel={item.title}
          accessibilityState={a11yState}
          testID={`interactive-card-row-${item.action!.id}`}
          style={pressWithAnnotateStyle}
          highlightStyle={styles.rowPressed}
        >
          <CardRowInner item={item} isChosen={isChosen} />
        </PressHighlight>
        {annotation ? (
          <View style={styles.rowActionAnnotateWrap}>
            <CardAnnotateButton
              draftKey={annotation.draftKey}
              sourceItemId={sourceItemId}
              excerpt={annotationSummary}
              hovered={hovered}
              testID={`interactive-card-annotate-row-${rowKeyToken}`}
            />
          </View>
        ) : null}
      </View>
    ),
    [
      a11yState,
      annotation,
      annotationSummary,
      canPress,
      handlePress,
      isChosen,
      item,
      pressWithAnnotateStyle,
      rowKeyToken,
      sourceItemId,
    ],
  );

  if (!item.action) {
    if (allowAnnotate && annotation) {
      return <CardHoverableRow>{renderStaticAnnotateRow}</CardHoverableRow>;
    }
    return (
      <View style={staticStyle}>
        <CardRowInner item={item} isChosen={isChosen} />
      </View>
    );
  }

  if (allowAnnotate && annotation) {
    // Keep the row PressHighlight and annotate button as siblings under a plain hover View
    // to avoid nested Pressables fighting over hover state (docs/hover.md).
    return <CardHoverableRow>{renderActionAnnotateRow}</CardHoverableRow>;
  }

  return (
    <PressHighlight
      onPress={handlePress}
      disabled={!canPress}
      accessibilityRole="button"
      accessibilityLabel={item.title}
      accessibilityState={a11yState}
      testID={`interactive-card-row-${item.action.id}`}
      style={containerStyle}
      highlightStyle={styles.rowPressed}
    >
      <CardRowInner item={item} isChosen={isChosen} />
    </PressHighlight>
  );
});

const CardActionButton = memo(function CardActionButton({
  btn,
  disabled,
  chosenActionId,
  busyActionId,
  onAction,
}: {
  btn: CardButtonItem;
  disabled: boolean;
  chosenActionId?: string;
  busyActionId?: string;
  onAction: (action: CardAction) => void;
}) {
  const isChosen = Boolean(chosenActionId && btn.action.id === chosenActionId);
  const isBusy = Boolean(busyActionId && btn.action.id === busyActionId);

  let buttonVariant: "default" | "secondary" | "destructive" | "ghost" = "secondary";
  if (btn.variant === "primary") buttonVariant = "default";
  else if (btn.variant === "danger") buttonVariant = "destructive";
  else if (btn.variant === "ghost") buttonVariant = "ghost";

  const handlePress = useCallback(() => {
    onAction(btn.action);
  }, [btn.action, onAction]);

  const leftIcon = useMemo(() => {
    if (isChosen) {
      return (
        <ThemedCheck
          size={14}
          uniProps={buttonVariant === "default" ? primaryFgMapping : accentMapping}
        />
      );
    }
    if (btn.icon) {
      return <ThemedCardIcon name={btn.icon} size={14} />;
    }
    return undefined;
  }, [btn.icon, buttonVariant, isChosen]);

  return (
    <Button
      variant={buttonVariant}
      size="md"
      loading={isBusy}
      disabled={disabled || Boolean(busyActionId)}
      testID={`interactive-card-button-${btn.action.id}`}
      onPress={handlePress}
      leftIcon={leftIcon}
    >
      {btn.label}
    </Button>
  );
});

export const CardButtonGroupView = memo(function CardButtonGroupView({
  buttons,
  disabled,
  chosenActionId,
  busyActionId,
  onAction,
}: {
  buttons: CardButtonItem[];
  disabled: boolean;
  chosenActionId?: string;
  busyActionId?: string;
  onAction: (action: CardAction) => void;
}) {
  return (
    <View style={styles.buttonGroup}>
      {buttons.map((btn) => (
        <CardActionButton
          key={btn.key ?? btn.action.id}
          btn={btn}
          disabled={disabled}
          chosenActionId={chosenActionId}
          busyActionId={busyActionId}
          onAction={onAction}
        />
      ))}
    </View>
  );
});

export const CardLinkView = memo(function CardLinkView({
  item,
  onOpenUrl,
}: {
  item: CardLinkItem;
  onOpenUrl: (url: string) => void;
}) {
  const handlePress = useCallback(() => {
    onOpenUrl(item.url);
  }, [item.url, onOpenUrl]);
  return (
    <PressHighlight
      onPress={handlePress}
      accessibilityRole="link"
      style={styles.rowContainer}
      highlightStyle={styles.rowPressed}
    >
      <View style={styles.rowInner}>
        <View style={styles.rowTextCol}>
          <Text style={styles.linkTitle}>{item.label}</Text>
          {item.subtitle ? <Text style={styles.rowSubtitle}>{item.subtitle}</Text> : null}
        </View>
        <ThemedExternal size={14} uniProps={mutedMapping} />
      </View>
    </PressHighlight>
  );
});

export const CardSegmentedView = memo(function CardSegmentedView({
  item,
  value,
  locked,
  onChange,
  onAction,
}: {
  item: CardSegmentedItem;
  value: string;
  locked: boolean;
  onChange: (value: string) => void;
  onAction?: (action: CardAction, nextValue: string) => void;
}) {
  const options = useMemo(
    () =>
      item.options.map((opt) => ({
        value: opt.value,
        label: opt.label ?? opt.value,
        disabled: locked,
      })),
    [item.options, locked],
  );

  const handleValueChange = useCallback(
    (next: string) => {
      onChange(next);
      if (item.action && onAction) {
        onAction(item.action, next);
      }
    },
    [item.action, onAction, onChange],
  );

  return (
    <View style={styles.fieldBlock}>
      {item.label ? <Text style={styles.fieldLabel}>{item.label}</Text> : null}
      <SegmentedControl
        options={options}
        value={value}
        size="sm"
        onValueChange={handleValueChange}
      />
    </View>
  );
});

function parseMultiChoiceValue(raw: string): string[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (Array.isArray(parsed)) return parsed.filter((v): v is string => typeof v === "string");
  } catch {
    return raw ? [raw] : [];
  }
  return [];
}

function WebDateTimeInput({
  kind,
  value,
  disabled,
  onChange,
  color,
  backgroundColor,
  borderColor,
  fontFamily,
  fontSize,
}: {
  kind: "date" | "time" | "datetime";
  value: string;
  disabled: boolean;
  onChange: (next: string) => void;
  color: string;
  backgroundColor: string;
  borderColor: string;
  fontFamily: string;
  fontSize: number;
}) {
  const inputType = kind === "datetime" ? "datetime-local" : kind;
  return createElement("input", {
    type: inputType,
    value,
    disabled,
    onChange: (event: { target: { value: string } }) => onChange(event.target.value),
    style: {
      height: 36,
      padding: "0 10px",
      borderRadius: 8,
      border: `1px solid ${borderColor}`,
      backgroundColor,
      color,
      fontFamily,
      fontSize,
      outline: "none",
      maxWidth: 260,
      opacity: disabled ? 0.6 : 1,
    },
  });
}

const ThemedWebDateTimeInput = withUnistyles(WebDateTimeInput);

const EMPTY_OPTIONS: readonly CardFieldOption[] = [];

const ChoiceOptionRow = memo(function ChoiceOptionRow({
  fieldName,
  option,
  index,
  active,
  locked,
  role,
  testIdPrefix,
  onSelect,
}: {
  fieldName: string;
  option: CardFieldOption;
  index: number;
  active: boolean;
  locked: boolean;
  role: "radio" | "checkbox";
  testIdPrefix: string;
  onSelect: (val: string) => void;
}) {
  const handlePress = useCallback(() => {
    onSelect(option.value);
  }, [onSelect, option.value]);
  const a11yState = useMemo(() => ({ checked: active, disabled: locked }), [active, locked]);
  const rowStyle = useMemo(
    () => [
      styles.choiceOptionRow,
      active && styles.choiceOptionRowActive,
      locked && styles.controlLocked,
    ],
    [active, locked],
  );
  const indexStyle = useMemo(
    () => [styles.choiceOptionIndex, active && styles.choiceOptionIndexActive],
    [active],
  );
  const labelStyle = useMemo(
    () => [styles.choiceOptionLabel, active && styles.choiceOptionLabelActive],
    [active],
  );
  return (
    <PressHighlight
      disabled={locked}
      accessibilityRole={role}
      accessibilityState={a11yState}
      testID={`${testIdPrefix}-${fieldName}-${option.value}`}
      onPress={handlePress}
      style={rowStyle}
      highlightStyle={styles.rowPressed}
    >
      <Text style={indexStyle}>{index + 1}.</Text>
      <View style={styles.choiceOptionBody}>
        <Text style={labelStyle}>{option.label ?? option.value}</Text>
        {option.description ? (
          <Text style={styles.choiceOptionDescription}>{option.description}</Text>
        ) : null}
      </View>
      <View style={styles.choiceOptionCheckSlot}>
        {active ? <ThemedCheck size={14} strokeWidth={2.4} uniProps={accentMapping} /> : null}
      </View>
    </PressHighlight>
  );
});

const ChoiceCustomOptionRow = memo(function ChoiceCustomOptionRow({
  fieldName,
  index,
  active,
  locked,
  hasError,
  role,
  testIdPrefix,
  text,
  placeholder,
  label,
  maxLength,
  onToggleRow,
  onFocusInput,
  onChangeText,
}: {
  fieldName: string;
  index: number;
  active: boolean;
  locked: boolean;
  hasError: boolean;
  role: "radio" | "checkbox";
  testIdPrefix: string;
  text: string;
  placeholder: string;
  label: string;
  maxLength?: number;
  onToggleRow: () => void;
  onFocusInput: () => void;
  onChangeText: (nextText: string) => void;
}) {
  const a11yState = useMemo(() => ({ checked: active, disabled: locked }), [active, locked]);
  const containerStyle = useMemo(
    () => [
      styles.choiceCustomContainer,
      active && styles.choiceOptionRowActive,
      locked && styles.controlLocked,
    ],
    [active, locked],
  );
  const indexStyle = useMemo(
    () => [styles.choiceOptionIndex, active && styles.choiceOptionIndexActive],
    [active],
  );
  const labelStyle = useMemo(
    () => [styles.choiceOptionLabel, active && styles.choiceOptionLabelActive],
    [active],
  );
  const inputStyle = useMemo(
    () => [
      styles.customOptionInput,
      hasError && styles.textInputError,
      locked && styles.controlLocked,
    ],
    [hasError, locked],
  );
  const showInput = active || (!locked && text.length > 0);

  return (
    <View style={containerStyle}>
      <PressHighlight
        disabled={locked}
        accessibilityRole={role}
        accessibilityState={a11yState}
        testID={`${testIdPrefix}-custom-${fieldName}`}
        onPress={onToggleRow}
        style={styles.choiceCustomHeader}
        highlightStyle={styles.rowPressed}
      >
        <Text style={indexStyle}>{index + 1}.</Text>
        <View style={styles.choiceOptionBody}>
          <Text style={labelStyle}>{label}</Text>
        </View>
        <View style={styles.choiceOptionCheckSlot}>
          {active ? <ThemedCheck size={14} strokeWidth={2.4} uniProps={accentMapping} /> : null}
        </View>
      </PressHighlight>
      {showInput ? (
        <View style={styles.choiceCustomInputWrap}>
          <SyncedCardTextInput
            value={text}
            editable={!locked}
            maxLength={maxLength}
            placeholder={placeholder}
            testID={`${testIdPrefix}-custom-input-${fieldName}`}
            onFocus={onFocusInput}
            onChangeText={onChangeText}
            style={inputStyle}
          />
        </View>
      ) : null}
    </View>
  );
});

interface ChoiceDraftState {
  customActive: boolean;
  customText: string;
  syncedValue: string;
}

function buildChoiceDraftState(
  value: string,
  allowCustom: boolean,
  optionValues: ReadonlySet<string>,
): ChoiceDraftState {
  const isCustom = allowCustom && value.length > 0 && !optionValues.has(value);
  return {
    customActive: isCustom,
    customText: isCustom ? value : "",
    syncedValue: value,
  };
}

const ChoiceFieldBody = memo(function ChoiceFieldBody({
  item,
  value,
  locked,
  error,
  onChange,
}: {
  item: CardFieldItem;
  value: string;
  locked: boolean;
  error?: string;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  const options = item.options ?? EMPTY_OPTIONS;
  const allowCustom = item.allowCustom !== false;
  const optionValues = useMemo(() => new Set(options.map((opt) => opt.value)), [options]);
  const [draft, setDraft] = useState<ChoiceDraftState>(() =>
    buildChoiceDraftState(value, allowCustom, optionValues),
  );

  // Sync only when `value` changed externally (not from our own onChange emission).
  const activeDraft =
    draft.syncedValue === value ? draft : buildChoiceDraftState(value, allowCustom, optionValues);
  if (activeDraft !== draft) {
    setDraft(activeDraft);
  }

  const isLockedCustom = allowCustom && value.length > 0 && !optionValues.has(value);
  const customActive = locked ? isLockedCustom : allowCustom && activeDraft.customActive;
  let customText = activeDraft.customText;
  if (locked) {
    customText = isLockedCustom ? value : "";
  }

  const handleSelectOption = useCallback(
    (optVal: string) => {
      setDraft({ customActive: false, customText: activeDraft.customText, syncedValue: optVal });
      onChange(optVal);
    },
    [activeDraft.customText, onChange],
  );

  const handleActivateCustom = useCallback(() => {
    setDraft({
      customActive: true,
      customText: activeDraft.customText,
      syncedValue: activeDraft.customText,
    });
    onChange(activeDraft.customText);
  }, [activeDraft.customText, onChange]);

  const handleCustomTextChange = useCallback(
    (nextText: string) => {
      setDraft({ customActive: true, customText: nextText, syncedValue: nextText });
      onChange(nextText);
    },
    [onChange],
  );

  return (
    <View style={styles.fieldBlock} testID={`interactive-card-field-${item.name}`}>
      <Text style={styles.fieldLabel}>
        {item.label}
        {item.required ? <Text style={styles.requiredStar}> *</Text> : null}
      </Text>
      <View style={styles.choiceList}>
        {options.map((opt, index) => (
          <ChoiceOptionRow
            key={opt.value}
            fieldName={item.name}
            option={opt}
            index={index}
            active={!customActive && value === opt.value}
            locked={locked}
            role="radio"
            testIdPrefix="interactive-card-choice"
            onSelect={handleSelectOption}
          />
        ))}
        {allowCustom ? (
          <ChoiceCustomOptionRow
            fieldName={item.name}
            index={options.length}
            active={customActive}
            locked={locked}
            hasError={Boolean(error)}
            role="radio"
            testIdPrefix="interactive-card-choice"
            text={customText}
            maxLength={item.maxLength}
            label={t("interactiveCards.customOptionLabel")}
            placeholder={item.placeholder ?? t("interactiveCards.customOptionPlaceholder")}
            onToggleRow={handleActivateCustom}
            onFocusInput={handleActivateCustom}
            onChangeText={handleCustomTextChange}
          />
        ) : null}
      </View>
      {item.detail ? <Text style={styles.fieldDetail}>{item.detail}</Text> : null}
      {error ? <Text style={styles.fieldError}>{error}</Text> : null}
    </View>
  );
});

interface MultiChoiceDraftState {
  predefined: string[];
  customChecked: boolean;
  customText: string;
  syncedValue: string;
}

function buildMultiChoiceDraftState(
  value: string,
  allowCustom: boolean,
  optionValues: ReadonlySet<string>,
): MultiChoiceDraftState {
  const parsed = parseMultiChoiceValue(value);
  const predefined = parsed.filter((entry) => optionValues.has(entry));
  const customEntry = allowCustom ? (parsed.find((entry) => !optionValues.has(entry)) ?? "") : "";
  return {
    predefined,
    customChecked: customEntry.length > 0,
    customText: customEntry,
    syncedValue: value,
  };
}

function serializeMultiChoiceSelection(
  predefined: readonly string[],
  customChecked: boolean,
  customText: string,
): string {
  const trimmedCustom = customText.trim();
  const combined =
    customChecked && trimmedCustom.length > 0 ? [...predefined, trimmedCustom] : [...predefined];
  return JSON.stringify(Array.from(new Set(combined)));
}

const MultiChoiceFieldBody = memo(function MultiChoiceFieldBody({
  item,
  value,
  locked,
  error,
  onChange,
}: {
  item: CardFieldItem;
  value: string;
  locked: boolean;
  error?: string;
  onChange: (value: string) => void;
}) {
  const { t } = useTranslation();
  const options = item.options ?? EMPTY_OPTIONS;
  const allowCustom = item.allowCustom !== false;
  const optionValues = useMemo(() => new Set(options.map((opt) => opt.value)), [options]);
  const [draft, setDraft] = useState<MultiChoiceDraftState>(() =>
    buildMultiChoiceDraftState(value, allowCustom, optionValues),
  );

  // Sync only when `value` changed externally; local edits update `syncedValue` synchronously.
  const activeDraft =
    draft.syncedValue === value
      ? draft
      : buildMultiChoiceDraftState(value, allowCustom, optionValues);
  if (activeDraft !== draft) {
    setDraft(activeDraft);
  }

  const lockedState = useMemo(
    () => (locked ? buildMultiChoiceDraftState(value, allowCustom, optionValues) : null),
    [allowCustom, locked, optionValues, value],
  );
  const displayPredefined = lockedState ? lockedState.predefined : activeDraft.predefined;
  const displayPredefinedSet = useMemo(() => new Set(displayPredefined), [displayPredefined]);
  const displayCustomChecked = lockedState ? lockedState.customChecked : activeDraft.customChecked;
  const displayCustomText = lockedState ? lockedState.customText : activeDraft.customText;

  const handleMultiToggle = useCallback(
    (optVal: string) => {
      const nextPredefined = activeDraft.predefined.includes(optVal)
        ? activeDraft.predefined.filter((entry) => entry !== optVal)
        : [...activeDraft.predefined, optVal];
      const nextSerialized = serializeMultiChoiceSelection(
        nextPredefined,
        activeDraft.customChecked,
        activeDraft.customText,
      );
      setDraft({
        predefined: nextPredefined,
        customChecked: activeDraft.customChecked,
        customText: activeDraft.customText,
        syncedValue: nextSerialized,
      });
      onChange(nextSerialized);
    },
    [activeDraft.customChecked, activeDraft.customText, activeDraft.predefined, onChange],
  );

  const handleToggleCustom = useCallback(() => {
    const nextChecked = !activeDraft.customChecked;
    const nextSerialized =
      activeDraft.customText.trim().length > 0
        ? serializeMultiChoiceSelection(activeDraft.predefined, nextChecked, activeDraft.customText)
        : activeDraft.syncedValue;
    setDraft({
      predefined: activeDraft.predefined,
      customChecked: nextChecked,
      customText: activeDraft.customText,
      syncedValue: nextSerialized,
    });
    if (nextSerialized !== activeDraft.syncedValue) {
      onChange(nextSerialized);
    }
  }, [
    activeDraft.customChecked,
    activeDraft.customText,
    activeDraft.predefined,
    activeDraft.syncedValue,
    onChange,
  ]);

  const handleEnsureCustomChecked = useCallback(() => {
    if (activeDraft.customChecked) {
      return;
    }
    const nextSerialized =
      activeDraft.customText.trim().length > 0
        ? serializeMultiChoiceSelection(activeDraft.predefined, true, activeDraft.customText)
        : activeDraft.syncedValue;
    setDraft({
      predefined: activeDraft.predefined,
      customChecked: true,
      customText: activeDraft.customText,
      syncedValue: nextSerialized,
    });
    if (nextSerialized !== activeDraft.syncedValue) {
      onChange(nextSerialized);
    }
  }, [
    activeDraft.customChecked,
    activeDraft.customText,
    activeDraft.predefined,
    activeDraft.syncedValue,
    onChange,
  ]);

  const handleCustomTextChange = useCallback(
    (nextText: string) => {
      const nextSerialized = serializeMultiChoiceSelection(activeDraft.predefined, true, nextText);
      setDraft({
        predefined: activeDraft.predefined,
        customChecked: true,
        customText: nextText,
        syncedValue: nextSerialized,
      });
      onChange(nextSerialized);
    },
    [activeDraft.predefined, onChange],
  );

  return (
    <View style={styles.fieldBlock} testID={`interactive-card-field-${item.name}`}>
      <Text style={styles.fieldLabel}>
        {item.label}
        {item.required ? <Text style={styles.requiredStar}> *</Text> : null}
      </Text>
      <View style={styles.choiceList}>
        {options.map((opt, index) => (
          <ChoiceOptionRow
            key={opt.value}
            fieldName={item.name}
            option={opt}
            index={index}
            active={displayPredefinedSet.has(opt.value)}
            locked={locked}
            role="checkbox"
            testIdPrefix="interactive-card-multi"
            onSelect={handleMultiToggle}
          />
        ))}
        {allowCustom ? (
          <ChoiceCustomOptionRow
            fieldName={item.name}
            index={options.length}
            active={displayCustomChecked}
            locked={locked}
            hasError={Boolean(error)}
            role="checkbox"
            testIdPrefix="interactive-card-multi"
            text={displayCustomText}
            maxLength={item.maxLength}
            label={t("interactiveCards.customOptionLabel")}
            placeholder={item.placeholder ?? t("interactiveCards.customOptionPlaceholder")}
            onToggleRow={handleToggleCustom}
            onFocusInput={handleEnsureCustomChecked}
            onChangeText={handleCustomTextChange}
          />
        ) : null}
      </View>
      {item.detail ? <Text style={styles.fieldDetail}>{item.detail}</Text> : null}
      {error ? <Text style={styles.fieldError}>{error}</Text> : null}
    </View>
  );
});

const DateTimeFieldBody = memo(function DateTimeFieldBody({
  item,
  value,
  locked,
  error,
  onChange,
}: {
  item: CardFieldItem;
  value: string;
  locked: boolean;
  error?: string;
  onChange: (value: string) => void;
}) {
  const dateNativeInputStyle = useMemo(
    () => [styles.textInput, styles.textInputNarrow, error && styles.textInputError],
    [error],
  );
  let fallbackPlaceholder = "YYYY-MM-DDTHH:MM";
  if (item.kind === "date") fallbackPlaceholder = "YYYY-MM-DD";
  else if (item.kind === "time") fallbackPlaceholder = "HH:MM";
  const kind = item.kind as "date" | "time" | "datetime";
  return (
    <View style={styles.fieldBlock} testID={`interactive-card-field-${item.name}`}>
      <Text style={styles.fieldLabel}>
        {item.label}
        {item.required ? <Text style={styles.requiredStar}> *</Text> : null}
      </Text>
      {isWeb ? (
        <ThemedWebDateTimeInput
          kind={kind}
          value={value}
          disabled={locked}
          onChange={onChange}
          uniProps={error ? webDateInputErrorMapping : webDateInputNormalMapping}
        />
      ) : (
        <SyncedCardTextInput
          value={value}
          editable={!locked}
          onChangeText={onChange}
          placeholder={item.placeholder ?? fallbackPlaceholder}
          style={dateNativeInputStyle}
        />
      )}
      {item.detail ? <Text style={styles.fieldDetail}>{item.detail}</Text> : null}
      {error ? <Text style={styles.fieldError}>{error}</Text> : null}
    </View>
  );
});

export const CardFieldView = memo(function CardFieldView({
  item,
  value,
  locked,
  error,
  onChange,
}: {
  item: CardFieldItem;
  value: string;
  locked: boolean;
  error?: string;
  onChange: (value: string) => void;
}) {
  const handleToggleChange = useCallback(
    (next: boolean) => onChange(next ? "true" : "false"),
    [onChange],
  );
  const isMultiline = item.kind === "multiline";
  const isNumber = item.kind === "number";
  const textInputStyle = useMemo(
    () => [
      styles.textInput,
      isMultiline && styles.textInputMultiline,
      isNumber && styles.textInputNarrow,
      locked && styles.controlLocked,
      error && styles.textInputError,
    ],
    [error, isMultiline, isNumber, locked],
  );

  if (item.kind === "toggle") {
    return (
      <View style={styles.toggleRow} testID={`interactive-card-field-${item.name}`}>
        <View style={styles.toggleTextCol}>
          <Text style={styles.toggleLabel}>{item.label}</Text>
          {item.detail ? <Text style={styles.fieldDetail}>{item.detail}</Text> : null}
          {error ? <Text style={styles.fieldError}>{error}</Text> : null}
        </View>
        <Switch
          value={value === "true"}
          disabled={locked}
          accessibilityLabel={item.label}
          testID={`interactive-card-toggle-${item.name}`}
          onValueChange={handleToggleChange}
        />
      </View>
    );
  }

  if (item.kind === "choice") {
    return (
      <ChoiceFieldBody
        item={item}
        value={value}
        locked={locked}
        error={error}
        onChange={onChange}
      />
    );
  }
  if (item.kind === "multichoice") {
    return (
      <MultiChoiceFieldBody
        item={item}
        value={value}
        locked={locked}
        error={error}
        onChange={onChange}
      />
    );
  }
  if (item.kind === "date" || item.kind === "time" || item.kind === "datetime") {
    return (
      <DateTimeFieldBody
        item={item}
        value={value}
        locked={locked}
        error={error}
        onChange={onChange}
      />
    );
  }

  return (
    <View style={styles.fieldBlock} testID={`interactive-card-field-${item.name}`}>
      <Text style={styles.fieldLabel}>
        {item.label}
        {item.required ? <Text style={styles.requiredStar}> *</Text> : null}
      </Text>
      <SyncedCardTextInput
        value={value}
        editable={!locked}
        multiline={isMultiline}
        numberOfLines={isMultiline ? 3 : 1}
        keyboardType={isNumber ? "decimal-pad" : "default"}
        maxLength={item.maxLength}
        placeholder={item.placeholder}
        testID={`interactive-card-input-${item.name}`}
        onChangeText={onChange}
        style={textInputStyle}
      />
      {item.detail ? <Text style={styles.fieldDetail}>{item.detail}</Text> : null}
      {error ? <Text style={styles.fieldError}>{error}</Text> : null}
    </View>
  );
});

const styles = StyleSheet.create((theme) => ({
  rowContainer: {
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[3],
  },
  rowWithAnnotate: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  rowContentFlex: {
    flex: 1,
    minWidth: 0,
  },
  rowActionOuterWithAnnotate: {
    flexDirection: "row",
    alignItems: "center",
  },
  rowPressableFlex: {
    flex: 1,
    minWidth: 0,
    paddingLeft: theme.spacing[4],
    paddingRight: theme.spacing[2],
    paddingVertical: theme.spacing[3],
  },
  rowActionAnnotateWrap: {
    paddingRight: theme.spacing[3],
  },
  rowChosen: {
    backgroundColor: theme.colors.surface2,
  },
  rowDisabled: {
    opacity: 0.72,
  },
  rowPressed: {
    backgroundColor: theme.colors.interactionHighlight,
  },
  rowInner: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
  },
  rowIconWrap: {
    width: 30,
    height: 30,
    borderRadius: theme.borderRadius.lg,
    alignItems: "center",
    justifyContent: "center",
  },
  rowTextCol: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  rowTitle: {
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.base,
    lineHeight: Math.round(theme.fontSize.base * 1.45),
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foreground,
  },
  rowTitleChosen: {
    fontWeight: theme.fontWeight.semibold,
  },
  rowSubtitle: {
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.sm,
    lineHeight: Math.round(theme.fontSize.sm * 1.5),
    color: theme.colors.foregroundMuted,
  },
  rowValue: {
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.sm,
    color: theme.colors.foregroundMuted,
  },
  linkTitle: {
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.base,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.accent,
  },
  buttonGroup: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[3],
  },
  toggleRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: theme.spacing[3],
    paddingHorizontal: theme.spacing[4],
    paddingVertical: theme.spacing[3],
  },
  toggleTextCol: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  toggleLabel: {
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.base,
    lineHeight: Math.round(theme.fontSize.base * 1.45),
    color: theme.colors.foreground,
  },
  fieldBlock: {
    paddingHorizontal: theme.spacing[4],
    paddingVertical: 10,
    gap: theme.spacing[1.5],
  },
  fieldLabel: {
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
    color: theme.colors.foregroundMuted,
  },
  requiredStar: {
    color: theme.colors.statusDanger,
  },
  fieldDetail: {
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.sm,
    lineHeight: Math.round(theme.fontSize.sm * 1.45),
    color: theme.colors.foregroundMuted,
  },
  fieldError: {
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.sm,
    color: theme.colors.statusDanger,
  },
  choiceList: {
    flexDirection: "column",
    gap: theme.spacing[1.5],
  },
  choiceOptionRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
  },
  choiceOptionRowActive: {
    borderColor: theme.colors.accent,
    backgroundColor: theme.colors.surface2,
  },
  choiceOptionIndex: {
    minWidth: 22,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.sm,
    lineHeight: Math.round(theme.fontSize.base * 1.4),
    color: theme.colors.foregroundMuted,
  },
  choiceOptionIndexActive: {
    color: theme.colors.accent,
    fontWeight: theme.fontWeight.semibold,
  },
  choiceOptionBody: {
    flex: 1,
    minWidth: 0,
    gap: 2,
  },
  choiceOptionLabel: {
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.base,
    lineHeight: Math.round(theme.fontSize.base * 1.4),
    color: theme.colors.foreground,
  },
  choiceOptionLabelActive: {
    color: theme.colors.accent,
    fontWeight: theme.fontWeight.medium,
  },
  choiceOptionDescription: {
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.sm,
    lineHeight: Math.round(theme.fontSize.sm * 1.45),
    color: theme.colors.foregroundMuted,
  },
  choiceOptionCheckSlot: {
    width: 18,
    paddingTop: 2,
    alignItems: "flex-end",
    justifyContent: "center",
  },
  choiceCustomContainer: {
    borderRadius: theme.borderRadius.lg,
    borderWidth: 1,
    borderColor: theme.colors.border,
    backgroundColor: theme.colors.surface1,
    overflow: "hidden",
  },
  choiceCustomHeader: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: theme.spacing[2],
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
  },
  choiceCustomInputWrap: {
    paddingLeft: theme.spacing[3] + 22 + theme.spacing[2],
    paddingRight: theme.spacing[3],
    paddingBottom: theme.spacing[2],
  },
  customOptionInput: {
    minHeight: 34,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.md,
    backgroundColor: theme.colors.surface0,
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[1.5],
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.base,
    color: theme.colors.foreground,
  },
  textInput: {
    minHeight: 36,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.lg,
    backgroundColor: theme.colors.surface1,
    paddingHorizontal: theme.spacing[3],
    paddingVertical: theme.spacing[2],
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.base,
    color: theme.colors.foreground,
  },
  textInputNarrow: {
    maxWidth: 240,
  },
  textInputMultiline: {
    minHeight: 82,
    textAlignVertical: "top",
  },
  textInputError: {
    borderColor: theme.colors.statusDanger,
  },
  controlLocked: {
    opacity: 0.6,
  },
}));
