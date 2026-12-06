import { FormTextInput } from "@/components/ui/form-field";
import { memo, useEffect, useRef } from "react";
import { StyleSheet } from "react-native-unistyles";
import type { EditingTextInputHandle } from "@/components/ui/text-input";
import { MAX_COMMENT_CHARS } from "./types";

export interface QuoteCommentInputProps {
  value: string;
  placeholder: string;
  accessibilityLabel: string;
  testID?: string;
  onChangeText: (value: string) => void;
  onCommit: () => void;
  onCancel: () => void;
}

export const QuoteCommentInput = memo(function QuoteCommentInput({
  value,
  placeholder,
  accessibilityLabel,
  testID,
  onChangeText,
  onCommit,
}: QuoteCommentInputProps) {
  const inputRef = useRef<EditingTextInputHandle>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  return (
    <FormTextInput
      ref={inputRef}
      initialValue={value}
      onChangeText={onChangeText}
      onBlur={onCommit}
      onSubmitEditing={onCommit}
      placeholder={placeholder}
      accessibilityLabel={accessibilityLabel}
      maxLength={MAX_COMMENT_CHARS}
      multiline
      style={styles.input}
      testID={testID}
    />
  );
});

const styles = StyleSheet.create((theme) => ({
  input: {
    width: "100%",
    minHeight: 32,
    maxHeight: 96,
    borderRadius: theme.borderRadius.md,
    borderWidth: 1,
    borderColor: theme.colors.accent,
    backgroundColor: theme.colors.surface0,
    color: theme.colors.foreground,
    fontFamily: theme.fontFamily.ui,
    fontSize: theme.fontSize.sm,
    lineHeight: Math.round(theme.fontSize.sm * 1.5),
    paddingHorizontal: theme.spacing[2],
    paddingVertical: theme.spacing[1],
  },
}));
