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

/** What a vim register holds: text, and whether it is whole lines. */
export interface RegisterText {
  text: string;
  linewise: boolean;
}

/**
 * Vim's register `name` (the unnamed one if none), shared by the text and
 * formulas. The system clipboard (`+` and `*`) is never used for formulas.
 */
export function readRegister(name?: string): RegisterText | null {
  const register = Vim.getRegisterController().getRegister(clipboardless(name));
  const text = register.toString();
  return text ? { text, linewise: register.linewise } : null;
}

/** Puts text in vim's registers, as yanking (`y`) or deleting (`d`, `c`) does. */
export function writeRegister(name: string | undefined, operator: 'yank' | 'delete' | 'change', value: RegisterText): void {
  Vim.getRegisterController().pushText(clipboardless(name), operator, value.text, value.linewise);
}

function clipboardless(name?: string): string | undefined {
  return name === '+' || name === '*' ? undefined : name;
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
export function showFormulaMode(view: EditorView, mode: string | null, pending = ''): void {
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
