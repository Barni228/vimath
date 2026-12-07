import { cursorAt, expect, expectCursorOn, expectNote, noteCursor, openNote, press, test } from './helpers';

// Vim mode in the note's text (src/editor/vim.ts): to vim's motions and
// operators a formula is one character.

const NOTE = 'ab $x+1$ cd\n';

test.describe('a formula is one character', () => {
  // [what it checks, where the cursor starts, keys, where it ends]
  for (const [name, from, keys, to] of [
    ['w goes onto a formula', 0, 'w', 3],
    ['w goes on past it', 0, 'ww', 9],
    ['$ goes to the end of the line', 0, '$', 10],
  ] as const) {
    test(name, async ({ page }) => {
      await openNote(page, NOTE);
      await cursorAt(page, from);
      await press(page, keys);
      await expect.poll(() => noteCursor(page)).toBe(to);
    });
  }

  test('$ ends on a formula that ends the line', async ({ page }) => {
    await openNote(page, 'ab $x+1$\n');
    await cursorAt(page, 0);
    await press(page, '$');
    await expect.poll(() => noteCursor(page)).toBe(3);
  });

  // [what it checks, where the cursor starts, keys, the note's text after]
  for (const [name, from, keys, after] of [
    ['x deletes a formula whole', 3, 'x', 'ab  cd\n'],
    ['dw takes a formula whole', 0, 'dwdw', 'cd\n'],
    ['yy and p copy a line with a formula', 0, 'yyp', `${NOTE}${NOTE}`],
    ['A appends after a formula', 3, 'Az<Esc>', 'ab $x+1$ cdz\n'],
    ['r on a formula changes nothing', 3, 'rq', NOTE],
    ['cl changes a formula whole', 3, 'clz<Esc>', 'ab z cd\n'],
  ] as const) {
    test(name, async ({ page }) => {
      await openNote(page, NOTE);
      await cursorAt(page, from);
      await press(page, keys);
      await expectNote(page, after);
    });
  }
});

test('l moves into a formula, onto its first symbol', async ({ page }) => {
  await openNote(page, NOTE);
  await cursorAt(page, 2);
  await press(page, 'l');
  await page.locator('math-field.vim-normal').waitFor();
  await expectCursorOn(page, 'x');
});

test('gm starts a formula', async ({ page }) => {
  await openNote(page, 'ab\n');
  await cursorAt(page, 1);
  await press(page, 'gm');
  await page.locator('math-field').waitFor();
  await press(page, 'x+1<Esc><Esc>');
  await expect(page.locator('math-field')).toHaveCount(0);
  await expectNote(page, 'a$x+1$b\n');
});
