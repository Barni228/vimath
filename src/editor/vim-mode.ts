import { Vim, getCM } from '@replit/codemirror-vim';
import type { CodeMirrorV } from '@replit/codemirror-vim';
import type { EditorView } from '@codemirror/view';

// The note's vim mode as seen from formulas: which mode the text is in, so a
// formula opens in the same one, and putting the text back in a mode when a
// formula is left.

export type VimMode = 'normal' | 'insert';

/** The text's vim mode, or null when vim mode is off. Visual mode counts as normal. */
export function textVimMode(view: EditorView): VimMode | null {
  const vim = getCM(view)?.state.vim;
  if (!vim) return null;
  return vim.insertMode ? 'insert' : 'normal';
}

/** Puts the text in `mode`, leaving the cursor where it is. */
export function setTextVimMode(view: EditorView, mode: VimMode): void {
  const cm = getCM(view) as CodeMirrorV | null;
  const vim = cm?.state.vim;
  if (!cm || !vim) return;
  if (mode === 'normal') {
    if (vim.visualMode) Vim.exitVisualMode(cm, false);
    if (vim.insertMode) Vim.exitInsertMode(cm, true);
  } else if (!vim.insertMode) {
    if (vim.visualMode) Vim.exitVisualMode(cm, false);
    Vim.handleKey(cm, 'i', 'mapping');
  }
}

/** Hands keys to vim in the text, as if typed there. */
export function typeInText(view: EditorView, keys: string[]): void {
  const cm = getCM(view);
  if (!cm) return;
  for (const key of keys) Vim.handleKey(cm, key, 'user');
}

/**
 * Shows a formula's vim mode in the status line under the note, and the keys
 * typed so far of a command; with `mode` null, the text's own again.
 */
export function showFormulaMode(view: EditorView, mode: VimMode | null, pending = ''): void {
  // The status line belongs to the vim extension, which keeps no API for it.
  const plugin = getCM(view)?.state.vimPlugin as
    | { statusButton?: HTMLElement; dom?: HTMLElement; updateStatus?: () => void }
    | undefined;
  if (!plugin?.statusButton || !plugin.dom) return;
  if (mode === null) {
    plugin.updateStatus?.();
    return;
  }
  plugin.statusButton.textContent = `--${mode.toUpperCase()}--`;
  plugin.dom.textContent = pending;
}
