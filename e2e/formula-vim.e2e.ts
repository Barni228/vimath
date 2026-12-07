import type { Page } from '@playwright/test';
import type { MathfieldElement } from 'mathlive';
import { editFormula, expect, expectCursorOn, expectNote, formula, noteCursor, press, test } from './helpers';

// Vim's normal mode inside a formula (src/math/vim.ts): each test opens the
// first formula of a note in normal mode, presses keys, and checks where
// vim's cursor is or what the note's text became.

const SUM = '$x^2+2x-1=0$\n';
const FRACTION = '$\\frac{a+b}{c}+1$\n';
const MATRIX = '$$\nA=\\begin{pmatrix}1&2\\\\3&4\\end{pmatrix}\n$$\n';

/** A formula on lines of its own, with these lines of math, as the note keeps it. */
function block(...lines: string[]): string {
  if (lines.length === 1) return `$$\n${lines[0]}\n$$\n`;
  return `$$\n\\begin{gathered}\n${lines.map((line) => `  ${line}`).join('\\\\\n')}\n\\end{gathered}\n$$\n`;
}

/** [what it checks, the note, keys, the symbol vim's cursor ends on] */
type CursorCase = [string, string, string, string];
/** [what it checks, the note, keys, the note's text after] */
type EditCase = [string, string, string, string];

function cursorCases(cases: CursorCase[]): void {
  for (const [name, content, keys, on] of cases) {
    test(name, async ({ page }) => {
      await editFormula(page, content);
      await press(page, keys);
      await expectCursorOn(page, on);
    });
  }
}

function editCases(cases: EditCase[]): void {
  for (const [name, content, keys, after] of cases) {
    test(name, async ({ page }) => {
      await editFormula(page, content);
      await press(page, keys);
      await expectNote(page, after);
    });
  }
}

test.describe('motions', () => {
  cursorCases([
    ['opens on the first symbol', SUM, '', 'x'],
    ['w goes by term, the sign with the term after it', SUM, 'w', '+'],
    ['w again', SUM, 'ww', '-'],
    ['a relation is a word of its own', SUM, 'www', '='],
    ['a count repeats the motion', SUM, '3w', '='],
    ['W goes by side of an equation', SUM, 'W', '='],
    ['b goes back by term', SUM, '$b', '='],
    ['B goes back by side', SUM, '$B', '='],
    ['e goes to the end of the next term', SUM, 'e', 'x'],
    ['l goes into an exponent', SUM, 'l', '2'],
    ['l goes on out of it', SUM, 'll', '+'],
    ['$ goes to the last symbol', SUM, '$', '0'],
    ['0 goes to the first symbol', SUM, '$0', 'x'],
    ['l goes into a numerator', FRACTION, 'l', 'a'],
    ['j goes from numerator to denominator', FRACTION, 'lj', 'c'],
    ['k goes up to the symbol above', FRACTION, 'ljk', '+'],
    ['w steps over a fraction', FRACTION, 'w', '+'],
    ['j goes to the next line of math', block('a=1', 'b=2'), 'j', 'b'],
    ['k goes back up a line', block('a=1', 'b=2'), 'jk', 'a'],
    ['j goes down a matrix', MATRIX, 'f1j', '3'],
    ['l goes along a matrix row', MATRIX, 'f1jl', '4'],
    ['k goes up a matrix', MATRIX, 'f1jlk', '2'],
  ]);

  test('w off the formula’s end goes on into the text', async ({ page }) => {
    await editFormula(page, '$a+b$ cd\n');
    await press(page, 'ww');
    await expect(page.locator('math-field')).toHaveCount(0);
    expect(await noteCursor(page)).toBe(6);
  });
});

test.describe('finds', () => {
  cursorCases([
    ['f finds a symbol', SUM, 'f=', '='],
    ['f finds in an exponent too', SUM, 'f2', '2'],
    ['; finds the next one', SUM, 'f2;', '2'],
    ['; after t goes on past the one found', '$a=b=c$\n', 't=;', 'b'],
    ['f/ finds a fraction', '$1+\\frac{a}{b}$\n', 'f/', '\\frac{a}{b}'],
  ]);
});

test.describe('operators', () => {
  editCases([
    ['dw deletes a term', SUM, 'dw', '$+2x-1=0$\n'],
    ['daw on the first term takes the sign after it', SUM, 'daw', '$2x-1=0$\n'],
    ['daw on x + 1', '$x+1$\n', 'daw', '$1$\n'],
    ['dt= deletes up to the relation', SUM, 'dt=', '$=0$\n'],
    ['df= deletes the relation too', SUM, 'df=', '$0$\n'],
    ['dW deletes a side', SUM, 'dW', '$=0$\n'],
    ['daW deletes a side and its relation', '$a=b=c$\n', 'fbdaW', '$a=c$\n'],
    ['x deletes the symbol', SUM, '$x', '$x^2+2x-1=$\n'],
    ['x deletes a whole fraction', FRACTION, 'x', '$+1$\n'],
    ['3x deletes three', '$abc+d$\n', '3x', '$+d$\n'],
    ['10x stops at the line’s end', '$abcde$\n', '10x', '$ $\n'],
    ['3l then x', '$abcde$\n', '3lx', '$abce$\n'],
    ['D deletes to the end', SUM, 'wD', '$x^2$\n'],
    ['d$ deletes to the end', SUM, 'wd$', '$x^2$\n'],
    ['2dw', '$a+b+c+d$\n', '2dw', '$+c+d$\n'],
    ['d2w', '$a+b+c+d$\n', 'd2w', '$+c+d$\n'],
    ['x in an exponent', '$x^{23}$\n', 'lx', '$x^3$\n'],
    ['x on an exponent’s only symbol removes it', '$x^2+1$\n', 'lx', '$x+1$\n'],
    ['dw in an exponent stays in it', '$e^{a+b}$\n', 'ldw', '$e^{+b}$\n'],
    ['f_ finds a subscript', '$a_{1}+b$\n', 'f_x', '$a+b$\n'],
  ]);

  test('x on the only symbol leaves an empty formula to type in', async ({ page }) => {
    await editFormula(page, '$a$\n');
    await press(page, 'x');
    await expect.poll(async () => (await formula(page))?.value).toBe('');
    await press(page, 'iz<Esc>');
    await expectNote(page, '$z$\n');
  });
});

test.describe('r', () => {
  editCases([
    ['replaces the symbol', SUM, '$r5', '$x^2+2x-1=5$\n'],
    ['keeps a letter’s exponent', '$x^2+1$\n', 'ry', '$y^2+1$\n'],
    ['with a bracket', '$a+b$\n', '$r(', '$a+($\n'],
    ['with %', '$a+b$\n', '$r%', '$a+\\%$\n'],
    ['with {', '$a+b$\n', '$r{', '$a+\\lbrace$\n'],
    ['with }', '$a+b$\n', '$r}', '$a+\\rbrace$\n'],
    ['with &', '$a+b$\n', '$r&', '$a+\\&$\n'],
    ['with #', '$a+b$\n', '$r#', '$a+\\#$\n'],
    ['with a backslash', '$a+b$\n', '$r\\', '$a+\\backslash$\n'],
    ['with $', '$a+b$\n', '$r$', '$a+\\$$\n'],
    ['with ^ changes nothing', '$a+b$\n', '$r^', '$a+b$\n'],
    ['with _ changes nothing', '$a+b$\n', '$r_', '$a+b$\n'],
    ['with the space bar changes nothing', '$a+b$\n', '$r<Space>', '$a+b$\n'],
  ]);
});

test.describe('text objects', () => {
  editCases([
    ['ci( changes inside brackets', '$2(x+1)$\n', 'fxci(y<Esc>', '$2(y)$\n'],
    ['di( leaves the brackets', '$2(x+1)$\n', 'fxdi(', '$2()$\n'],
    ['da( takes the brackets too', '$2(x+1)$\n', 'fxda(', '$2$\n'],
    ['ci{ changes a numerator', '$\\frac{a+b}{c}$\n', 'lci{z<Esc>', '$\\frac{z}{c}$\n'],
    ['da{ removes an exponent', '$x^{2n}+1$\n', 'lda{', '$x+1$\n'],
    ['diw deletes a term without its sign', '$x+2y-1$\n', 'fydiw', '$x+-1$\n'],
  ]);
});

test.describe('lines of math', () => {
  const lines = block('a=1', 'b=2');
  editCases([
    ['dd deletes a line', lines, 'dd', block('b=2')],
    ['j then dd', lines, 'jdd', block('a=1')],
    ['2dd deletes both', `${lines}x\n`, '2dd', `${block('')}x\n`],
    ['dj deletes both', `${lines}x\n`, 'dj', `${block('')}x\n`],
    ['yy then p', lines, 'yyp', block('a=1', 'a=1', 'b=2')],
    ['Y then P', lines, 'jYP', block('a=1', 'b=2', 'b=2')],
    ['o opens a line below', lines, 'oc<Esc>', block('a=1', 'c', 'b=2')],
    ['O opens a line above', lines, 'Oz<Esc>', block('z', 'a=1', 'b=2')],
    ['cc changes a line', lines, 'ccz<Esc>', block('z', 'b=2')],
    ['S changes a line', lines, 'jSz<Esc>', block('a=1', 'z')],
    ['A appends to the line', lines, 'A+3<Esc>', block('a=1+3', 'b=2')],
    ['I inserts at the line’s start', lines, 'jI3<Esc>', block('a=1', '3b=2')],
  ]);

  test('lined up at =', async ({ page }) => {
    await editFormula(page, block('a=1', 'bb=2'), 0, { vimMode: true, alignAtEquals: true });
    expect((await formula(page))?.value).toMatch(/^\\begin\{align\}/);
    await press(page, 'j');
    await expectCursorOn(page, 'b');
    await press(page, 'w');
    await expectCursorOn(page, '=');
    await press(page, '$');
    await expectCursorOn(page, '2');
    await press(page, '0');
    await expectCursorOn(page, 'b');
    await press(page, 'dd');
    await expectNote(page, block('a=1'));
    await press(page, 'yyp');
    await expectNote(page, block('a=1', 'a=1'));
    expect((await formula(page))?.value).toMatch(/^\\begin\{align\}/);
  });
});

test.describe('visual mode', () => {
  editCases([
    ['v and d', SUM, 'wvld', '$x^2x-1=0$\n'],
    ['v, y and P', SUM, '$vy0P', '$0x^2+2x-1=0$\n'],
    ['V and d', block('a=1', 'b=2'), 'Vd', block('b=2')],
    ['vi( and d', '$2(x+1)$\n', 'fxvi(d', '$2()$\n'],
    ['p puts in place of the selection', SUM, 'yw$vp', '$x^2+2x-1=x^2$\n'],
    ['p with nothing to put changes nothing', SUM, 'vlp', SUM],
  ]);
  cursorCases([['Esc leaves the cursor at the moving end', SUM, 'vll<Esc>', '+']]);
});

test.describe('undo', () => {
  editCases([
    ['u undoes x', SUM, '$xu', SUM],
    ['u undoes one x of two', SUM, '$xxu', '$x^2+2x-1=$\n'],
    ['u undoes one dw of two', SUM, 'dwdwu', '$+2x-1=0$\n'],
    ['Ctrl-r redoes', SUM, '$xu<C-r>', '$x^2+2x-1=$\n'],
    ['u undoes what was typed', SUM, '$a12<Esc>u', SUM],
    ['u after typing and x undoes only x', '$ab$\n', '$a12<Esc>xu', '$ab12$\n'],
    ['u undoes typing then, separately', '$ab$\n', '$a12<Esc>xuu', '$ab$\n'],
    ['u undoes a change and what it typed', '$a+b+c$\n', 'cwz<Esc>u', '$a+b+c$\n'],
  ]);
});

test('motions see the formula as it is after typing and undo', async ({ page }) => {
  await editFormula(page, '$a+b$\n');
  await press(page, 'w');
  await expectCursorOn(page, '+');
  await press(page, '$a-c<Esc>');
  await expectNote(page, '$a+b-c$\n');
  await press(page, '0ww');
  await expectCursorOn(page, '-');
  await press(page, '$');
  await expectCursorOn(page, 'c');
  await press(page, 'u');
  await expectNote(page, '$a+b$\n');
  await press(page, '$');
  await expectCursorOn(page, 'b');
  await press(page, '0w');
  await expectCursorOn(page, '+');
});

test.describe('leaving', () => {
  const note = 'ab $x+1$ cd\n';
  for (const [name, keys, cursor] of [
    ['Esc leaves, the cursor on the formula', '<Esc>', 3],
    ['l off the end goes after it', '$l', 8],
    ['h off the start goes before it', 'h', 2],
  ] as const) {
    test(name, async ({ page }) => {
      await editFormula(page, note, 3);
      await press(page, keys);
      await expect(page.locator('math-field')).toHaveCount(0);
      expect(await noteCursor(page)).toBe(cursor);
    });
  }
});

test('what y takes, p in the text puts as a formula', async ({ page }) => {
  await editFormula(page, '$x+1$ $y$\n');
  await press(page, 'yw<Esc>');
  await expect(page.locator('math-field')).toHaveCount(0);
  await press(page, '$p');
  await expectNote(page, '$x+1$ $y$$x$\n');
});

test('in a new fraction, j and k go between its parts', async ({ page }) => {
  await editFormula(page, '$a$\n');
  await press(page, 'a/<Esc>');
  await expect.poll(async () => (await formula(page))?.value).toBe('\\frac{a}{\\placeholder{}}');
  await press(page, 'k');
  await expectCursorOn(page, 'a');
  // On the empty denominator: its box is selected.
  await press(page, 'j');
  await expect.poll(async () => (await formula(page))?.from).toBe(3);
  expect((await formula(page))?.to).toBe(4);
});

/** Clicks symbol `offset` of the formula editor, `across` of the way along it. */
async function clickSymbol(page: Page, offset: number, across: number): Promise<void> {
  const point = await page.evaluate(
    ([offset, across]) => {
      const box = document.querySelector<MathfieldElement>('math-field')?.getElementInfo(offset)?.bounds;
      if (!box) throw new Error(`No symbol ${offset}`);
      return { x: box.left + box.width * across, y: box.top + box.height / 2 };
    },
    [offset, across] as const,
  );
  await page.mouse.click(point.x, point.y);
}

test.describe('a click in normal mode puts the cursor on the symbol clicked', () => {
  // [the note, the symbol's offset in the formula editor, where along it, the symbol]
  for (const [content, offset, across, symbol] of [
    ['$a+b+c$\n', 1, 0.75, 'a'],
    ['$a+b+c$\n', 2, 0.75, '+'],
    ['$a+b+c$\n', 3, 0.25, 'b'],
    ['$a+b+c$\n', 3, 0.75, 'b'],
    ['$a+b+c$\n', 5, 0.75, 'c'],
    ['$\\frac{ab}{c}+x^2$\n', 2, 0.75, 'a'],
  ] as const) {
    test(`${across < 0.5 ? 'left' : 'right'} half of ${symbol} in ${content.trim()}`, async ({ page }) => {
      await editFormula(page, content);
      await clickSymbol(page, offset, across);
      await expectCursorOn(page, symbol);
    });
  }

  test('and x then deletes it', async ({ page }) => {
    await editFormula(page, '$a+b+c$\n');
    await clickSymbol(page, 3, 0.75);
    await expectCursorOn(page, 'b');
    await press(page, 'x');
    await expectNote(page, '$a++c$\n');
  });
});
