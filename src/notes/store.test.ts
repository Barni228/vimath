import { describe, expect, it } from 'vitest';
import { noteFileName, noteTitle, plainTitle } from './store';

describe('noteTitle', () => {
  it('uses the first line of text without Markdown marks', () => {
    expect(noteTitle('\n\n# Lecture 4: **Limits**\nbody')).toBe('Lecture 4: Limits');
    expect(noteTitle('- first item')).toBe('first item');
    expect(noteTitle('   \n')).toBe('Untitled');
  });

  it('keeps inline formulas whole', () => {
    expect(noteTitle('# Roots of $x_1*x_2$ *here*')).toBe('Roots of $x_1*x_2$ here');
  });

  it('skips formulas on lines of their own', () => {
    expect(noteTitle('$$\nA=\\begin{pmatrix}1\\end{pmatrix}\n$$\nMatrices')).toBe('Matrices');
    expect(noteTitle('$$x^2$$\nSquares')).toBe('Squares');
    expect(noteTitle('$$\nx\n$$')).toBe('Untitled');
  });
});

describe('plainTitle', () => {
  it('drops formula delimiters and shortens long titles', () => {
    expect(plainTitle('Area $\\pi r^2$')).toBe('Area \\pi r^2');
    expect(plainTitle('x'.repeat(80))).toHaveLength(60);
  });
});

describe('noteFileName', () => {
  it('makes a safe file name', () => {
    expect(noteFileName('# Ratio a/b: why?')).toBe('Ratio a b why.md');
    expect(noteFileName('')).toBe('Untitled.md');
  });
});
