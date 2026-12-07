import { cursorAt, expect, expectNote, formula, openNote, press, test } from './helpers';

// Writing and editing formulas without vim mode (src/editor/math-widgets.ts
// and src/math/selection.ts).

test('$ starts a formula, and the arrow keys leave it', async ({ page }) => {
  await openNote(page, 'ab\n', {});
  await cursorAt(page, 2);
  await press(page, '$');
  await page.locator('math-field').waitFor();
  await press(page, 'x/2<Right><Right>');
  await expect(page.locator('math-field')).toHaveCount(0);
  await press(page, ' c');
  await expectNote(page, 'ab$\\frac{x}{2}$ c\n');
});

test('typed shortcuts make math; Backspace takes back a letter of one', async ({ page }) => {
  await openNote(page, 'ab\n', {});
  await cursorAt(page, 2);
  await press(page, '$');
  await page.locator('math-field').waitFor();
  await press(page, 'lin<BS>m');
  await expect.poll(async () => (await formula(page))?.value).toBe('\\lim_{\\placeholder{}\\to\\placeholder{}}');
  await press(page, '<Esc>');
  await expect(page.locator('math-field')).toHaveCount(0);
  await press(page, ' $');
  await page.locator('math-field').waitFor();
  await press(page, 'sinx');
  await expect.poll(async () => (await formula(page))?.value).toBe('\\sin x');
});

test('$$ starts a formula on lines of its own; Enter on an empty line leaves it', async ({ page }) => {
  await openNote(page, 'ab\n', {});
  await cursorAt(page, 2);
  await press(page, '$$');
  await page.locator('math-field').waitFor();
  await press(page, 'a=1<CR>b=2<CR><CR>');
  await expect(page.locator('math-field')).toHaveCount(0);
  await press(page, 'z');
  await expectNote(page, 'ab\n$$\n\\begin{gathered}\n  a=1\\\\\n  b=2\n\\end{gathered}\n$$\nz');
});

test.describe('selections take whole parts of a formula', () => {
  test('out of a numerator, the whole fraction', async ({ page }) => {
    await openNote(page, '$\\frac{ab}{c}+1$\n', {});
    await cursorAt(page, 0);
    await press(page, '<Right>');
    await page.locator('math-field').waitFor();
    // Into the numerator, after a.
    await press(page, '<Right><Right>');
    const selected = async () => (await formula(page))?.selected;
    await press(page, '<S-Right>');
    await expect.poll(selected).toBe('b');
    await press(page, '<S-Right>');
    await expect.poll(selected).toBe('\\frac{ab}{c}');
    await press(page, '<S-Right>');
    await expect.poll(selected).toBe('\\frac{ab}{c}+');
    await press(page, '<S-Left>');
    await expect.poll(selected).toBe('\\frac{ab}{c}');
    // Drawn as one box.
    await expect(page.locator('.cm-math-selection > *')).toHaveCount(1);
    await press(page, 'z');
    await expectNote(page, '$z+1$\n');
  });

  test('a letter with its exponent', async ({ page }) => {
    await openNote(page, '$a+x^2$\n', {});
    await cursorAt(page, 0);
    await press(page, '<Right>');
    await page.locator('math-field').waitFor();
    await press(page, '<Right><Right><S-Right>');
    await expect.poll(async () => (await formula(page))?.selected).toBe('x^2');
  });
});
