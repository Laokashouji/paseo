import { cdp } from "vitest/browser";

/** Shows `text` as the IME's uncommitted composition, with the caret at its end. */
export async function composeText(text: string): Promise<void> {
  await cdp().send("Input.imeSetComposition", {
    text,
    selectionStart: text.length,
    selectionEnd: text.length,
  });
}

/** Commits the composition as `text`, as an IME does when the user accepts it. */
export async function commitComposition(text: string): Promise<void> {
  await cdp().send("Input.insertText", { text });
}

/** Abandons the composition without committing, as an IME does when the user cancels it. */
export async function cancelComposition(): Promise<void> {
  await cdp().send("Input.imeSetComposition", { text: "", selectionStart: 0, selectionEnd: 0 });
}

/** Presses Enter while composing: the browser reports it as an IME key (`Process`, key code 229). */
export async function pressEnterWhileComposing(): Promise<void> {
  await cdp().send("Input.dispatchKeyEvent", {
    type: "rawKeyDown",
    key: "Process",
    code: "Enter",
    windowsVirtualKeyCode: 229,
    nativeVirtualKeyCode: 229,
  });
}

/** Releases the Enter key that confirmed a composition. */
export async function releaseEnter(): Promise<void> {
  await cdp().send("Input.dispatchKeyEvent", {
    type: "keyUp",
    key: "Enter",
    code: "Enter",
    windowsVirtualKeyCode: 13,
  });
}
