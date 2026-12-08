import { describe, expect, it } from 'vitest';
import { createNote, fileName, isUnsaved, noteFileName, noteTitle, plainTitle } from './store';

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

describe('files', () => {
  it('names a file by the end of its path', () => {
    expect(fileName('/Users/me/Notes/limits.md')).toBe('limits.md');
    expect(fileName('C:\\Users\\me\\Notes\\limits.md')).toBe('limits.md');
  });

  it('tells a file with unsaved changes', () => {
    const note = createNote('x + 1');
    expect(isUnsaved(note)).toBe(false); // not a file
    note.path = '/notes/x.md';
    note.saved = 'x + 1';
    expect(isUnsaved(note)).toBe(false);
    note.content = 'x + 2';
    expect(isUnsaved(note)).toBe(true);
  });
});
