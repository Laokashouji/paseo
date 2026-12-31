import { Text, View } from "react-native";
import {
  forwardRef,
  useCallback,
  useContext,
  useMemo,
  useState,
  type ComponentProps,
  type CSSProperties,
  type KeyboardEvent,
  type MouseEvent,
} from "react";
import {
  registerKaTeXStyleLoader,
  type CodeBlockRendererProps,
  type LinkRendererProps,
  type MarkdownRenderers,
} from "react-native-enriched-markdown";
import { StyleSheet } from "react-native-unistyles";
import { buildInternalLinkRoute } from "@getpaseo/protocol/internal-link";
import { classifyLink } from "@getpaseo/protocol/link-classification";
import { isExternalHref, parseFileProtocolUrl } from "@/assistant-file-links/parse";
import { useFileLink } from "@/assistant-file-links";
import {
  MARKDOWN_COPY_LINK_TITLE_ATTRIBUTE,
  MARKDOWN_COPY_RECOGNIZED_LINK_ATTRIBUTE,
} from "@/assistant-selection-copy/markup";
import { getIsElectron } from "@/constants/platform";
import { useForgeShorthand } from "@/git/forge-shorthand";
import { Tooltip, TooltipTrigger, TooltipContent } from "@/components/ui/tooltip";
import { useStableEvent } from "@/hooks/use-stable-event";
import { useOpenLinkMenu } from "./link-menu";
import { resolveWebLinkUnderlineColor } from "./link-color";
import { WebTable } from "./table-block.web";
import { MarkdownInTableContext } from "./table-context";
import { PENDING_MARKDOWN_LINK } from "./streaming";
import { LinkModeContext, PromptPillLinksContext } from "./link-mode";
import { FencedCodeBlock, useRenderedCodeFence } from "./fence";
import { isRecognizedLink, markdownLinkSource } from "./source";
import { WebBlockquote } from "./quote-block.web";

function WebCodeBlock(block: CodeBlockRendererProps) {
  const rendered = useRenderedCodeFence(block);
  return rendered ?? <FencedCodeBlock code={block.code} language={block.language} />;
}

// The library styles links inline, so we replace its `textDecoration` shorthand with
// longhands to show a soft resting underline that sharpens on hover while keeping
// recognized inline-code paths clean until hovered.
function resolveWebLinkStyle({
  baseStyle,
  inTable,
  interactive,
  hovered,
  inlineCode,
}: {
  baseStyle: CSSProperties | undefined;
  inTable: boolean;
  interactive: boolean;
  hovered: boolean;
  inlineCode: boolean;
}): CSSProperties {
  const { textDecoration: _baseTextDecoration, ...restBase } = baseStyle ?? {};
  const overflowWrap = inTable ? ("break-word" as const) : ("anywhere" as const);
  if (!interactive) {
    return {
      ...restBase,
      overflowWrap,
      textDecorationLine: "none",
    };
  }
  if (inlineCode) {
    return hovered
      ? {
          ...restBase,
          overflowWrap,
          textDecorationLine: "underline",
          textDecorationThickness: "1px",
          textUnderlineOffset: "2px",
          textDecorationSkipInk: "auto",
          textDecorationColor: "currentColor",
        }
      : {
          ...restBase,
          overflowWrap,
          textDecorationLine: "none",
        };
  }
  const inkColor = typeof restBase.color === "string" ? restBase.color : undefined;
  return {
    ...restBase,
    overflowWrap,
    textDecorationLine: "underline",
    textDecorationThickness: "1px",
    textUnderlineOffset: "3px",
    textDecorationSkipInk: "auto",
    textDecorationColor: hovered ? "currentColor" : resolveWebLinkUnderlineColor(inkColor),
  };
}

/** What every link that can be pressed shares: it wraps, and underlines under the pointer. */
function usePressableLinkProps(base: CSSProperties | undefined, inlineCode = false) {
  const inTable = useContext(MarkdownInTableContext);
  const [hovered, setHovered] = useState(false);
  const onMouseEnter = useCallback(() => setHovered(true), []);
  const onMouseLeave = useCallback(() => setHovered(false), []);
  const style = useMemo(
    () => ({
      ...resolveWebLinkStyle({ baseStyle: base, interactive: true, inTable, inlineCode, hovered }),
      cursor: "pointer",
    }),
    [base, hovered, inTable, inlineCode],
  );
  return { style, onMouseEnter, onMouseLeave };
}

type WebLinkAppearanceProps = Pick<LinkRendererProps, "anchorProps" | "children">;

/** Link-styled text that does nothing: its address is still arriving, or will never be opened. */
function InertWebLink({
  anchorProps,
  children,
  pending = false,
}: WebLinkAppearanceProps & { pending?: boolean }) {
  const inTable = useContext(MarkdownInTableContext);
  const style = useMemo(
    () =>
      resolveWebLinkStyle({
        baseStyle: anchorProps.style,
        inTable,
        interactive: pending,
        hovered: false,
        inlineCode: false,
      }),
    [anchorProps.style, inTable, pending],
  );
  return <span style={style}>{children}</span>;
}

/**
 * An anchor without `href`, so neither a middle-click nor the browser's link menu can follow the
 * pressed text as a relative URL. The browser then gives it no focus, cursor or keyboard press.
 */
function PressOnlyWebLink({ anchorProps, children }: WebLinkAppearanceProps) {
  const pressableProps = usePressableLinkProps(anchorProps.style);
  const handleKeyDown = useCallback((event: KeyboardEvent<HTMLAnchorElement>) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    event.currentTarget.click();
  }, []);
  // Everything the library forwards except what navigates, or names where it would.
  const {
    href: _href,
    target: _target,
    rel: _rel,
    title: _title,
    onContextMenu: _onContextMenu,
    ...pressProps
  } = anchorProps;
  // Selection copy pastes it as the text the reply showed, like any link Paseo recognized.
  const copyProps = { [MARKDOWN_COPY_RECOGNIZED_LINK_ATTRIBUTE]: "true" };
  return (
    <a
      {...pressProps}
      {...copyProps}
      {...pressableProps}
      role="link"
      tabIndex={0}
      onKeyDown={handleKeyDown}
    >
      {children}
    </a>
  );
}

function WebLink(props: LinkRendererProps) {
  const mode = useContext(LinkModeContext)(props.link);
  const pill = useContext(PromptPillLinksContext)?.get(props.link.url);
  if (pill) return pill;
  if (mode === "inert") {
    return (
      <InertWebLink
        anchorProps={props.anchorProps}
        pending={props.link.url === PENDING_MARKDOWN_LINK}
      >
        {props.children}
      </InertWebLink>
    );
  }
  if (mode === "press") {
    return <PressOnlyWebLink anchorProps={props.anchorProps}>{props.children}</PressOnlyWebLink>;
  }
  return <NavigableWebLink {...props} />;
}

function resolveWebAnchorHref(rawHref: string | undefined): string | undefined {
  if (!rawHref) return undefined;
  if (parseFileProtocolUrl(rawHref) || /^[A-Za-z]:[\\/]/.test(rawHref)) {
    return rawHref;
  }
  const classified = classifyLink(rawHref);
  if (classified.kind === "block") {
    // Blocked schemes and unroutable paseo:// links become inert spans.
    // Non-URL strings (reason === "invalid") stay intact for relative/workspace file paths.
    return classified.reason === "invalid" ? rawHref : undefined;
  }
  if (classified.kind === "internal") {
    // On plain browser Web, rewrite navigable paseo:// links to their in-app route so
    // middle-click opens a new Paseo Web tab instead of launching Desktop. On Electron,
    // keep paseo:// so setWindowOpenHandler routes it through the desktop opener.
    return getIsElectron() ? rawHref : buildInternalLinkRoute(classified.target);
  }
  return rawHref;
}

function matchesLinkDestination(
  text: string | null,
  rawDestination: string | undefined,
  destination: string,
  isWebUrl: boolean,
): boolean {
  const trimmed = text?.trim();
  if (!trimmed) return false;
  if (trimmed === rawDestination || trimmed === destination) return true;
  if (!isWebUrl) return false;
  const classified = classifyLink(trimmed);
  return classified.kind === "web" && classified.url === destination;
}

interface WebLinkTooltipState {
  skipTooltip: boolean;
  title: string | null;
  destination: string | null;
}

function resolveWebLinkTooltip(input: {
  forgeUrl: string | null | undefined;
  tooltipPath: string | null;
  rawDestination: string | undefined;
  rawTitle: string | undefined;
  visibleText: string | null;
}): WebLinkTooltipState {
  const { forgeUrl, tooltipPath, rawDestination, rawTitle, visibleText } = input;
  const knownDestination = forgeUrl ?? tooltipPath ?? null;
  // File tokens like `README.md:10` or `C:\Users\Me\App.ts` parse as valid schemes in `new URL`;
  // require `isExternalHref` so unresolved file links do not show a lowercased pseudo-URL.
  const classified =
    !knownDestination && rawDestination && isExternalHref(rawDestination)
      ? classifyLink(rawDestination)
      : null;
  const destination =
    knownDestination ?? (classified && classified.kind !== "block" ? classified.url : null);
  const title = rawTitle?.trim() || null;
  const isWebUrl = classified?.kind === "web";

  if (
    !knownDestination &&
    !title &&
    destination !== null &&
    matchesLinkDestination(visibleText, rawDestination, destination, isWebUrl)
  ) {
    return { skipTooltip: true, title: null, destination: null };
  }

  const showDestination =
    destination !== null && !matchesLinkDestination(title, rawDestination, destination, isWebUrl);

  return {
    skipTooltip: false,
    title,
    destination: showDestination ? destination : null,
  };
}

function WebLinkTooltipBody({
  title,
  destination,
}: {
  title: string | null;
  destination: string | null;
}) {
  if (title && destination) {
    return (
      <View style={styles.tooltipBody}>
        <Text selectable={false} style={styles.tooltipTitle}>
          {title}
        </Text>
        <Text selectable={false} style={styles.tooltipDestination}>
          {destination}
        </Text>
      </View>
    );
  }
  return (
    <Text selectable={false} style={styles.tooltipPath}>
      {title ?? destination}
    </Text>
  );
}

function NavigableWebLink({ link, anchorProps, plainText, children }: LinkRendererProps) {
  const forgeShorthand = useForgeShorthand();
  // A forge reference like `#12` carries its web URL so hover, copy and new-tab opens work.
  const forgeUrl = link.sourceType === "text" ? forgeShorthand?.resolve(link.url) : null;
  const { tooltipPath, onHoverIn } = useFileLink(
    forgeUrl ? markdownLinkSource(forgeUrl) : markdownLinkSource(link.url, link.sourceType),
  );
  const rawDestination = forgeUrl ?? anchorProps.href;
  const resolvedHref = resolveWebAnchorHref(rawDestination);
  const visibleText = plainText ?? null;
  const tooltipState = useMemo(
    () =>
      resolveWebLinkTooltip({
        forgeUrl,
        tooltipPath,
        rawDestination,
        rawTitle: anchorProps.title,
        visibleText,
      }),
    [anchorProps.title, forgeUrl, rawDestination, tooltipPath, visibleText],
  );
  const hasTooltipContent =
    !tooltipState.skipTooltip && (tooltipState.title !== null || tooltipState.destination !== null);
  const pressableProps = usePressableLinkProps(
    anchorProps.style,
    link.sourceType === "inline-code",
  );
  // Selection copy pastes a link Paseo recognized as the text the reply showed.
  const recognized = isRecognizedLink(link);
  const copyAnchorProps = useMemo(() => {
    const base =
      hasTooltipContent && anchorProps.title !== undefined
        ? {
            ...anchorProps,
            title: undefined,
            [MARKDOWN_COPY_LINK_TITLE_ATTRIBUTE]: anchorProps.title,
          }
        : anchorProps;
    return recognized ? { ...base, [MARKDOWN_COPY_RECOGNIZED_LINK_ATTRIBUTE]: "true" } : base;
  }, [anchorProps, hasTooltipContent, recognized]);
  const openLinkMenu = useOpenLinkMenu();
  const handleContextMenu = useStableEvent((event: MouseEvent) => {
    const point = { x: event.pageX, y: event.pageY };
    if (!openLinkMenu?.({ url: link.url, sourceType: link.sourceType }, point)) return;
    event.preventDefault();
    event.stopPropagation();
  });
  if (resolvedHref === undefined) {
    return <InertWebLink anchorProps={anchorProps}>{children}</InertWebLink>;
  }
  const anchor = (
    <a
      {...copyAnchorProps}
      {...pressableProps}
      href={resolvedHref}
      onContextMenu={handleContextMenu}
    >
      {children}
    </a>
  );
  if (tooltipState.skipTooltip) {
    return anchor;
  }
  return (
    <Tooltip delayDuration={400}>
      <TooltipTrigger asChild onHoverIn={onHoverIn} onFocus={onHoverIn}>
        <InlineLinkTrigger>{anchor}</InlineLinkTrigger>
      </TooltipTrigger>
      {hasTooltipContent ? (
        <TooltipContent side="top" align="start" maxWidth={520}>
          <WebLinkTooltipBody title={tooltipState.title} destination={tooltipState.destination} />
        </TooltipContent>
      ) : null}
    </Tooltip>
  );
}
// TooltipTrigger also supplies native Pressable handlers; forward only DOM events.
// A View renders a div, which is invalid inside the library's prose paragraphs.
const InlineLinkTrigger = forwardRef<HTMLSpanElement, ComponentProps<"span">>(
  function InlineLinkTrigger(
    { children, onPointerEnter, onPointerLeave, onMouseEnter, onMouseLeave, onFocus, onBlur },
    ref,
  ) {
    return (
      <span
        ref={ref}
        onPointerEnter={onPointerEnter}
        onPointerLeave={onPointerLeave}
        onMouseEnter={onMouseEnter}
        onMouseLeave={onMouseLeave}
        onFocus={onFocus}
        onBlur={onBlur}
      >
        {children}
      </span>
    );
  },
);
const styles = StyleSheet.create((theme) => ({
  tooltipBody: {
    gap: theme.spacing[0.5],
  },
  tooltipPath: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.normal,
  },
  tooltipTitle: {
    color: theme.colors.foreground,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.medium,
  },
  tooltipDestination: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.normal,
  },
}));

const NESTED_ORDERED_LIST_STYLE_ID = "paseo-markdown-nested-ol-css";
const NESTED_ORDERED_LIST_CSS = [
  ".enrm-text ol { list-style-type: decimal; }",
  ".enrm-text ol ol { list-style-type: lower-alpha; }",
  ".enrm-text ol ol ol { list-style-type: lower-roman; }",
  ".enrm-text ol ol ol ol { list-style-type: decimal; }",
  ".enrm-text ol ol ol ol ol { list-style-type: lower-alpha; }",
  ".enrm-text ol ol ol ol ol ol { list-style-type: lower-roman; }",
].join("\n");

function ensureNestedOrderedListStyles(): void {
  if (typeof document === "undefined") return;
  if (document.getElementById(NESTED_ORDERED_LIST_STYLE_ID) !== null) return;
  const style = document.createElement("style");
  style.id = NESTED_ORDERED_LIST_STYLE_ID;
  style.textContent = NESTED_ORDERED_LIST_CSS;
  document.head.appendChild(style);
}

ensureNestedOrderedListStyles();

registerKaTeXStyleLoader(async () => {
  const mod = await import("./katex-styles.web");
  mod.ensureKaTeXStyles();
});

export const WEB_RENDERERS: MarkdownRenderers = {
  codeBlock: WebCodeBlock,
  link: WebLink,
  blockquote: WebBlockquote,
  table: WebTable,
};
