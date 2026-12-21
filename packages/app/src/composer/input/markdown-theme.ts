import type { Theme } from "@/styles/theme";
import type { ComposerMarkdownTheme } from "./markdown-language.web";
import { resolveMarkdownLinkColor } from "@/components/markdown/link-color";

export function composerMarkdownTheme(theme: Theme): ComposerMarkdownTheme {
  return {
    colorScheme: theme.colorScheme,
    foreground: theme.colors.foreground,
    foregroundMuted: theme.colors.foregroundMuted,
    foregroundExtraMuted: theme.colors.foregroundExtraMuted,
    accent: theme.colors.accent,
    accentBright: theme.colors.accentBright,
    linkColor: resolveMarkdownLinkColor(theme),
    accentForeground: theme.colors.accentForeground,
    border: theme.colors.border,
    codeBackground: theme.colors.surface2,
    selection: theme.colors.terminal.selectionBackground,
    cursor: theme.colors.terminal.cursor,
    uiFont: theme.fontFamily.ui,
    monoFont: theme.fontFamily.mono,
    contentFontSize: theme.fontSize.content,
    codeFontSize: theme.fontSize.code,
    syntax: theme.colors.syntax,
  };
}
