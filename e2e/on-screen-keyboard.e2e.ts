import type { Page } from '@playwright/test';
import { expect, expectNote, formula, openNote, test } from './helpers';

// The formula editor's on-screen math keyboard, as on an iPad. Its keys are
// commands to the formula editor rather than keys pressed; they should work
// as a physical keyboard's do (src/math/mathfield.ts).

test.use({ hasTouch: true, isMobile: true, viewport: { width: 834, height: 1194 } });

/**
 * Taps a key of the on-screen keyboard's visible layer: a letter, `abc` (to
 * the letters), `<BS>`, `<CR>` or `<Right>`.
 */
async function tap(page: Page, key: string): Promise<void> {
  const point = await page.evaluate((key) => {
    const icons: Record<string, string> = {
      '<BS>': '#svg-delete-backward',
      '<CR>': '#svg-commit',
      '<Right>': '#svg-arrow-right',
    };
    const layer = document.querySelector('.MLK__layer.is-visible');
    const keys = [...(layer?.querySelectorAll('.MLK__keycap, .action, [data-layer]') ?? [])];
    const found = keys.find((element) =>
      key in icons
        ? element.querySelector('use')?.getAttribute('xlink:href') === icons[key]
        : // A letter's key shows its capital too.
          [key, key + key.toUpperCase()].includes(element.textContent?.trim() ?? ''),
    );
    const box = found?.getBoundingClientRect();
    return box && { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  }, key);
  if (!point) throw new Error(`No key ${key} on the on-screen keyboard`);
  await page.touchscreen.tap(point.x, point.y);
  await page.waitForTimeout(50);
}

async function tapKeys(page: Page, ...keys: string[]): Promise<void> {
  for (const key of keys) await tap(page, key);
}

const keyboardShown = (page: Page) => page.evaluate(() => window.mathVirtualKeyboard.visible);

/**
 * Waits for the on-screen keyboard to be in place: it slides up from below to
 * the window's bottom, and stays there a moment (a tap before that is lost).
 */
async function keyboardInPlace(page: Page): Promise<void> {
  await page.waitForFunction(() => {
    const keyboard = document.querySelector('.MLK__layer.is-visible')?.getBoundingClientRect();
    const seen = window as Window & { keyboardTop?: number; keyboardSince?: number };
    // At the bottom, give or take a pixel or two.
    if (!keyboard || keyboard.height === 0 || keyboard.bottom > window.innerHeight + 4) {
      seen.keyboardTop = undefined;
      return false;
    }
    if (seen.keyboardTop !== keyboard.top) {
      seen.keyboardTop = keyboard.top;
      seen.keyboardSince = performance.now();
      return false;
    }
    return performance.now() - (seen.keyboardSince ?? 0) > 400;
  });
}

/** Taps the key of the on-screen keyboard's visible layer that inserts `latex`. */
async function tapKeyFor(page: Page, latex: string): Promise<void> {
  const point = await page.evaluate((latex) => {
    // What each key does, by the id of its element.
    const keys = (window.mathVirtualKeyboard as unknown as { keycapRegistry: Record<string, { latex?: string }> }).keycapRegistry;
    const found = [...document.querySelectorAll('.MLK__layer.is-visible [id]')].find((element) => keys[element.id]?.latex === latex);
    const box = found?.getBoundingClientRect();
    return box && { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  }, latex);
  if (!point) throw new Error(`No key for ${latex} on the on-screen keyboard`);
  await page.touchscreen.tap(point.x, point.y);
  await page.waitForTimeout(50);
}

/** Starts a formula with the toolbar's button, as on an iPad, the keyboard showing its numbers. */
async function openOnScreen(page: Page, button: '#add-inline' | '#add-display', note = 'ab\n'): Promise<void> {
  await openNote(page, note, {});
  await page.tap(button);
  await page.locator('math-field').waitFor();
  await keyboardInPlace(page);
}

/** As `openOnScreen`, then to the keyboard's letters. */
async function startFormula(page: Page, button: '#add-inline' | '#add-display', note = 'ab\n'): Promise<void> {
  await openOnScreen(page, button, note);
  await tap(page, 'abc');
  await expect(page.locator('.MLK__layer.is-visible .MLK__keycap', { hasText: 'qQ' })).toBeVisible();
}

const value = async (page: Page) => (await formula(page))?.value;

test('lim makes a limit', async ({ page }) => {
  await startFormula(page, '#add-inline');
  await tapKeys(page, 'l', 'i', 'm');
  await expect.poll(() => value(page)).toBe('\\lim_{\\placeholder{}\\to\\placeholder{}}');
});

test('sin makes the sine', async ({ page }) => {
  await startFormula(page, '#add-inline');
  await tapKeys(page, 's', 'i', 'n', 'x');
  await expect.poll(() => value(page)).toBe('\\sin x');
});

test('Backspace takes back a letter, as on a physical keyboard', async ({ page }) => {
  await startFormula(page, '#add-inline');
  await tapKeys(page, 'l', 'i', 'n', '<BS>', 'm');
  await expect.poll(() => value(page)).toBe('\\lim_{\\placeholder{}\\to\\placeholder{}}');
});

test('a word that is no shortcut stays letters', async ({ page }) => {
  await startFormula(page, '#add-inline');
  await tapKeys(page, 'l', 'i', '<BS>', 'm');
  await expect.poll(() => value(page)).toBe('lm');
});

test('Enter leaves a formula within text', async ({ page }) => {
  await startFormula(page, '#add-inline');
  await tapKeys(page, 'x', '<CR>');
  await expect(page.locator('math-field')).toHaveCount(0);
  await expectNote(page, '$x$ab\n');
});

test('Enter starts a new line of math in a formula on its own lines', async ({ page }) => {
  await startFormula(page, '#add-display');
  await tapKeys(page, 'a', '<CR>', 'b');
  await expectNote(page, '$$\n\\begin{gathered}\n  a\\\\\n  b\n\\end{gathered}\n$$\nab\n');
  // Enter on an empty new line leaves the formula.
  await tapKeys(page, '<CR>', '<CR>');
  await expect(page.locator('math-field')).toHaveCount(0);
});

test.describe('the keyboard goes once no formula is edited', () => {
  for (const [name, leave] of [
    ['after Enter', (page: Page) => tapKeys(page, '<CR>')],
    ['after moving out past the end', (page: Page) => tapKeys(page, '<Right>')],
    ['after tapping the text', (page: Page) => page.locator('.cm-line').nth(2).tap()],
  ] as const) {
    test(name, async ({ page }) => {
      await startFormula(page, '#add-inline', 'ab\n\nmore text\n');
      await tapKeys(page, 'x');
      await leave(page);
      await expect(page.locator('math-field')).toHaveCount(0);
      await expect.poll(() => keyboardShown(page)).toBe(false);
    });
  }
});

test('the keyboard stays from one formula to the next', async ({ page }) => {
  await openNote(page, 'First $a+1$ and then $b+2$ text\n', {});
  await page.locator('.cm-math-inline').first().tap();
  await keyboardInPlace(page);
  await page.locator('.cm-math-inline').nth(1).tap();
  await expect.poll(async () => (await formula(page))?.value).toBe('b+2');
  // Never hidden on the way, to show again.
  for (let i = 0; i < 10; i++) {
    expect(await keyboardShown(page)).toBe(true);
    await page.waitForTimeout(50);
  }
});

test.describe('the keys for e and i put letters, which exponents go on', () => {
  // [the key's LaTeX, then the exponent key's, the formula after]
  for (const [key, exponent, after] of [
    ['\\exponentialE', '#@^2}', 'e^2'],
    ['\\imaginaryI', '#@^2}', 'i^2'],
    ['\\exponentialE', '#@^{#0}}', 'e^{\\placeholder{}}'],
  ] as const) {
    test(`${key} then ${exponent}`, async ({ page }) => {
      await openOnScreen(page, '#add-inline');
      await tapKeyFor(page, key);
      await tapKeyFor(page, exponent);
      await expect.poll(() => value(page)).toBe(after);
    });
  }

  test('and the note has the letter', async ({ page }) => {
    await openOnScreen(page, '#add-inline');
    await tapKeyFor(page, '\\exponentialE');
    await tapKeyFor(page, '#@^2}');
    await expectNote(page, '$e^2$ab\n');
  });
});
