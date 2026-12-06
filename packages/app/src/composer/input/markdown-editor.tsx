import { FormTextInput } from "@/components/ui/form-field";
import { forwardRef } from "react";
import type { EditingTextInputHandle, EditingTextInputProps } from "@/components/ui/text-input";

export interface ComposerMarkdownInputProps extends EditingTextInputProps {
  fullscreen?: boolean;
  compact?: boolean;
  minHeight?: number;
  maxHeight?: number;
  onRenderedLinesChange?: (lines: number) => void;
}

/**
 * Native platforms stay on the platform EditingTextInput (PasteInput / TextInput) so
 * image pasting, hardware keyboard hooks, and Fabric measurement remain untouched.
 */
export const ComposerMarkdownInput = forwardRef<EditingTextInputHandle, ComposerMarkdownInputProps>(
  function ComposerMarkdownInputNative(
    {
      fullscreen: _fullscreen,
      compact: _compact,
      minHeight: _minHeight,
      maxHeight: _maxHeight,
      onRenderedLinesChange: _onRenderedLinesChange,
      ...props
    },
    ref,
  ) {
    return <FormTextInput appearance="flush" placeholderTone="extraMuted" {...props} ref={ref} />;
  },
);
