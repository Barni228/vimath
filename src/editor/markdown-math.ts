import { Tag } from '@lezer/highlight';
import type { BlockContext, Element, InlineContext, Line, MarkdownConfig } from '@lezer/markdown';

// Markdown syntax for formulas, as used by Pandoc and most notes apps: `$...$`
// inside a line and `$$...$$` on lines of their own. Formulas are parsed as
// part of the Markdown so that `$` inside code is left alone and `*` or `_`
// inside a formula is never read as emphasis.

export const INLINE_MATH = 'InlineMath';
export const BLOCK_MATH = 'BlockMath';
export const MATH_MARK = 'MathMark';

/** For styling formulas where they show as text, as when showing the note's source. */
export const mathTags = { formula: Tag.define(), mark: Tag.define() };

const DOLLAR = 36;
const BACKSLASH = 92;
const NEWLINE = 10;

const isSpace = (ch: number) => ch === 32 || ch === 9 || ch === NEWLINE || ch === 13;

function parseInlineMath(cx: InlineContext, next: number, start: number): number {
  if (next !== DOLLAR) return -1;
  // `$$` inside a line is not a formula delimiter.
  if (cx.char(start + 1) === DOLLAR || cx.char(start - 1) === DOLLAR) return -1;

  let end = start + 1;
  for (; end < cx.end; end++) {
    const ch = cx.char(end);
    if (ch === BACKSLASH) end++;
    else if (ch === NEWLINE) return -1;
    else if (ch === DOLLAR) break;
  }
  if (end >= cx.end || cx.char(end + 1) === DOLLAR) return -1;

  // As in Pandoc, `$5 and $10` is not a formula: the content may not start
  // or end with a space. A blank formula (`$ $`) is allowed: it is one being
  // typed.
  const content = cx.slice(start + 1, end);
  if (content.trim() !== '' && (isSpace(content.charCodeAt(0)) || isSpace(content.charCodeAt(content.length - 1)))) {
    return -1;
  }

  return cx.addElement(
    cx.elt(INLINE_MATH, start, end + 1, [cx.elt(MATH_MARK, start, start + 1), cx.elt(MATH_MARK, end, end + 1)]),
  );
}

const opensBlockMath = (line: Line) => line.next === DOLLAR && line.text.charCodeAt(line.pos + 1) === DOLLAR;

/** Where a closing `$$` ends this line, from `start` on, or -1. */
function closingIndex(text: string, start: number): number {
  const index = text.lastIndexOf('$$');
  return index >= start && text.slice(index + 2).trim() === '' ? index : -1;
}

function parseBlockMath(cx: BlockContext, line: Line): boolean {
  if (!opensBlockMath(line)) return false;
  const from = cx.lineStart + line.pos;
  const marks: Element[] = [cx.elt(MATH_MARK, from, from + 2)];

  // `$$...$$` on one line
  const sameLine = closingIndex(line.text, line.pos + 2);
  if (sameLine >= 0) {
    const close = cx.lineStart + sameLine;
    marks.push(cx.elt(MATH_MARK, close, close + 2));
    cx.nextLine();
    cx.addElement(cx.elt(BLOCK_MATH, from, close + 2, marks));
    return true;
  }

  while (cx.nextLine()) {
    const index = closingIndex(line.text, 0);
    if (index >= 0) {
      const close = cx.lineStart + index;
      marks.push(cx.elt(MATH_MARK, close, close + 2));
      cx.nextLine();
      cx.addElement(cx.elt(BLOCK_MATH, from, close + 2, marks));
      return true;
    }
  }
  // Never closed: the rest of the note. The editor shows it as plain text.
  cx.addElement(cx.elt(BLOCK_MATH, from, cx.prevLineEnd(), marks));
  return true;
}

export const markdownMath: MarkdownConfig = {
  defineNodes: [
    { name: INLINE_MATH, style: mathTags.formula },
    { name: BLOCK_MATH, block: true, style: mathTags.formula },
    { name: MATH_MARK, style: mathTags.mark },
  ],
  parseInline: [{ name: INLINE_MATH, parse: parseInlineMath }],
  parseBlock: [
    {
      name: BLOCK_MATH,
      parse: parseBlockMath,
      // A `$$` line ends a paragraph even without a blank line before it.
      endLeaf: (_cx, line) => opensBlockMath(line),
      before: 'FencedCode',
    },
  ],
};
