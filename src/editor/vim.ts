import { Compartment, Prec } from '@codemirror/state';
import type { EditorState, Extension } from '@codemirror/state';
import { EditorView, ViewPlugin } from '@codemirror/view';
import type { ViewUpdate } from '@codemirror/view';
import { Vim, getCM, vim } from '@replit/codemirror-vim';
import type { CodeMirror } from '@replit/codemirror-vim';
import { editFormula, formulaDom, insertInlineMath, mathState } from './math-widgets';
import type { MathRange } from './math-ranges';
import { vimCursor } from './vim-cursor';

// Vim's keys in the note (from @replit/codemirror-vim), taught about
// formulas. To vim's motions and operators a formula is one character: the
// cursor can rest on it, never inside its LaTeX, and `x`, `dw` or `yy` take
// it whole. h, l, j and k move into a formula, in its own normal mode, the
// way the arrow keys do; Enter on a formula edits it, and `gm` starts one.

const vimCompartment = new Compartment();
let extension: Extension | undefined;

function vimExtension(): Extension {
  extension ??= [
    vim({ status: true }),
    Prec.highest(EditorView.domEventHandlers({ keydown: onKeyDown })),
    formulaAware,
    vimCursor(),
  ];
  return extension;
}

/** Vim mode for a note's editor state, on or off. Comes before the other keymaps. */
export function vimMode(on: boolean): Extension {
  return vimCompartment.of(on ? vimExtension() : []);
}

export function setVimMode(view: EditorView, on: boolean): void {
  view.dispatch({ effects: vimCompartment.reconfigure(on ? vimExtension() : []) });
}

// `gm` in normal mode starts a formula at the cursor, in insert mode. (In
// insert mode, `$` does, as without vim mode.)
Vim.defineAction('insertFormula', (cm) => {
  const view = cm.cm6 as EditorView;
  const { head } = view.state.selection.main;
  // Once vim has finished with the key, so the status line then shows the formula's mode.
  queueMicrotask(() => insertInlineMath(view, head, head));
});
Vim.mapCommand('gm', 'action', 'insertFormula', {}, { context: 'normal' });

function formulas(state: EditorState): readonly MathRange[] {
  return state.field(mathState, false)?.ranges ?? [];
}

// ---------------------------------------------------------------------------
// Into formulas

/** h, l, j, k (and the arrows) and Enter in normal mode, when they reach a formula. */
function onKeyDown(event: KeyboardEvent, view: EditorView): boolean {
  const state = getCM(view)?.state.vim;
  // Only a key of its own, not part of a command such as `dl` or `3l`.
  if (!state || state.insertMode || state.visualMode || state.status || event.isComposing) return false;
  if (event.metaKey || event.ctrlKey || event.altKey) return false;
  if (!moveIntoFormula(view, event.key)) return false;
  event.preventDefault();
  return true;
}

/** Returns true if the key was handled here (even by not moving), false to leave it to vim. */
function moveIntoFormula(view: EditorView, key: string): boolean {
  const { state } = view;
  const ranges = formulas(state);
  if (ranges.length === 0) return false;
  const { head } = state.selection.main;
  const { doc } = state;
  const line = doc.lineAt(head);
  const on = ranges.find((r) => r.from === head);
  let target: MathRange | undefined;
  let caret: 'start' | 'end' = 'start';

  switch (key) {
    case 'l':
    case 'ArrowRight':
    case ' ':
      if (on) {
        // Vim steps over the formula, but not off the end of its line.
        return on.block || on.to >= doc.lineAt(on.to).to;
      }
      target = ranges.find((r) => !r.block && r.from === head + 1 && head < line.to);
      break;
    case 'h':
    case 'ArrowLeft':
    case 'Backspace':
      caret = 'end';
      target = ranges.find((r) => !r.block && r.to === head && head < line.to);
      // Backspace goes on to the line before, as in vim.
      if (!target && key === 'Backspace' && head === line.from && head > 0) {
        target = ranges.find((r) => r.to === head - 1);
      }
      break;
    case 'j':
    case 'ArrowDown':
      if (on?.block || line.to >= doc.length) return false;
      target = ranges.find((r) => r.block && r.from === line.to + 1);
      break;
    case 'k':
    case 'ArrowUp':
      caret = 'end';
      if (line.from === 0) return false;
      target = ranges.find((r) => r.block && r.to === line.from - 1);
      break;
    case 'Enter':
      target = on;
      break;
  }
  if (!target) return false;
  editFormula(view, target, caret, 'normal');
  return true;
}

// ---------------------------------------------------------------------------
// A formula as one character

/**
 * Where vim's cursor goes instead of `pos` inside a formula's LaTeX: onto the
 * formula, or past it when moving on from it (as `a`, `w` or `j` on a
 * formula do). A word motion (`w`) goes on past spaces to the next word.
 */
function snapCursor(state: EditorState, pos: number, from: number, mode: { insert: boolean; word: boolean }): number {
  const range = formulas(state).find((r) => r.from < pos && pos < r.to);
  if (!range) return pos;
  if (pos <= from || from < range.from) return range.from;
  if (mode.insert) return range.to;
  const { doc } = state;
  const line = doc.lineAt(range.to);
  const rest = doc.sliceString(range.to, line.to);
  const spaces = mode.word ? rest.length - rest.trimStart().length : 0;
  if (spaces < rest.length) return range.to + spaces;
  // At the end of its line: on to the next line, if there is one.
  if (line.number === doc.lines) return range.from;
  const next = doc.line(line.number + 1);
  return next.from + (mode.word ? next.length - next.text.trimStart().length : 0);
}

/**
 * A selection from `anchor` to `head` widened to take whole any formula it
 * takes part of. A selection of whole lines that ended inside a formula on
 * lines of its own then ends after that formula's line too. With `word` (as
 * for `dw`), one that ended inside a formula takes the spaces after it too.
 */
function wholeFormulas(state: EditorState, anchor: number, head: number, word = false): [number, number] {
  const { doc } = state;
  let from = Math.min(anchor, head);
  let to = Math.max(anchor, head);
  const lineEnd = to;
  for (let widened = true; widened; ) {
    widened = false;
    for (const r of formulas(state)) {
      if (r.from < to && r.to > from && (r.from < from || r.to > to)) {
        from = Math.min(from, r.from);
        to = Math.max(to, r.to);
        widened = true;
      }
    }
  }
  if (to !== lineEnd && lineEnd === doc.lineAt(lineEnd).from && to < doc.length && to === doc.lineAt(to).to) to += 1;
  else if (to !== lineEnd && word) to += /^[ \t]*/.exec(doc.sliceString(to, doc.lineAt(to).to))![0].length;
  return anchor <= head ? [from, to] : [to, from];
}

/**
 * Vim works through a CodeMirror 5 style interface. Its cursor moves,
 * selections and changes are adjusted here so they never stop in, or take
 * part of, a formula's LaTeX. Operators such as `d` and `y` first select what
 * they act on, so they act on whole formulas (and copy them whole).
 */
function teachAboutFormulas(cm: CodeMirror): void {
  const view = cm.cm6;
  const setCursor = cm.setCursor.bind(cm) as (pos: ReturnType<CodeMirror['posFromIndex']>) => void;
  const setSelections = cm.setSelections.bind(cm);
  const replaceRange = cm.replaceRange.bind(cm);
  // The motion being made is known by now: vim notes it before moving.
  const mode = () => ({
    insert: !!cm.state.vim?.insertMode,
    word: cm.state.vim?.lastMotion?.name === 'moveByWords',
  });

  cm.setCursor = ((line: number | { line: number; ch: number }, ch?: number) => {
    const pos = typeof line === 'number' ? { line, ch: ch ?? 0 } : line;
    const offset = cm.indexFromPos(pos);
    const snapped = snapCursor(view.state, offset, view.state.selection.main.head, mode());
    setCursor(cm.posFromIndex(snapped));
  }) as CodeMirror['setCursor'];

  cm.setSelections = (ranges, primary) => {
    const { state } = view;
    const from = state.selection.main.head;
    // An operator with a motion selects what it acts on: `dw` takes the spaces after a word.
    const vim = cm.state.vim;
    const edit = vim && !vim.visualMode ? vim.lastEditInputState : undefined;
    const word = !!edit && edit.motion === 'moveByWords' && !!edit.motionArgs?.forward && !edit.motionArgs.wordEnd;
    for (const range of ranges) {
      const anchor = cm.indexFromPos(range.anchor);
      const head = cm.indexFromPos(range.head);
      if (anchor === head) {
        const snapped = snapCursor(state, head, from, mode());
        if (snapped === head) continue;
        range.anchor = cm.posFromIndex(snapped);
        range.head = cm.posFromIndex(snapped);
      } else {
        const [a, h] = wholeFormulas(state, anchor, head, word);
        if (a !== anchor) range.anchor = cm.posFromIndex(a);
        if (h !== head) range.head = cm.posFromIndex(h);
      }
    }
    setSelections(ranges, primary);
  };

  cm.replaceRange = (text, start, end, origin) => {
    const { state } = view;
    let from = cm.indexFromPos(start);
    let to = end ? cm.indexFromPos(end) : from;
    if (from > to) [from, to] = [to, from];
    if (from === to) {
      // Text put inside a formula (as `p` on one) goes after it.
      const inside = formulas(state).find((r) => r.from < from && from < r.to);
      if (inside) from = to = inside.to;
    } else {
      const [a, b] = wholeFormulas(state, from, to);
      if (a !== from || b !== to) {
        // Replacing part of a formula's LaTeX (as `r` on one) would break it.
        if (text !== '') return;
        from = a;
        to = b;
      }
    }
    replaceRange(text, cm.posFromIndex(from), cm.posFromIndex(to), origin);
  };
}

/**
 * Teaches vim about formulas, and shows normal mode's cursor on a formula by
 * highlighting the formula (the cursor's box would cover only its first `$`).
 */
const formulaAware = ViewPlugin.fromClass(
  class {
    highlighted: HTMLElement | null = null;

    constructor(readonly view: EditorView) {
      const cm = getCM(view);
      if (cm) {
        teachAboutFormulas(cm);
        cm.on('vim-mode-change', () => this.schedule());
      }
      this.schedule();
    }

    update(update: ViewUpdate): void {
      if (update.selectionSet || update.docChanged || update.viewportChanged || update.focusChanged) this.schedule();
    }

    schedule(): void {
      this.view.requestMeasure({ key: this, read: () => null, write: () => this.draw() });
    }

    draw(): void {
      const { view } = this;
      const state = getCM(view)?.state.vim;
      const { head } = view.state.selection.main;
      const range =
        state && !state.insertMode && !state.visualMode ? formulas(view.state).find((r) => r.from === head) : undefined;
      const dom = (range && formulaDom(view, range)) || null;
      if (dom !== this.highlighted) {
        this.highlighted?.classList.remove('cm-math-vimCursor');
        dom?.classList.add('cm-math-vimCursor');
        this.highlighted = dom;
      }
    }

    destroy(): void {
      this.highlighted?.classList.remove('cm-math-vimCursor');
    }
  },
);
