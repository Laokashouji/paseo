import { useId, useMemo } from "react";
import { usePromptLanguage } from "@/agent-commands";
import { PromptPillLinksContext } from "@/components/markdown/link-mode";
import { MarkdownRenderer, type MarkdownRendererProps } from "@/components/markdown/renderer";
import { preparePromptMarkdown, type PromptTextProps } from "@/rich-text";

export type PromptBodyProps = Pick<
  MarkdownRendererProps,
  "text" | "client" | "serverId" | "workspaceRoot"
> & {
  style: PromptTextProps["style"];
};

export function PromptBody({ text, client, serverId, workspaceRoot }: PromptBodyProps) {
  const language = usePromptLanguage();
  const id = useId();
  const prepared = useMemo(() => preparePromptMarkdown(text, language, id), [text, language, id]);
  return (
    <PromptPillLinksContext.Provider value={prepared?.pills ?? null}>
      <MarkdownRenderer
        text={prepared?.markdown ?? text}
        client={client}
        serverId={serverId}
        workspaceRoot={workspaceRoot}
      />
    </PromptPillLinksContext.Provider>
  );
}
