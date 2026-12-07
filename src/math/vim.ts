import type { MathfieldElement } from 'mathlive';
import { moveToLineEdge } from './mathfield';
import { depthAt, outside, quietly, selectExactly, showSelectionAsCursor } from './selection';

// Vim's normal mode inside a formula. The cursor is a selection of the thing
// under it: a symbol, or a whole fraction, root or bracket pair, drawn the
// way a selection is. h and l visit every one in reading order, a whole
// fraction first and then what is in it, as the formula editor's own caret
// does:   [a/b] → [a] → [b] → [+] → [x] → [2]   for  a/b + x²
//
// Where the cursor can be is a "stop": a caret position with a symbol after
// it in its part of the formula, or an empty part (an empty numerator, an
// empty formula), where the cursor is a box drawn around the empty place.
// The cursor's symbol runs from the stop to the end of that symbol (for a
// fraction, after everything in it: the formula editor numbers a fraction
// after its numerator and denominator). An exponent is not a stop of its
// own; the cursor goes from the letter straight into it.
//
// Moving off the formula's edge is left to the caller, which knows what is
// around the formula in the note.

export type Way = 'forward' | 'backward' | 'upward' | 'downward';

export type NormalAction =
  /** Not a normal-mode key: handled as without vim mode. */
  | { type: 'pass' }
  /** Handled here; `changed` if the formula was edited. */
  | { type: 'done'; changed?: boolean }
  | { type: 'insert' }
  /** Leave the formula that way, or onto the formula itself without a way. */
  | { type: 'leave'; way?: Way; acrossLines?: boolean }
  | { type: 'undo'; redo: boolean }
  /** `o` and `O`: a new line below or above. */
  | { type: 'newLine'; above: boolean }
  /** Keys for vim in the note's text, such as `G` or `/`. */
  | { type: 'text'; keys: string[] };

/** Keys typed so far of a command: a count, or the `g` of `gg`. */
export interface Pending {
  keys: string;
}

// Keys with names that normal mode takes; any others (Tab, F-keys) pass.
const NAMED_KEYS = new Set([
  'Escape',
  'Enter',
  'Backspace',
  'Delete',
  'Home',
  'End',
  'ArrowLeft',
  'ArrowRight',
  'ArrowUp',
  'ArrowDown',
]);

// ---------------------------------------------------------------------------
// Stops. These move the caret about to find their way: call them quietly.

/** The caret position at the start or end of the part (numerator, line…) that `p` is in. */
function partEdge(mf: MathfieldElement, p: number, end: boolean): number {
  mf.position = p;
  mf.executeCommand(end ? 'moveToGroupEnd' : 'moveToGroupStart');
  return mf.position;
}

/** The caret position at the start or end of the line of math that `p` is on. */
function lineEdge(mf: MathfieldElement, p: number, end: boolean): number {
  mf.position = p;
  moveToLineEdge(mf, end);
  return mf.position;
}

/** Where the symbol after caret `p` ends, or null if nothing follows it in its part. */
function symbolEnd(mf: MathfieldElement, p: number): number | null {
  if (partEdge(mf, p, true) === p) return null;
  // A fraction, root and the like: its parts come first, then itself.
  return depthAt(mf, p + 1) > depthAt(mf, p) ? outside(mf, p + 1, true) : p + 1;
}

function isStop(mf: MathfieldElement, p: number): boolean {
  const end = symbolEnd(mf, p);
  if (end !== null) return !/^\s*[_^]/.test(mf.getValue(p, end));
  // The end of a part with something in it.
  if (partEdge(mf, p, false) !== p) return false;
  // An empty part: of a fraction, root or the like, or the whole formula.
  if (mf.lastOffset === 0 || depthAt(mf, p) > 0) return true;
  // An empty part of a line of math is a stop only if the whole line is
  // empty (not the empty left side of lined-up lines).
  const start = lineEdge(mf, p, false);
  if (start !== p) return false;
  const lineText = mf.getValue(start, lineEdge(mf, p, true), 'latex-without-placeholders');
  return lineText.replace(/[&\s]/g, '') === '';
}

/**
 * The caret position after a move. Moving onto an empty box (a placeholder,
 * as in a new fraction) selects the box, with the caret after it; the
 * position before the box is the one wanted, unless that is where the move
 * started.
 */
function caretAfterMove(mf: MathfieldElement, from: number, forward: boolean): number {
  const [a, b] = mf.selection.ranges[0];
  const low = Math.min(a, b);
  return forward && low <= from ? Math.max(a, b) : low;
}

/** The next caret position in reading order, or null at the end. */
function step(mf: MathfieldElement, q: number, forward: boolean): number | null {
  if (forward ? q >= mf.lastOffset : q <= 0) return null;
  mf.position = q;
  mf.executeCommand(forward ? 'moveToNextChar' : 'moveToPreviousChar');
  const next = caretAfterMove(mf, q, forward);
  return next === q ? null : next;
}

function nextStop(mf: MathfieldElement, p: number): number | null {
  let q: number | null = p;
  for (let i = 0; i < 1000 && (q = step(mf, q, true)) !== null; i++) {
    if (isStop(mf, q)) return q;
  }
  return null;
}

function previousStop(mf: MathfieldElement, p: number): number | null {
  let q: number | null = p;
  for (let i = 0; i < 1000 && (q = step(mf, q, false)) !== null; i++) {
    if (isStop(mf, q)) return q;
  }
  return null;
}

/** The stop for a caret position: the symbol after it, or else the one before it. */
function stopAt(mf: MathfieldElement, caret: number): number | null {
  if (isStop(mf, caret)) return caret;
  return previousStop(mf, caret) ?? nextStop(mf, caret);
}

function firstStop(mf: MathfieldElement): number | null {
  return isStop(mf, 0) ? 0 : nextStop(mf, 0);
}

function lastStop(mf: MathfieldElement): number | null {
  return previousStop(mf, mf.lastOffset) ?? (isStop(mf, mf.lastOffset) ? mf.lastOffset : null);
}

/** The stop the cursor is on: where the selection starts. */
function currentStop(mf: MathfieldElement): number | null {
  const [from, to] = mf.selection.ranges[0];
  return stopAt(mf, Math.min(from, to));
}

/** The box around the cursor's symbol (or empty part), for moving up and down. */
function stopBox(mf: MathfieldElement, stop: number): DOMRect | undefined {
  return mf.getElementInfo(symbolEnd(mf, stop) ?? stop)?.bounds;
}

/**
 * j and k: the stop wholly below (or above) the cursor's symbol, nearest
 * straight down from its middle. From a numerator that is the denominator;
 * from a line of math, the next line. Null if there is none.
 */
function stopBelow(mf: MathfieldElement, stop: number, down: boolean): number | null {
  const box = stopBox(mf, stop);
  if (!box) return null;
  const field = mf.getBoundingClientRect();
  // Straight down from the middle of the symbol; an empty line has no width,
  // and sits at the formula's left edge, so keep inside the formula.
  const x = Math.min(Math.max((box.left + box.right) / 2, field.left + 2), field.right - 2);
  let tried = -1;
  for (let y = down ? box.bottom + 2 : box.top - 2; down ? y < field.bottom : y > field.top; y += down ? 4 : -4) {
    const caret = mf.getOffsetFromPoint(x, y, { bias: -1 });
    if (caret < 0 || caret === tried) continue;
    tried = caret;
    const candidate = stopAt(mf, caret);
    if (candidate === null || candidate === stop) continue;
    const bounds = stopBox(mf, candidate);
    if (bounds && (down ? bounds.top >= box.bottom - 2 : bounds.bottom <= box.top + 2)) return candidate;
  }
  return null;
}

/** Deletes the symbol at `stop` (a letter with its exponent). Returns whether anything was deleted. */
function deleteSymbol(mf: MathfieldElement, stop: number): boolean {
  const end = symbolEnd(mf, stop);
  if (end === null) return false;
  const before = mf.getValue();
  if (end === stop + 1) {
    // One symbol: the formula editor's own delete takes its exponent along.
    mf.position = stop;
  } else {
    mf.selection = { ranges: [[stop, end]], direction: 'forward' };
  }
  mf.executeCommand('deleteForward');
  return mf.getValue() !== before;
}

// ---------------------------------------------------------------------------
// The cursor

/** Puts vim's cursor on `stop`: selects its symbol, or puts the caret in its empty part. */
function selectStop(mf: MathfieldElement, stop: number): void {
  const end = quietly(() => symbolEnd(mf, stop));
  selectExactly(mf, stop, end ?? stop);
}

/**
 * Puts vim's cursor in a formula on entering normal mode: on its first or
 * last symbol, the one at the caret (after a click), or the one before the
 * caret (Esc from insert mode, as in vim the cursor steps back onto what
 * was typed last).
 */
export function placeVimCursor(mf: MathfieldElement, where: 'start' | 'end' | 'caret' | 'before'): void {
  const stop = quietly(() => {
    const [from, to] = mf.selection.ranges[0];
    const caret = Math.min(from, to);
    switch (where) {
      case 'start':
        return firstStop(mf);
      case 'end':
        return lastStop(mf);
      case 'caret':
        return stopAt(mf, caret);
      case 'before':
        // On an empty box (selected, as in a new fraction), or in an empty
        // part, stay there.
        if (from !== to || (isStop(mf, caret) && symbolEnd(mf, caret) === null)) return stopAt(mf, caret);
        return previousStop(mf, caret) ?? stopAt(mf, caret);
    }
  });
  if (stop !== null) selectStop(mf, stop);
}

const NORMAL_STYLE = `
:host(.vim-normal) .ML__caret::after,
:host(.vim-normal) .ML__text-caret::after {
  display: none;
}`;

/** Shows vim's normal-mode cursor (the selection, in the cursor's color, no caret), or the usual caret. */
export function showNormalCursor(mf: MathfieldElement, normal: boolean): void {
  const root = mf.shadowRoot;
  if (root && !root.querySelector('style[data-vim]')) {
    const style = document.createElement('style');
    style.dataset.vim = '';
    style.textContent = NORMAL_STYLE;
    root.append(style);
  }
  mf.classList.toggle('vim-normal', normal);
  showSelectionAsCursor(mf, normal);
}

// ---------------------------------------------------------------------------
// Keys

/** What a key does: an action for the caller, and where the cursor or caret goes. */
interface Outcome {
  action: NormalAction;
  /** Vim's cursor goes on this stop. */
  stop?: number | null;
  /** The caret goes here, for insert mode. */
  caret?: number;
}

/** Handles a key pressed in normal mode, moving the cursor or editing as it says. */
export function normalModeKey(mf: MathfieldElement, event: KeyboardEvent, pending: Pending): NormalAction {
  let key = event.key;
  const ctrlOnly = event.ctrlKey && !event.metaKey && !event.altKey;
  if (ctrlOnly && key === '[') {
    key = 'Escape';
  } else if (ctrlOnly && key === 'r') {
    pending.keys = '';
    return { type: 'undo', redo: true };
  } else if (event.metaKey || event.ctrlKey || event.altKey) {
    return { type: 'pass' };
  }
  // Shift and an arrow selects, as without vim mode.
  if (event.shiftKey && key.startsWith('Arrow')) return { type: 'pass' };
  if (key.length > 1 && !NAMED_KEYS.has(key)) return { type: 'pass' };

  const typed = pending.keys;
  pending.keys = '';
  const digits = /^\d*/.exec(typed)?.[0] ?? '';
  if (key === 'Escape') return { type: 'leave' };
  if (typed.endsWith('g')) {
    return key === 'g' ? { type: 'text', keys: [...digits, 'g', 'g'] } : { type: 'done' };
  }
  if (/^[1-9]$/.test(key) || (key === '0' && digits !== '')) {
    pending.keys = digits + key;
    return { type: 'done' };
  }
  if (key === 'g') {
    pending.keys = digits + 'g';
    return { type: 'done' };
  }
  if (key === 'G') return { type: 'text', keys: [...digits, 'G'] };
  const count = Math.min(Number(digits) || 1, 200);

  // Finding the way moves the caret about; the cursor is put back after.
  const [from, to] = mf.selection.ranges[0];
  const outcome = quietly(() => command(mf, key, count));
  if (outcome.caret !== undefined) mf.position = outcome.caret;
  else if (outcome.stop !== undefined && outcome.stop !== null) selectStop(mf, outcome.stop);
  else selectExactly(mf, Math.min(from, to), Math.max(from, to));
  return outcome.action;
}

function command(mf: MathfieldElement, key: string, count: number): Outcome {
  const done = (stop: number | null, changed = false): Outcome => ({ action: { type: 'done', changed }, stop });
  const here = currentStop(mf);
  if (here === null) return { action: { type: 'done' } };

  switch (key) {
    case 'h':
    case 'ArrowLeft':
    case 'Backspace':
    case 'l':
    case 'ArrowRight':
    case ' ': {
      // Along the line of math, not on to another one; off the formula's
      // first or last symbol, out of it.
      const forward = key === 'l' || key === 'ArrowRight' || key === ' ';
      let stop = here;
      for (let i = 0; i < count; i++) {
        const next = forward ? nextStop(mf, stop) : previousStop(mf, stop);
        if (next === null) {
          if (i === 0) return { action: { type: 'leave', way: forward ? 'forward' : 'backward', acrossLines: key === 'Backspace' } };
          break;
        }
        if (forward ? next > lineEdge(mf, stop, true) : next < lineEdge(mf, stop, false)) break;
        stop = next;
      }
      return done(stop);
    }
    case 'j':
    case 'ArrowDown':
    case 'Enter':
    case 'k':
    case 'ArrowUp': {
      const down = key !== 'k' && key !== 'ArrowUp';
      let stop = here;
      for (let i = 0; i < count; i++) {
        const next = stopBelow(mf, stop, down);
        if (next === null) {
          if (i === 0) return { action: { type: 'leave', way: down ? 'downward' : 'upward' } };
          break;
        }
        stop = next;
      }
      return done(stop);
    }
    case 'w':
    case 'W':
    case 'e':
    case 'E':
    case 'b':
    case 'B': {
      const forward = !'bB'.includes(key);
      let stop = here;
      for (let i = 0; i < count; i++) {
        let next: number | null = null;
        if (forward ? stop < mf.lastOffset : stop > 0) {
          mf.position = stop;
          mf.executeCommand(forward ? 'moveToNextWord' : 'moveToPreviousWord');
          const caret = caretAfterMove(mf, stop, forward);
          const word = forward ? stopAt(mf, caret) : isStop(mf, caret) ? caret : null;
          if (word !== null && (forward ? word > stop : word < stop)) next = word;
        }
        next ??= forward ? nextStop(mf, stop) : previousStop(mf, stop);
        if (next === null) {
          if (i === 0) return { action: { type: 'leave', way: forward ? 'forward' : 'backward', acrossLines: true } };
          break;
        }
        stop = next;
      }
      return done(stop);
    }
    case '0':
    case '^':
    case 'Home': {
      const start = lineEdge(mf, here, false);
      const first = isStop(mf, start) ? start : nextStop(mf, start);
      return done(first !== null && first <= lineEdge(mf, here, true) ? first : here);
    }
    case '$':
    case 'End': {
      const end = lineEdge(mf, here, true);
      const last = isStop(mf, end) ? end : previousStop(mf, end);
      return done(last !== null && last >= lineEdge(mf, here, false) ? last : here);
    }
    case 'x':
    case 'Delete': {
      let stop: number | null = here;
      let changed = false;
      for (let i = 0; i < count && stop !== null; i++) {
        if (!deleteSymbol(mf, stop)) break;
        changed = true;
        // On what now follows; at the end of a part, on the symbol before.
        stop = stopAt(mf, Math.min(stop, mf.lastOffset));
      }
      return done(stop, changed);
    }
    case 'X': {
      let stop = here;
      let changed = false;
      for (let i = 0; i < count; i++) {
        const before = previousStop(mf, stop);
        if (before === null || before < lineEdge(mf, stop, false) || !deleteSymbol(mf, before)) break;
        changed = true;
        stop = stopAt(mf, before) ?? before;
      }
      return done(stop, changed);
    }
    case 'i':
      return { action: { type: 'insert' }, caret: here };
    case 'a':
      return { action: { type: 'insert' }, caret: symbolEnd(mf, here) ?? here };
    case 'I':
    case 'A':
      return { action: { type: 'insert' }, caret: lineEdge(mf, here, key === 'A') };
    case 'o':
    case 'O':
      return { action: { type: 'newLine', above: key === 'O' }, caret: here };
    case 'u':
      return { action: { type: 'undo', redo: false } };
    case ':':
    case '/':
    case '?':
    case 'n':
    case 'N':
      return { action: { type: 'text', keys: [key] } };
    default:
      // Not a command here: nothing is typed in normal mode.
      return done(here);
  }
}
