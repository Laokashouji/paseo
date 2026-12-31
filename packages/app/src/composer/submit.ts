import { retainAttachmentForGarbageCollection } from "@/attachments/gc-retention";
import { composeMessageWithQuotes } from "@/chat-quotes/format";
import type { DraftQuote } from "@/chat-quotes/types";
import { i18n } from "@/i18n/i18next";
import { isDaemonConnectionLostError } from "@/utils/daemon-connection-error";

export type AgentInputSubmitResult = "noop" | "queued" | "submitted" | "failed";

function collectManagedAttachmentIds(attachments: readonly unknown[]): string[] {
  const ids: string[] = [];
  for (const attachment of attachments) {
    if (typeof attachment !== "object" || attachment === null || !("kind" in attachment)) {
      continue;
    }
    if (
      attachment.kind === "image" &&
      "metadata" in attachment &&
      typeof attachment.metadata === "object" &&
      attachment.metadata !== null &&
      "id" in attachment.metadata &&
      typeof attachment.metadata.id === "string"
    ) {
      ids.push(attachment.metadata.id);
      continue;
    }
    if (
      attachment.kind === "browser_element" &&
      "attachment" in attachment &&
      typeof attachment.attachment === "object" &&
      attachment.attachment !== null &&
      "screenshot" in attachment.attachment &&
      typeof attachment.attachment.screenshot === "object" &&
      attachment.attachment.screenshot !== null &&
      "id" in attachment.attachment.screenshot &&
      typeof attachment.attachment.screenshot.id === "string"
    ) {
      ids.push(attachment.attachment.screenshot.id);
    }
  }
  return ids;
}

export interface AgentInputSubmitActionInput<TAttachment> {
  message: string;
  attachments: TAttachment[];
  quotes?: {
    read: () => readonly DraftQuote[];
    clear: () => void;
    restore: (quotes: readonly DraftQuote[]) => void;
  };
  hasExternalContent?: boolean;
  allowEmptySubmit?: boolean;
  submitBehavior?: "clear" | "preserve-and-lock";
  forceSend?: boolean;
  isAgentRunning: boolean;
  canSubmit: boolean;
  /** Resolves once the host has the message in its queue. */
  queueMessage: (input: { message: string; attachments: TAttachment[] }) => Promise<void>;
  submitMessage: (input: { message: string; attachments: TAttachment[] }) => Promise<void>;
  clearDraft: (lifecycle: "sent" | "abandoned") => void;
  setUserInput: (text: string) => void;
  setAttachments: (attachments: TAttachment[]) => void;
  getDraftRevision: () => number;
  setSendError: (message: string | null) => void;
  setIsProcessing: (isProcessing: boolean) => void;
  onSubmitError?: (error: unknown) => void;
  failedToSendMessage?: string;
}

function canDeliverMessage<TAttachment>(
  input: AgentInputSubmitActionInput<TAttachment>,
  message: string,
) {
  return (
    input.canSubmit &&
    Boolean(
      message || input.attachments.length || input.hasExternalContent || input.allowEmptySubmit,
    )
  );
}

function clearDraftForDelivery<TAttachment>(
  input: AgentInputSubmitActionInput<TAttachment>,
  activeQuotes: readonly DraftQuote[],
): number | null {
  if (input.submitBehavior === "preserve-and-lock") return null;
  if (activeQuotes.length > 0) input.quotes?.clear();
  input.setUserInput("");
  input.setAttachments([]);
  return input.getDraftRevision();
}

export async function submitAgentInput<TAttachment>(
  input: AgentInputSubmitActionInput<TAttachment>,
): Promise<AgentInputSubmitResult> {
  const trimmedMessage = input.message.trim();
  const activeQuotes = input.quotes?.read() ?? [];
  const message = composeMessageWithQuotes(trimmedMessage, activeQuotes);
  const attachments = input.attachments;

  if (!canDeliverMessage(input, message)) {
    return "noop";
  }

  const shouldQueue = input.isAgentRunning && !input.forceSend;

  // Retain local attachment files before clearing the draft so scheduled GC cannot
  // delete them while delivery is in flight (especially queued sends that add no
  // timeline row) or before a failed send restores them to the composer.
  const releaseAttachments = collectManagedAttachmentIds(attachments).map((id) =>
    retainAttachmentForGarbageCollection(id),
  );

  try {
    // Clear immediately so the submitted timeline row and composer state stay in sync.
    const submittedRevision = clearDraftForDelivery(input, activeQuotes);
    const draftUnchanged = () =>
      input.getDraftRevision() === submittedRevision && !input.quotes?.read().length;
    input.setSendError(null);
    input.setIsProcessing(true);

    try {
      const deliver = shouldQueue ? input.queueMessage : input.submitMessage;
      await deliver({ message, attachments });
      if (submittedRevision === null || draftUnchanged()) {
        input.clearDraft("sent");
      }
      input.setIsProcessing(false);
      return shouldQueue ? "queued" : "submitted";
    } catch (error) {
      input.onSubmitError?.(error);
      if (submittedRevision !== null && draftUnchanged()) {
        input.setUserInput(trimmedMessage);
        input.setAttachments(attachments);
        if (activeQuotes.length > 0) input.quotes?.restore(activeQuotes);
      }
      if (!(error instanceof SubmitErrorShownByCaller)) {
        input.setSendError(describeSendError(error, input.failedToSendMessage));
      }
      input.setIsProcessing(false);
      return "failed";
    }
  } finally {
    for (const release of releaseAttachments) {
      release();
    }
  }
}

/**
 * A rejection whose message the caller already shows through the composer's `error` prop. The
 * composer restores the draft and keeps no copy of the message.
 */
export class SubmitErrorShownByCaller extends Error {}

function describeSendError(error: unknown, fallback?: string): string {
  if (isDaemonConnectionLostError(error)) {
    return i18n.t("composer.errors.sendConnectionLost");
  }
  return error instanceof Error
    ? error.message
    : (fallback ?? i18n.t("composer.errors.failedToSend"));
}
