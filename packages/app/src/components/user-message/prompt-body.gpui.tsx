import { usePromptLanguage } from "@/agent-commands";
import { PromptText } from "@/rich-text";
import type { PromptBodyProps } from "./prompt-body";

export function PromptBody({ text, style }: PromptBodyProps) {
  const prompt = usePromptLanguage();
  return <PromptText source={text} prompt={prompt} style={style} />;
}
