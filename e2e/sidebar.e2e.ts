import type { Page } from '@playwright/test';
import { editFormula, expect, noteText, openNote, test } from './helpers';

// Hiding the list of notes, for more room for the note, and showing it again.

const list = (page: Page) => page.locator('#sidebar');
const button = (page: Page) => page.locator('#toggle-sidebar');
const toggle = (page: Page) => page.keyboard.press('ControlOrMeta+Backslash');

test('⌘\\ hides the list of notes, and shows it again', async ({ page }) => {
  await openNote(page, 'Some text\n', {});
  await expect(list(page)).toBeVisible();
  await expect(button(page)).toHaveAttribute('aria-expanded', 'true');
  await toggle(page);
  await expect(list(page)).toBeHidden();
  await expect(button(page)).toHaveAttribute('aria-expanded', 'false');
  await expect(button(page)).toHaveAttribute('title', 'Show the notes (⌘\\)');
  // The note still has the keys: nothing was typed.
  await page.keyboard.type('!');
  await expect.poll(() => noteText(page)).toBe('!Some text\n');
  await toggle(page);
  await expect(list(page)).toBeVisible();
});

test('⌘\\ works in a formula, which stays open', async ({ page }) => {
  await editFormula(page, 'Some $x$ text\n', 5);
  await toggle(page);
  await expect(list(page)).toBeHidden();
  await expect(page.locator('math-field')).toBeFocused();
});

test('☰ hides it, and it stays hidden next time', async ({ page }) => {
  await openNote(page, 'Some text\n', {});
  await button(page).click();
  await expect(list(page)).toBeHidden();
  await page.reload();
  await page.waitForFunction(() => window.editorView !== undefined);
  await expect(list(page)).toBeHidden();
  await button(page).click();
  await expect(list(page)).toBeVisible();
});

test.describe('on a small screen', () => {
  test.use({ viewport: { width: 600, height: 800 } });

  test('slides it over the note, and away again', async ({ page }) => {
    await openNote(page, 'Some text\n', {});
    const app = page.locator('#app');
    await expect(app).not.toHaveClass(/sidebar-open/);
    await toggle(page);
    await expect(app).toHaveClass(/sidebar-open/);
    await expect(page.locator('#scrim')).toBeVisible();
    await toggle(page);
    await expect(app).not.toHaveClass(/sidebar-open/);
    await button(page).click();
    await expect(app).toHaveClass(/sidebar-open/);
    await page.locator('#scrim').click({ position: { x: 550, y: 400 } });
    await expect(app).not.toHaveClass(/sidebar-open/);
  });
});
