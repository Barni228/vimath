import { describe, expect, it } from 'vitest';
import {
  alignedAsGathered,
  formatDisplayLatex,
  formatInlineLatex,
  formulaFromNote,
  formulaLines,
  fullSizeFractions,
  gatheredAsAligned,
  joinLinedUpLines,
  linesAsFormula,
  linesAsStored,
  standardFractions,
  tidyLatex,
  toEditorLatex,
} from './latex';

describe('tidyLatex', () => {
  it('drops empty limits left by placeholders', () => {
    expect(tidyLatex('\\int_{}^{}f(x)')).toBe('\\int f(x)');
    expect(tidyLatex('\\log_{}x')).toBe('\\log x');
    expect(tidyLatex('\\lim_{x\\to}')).toBe('\\lim_{x\\to}');
  });

  it('keeps escaped underscores', () => {
    expect(tidyLatex('a\\_{}b')).toBe('a\\_{}b');
  });

  it('uses plain brackets where they need not grow', () => {
    expect(tidyLatex('f\\left(x\\right)')).toBe('f(x)');
    expect(tidyLatex('\\sin\\left(x\\right)+2\\left(a+b\\right)^2')).toBe('\\sin(x)+2(a+b)^2');
    expect(tidyLatex('\\left\\lbrack0,1\\right)')).toBe('[0,1)');
    expect(tidyLatex('\\left|x\\right|')).toBe('|x|');
    expect(tidyLatex('\\left(a\\left(b\\right)\\right)')).toBe('(a(b))');
  });

  it('keeps growing brackets around tall content', () => {
    expect(tidyLatex('\\left(\\frac{a}{b}\\right)^2')).toBe('\\left(\\frac{a}{b}\\right)^2');
    expect(tidyLatex('\\left(1+\\left(\\sum x\\right)\\right)')).toBe('\\left(1+\\left(\\sum x\\right)\\right)');
    expect(tidyLatex('\\left\\lbrace x\\right\\rbrace')).toBe('\\left\\lbrace x\\right\\rbrace');
  });

  it('leaves arrows alone', () => {
    expect(tidyLatex('a\\leftarrow b\\rightarrow c')).toBe('a\\leftarrow b\\rightarrow c');
  });

  it('drops brackets around a whole numerator or denominator', () => {
    expect(tidyLatex('\\frac{\\left(1+2\\right)}{3}')).toBe('\\frac{1+2}{3}');
    expect(tidyLatex('\\frac{\\left(x+1\\right)}{\\left(x-1\\right)}')).toBe('\\frac{x+1}{x-1}');
    expect(tidyLatex('\\frac{\\left(\\frac{a}{b}+1\\right)}{2}')).toBe('\\frac{\\frac{a}{b}+1}{2}');
    expect(tidyLatex('\\frac{(a+b)(c+d)}{2}')).toBe('\\frac{(a+b)(c+d)}{2}');
    expect(tidyLatex('\\frac{\\sin(x)}{2}')).toBe('\\frac{\\sin(x)}{2}');
  });

  it('braces short arguments', () => {
    expect(tidyLatex('\\frac12+\\sqrt2')).toBe('\\frac{1}{2}+\\sqrt{2}');
    expect(tidyLatex('\\sqrt[3]{2}')).toBe('\\sqrt[3]{2}');
  });
});

describe('full-size fractions', () => {
  it('turns fractions and binomials into their full-size forms and back', () => {
    const latex = '\\frac{1}{\\frac{a}{b}}+\\binom{n}{k}+\\tfrac{1}{2}+\\fraction';
    const full = fullSizeFractions(latex);
    expect(full).toBe('\\dfrac{1}{\\dfrac{a}{b}}+\\dbinom{n}{k}+\\tfrac{1}{2}+\\fraction');
    expect(standardFractions(full)).toBe(latex);
  });
});

describe('formatInlineLatex', () => {
  it('keeps a formula on one line', () => {
    expect(formatInlineLatex(' a\n  + b ')).toBe('a + b');
  });
});

describe('formatDisplayLatex', () => {
  it('leaves a simple formula alone', () => {
    expect(formatDisplayLatex('\\frac{1}{2}')).toBe('\\frac{1}{2}');
  });

  it('puts each row of an environment on its own line', () => {
    expect(formatDisplayLatex('A=\\begin{pmatrix}1&2\\\\3&4\\end{pmatrix}')).toBe(
      ['A=\\begin{pmatrix}', '  1&2\\\\', '  3&4', '\\end{pmatrix}'].join('\n'),
    );
  });

  it('keeps environment arguments on the opening line', () => {
    expect(formatDisplayLatex('\\begin{array}{cc}a&b\\end{array}')).toBe(
      ['\\begin{array}{cc}', '  a&b', '\\end{array}'].join('\n'),
    );
  });

  it('indents nested environments', () => {
    expect(formatDisplayLatex('\\begin{cases}\\begin{matrix}a\\\\b\\end{matrix}&x\\\\0&y\\end{cases}')).toBe(
      [
        '\\begin{cases}',
        '  \\begin{matrix}',
        '    a\\\\',
        '    b',
        '  \\end{matrix}&x\\\\',
        '  0&y',
        '\\end{cases}',
      ].join('\n'),
    );
  });

  it('stores several lines of math as gathered, one line each', () => {
    expect(formatDisplayLatex('\\displaylines{f(x)=(x+1)^2\\\\ =x^2+2x+1}')).toBe(
      ['\\begin{gathered}', '  f(x)=(x+1)^2\\\\', '  =x^2+2x+1', '\\end{gathered}'].join('\n'),
    );
  });

  it('drops gathered once one line is left', () => {
    expect(formatDisplayLatex('\\begin{gathered}x=1\\end{gathered}')).toBe('x=1');
    expect(formatDisplayLatex('\\begin{gathered}\\begin{pmatrix}1\\end{pmatrix}\\end{gathered}')).toContain('gathered');
  });

  it('opens stored lines the way the formula editor builds them', () => {
    expect(toEditorLatex('\\begin{gathered}\n  a\\\\\n  b\n\\end{gathered}')).toBe('\\displaylines{\n  a\\\\\n  b\n}');
    expect(toEditorLatex('\\begin{gathered}a\\end{gathered}+\\begin{gathered}b\\end{gathered}')).toBe(
      '\\begin{gathered}a\\end{gathered}+\\begin{gathered}b\\end{gathered}',
    );
    expect(toEditorLatex('x^2')).toBe('x^2');
    const stored = formatDisplayLatex('\\displaylines{a=b\\\\ =c}');
    expect(formatDisplayLatex(toEditorLatex(stored))).toBe(stored);
  });

  it('lines up stored lines at their first relation', () => {
    expect(gatheredAsAligned('\\begin{gathered}f(x)=(x+1)^2\\\\=x^2+1\\\\\\le 5\\end{gathered}')).toBe(
      '\\begin{aligned}f(x)&=(x+1)^2\\\\&=x^2+1\\\\&\\le 5\\end{aligned}',
    );
    // A line with no relation lines up at its end.
    expect(gatheredAsAligned('\\begin{gathered}(x+1)^2\\\\=x^2\\end{gathered}')).toBe(
      '\\begin{aligned}(x+1)^2&\\\\&=x^2\\end{aligned}',
    );
    // Relations inside groups, environments and commands don't count.
    expect(gatheredAsAligned('\\begin{gathered}a_{n=1}\\leftarrow b\\\\\\begin{cases}x=1\\end{cases}=2\\end{gathered}')).toBe(
      '\\begin{aligned}a_{n=1}\\leftarrow b&\\\\\\begin{cases}x=1\\end{cases}&=2\\end{aligned}',
    );
    expect(gatheredAsAligned('x=1')).toBeNull();
  });

  it('stores lined-up lines as gathered again', () => {
    expect(alignedAsGathered('\\begin{aligned}f(x) & =1\\\\ & =\\alpha & b\\end{aligned}')).toBe(
      '\\begin{gathered}f(x)=1\\\\=\\alpha b\\end{gathered}',
    );
    expect(alignedAsGathered('\\begin{aligned}a&=\\begin{pmatrix}1&2\\end{pmatrix}\\end{aligned}')).toBe(
      '\\begin{gathered}a=\\begin{pmatrix}1&2\\end{pmatrix}\\end{gathered}',
    );
    const stored = '\\begin{gathered}a+b=c\\\\=d\\end{gathered}';
    expect(alignedAsGathered(gatheredAsAligned(stored) ?? '')).toBe(stored);
  });

  it('joins a lined-up line onto the one before, marking where they meet', () => {
    const lines = '\\begin{align}f(x) & =(x+1)^2\\\\  & \\\\ & =x^2+1\\end{align}';
    // An empty line goes away; the caret goes to the end of the line before.
    expect(joinLinedUpLines(lines, 1)).toBe('\\begin{align}f(x)&=(x+1)^2\\placeholder{}\\\\&=x^2+1\\end{align}');
    // A line's text moves up onto the line before, lined up again.
    expect(joinLinedUpLines('\\begin{align}a&\\\\&=1\\end{align}', 1)).toBe('\\begin{align}a\\placeholder{}&=1\\end{align}');
    expect(joinLinedUpLines('\\begin{align}\\alpha&\\\\b&\\end{align}', 1)).toBe('\\begin{align}\\alpha\\placeholder{} b&\\end{align}');
    expect(joinLinedUpLines(lines, 0)).toBeNull();
    expect(joinLinedUpLines(lines, 3)).toBeNull();
    expect(joinLinedUpLines('x=1', 1)).toBeNull();
  });

  it('gives the same result when formatted twice', () => {
    const once = formatDisplayLatex('f(x)=\\begin{cases}1&x>0\\\\0&x\\le0\\end{cases}');
    expect(formatDisplayLatex(once)).toBe(once);
  });
});

describe('formulaLines', () => {
  it('takes the lines of a formula apart, without their line-up marks', () => {
    expect(formulaLines('\\displaylines{x=1\\\\ \\\\ y=2}')).toEqual(['x=1', '', 'y=2']);
    expect(formulaLines('\\begin{align}x & =1\\\\ & =2\\end{align}')).toEqual(['x=1', '=2']);
    expect(formulaLines('\\begin{gathered}a\\\\\\frac{1}{2}\\end{gathered}')).toEqual(['a', '\\frac{1}{2}']);
    expect(formulaLines('x^2+1')).toEqual(['x^2+1']);
  });

  it('leaves a table inside a line alone', () => {
    expect(formulaLines('\\displaylines{A=\\begin{pmatrix}1&2\\\\3&4\\end{pmatrix}\\\\b}')).toEqual([
      'A=\\begin{pmatrix}1&2\\\\3&4\\end{pmatrix}',
      'b',
    ]);
  });

  it('puts lines together again, lined up or not', () => {
    expect(linesAsFormula(['a', 'b'], false)).toBe('\\displaylines{a\\\\b}');
    expect(linesAsFormula(['x=1', '=2'], true)).toBe('\\begin{align}x&=1\\\\&=2\\end{align}');
    expect(linesAsFormula(['a'], true)).toBe('a');
    expect(linesAsFormula([], false)).toBe('');
    expect(linesAsStored(['a', 'b'])).toBe('\\begin{gathered}a\\\\b\\end{gathered}');
    expect(linesAsStored(['a'])).toBe('a');
  });
});

describe('formulaFromNote', () => {
  it('takes the LaTeX out of a formula copied from a note', () => {
    expect(formulaFromNote('$x^2$')).toBe('x^2');
    expect(formulaFromNote('$$\n\\frac{1}{2}\n$$\n')).toBe('\\frac{1}{2}');
    expect(formulaFromNote('x+1')).toBe('x+1');
    expect(formulaFromNote('$a$ and $b$')).toBe('$a$ and $b$');
  });
});
