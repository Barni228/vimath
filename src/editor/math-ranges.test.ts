import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { EditorState } from '@codemirror/state';
import { describe, expect, it } from 'vitest';
import { markdownMath } from './markdown-math';
import { findMath } from './math-ranges';

const find = (doc: string) =>
  findMath(EditorState.create({ doc, extensions: markdown({ base: markdownLanguage, extensions: [markdownMath] }) }));

const latexOf = (doc: string) => find(doc).map((r) => r.latex);

describe('inline formulas', () => {
  it('finds $...$', () => {
    expect(latexOf('so $x^2$ and $\\frac{a}{b}$.')).toEqual(['x^2', '\\frac{a}{b}']);
  });

  it('ignores prices and escaped dollars', () => {
    expect(latexOf('costs $5 and $10')).toEqual([]);
    expect(latexOf('a \\$ sign and $y$')).toEqual(['y']);
    expect(latexOf('$a \\$ b$')).toEqual(['a \\$ b']);
  });

  it('allows a blank formula being typed', () => {
    const [range] = find('x $ $ y');
    expect(range).toMatchObject({ from: 2, to: 5, latex: '', display: false });
  });

  it('ignores dollars in code', () => {
    expect(latexOf('`$x$` and\n\n```\n$y$\n```\n')).toEqual([]);
  });

  it('does not treat * or _ inside a formula as emphasis', () => {
    const doc = 'a $x_1*y$ b $z*w_2$ c';
    expect(latexOf(doc)).toEqual(['x_1*y', 'z*w_2']);
  });

  it('works in headings and lists', () => {
    expect(latexOf('# Limit $L$\n\n- item $k$')).toEqual(['L', 'k']);
  });
});

describe('display formulas', () => {
  it('finds a block over several lines, as whole lines', () => {
    const doc = 'before\n\n$$\n\\int_0^1 x\\,dx\n$$\n\nafter';
    const [range] = find(doc);
    expect(range.latex).toBe('\\int_0^1 x\\,dx');
    expect(range.display && range.block).toBe(true);
    expect(doc.slice(range.from, range.to)).toBe('$$\n\\int_0^1 x\\,dx\n$$');
    expect(doc.slice(range.latexFrom, range.latexTo)).toBe('\n\\int_0^1 x\\,dx\n');
  });

  it('finds $$...$$ on one line', () => {
    const [range] = find('$$a+b$$');
    expect(range).toMatchObject({ latex: 'a+b', display: true, block: true, from: 0, to: 7 });
  });

  it('ends a paragraph without a blank line', () => {
    const doc = 'text\n$$\nx\n$$\nmore $y$';
    expect(find(doc).map((r) => [r.latex, r.display])).toEqual([
      ['x', true],
      ['y', false],
    ]);
  });

  it('allows an empty block being typed', () => {
    const [range] = find('$$\n\n$$');
    expect(range).toMatchObject({ latex: '', block: true });
  });

  it('ignores a block that is never closed', () => {
    expect(find('$$\nx = 1\n\nmore text')).toEqual([]);
  });

  it('accepts a closing $$ at the end of the last line', () => {
    expect(latexOf('$$\na\\\\\nb$$')).toEqual(['a\\\\\nb']);
  });
});
