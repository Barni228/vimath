import { isolateHistory, redo, undo } from '@codemirror/commands';
import { syntaxTree } from '@codemirror/language';
import { EditorSelection, Prec, RangeSetBuilder, StateEffect, StateField } from '@codemirror/state';
import type { EditorState, Extension } from '@codemirror/state';
import { Decoration, EditorView, WidgetType, keymap } from '@codemirror/view';
import type { DecorationSet } from '@codemirror/view';
import type { MathfieldElement } from 'mathlive';
import { alignedAsGathered, formatDisplayLatex, formatInlineLatex, gatheredAsAligned, standardFractions } from '../math/latex';
import {
  addLine,
  deleteInLinedUpLines,
  deleteToLineStart,
  editorValue,
  focusMathfield,
  hasSeveralLines,
  isLinedUp,
  isOnFormula,
  moveToAdjacentLine,
  moveToLineEdge,
  mountMathfield,
  placeCaretAtPoint,
  renderLatex,
  skipEmptyPartsToLineEnd,
  splitIntoLinedUpLines,
} from '../math/mathfield';
import { setUpSelection } from '../math/selection';
import { getSettings } from '../settings';
import { findMath } from './math-ranges';
import type { MathRange } from './math-ranges';

// Formulas in a note are drawn typeset. Clicking one, or moving the cursor
// into it, swaps it for a formula editor; every change made there is written
// straight back into the note's text as LaTeX.

type Direction = 'forward' | 'backward' | 'upward' | 'downward';
type Caret = 'start' | 'end' | { x: number; y: number };

interface MathState {
  ranges: MathRange[];
  decorations: DecorationSet;
}

function buildMathState(state: EditorState): MathState {
  const ranges = findMath(state);
  const builder = new RangeSetBuilder<Decoration>();
  for (const range of ranges) {
    const widget = new MathWidget(range.latex, range.display, range.block, looks(range));
    builder.add(range.from, range.to, Decoration.replace({ widget, block: range.block }));
  }
  return { ranges, decorations: builder.finish() };
}

/** The settings a formula's drawing depends on, so it is drawn again when they change. */
function looks(range: MathRange): string {
  const { alignAtEquals, fullSizeFractions } = getSettings();
  return `${range.block && alignAtEquals ? 'aligned' : ''} ${fullSizeFractions ? 'full-size' : ''}`;
}

/** Draws every formula again, as after a change of settings. */
export const redrawMath = StateEffect.define<null>();

export const mathState = StateField.define<MathState>({
  create: buildMathState,
  update(value, tr) {
    if (tr.docChanged || tr.effects.some((e) => e.is(redrawMath)) || syntaxTree(tr.state) !== syntaxTree(tr.startState)) {
      return buildMathState(tr.state);
    }
    return value;
  },
  provide: (field) => [
    EditorView.decorations.from(field, (value) => value.decorations),
    // The cursor steps over a formula as if it were one character.
    EditorView.atomicRanges.of((view) => view.state.field(field).decorations),
  ],
});

// ---------------------------------------------------------------------------
// Typeset formulas

class MathWidget extends WidgetType {
  constructor(
    readonly latex: string,
    readonly display: boolean,
    readonly block: boolean,
    readonly looks: string,
  ) {
    super();
  }

  eq(other: MathWidget): boolean {
    return (
      other.latex === this.latex &&
      other.display === this.display &&
      other.block === this.block &&
      other.looks === this.looks
    );
  }

  toDOM(view: EditorView): HTMLElement {
    const dom: HTMLElement = document.createElement(this.block ? 'div' : 'span');
    dom.className = 'cm-math ' + (this.display ? 'cm-math-display' : 'cm-math-inline');
    dom.dataset.kind = this.kind;
    paintStatic(dom, this.latex, this.display);
    // A click beside the formula being edited, as in the blank space next to
    // a short line, moves the caret to that line instead of leaving the
    // formula. On the formula itself, the formula editor handles clicks.
    dom.addEventListener(
      'pointerdown',
      (event) => {
        const session = editing;
        if (session?.dom !== dom || event.button !== 0) return;
        if (isOnFormula(session.mf, event.clientX, event.clientY)) return;
        event.stopPropagation();
        placeCaretAtPoint(session.mf, event.clientX, event.clientY);
      },
      { capture: true },
    );
    dom.addEventListener('mousedown', (event) => {
      if (event.button !== 0) return;
      const session = editing;
      if (session?.dom === dom) {
        // Keep the focus in the formula editor.
        if (!isOnFormula(session.mf, event.clientX, event.clientY)) event.preventDefault();
        return;
      }
      event.preventDefault();
      clickOrDrag(view, dom, event);
    });
    sizeObserver(view).observe(dom);
    return dom;
  }

  // While a formula is being edited, the note's text changes with every key
  // pressed. Keep the editor in place rather than drawing the widget anew.
  updateDOM(dom: HTMLElement): boolean {
    if (dom.dataset.kind !== this.kind) return false;
    if (editing?.dom !== dom) paintStatic(dom, this.latex, this.display);
    return true;
  }

  get kind(): string {
    return this.block ? 'block' : this.display ? 'display' : 'inline';
  }

  get estimatedHeight(): number {
    return this.block ? 56 : -1;
  }

  ignoreEvent(): boolean {
    return true;
  }

  destroy(dom: HTMLElement): void {
    if (editing?.dom === dom) editing = null;
  }
}

/**
 * A click on a formula opens it there; a drag that starts on it selects
 * the note's text, from the formula's near side to the pointer.
 */
function clickOrDrag(view: EditorView, dom: HTMLElement, down: MouseEvent): void {
  let dragging = false;
  const move = (event: MouseEvent) => {
    if (!dragging && Math.hypot(event.clientX - down.clientX, event.clientY - down.clientY) < 5) return;
    const range = rangeOfDom(view, dom);
    if (!range) return;
    if (!dragging) {
      dragging = true;
      if (editing) closeMath(editing);
      view.focus();
    }
    const head = view.posAtCoords({ x: event.clientX, y: event.clientY }) ?? range.to;
    const anchor = head >= range.to ? range.from : range.to;
    view.dispatch({ selection: { anchor, head }, userEvent: 'select.pointer' });
  };
  const up = () => {
    window.removeEventListener('mousemove', move);
    window.removeEventListener('mouseup', up, true);
    if (!dragging) openMath(view, dom, { x: down.clientX, y: down.clientY });
  };
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up, true);
}

function paintStatic(dom: HTMLElement, latex: string, display: boolean): void {
  dom.classList.remove('cm-math-editing');
  if (!latex) {
    dom.innerHTML = '<span class="cm-math-empty"></span>';
    return;
  }
  dom.innerHTML = renderLatex(latex, display);
  // A note may come from someone else: links in formulas are not followed.
  for (const link of dom.querySelectorAll('[href]')) link.removeAttribute('href');
}

// The editor keeps its own record of line heights. Formulas change size when
// fonts finish loading or while being edited, so tell it to measure again.
const observers = new WeakMap<EditorView, ResizeObserver>();
function sizeObserver(view: EditorView): ResizeObserver {
  let observer = observers.get(view);
  if (!observer) {
    observer = new ResizeObserver(() => view.requestMeasure());
    observers.set(view, observer);
  }
  return observer;
}

// ---------------------------------------------------------------------------
// Editing a formula

interface Editing {
  view: EditorView;
  dom: HTMLElement;
  mf: MathfieldElement;
  display: boolean;
  /** On lines of its own, so it can have several lines of math. */
  block: boolean;
  /** Lined up at `=` for editing; stored without that (as `gathered`). */
  linedUp: boolean;
  /** Opened with full-size fractions (`\\dfrac`), stored as `\\frac`. */
  fullSize: boolean;
  /** The key being handled, so leaving the formula can cancel what it does. */
  key?: KeyboardEvent;
  /** The formula before and after Enter last added a line to it. */
  beforeNewLine?: string;
  afterNewLine?: string;
  /** Being loaded again from the note, as after undo: not a change to save. */
  reloading?: boolean;
  /**
   * The formula as it was opened: its text in the note, and what the formula
   * editor made of it. Until the formula is changed, its text is left as it
   * was; once changed at all (even if changed back), it is written the way
   * this app writes formulas.
   */
  openedText: string;
  openedValue: string;
  changed: boolean;
}

let editing: Editing | null = null;

// After `$$` closes a display formula, the second `$` should do nothing.
let swallowDollarUntil = 0;

function rangeOfDom(view: EditorView, dom: HTMLElement): MathRange | undefined {
  if (!dom.isConnected) return undefined;
  let pos: number;
  try {
    pos = view.posAtDOM(dom);
  } catch {
    return undefined;
  }
  const { ranges } = view.state.field(mathState);
  return ranges.find((r) => r.from === pos) ?? ranges.find((r) => r.from <= pos && pos < r.to);
}

function domOfRange(view: EditorView, range: MathRange): HTMLElement | undefined {
  for (const dom of view.contentDOM.querySelectorAll<HTMLElement>('.cm-math')) {
    if (rangeOfDom(view, dom)?.from === range.from) return dom;
  }
  return undefined;
}

function openMath(view: EditorView, dom: HTMLElement, caret: Caret): void {
  if (editing?.dom === dom) {
    focusMathfield(editing.mf);
    return;
  }
  if (editing) closeMath(editing);
  const range = rangeOfDom(view, dom);
  if (!range) return;

  dom.classList.add('cm-math-editing');
  const align = range.block && getSettings().alignAtEquals;
  const mf = mountMathfield(dom, range.display, range.latex, align);
  setUpSelection(mf, dom);
  const linedUp = isLinedUp(mf) && gatheredAsAligned(range.latex) !== null;
  const fullSize = getSettings().fullSizeFractions;
  const session: Editing = {
    view,
    dom,
    mf,
    display: range.display,
    block: range.block,
    linedUp,
    fullSize,
    openedText: view.state.sliceDoc(range.latexFrom, range.latexTo),
    openedValue: comparable(mf),
    changed: false,
  };
  editing = session;

  mf.addEventListener('input', () => writeBack(session));
  mf.addEventListener('move-out', (event) => {
    event.preventDefault();
    // Moving right past the end of some words in a formula goes back to math.
    if (mf.mode === 'text' && event.detail.direction === 'forward') {
      mf.executeCommand(['switchMode', 'math']);
      return;
    }
    // The arrow key is handled here: it must not also move the note's cursor.
    session.key?.preventDefault();
    const { direction } = event.detail;
    if (direction === 'upward' || direction === 'downward') {
      if (moveToAdjacentLine(mf, direction === 'downward')) return;
    }
    // Let the formula editor finish handling the key before it is removed.
    queueMicrotask(() => closeMath(session, direction));
  });
  mf.addEventListener('keydown', (event) => onMathKey(session, event), { capture: true });
  mf.addEventListener('focusout', () => {
    // Focus can move inside the formula editor itself; only close once it
    // has really gone elsewhere.
    setTimeout(() => {
      if (editing === session && !mf.hasFocus()) closeMath(session);
    });
  });

  focusMathfield(mf);
  // In case the note's editor takes focus back as it finishes handling the
  // key that opened the formula.
  queueMicrotask(() => {
    if (editing === session && !mf.shadowRoot?.activeElement) focusMathfield(mf);
  });
  if (caret === 'start') mf.executeCommand('moveToMathfieldStart');
  else if (caret === 'end') mf.executeCommand('moveToMathfieldEnd');
  else placeCaretAtPoint(mf, caret.x, caret.y);
}

/** Opens the formula at `range` once the editor has drawn it. */
function openRange(view: EditorView, range: MathRange, caret: Caret, attempt = 0): void {
  const current = view.state.field(mathState).ranges.find((r) => r.from === range.from);
  const dom = current && domOfRange(view, current);
  if (dom) openMath(view, dom, caret);
  else if (attempt < 10) requestAnimationFrame(() => openRange(view, range, caret, attempt + 1));
}

function openMathAt(view: EditorView, from: number, caret: Caret): void {
  const find = () => view.state.field(mathState).ranges.find((r) => r.from === from);
  const range = find();
  if (range) openRange(view, range, caret);
  else
    requestAnimationFrame(() => {
      const later = find();
      if (later) openRange(view, later, caret);
    });
}

function currentLatex(session: Editing): string {
  return formatInlineLatex(session.mf.getValue('latex-without-placeholders'));
}

/**
 * Writes the formula being edited back into the note. Changes to whole lines
 * are `separate` steps for undo; typing is grouped as in the note's text.
 */
function writeBack(session: Editing, separate = false): void {
  if (session.reloading) return;
  const { view, dom, mf } = session;
  const range = rangeOfDom(view, dom);
  if (!range) return;
  if (comparable(mf) !== session.openedValue) session.changed = true;
  const insert = session.changed ? noteText(session, range) : session.openedText;
  if (view.state.sliceDoc(range.latexFrom, range.latexTo) === insert) return;
  view.dispatch({
    changes: { from: range.latexFrom, to: range.latexTo, insert },
    userEvent: 'input.type.math',
    annotations: separate ? isolateHistory.of('full') : undefined,
  });
}

/**
 * The formula in a form that can be compared: the formula editor keeps a
 * formula's text as given until it is edited, then writes it its own way.
 */
function comparable(mf: MathfieldElement): string {
  return mf.getValue('latex-expanded');
}

/** The formula being edited as text for the note, written the way this app writes formulas. */
function noteText(session: Editing, range: MathRange): string {
  const raw = session.mf.getValue('latex-without-placeholders');
  // Only fractions this app made full size go back to `\\frac`.
  const value = session.fullSize ? standardFractions(raw) : raw;
  const latex = session.linedUp ? alignedAsGathered(value) : value;
  // A display formula on lines of its own is laid out over several lines;
  // one sharing a line with other text (as in a list item) stays on it.
  return session.display && range.block ? `\n${formatDisplayLatex(latex)}\n` : formatInlineLatex(latex) || ' ';
}

/**
 * Undo and redo while editing a formula use the note's history, which has
 * every change to the formula (the formula editor's own history misses
 * some), and then show the formula as it now is.
 */
function undoInFormula(session: Editing, isRedo: boolean): void {
  const { view, mf } = session;
  writeBack(session);
  if (!(isRedo ? redo : undo)(view)) return;
  const range = editing === session ? rangeOfDom(view, session.dom) : undefined;
  if (!range) {
    // Undone back to before the formula was there.
    if (editing === session) editing = null;
    view.focus();
    return;
  }
  const position = mf.position;
  session.reloading = true;
  const align = session.block && getSettings().alignAtEquals;
  mf.value = editorValue(range.latex, range.display, align);
  session.fullSize = getSettings().fullSizeFractions;
  session.openedText = view.state.sliceDoc(range.latexFrom, range.latexTo);
  session.openedValue = comparable(mf);
  session.linedUp = isLinedUp(mf);
  session.reloading = false;
  mf.position = Math.min(position, mf.lastOffset);
  session.beforeNewLine = session.afterNewLine = undefined;
}

/**
 * Stops editing the formula and shows it typeset again; a formula left empty
 * is removed. With a direction, the cursor goes back into the note's text on
 * that side of the formula.
 */
function closeMath(session: Editing, move?: Direction): void {
  if (editing !== session) return;
  writeBack(session);
  editing = null;
  const { view, dom } = session;
  const range = rangeOfDom(view, dom);
  const empty = currentLatex(session) === '';
  if (dom.isConnected) paintStatic(dom, empty ? '' : (range?.latex ?? ''), session.display);
  if (!range) {
    if (move) view.focus();
    return;
  }
  if (empty) removeMath(view, range, move !== undefined);
  else if (move) placeCursorBeside(view, range, move);
}

function removeMath(view: EditorView, range: MathRange, focus: boolean): void {
  const { doc } = view.state;
  let { from, to } = range;
  if (range.block) {
    if (to < doc.length) to += 1;
    else if (from > 0) from -= 1;
  }
  view.dispatch({
    changes: { from, to },
    selection: focus ? { anchor: from } : undefined,
    userEvent: 'delete',
  });
  if (focus) view.focus();
}

function placeCursorBeside(view: EditorView, range: MathRange, direction: Direction): void {
  const { doc } = view.state;
  const after = direction === 'forward' || direction === 'downward';
  let changes: { from: number; insert: string } | undefined;
  let pos: number;

  if (range.block) {
    // To the start of the line after, or the end of the line before; at either
    // end of the note, add a line so there is somewhere to type.
    if (after) {
      if (range.to === doc.length) changes = { from: range.to, insert: '\n' };
      pos = range.to + 1;
    } else if (range.from === 0) {
      changes = { from: 0, insert: '\n' };
      pos = 0;
    } else {
      pos = range.from - 1;
    }
  } else if (direction === 'forward') {
    pos = range.to;
  } else if (direction === 'backward') {
    pos = range.from;
  } else {
    const start = EditorSelection.cursor(after ? range.to : range.from);
    pos = view.moveVertically(start, after).head;
  }

  view.dispatch({ changes, selection: { anchor: pos }, scrollIntoView: true, userEvent: 'select' });
  view.focus();
}

function onMathKey(session: Editing, event: KeyboardEvent): void {
  session.key = event;
  // While a \command is being typed, keys such as Enter, Esc and the arrows
  // belong to the formula editor's list of suggestions. Picking one doesn't
  // tell the note, so save the formula once the key is handled.
  if (session.mf.mode === 'latex') {
    setTimeout(() => {
      if (editing === session) writeBack(session);
    });
    return;
  }
  if (event.isComposing) return;
  const modified = event.ctrlKey || event.metaKey || event.altKey;
  const stop = () => {
    event.preventDefault();
    event.stopImmediatePropagation();
  };

  switch (event.key) {
    case 'Escape':
      stop();
      closeMath(session, 'forward');
      break;
    case 'Enter':
      if (modified) return; // the formula editor's own keys for a new line
      stop();
      if (session.block && !event.shiftKey) newLineOrLeave(session);
      else closeMath(session, 'forward');
      break;
    case 'Home':
    case 'End':
    case 'ArrowLeft':
    case 'ArrowRight': {
      // Home and End, or ⌘← and ⌘→ on a Mac, go to the start or end of the
      // line of math, not of the whole formula.
      const edgeKey = event.key === 'Home' || event.key === 'End';
      const lineKey = edgeKey ? !modified : event.metaKey && !event.ctrlKey && !event.altKey;
      if (!lineKey || !hasSeveralLines(session.mf)) return;
      stop();
      moveToLineEdge(session.mf, event.key === 'End' || event.key === 'ArrowRight', event.shiftKey);
      break;
    }
    case 'ArrowUp':
    case 'ArrowDown': {
      // On a line of math itself, rather than in a fraction or exponent, up
      // and down go to the next line, or out of the formula from its first
      // or last line. (The formula editor's own way skips lines.)
      const { mf } = session;
      if (modified || event.shiftKey || !session.block || !hasSeveralLines(mf)) return;
      if ((mf.getElementInfo(mf.position)?.depth ?? 0) > 0) return;
      stop();
      const down = event.key === 'ArrowDown';
      if (!moveToAdjacentLine(mf, down)) closeMath(session, down ? 'downward' : 'upward');
      break;
    }
    case 'z':
    case 'Z':
    case 'y': {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || (event.key === 'y' && event.shiftKey)) return;
      stop();
      undoInFormula(session, event.key === 'y' || event.shiftKey);
      break;
    }
    case 'Backspace':
    case 'Delete': {
      const forward = event.key === 'Delete';
      if (!forward && event.metaKey && !event.ctrlKey && !event.altKey) {
        stop();
        deleteLineBack(session);
        break;
      }
      if (currentLatex(session) === '') {
        stop();
        closeMath(session, forward ? 'forward' : 'backward');
      } else if (!modified && deleteInLinedUpLines(session.mf, forward)) {
        stop();
        writeBack(session);
      }
      break;
    }
    case '$':
      stop();
      if (!session.display && currentLatex(session) === '') {
        // `$$`: a formula on its own line
        const range = rangeOfDom(session.view, session.dom);
        editing = null;
        if (range) insertDisplayMath(session.view, range.from, range.to, '');
      } else {
        if (session.display) swallowDollarUntil = Date.now() + 1500;
        closeMath(session, 'forward');
      }
      break;
  }
}

/**
 * Enter in a formula on lines of its own starts a new line of math. Enter
 * again on that line while it is still empty removes it and leaves the
 * formula, the way a list ends in a text editor.
 */
function newLineOrLeave(session: Editing): void {
  const { mf } = session;
  if (currentLatex(session) === '') {
    closeMath(session, 'forward');
    return;
  }
  if (session.beforeNewLine !== undefined && mf.getValue() === session.afterNewLine) {
    mf.value = session.beforeNewLine;
    writeBack(session);
    closeMath(session, 'forward');
    return;
  }
  const before = mf.getValue();
  if (getSettings().alignAtEquals && !hasSeveralLines(mf)) {
    splitIntoLinedUpLines(mf);
    session.linedUp = true;
  } else {
    skipEmptyPartsToLineEnd(mf);
    if (!addLine(mf)) {
      closeMath(session, 'forward');
      return;
    }
  }
  session.beforeNewLine = before;
  session.afterNewLine = mf.getValue();
  writeBack(session, true);
}

/**
 * ⌘⌫, as in other editors: deletes back to the start of the line of math,
 * leaving it empty; at the start of a line, joins it to the line above. An
 * empty formula is removed.
 */
function deleteLineBack(session: Editing): void {
  session.beforeNewLine = session.afterNewLine = undefined;
  if (currentLatex(session) === '') {
    closeMath(session, 'backward');
    return;
  }
  deleteToLineStart(session.mf);
  writeBack(session, true);
}

// ---------------------------------------------------------------------------
// Commands

/** Starts a formula at the cursor, or turns the selected text into one. */
export function insertInlineMath(view: EditorView, from: number, to: number): void {
  const selected = view.state.sliceDoc(from, to);
  const latex = selected.includes('\n') ? '' : selected.trim();
  view.dispatch({
    changes: { from, to, insert: `$${latex || ' '}$` },
    selection: { anchor: from },
    userEvent: 'input.type.math',
  });
  openMathAt(view, from, 'end');
}

/** Starts a formula on lines of its own. */
export function insertDisplayMath(view: EditorView, from: number, to: number, latex: string): void {
  const { doc } = view.state;
  const line = doc.lineAt(from);
  const before = doc.sliceString(line.from, from);
  const after = doc.sliceString(to, doc.lineAt(to).to);
  const lead = before.trim() ? '\n' : '';
  const trail = after.trim() ? '\n' : '';
  // Text before the formula keeps its line, without trailing spaces.
  const start = lead ? line.from + before.trimEnd().length : from;
  view.dispatch({
    changes: { from: start, to, insert: `${lead}$$\n${formatDisplayLatex(latex)}\n$$${trail}` },
    selection: { anchor: start + lead.length },
    userEvent: 'input.type.math',
  });
  openMathAt(view, lead ? start + 1 : line.from, 'end');
}

/** Moves the cursor into a formula next to it, if the key would cross one. */
function enterMath(view: EditorView, key: 'left' | 'right' | 'up' | 'down'): boolean {
  const selection = view.state.selection.main;
  if (!selection.empty || editing) return false;
  const head = selection.head;
  const { doc } = view.state;
  const line = doc.lineAt(head);
  const { ranges } = view.state.field(mathState);
  let target: MathRange | undefined;

  switch (key) {
    case 'right':
      target = ranges.find((r) => r.from === head || (r.block && line.to === head && r.from === head + 1));
      break;
    case 'left':
      target = ranges.find((r) => r.to === head || (r.block && line.from === head && r.to === head - 1));
      break;
    case 'down': {
      // A long line wraps: move within it first.
      const moved = view.moveVertically(selection, true).head;
      if (moved > head && moved <= line.to) return false;
      target = ranges.find((r) => r.block && (r.from === head || (line.to < doc.length && r.from === line.to + 1)));
      break;
    }
    case 'up': {
      const moved = view.moveVertically(selection, false).head;
      if (moved < head && moved >= line.from) return false;
      target = ranges.find((r) => r.block && (r.to === head || (line.from > 0 && r.to === line.from - 1)));
      break;
    }
  }
  if (!target) return false;
  openRange(view, target, key === 'right' || key === 'down' ? 'start' : 'end');
  return true;
}

/**
 * On an empty line next to a formula, Backspace and Delete just delete the
 * line, as anywhere else.
 */
function onEmptyLine(view: EditorView): boolean {
  const { main } = view.state.selection;
  return main.empty && view.state.doc.lineAt(main.head).text.trim() === '';
}

function inCode(state: EditorState, pos: number): boolean {
  const inner = syntaxTree(state).resolveInner(pos, -1);
  for (let node: typeof inner | null = inner; node; node = node.parent) {
    if (/^(InlineCode|FencedCode|CodeBlock|CodeText)$/.test(node.name)) return true;
  }
  return false;
}

export function mathEditing(): Extension {
  return [
    mathState,
    Prec.high(
      keymap.of([
        { key: 'ArrowRight', run: (view) => enterMath(view, 'right') },
        { key: 'ArrowLeft', run: (view) => enterMath(view, 'left') },
        { key: 'ArrowDown', run: (view) => enterMath(view, 'down') },
        { key: 'ArrowUp', run: (view) => enterMath(view, 'up') },
        // Backspace or Delete next to a formula edits it rather than deleting
        // it whole; a formula emptied that way is then removed.
        { key: 'Backspace', run: (view) => !onEmptyLine(view) && enterMath(view, 'left') },
        { key: 'Delete', run: (view) => !onEmptyLine(view) && enterMath(view, 'right') },
        {
          key: 'Mod-m',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            insertInlineMath(view, from, to);
            return true;
          },
        },
        {
          key: 'Mod-Shift-m',
          run: (view) => {
            const { from, to } = view.state.selection.main;
            const selected = view.state.sliceDoc(from, to);
            insertDisplayMath(view, from, to, selected.trim());
            return true;
          },
        },
      ]),
    ),
    EditorView.inputHandler.of((view, from, to, text) => {
      if (text !== '$') {
        swallowDollarUntil = 0;
        return false;
      }
      if (Date.now() < swallowDollarUntil) {
        swallowDollarUntil = 0;
        return true;
      }
      // `\$` is a dollar sign, and code is left alone.
      if (view.state.sliceDoc(from - 1, from) === '\\' || inCode(view.state, from)) return false;
      insertInlineMath(view, from, to);
      return true;
    }),
  ];
}

/** Stops editing any formula, for instance before switching notes. */
export function closeActiveMath(): void {
  if (editing) closeMath(editing);
}
