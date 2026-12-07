import { expect, test as base } from '@playwright/test';
import type { Page } from '@playwright/test';
import type { EditorView } from '@codemirror/view';
import type { MathfieldElement } from 'mathlive';

declare global {
  interface Window {
    /** The note's editor, exposed by the dev server. */
    editorView: EditorView;
  }
}

/** Every test fails if the page logs an error or throws. */
export const test = base.extend<{ pageErrors: string[] }>({
  pageErrors: [
    async ({ page }, use) => {
      const errors: string[] = [];
      page.on('pageerror', (error) => errors.push(String(error)));
      page.on('console', (message) => {
        if (message.type() === 'error') errors.push(message.text());
      });
      await use(errors);
      expect(errors).toEqual([]);
    },
    { auto: true },
  ],
});

export { expect };

export interface Settings {
  vimMode?: boolean;
  alignAtEquals?: boolean;
  fullSizeFractions?: boolean;
}

/** Opens the app with a single note, `content`, and the given settings. */
export async function openNote(page: Page, content: string, settings: Settings = { vimMode: true }): Promise<void> {
  await page.addInitScript(
    ([content, settings]) => {
      // Only on the first load: a reload keeps what the test did.
      if (sessionStorage.getItem('seeded')) return;
      sessionStorage.setItem('seeded', 'yes');
      localStorage.clear();
      const now = Date.now();
      localStorage.setItem('math-notes/notes', JSON.stringify([{ id: 'note', content, created: now, updated: now }]));
      localStorage.setItem('math-notes/current', 'note');
      localStorage.setItem('math-notes/settings', JSON.stringify(settings));
    },
    [content, settings] as const,
  );
  await page.goto('/');
  await page.waitForFunction(() => window.editorView !== undefined);
}

/** Puts the note's cursor at `pos`. */
export async function cursorAt(page: Page, pos: number): Promise<void> {
  await page.evaluate((pos) => {
    window.editorView.dispatch({ selection: { anchor: pos } });
    window.editorView.focus();
  }, pos);
}

// Keys written the way vim writes them: `dw`, `ciwz<Esc>`, `<C-r>`.
const NAMED_KEYS: Record<string, string> = {
  Esc: 'Escape',
  CR: 'Enter',
  Space: 'Space',
  BS: 'Backspace',
  Del: 'Delete',
  Left: 'ArrowLeft',
  Right: 'ArrowRight',
  Up: 'ArrowUp',
  Down: 'ArrowDown',
  'S-Left': 'Shift+ArrowLeft',
  'S-Right': 'Shift+ArrowRight',
  'C-r': 'Control+r',
};

/** Presses keys one at a time, written as in vim: `d2w`, `cwz<Esc>`, `<C-r>`. */
export async function press(page: Page, keys: string): Promise<void> {
  for (const [, name, char] of keys.matchAll(/<([\w-]+)>|([\s\S])/g)) {
    if (name !== undefined && !(name in NAMED_KEYS)) throw new Error(`No key named <${name}>`);
    await page.keyboard.press(name !== undefined ? NAMED_KEYS[name] : char === ' ' ? 'Space' : char);
    // Some keys finish their work a moment later, on a timer or the next frame.
    await page.waitForTimeout(10);
  }
}

/** The note's text. */
export function noteText(page: Page): Promise<string> {
  return page.evaluate(() => window.editorView.state.doc.toString());
}

/** Where the note's cursor is. */
export function noteCursor(page: Page): Promise<number> {
  return page.evaluate(() => window.editorView.state.selection.main.head);
}

export interface FormulaState {
  /** The formula editor's LaTeX. */
  value: string;
  /** Its selection: in normal mode, the symbol under vim's cursor. */
  from: number;
  to: number;
  selected: string;
}

/** The formula being edited, or null if none is. */
export function formula(page: Page): Promise<FormulaState | null> {
  return page.evaluate(() => {
    const mf = document.querySelector<MathfieldElement>('math-field');
    if (!mf) return null;
    const [a, b] = mf.selection.ranges[0];
    const [from, to] = [Math.min(a, b), Math.max(a, b)];
    return { value: mf.getValue(), from, to, selected: mf.getValue(from, to) };
  });
}

/** Waits for the note's text to be `text`. */
export async function expectNote(page: Page, text: string): Promise<void> {
  await expect.poll(() => noteText(page)).toBe(text);
}

/** Waits for vim's cursor in the formula to be on `latex`. */
export async function expectCursorOn(page: Page, latex: string): Promise<void> {
  await expect.poll(async () => (await formula(page))?.selected).toBe(latex);
}

/**
 * Opens a note with vim mode on (or `settings`) and the formula at `pos` in
 * vim's normal mode, as Enter on it in the text does.
 */
export async function editFormula(page: Page, content: string, pos = 0, settings?: Settings): Promise<void> {
  await openNote(page, content, settings);
  await cursorAt(page, pos);
  await press(page, '<CR>');
  await page.locator('math-field.vim-normal').waitFor();
}
