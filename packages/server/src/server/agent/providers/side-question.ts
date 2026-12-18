import type { AgentSideQuestionInput } from "../agent-sdk-types.js";

export function sideQuestionPrompt({ question, history }: AgentSideQuestionInput): string {
  if (!question.trim()) throw new Error("Side question cannot be empty");
  return [
    "This is a separate, read-only side question. Treat the main conversation as background only.",
    "Answer the question without continuing the main task, making changes, running commands, or delegating work.",
    ...(history?.length
      ? ["Previous side questions and answers (JSON):", JSON.stringify(history)]
      : []),
    "Current side question:",
    question.trim(),
  ].join("\n");
}
