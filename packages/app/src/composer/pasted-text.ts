/** Native inputs retain their platform clipboard handling. */
export function resolveLinkedClipboardMarkdown(
  _clipboard: Pick<DataTransfer, "getData"> | null,
): string | null {
  return null;
}

/** Native clipboards hand over no HTML to convert. */
export function convertLinkedPasteToMarkdown(
  _html: string | null,
  _plainText: string,
): string | null {
  return null;
}
