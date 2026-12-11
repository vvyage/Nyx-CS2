// Copies text for the user and clears it again after CLEAR_AFTER_MS. The main process writes the
// clipboard, because the renderer's navigator.clipboard is blocked by the permission handler.
// Copies are kept out of Windows clipboard history (Win+V). Only the most recent copy is tracked.
// The clear runs only while the clipboard still holds that text, so a later copy made outside
// Nyx is left alone. If the clipboard cannot be read, the copied text is cleared anyway.

export const CLEAR_AFTER_MS = 60 * 1000;

let clearTimer: number | null = null;
let lastCopied: string | null = null;

export async function copyToClipboard(text: string): Promise<void> {
  await window.sah.clipboardWrite(text);
  lastCopied = text;
  if (clearTimer !== null) window.clearTimeout(clearTimer);
  clearTimer = window.setTimeout(clearCopied, CLEAR_AFTER_MS);
}

async function clearCopied(): Promise<void> {
  clearTimer = null;
  const text = lastCopied;
  lastCopied = null;
  if (text === null) return;
  try {
    const current = await window.sah.clipboardRead().catch(() => null);
    if (current === null || current === text) await window.sah.clipboardClear();
  } catch {
    // The clipboard is unavailable. Nothing more to clear.
  }
}
