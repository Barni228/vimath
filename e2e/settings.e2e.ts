import { readFileSync } from 'node:fs';
import type { Page } from '@playwright/test';
import { expect, openNote, test } from './helpers';

// The settings dialog, and turning vim mode on, which asks first.

const vimCheckbox = (page: Page) => page.locator('#vim-mode');
const question = (page: Page) => page.locator('#vim-confirm');
// Vim's status line under the note, there while vim mode is on.
const vimStatus = (page: Page) => page.locator('.cm-vim-panel');
const savedVimMode = (page: Page) =>
  page.evaluate(() => (JSON.parse(localStorage.getItem('vimath/settings') ?? '{}') as { vimMode?: boolean }).vimMode === true);

async function openSettings(page: Page, settings = {}): Promise<void> {
  await openNote(page, 'Some text\n', settings);
  await page.click('#show-settings');
  await expect(page.locator('#settings')).toBeVisible();
}

test.describe('turning vim mode on asks first', () => {
  test('and the answer turns it on', async ({ page }) => {
    await openSettings(page);
    await vimCheckbox(page).click();
    await expect(question(page)).toBeVisible();
    await expect(vimCheckbox(page)).not.toBeChecked();
    await page.getByRole('button', { name: 'Turn on vim mode' }).click();
    await expect(question(page)).toBeHidden();
    await expect(vimCheckbox(page)).toBeChecked();
    await expect(vimStatus(page)).toBeVisible();
    expect(await savedVimMode(page)).toBe(true);
  });

  for (const [name, cancel] of [
    ['Cancel leaves it off', (page: Page) => page.getByRole('button', { name: 'Cancel' }).click()],
    ['Esc leaves it off', (page: Page) => page.keyboard.press('Escape')],
    ['a click beside the question leaves it off', (page: Page) => page.mouse.click(5, 5)],
  ] as const) {
    test(name, async ({ page }) => {
      await openSettings(page);
      await vimCheckbox(page).click();
      await expect(question(page)).toBeVisible();
      await cancel(page);
      await expect(question(page)).toBeHidden();
      await expect(vimCheckbox(page)).not.toBeChecked();
      await expect(vimStatus(page)).toHaveCount(0);
      expect(await savedVimMode(page)).toBe(false);
    });
  }

  test('Cancel has the focus, so Enter does not turn it on', async ({ page }) => {
    await openSettings(page);
    await vimCheckbox(page).click();
    await expect(page.getByRole('button', { name: 'Cancel' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(question(page)).toBeHidden();
    await expect(vimCheckbox(page)).not.toBeChecked();
  });

  test('turning it off asks nothing', async ({ page }) => {
    await openSettings(page, { vimMode: true });
    await expect(vimCheckbox(page)).toBeChecked();
    await vimCheckbox(page).uncheck({ force: true });
    await expect(question(page)).toBeHidden();
    await expect(vimStatus(page)).toHaveCount(0);
    expect(await savedVimMode(page)).toBe(false);
  });
});

test.describe('vim needs a physical keyboard', () => {
  test('said nothing of with a mouse or trackpad', async ({ page }) => {
    await openSettings(page);
    await expect(page.locator('#settings .touch-only')).toBeHidden();
  });

  test.describe('on a touchscreen alone', () => {
    test.use({ hasTouch: true, isMobile: true, viewport: { width: 834, height: 1194 } });

    test('says so, in the settings and in the question', async ({ page }) => {
      await openNote(page, 'Some text\n', {});
      await page.tap('#show-settings');
      await expect(page.locator('#settings .touch-only')).toBeVisible();
      await page.locator('label.setting', { has: vimCheckbox(page) }).tap();
      await expect(question(page).locator('.touch-only')).toBeVisible();
    });
  });
});

test('the settings show the version', async ({ page }) => {
  await openSettings(page);
  const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
  await expect(page.locator('#version')).toHaveText(`vimath ${version}`);
});
