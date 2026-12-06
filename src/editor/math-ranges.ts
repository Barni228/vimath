import { ensureSyntaxTree, syntaxTree } from '@codemirror/language';
import type { EditorState } from '@codemirror/state';
import { BLOCK_MATH, INLINE_MATH, MATH_MARK } from './markdown-math';

/** A formula in the note. */
export interface MathRange {
  /** The whole formula, delimiters included; for a block, whole lines. */
  from: number;
  to: number;
  /** The LaTeX between the delimiters. */
  latexFrom: number;
  latexTo: number;
  latex: string;
  /** Typeset as a display formula (`$$...$$`). */
  display: boolean;
  /** Takes up whole lines of the note, so it is drawn as a block. */
  block: boolean;
}

/** Finds every formula in the note, in order. */
export function findMath(state: EditorState): MathRange[] {
  const tree = ensureSyntaxTree(state, state.doc.length, 200) ?? syntaxTree(state);
  const { doc } = state;
  const ranges: MathRange[] = [];

  tree.iterate({
    enter(node) {
      const display = node.name === BLOCK_MATH;
      if (!display && node.name !== INLINE_MATH) return;

      const marks = node.node.getChildren(MATH_MARK);
      if (marks.length < 2) return false; // `$$` never closed
      const open = marks[0];
      const close = marks[marks.length - 1];
      const range: MathRange = {
        from: node.from,
        to: node.to,
        latexFrom: open.to,
        latexTo: close.from,
        latex: doc.sliceString(open.to, close.from).trim(),
        display,
        block: false,
      };

      if (display) {
        const first = doc.lineAt(node.from);
        const last = doc.lineAt(node.to);
        const before = doc.sliceString(first.from, node.from);
        const after = doc.sliceString(node.to, last.to);
        if (before.trim() === '' && after.trim() === '') {
          range.block = true;
          range.from = first.from;
          range.to = last.to;
        }
      }
      ranges.push(range);
      return false;
    },
  });
  return ranges;
}

/** The formula that contains `pos`, delimiters and ends included. */
export function mathAt(ranges: readonly MathRange[], pos: number): MathRange | undefined {
  return ranges.find((r) => r.from <= pos && pos <= r.to);
}
