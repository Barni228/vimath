import type { MathfieldElement } from 'mathlive';
import { formatDisplayLatex, formatInlineLatex, formulaFromNote, formulaLines, linesAsFormula, linesAsStored } from './latex';
import { isLinedUp, moveToLineEdge, setFormulaValue } from './mathfield';
import {
  SCRIPTS,
  afterScripts,
  caretBox,
  depthAt,
  outside,
  partEdge,
  quietly,
  remembered,
  selectExactly,
  showSelectionAsCursor,
  showVisualHead,
  wholeParts,
} from './selection';

// Vim's normal mode inside a formula. The cursor is a selection of the thing
// under it: a symbol, or a whole fraction, root or bracket pair, drawn the
// way a selection is. Vim's motions were made for words of text; in a
// formula they go by the formula's own pieces, from small to large:
//
// - h and l, by symbol: every one in reading order, a whole fraction first
//   and then what is in it, as the formula editor's own caret does:
//       [a/b] → [a] → [b] → [+] → [x] → [2]          for  a/b + x²
// - w, b and e, by term: a product such as 3x², 2(x+1) or a/b, together
//   with the sign before it, so `dw` takes a term out of a sum whole:
//       [x²] → [+2x] → [-1] → [=] → [0]              for  x² + 2x - 1 = 0
//   A fraction, root or bracket pair in a term is stepped over, not into;
//   from inside one they go through the rest of it (numerator, then
//   denominator) and then out.
// - W, B and E, by side: all of an equation between its relations:
//       [x²+2x-1] → [=] → [0]
// - A relation (=, <, ≤, →…) or a comma is a word of its own for both.
// - j and k, up and down: between numerator and denominator, and lines.
// - f, F, t and T to a symbol typed, on the line at any depth; see `finds`.
//
// Text objects (`ci(`, `daw`, `vi{`…) take brackets, the part of a fraction
// or the like the cursor is in, a term or a side: see `textObject`.
//
// Where the cursor can be is a "stop": a caret position with a symbol after
// it in its part of the formula, or an empty part (an empty numerator, an
// empty formula), where the cursor is a box drawn around the empty place.
// The cursor's symbol runs from the stop to the end of that symbol (for a
// fraction, after everything in it: the formula editor numbers a fraction
// after its numerator and denominator). An exponent is not a stop of its
// own; the cursor goes from the letter straight into it.
//
// Operators (d, c, y) act on what a motion passes over, never on part of a
// fraction or of a letter with its exponent; doubled (dd) and with j or k
// they act on whole lines of math. Visual mode (v, V) selects the same way.
// What they take goes in vim's registers, shared with the text: as `$...$`
// (or `$$...$$` for lines), so it is a formula when put in the text.
//
// Moving off the formula's edge is left to the caller, which knows what is
// around the formula in the note.

export type Way = 'forward' | 'backward' | 'upward' | 'downward';

export type NormalAction =
  /** Not a normal-mode key: handled as without vim mode. */
  | { type: 'pass' }
  /**
   * Handled here; `changed` if the formula was edited, `relined` if lines of
   * math were added or taken away (so it may be lined up, or not, now).
   */
  | { type: 'done'; changed?: boolean; relined?: boolean }
  | { type: 'insert'; changed?: boolean; relined?: boolean }
  /** Leave the formula that way, or onto the formula itself without a way. */
  | { type: 'leave'; way?: Way; acrossLines?: boolean }
  | { type: 'undo'; redo: boolean }
  /** `o` and `O`: a new line below or above. */
  | { type: 'newLine'; above: boolean }
  /** Keys for vim in the note's text, such as `G` or `/`. */
  | { type: 'text'; keys: string[] };

/** What a vim register holds: text, and whether it is whole lines. */
export interface RegisterText {
  text: string;
  linewise: boolean;
}

/** What normal mode needs to know about the formula and the note around it. */
export interface FormulaContext {
  /** On lines of its own, so it can have several lines of math. */
  block: boolean;
  /** Lines of math are lined up at `=` (the setting), once there are several. */
  lineUp: boolean;
  /** Vim's registers, shared with the note's text. */
  readRegister(name: string | undefined): RegisterText | null;
  writeRegister(name: string | undefined, operation: Operation, value: RegisterText): void;
  /** LaTeX from the formula editor as the note keeps it (fractions as `\frac`), and back. */
  stored(latex: string): string;
  editable(latex: string): string;
}

type Operator = 'd' | 'c' | 'y';

/** What an operator does, as vim's registers know it. */
export type Operation = 'delete' | 'change' | 'yank';
const OPERATIONS: Record<Operator, Operation> = { d: 'delete', c: 'change', y: 'yank' };

/** Normal mode's state between keys: what has been typed of a command, and visual mode. */
export class NormalState {
  register?: string;
  count = '';
  operator?: Operator;
  operatorCount = '';
  /**
   * A key that the next one completes: `g` (of `gg`), `"` (a register's
   * name follows), `r` (a symbol to replace with), `f`, `F`, `t` or `T` (a
   * symbol to find), `i` or `a` (a text object, after an operator or in
   * visual mode).
   */
  prefix = '';
  /** Visual mode: the stops where it started and where the cursor is; whole lines for `V`. */
  visual?: { anchor: number; head: number; lines: boolean };
  /** The last `f`, `F`, `t` or `T`, for `;` and `,`. Kept between commands. */
  lastFind?: { kind: string; char: string };

  /** What has been typed so far of a command, for the status line. */
  get typed(): string {
    return `${this.register === undefined ? '' : `"${this.register}`}${this.count}${this.operator ?? ''}${this.operatorCount}${this.prefix}`;
  }

  clear(): void {
    this.register = undefined;
    this.count = '';
    this.operator = undefined;
    this.operatorCount = '';
    this.prefix = '';
  }

  /** How many times the command is done: its counts multiplied. */
  get times(): number {
    return Math.min((Number(this.count) || 1) * (Number(this.operatorCount) || 1), 500);
  }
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
// What depends only on the formula (not on where it is drawn) is kept until
// it changes: `remembered`.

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
  return remembered(mf, `isStop ${p}`, () => {
    const end = symbolEnd(mf, p);
    if (end !== null) return !SCRIPTS.test(mf.getValue(p, end));
    // The end of a part with something in it.
    if (partEdge(mf, p, false) !== p) return false;
    // An empty part: of a fraction, root or the like, or the whole formula.
    if (mf.lastOffset === 0 || depthAt(mf, p) > 0) return true;
    // An empty part of a line of math is a stop only if the whole line is
    // empty (not the empty left side of lined-up lines).
    const line = lineStarts(mf).indexOf(p);
    return line >= 0 && formulaLines(mf.getValue('latex-without-placeholders'))[line]?.trim() === '';
  });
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
  return remembered(mf, `step ${q} ${forward}`, () => {
    if (forward ? q >= mf.lastOffset : q <= 0) return null;
    mf.position = q;
    mf.executeCommand(forward ? 'moveToNextChar' : 'moveToPreviousChar');
    const next = caretAfterMove(mf, q, forward);
    return next === q ? null : next;
  });
}

/** The next (or previous) stop after caret `p` in reading order, or null at the end. */
function adjacentStop(mf: MathfieldElement, p: number, forward: boolean): number | null {
  return remembered(mf, `adjacentStop ${p} ${forward}`, () => {
    let q: number | null = p;
    for (let i = 0; i < 1000 && (q = step(mf, q, forward)) !== null; i++) {
      if (isStop(mf, q)) return q;
    }
    return null;
  });
}

const nextStop = (mf: MathfieldElement, p: number) => adjacentStop(mf, p, true);
const previousStop = (mf: MathfieldElement, p: number) => adjacentStop(mf, p, false);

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

/**
 * The box around the cursor's symbol, for moving up and down; in an empty
 * part, the box of the caret there, as the cursor is drawn in it.
 */
function stopBox(mf: MathfieldElement, stop: number): DOMRect | undefined {
  const end = symbolEnd(mf, stop);
  return end === null ? caretBox(mf, stop) : mf.getElementInfo(end)?.bounds;
}

/**
 * j and k: of the stops wholly below (or above) the cursor's symbol, those
 * in the nearest row, and of them the one nearest across from the symbol's
 * middle; a whole fraction rather than what is in it. From a numerator that
 * is the denominator (even one off to the side, under a longer numerator);
 * from a line of math, the next line. Null if there is none.
 */
function stopBelow(mf: MathfieldElement, stop: number, down: boolean): number | null {
  const box = stopBox(mf, stop);
  if (!box) return null;
  const candidates: { stop: number; box: DOMRect; depth: number }[] = [];
  for (let q = firstStop(mf), i = 0; q !== null && i < 2000; q = nextStop(mf, q), i++) {
    const bounds = q === stop ? undefined : stopBox(mf, q);
    if (bounds && (down ? bounds.top >= box.bottom - 2 : bounds.bottom <= box.top + 2)) {
      candidates.push({ stop: q, box: bounds, depth: depthAt(mf, q) });
    }
  }
  if (candidates.length === 0) return null;
  const nearest = candidates.reduce((a, b) => ((down ? b.box.top < a.box.top : b.box.bottom > a.box.bottom) ? b : a));
  const row = candidates.filter((c) => c.box.top < nearest.box.bottom && c.box.bottom > nearest.box.top);
  // An empty line has no width: its box ends before it starts.
  const x = (box.left + Math.max(box.left, box.right)) / 2;
  const across = (c: (typeof row)[number]) => Math.max(c.box.left - x, x - Math.max(c.box.left, c.box.right), 0);
  row.sort((a, b) => across(a) - across(b) || a.depth - b.depth);
  return row[0].stop;
}

// ---------------------------------------------------------------------------
// Lines of math, found from the formula editor's own structure rather than
// from where things are drawn (after a change, they are drawn a moment later).

/**
 * Where each line of math starts: the caret position at the start of its
 * first part (a line lined up at `=` is two parts).
 */
function lineStarts(mf: MathfieldElement): readonly number[] {
  return remembered(mf, 'lineStarts', () => {
    const parts: number[] = [];
    for (let q: number | null = 0, i = 0; q !== null && i < 5000; q = step(mf, q, true), i++) {
      if (depthAt(mf, q) === 0 && partEdge(mf, q, false) === q) parts.push(q);
    }
    const lines = Math.max(formulaLines(mf.getValue()).length, 1);
    const perLine = Math.max(1, Math.round(parts.length / lines));
    return parts.filter((_, i) => i % perLine === 0);
  });
}

/** Which line of math caret `p` is on, counting from 0. */
function lineOf(mf: MathfieldElement, p: number): number {
  const starts = lineStarts(mf);
  let line = 0;
  while (line + 1 < starts.length && starts[line + 1] <= p) line++;
  return line;
}

/** The first stop on line `line` of the formula (after its lines have changed). */
function firstStopOnLine(mf: MathfieldElement, line: number): number | null {
  const starts = lineStarts(mf);
  const start = starts[Math.min(line, starts.length - 1)] ?? 0;
  const end = (starts[line + 1] ?? mf.lastOffset + 1) - 1;
  if (isStop(mf, start)) return start;
  const next = nextStop(mf, start);
  return next !== null && next <= end ? next : stopAt(mf, start);
}

/** Sets the formula's lines of math, lined up at `=` as before, or as the setting says once there are several. */
function setLines(mf: MathfieldElement, lines: string[], context: FormulaContext, wasLinedUp: boolean): void {
  setFormulaValue(mf, linesAsFormula(lines, lines.length > 1 && (wasLinedUp || context.lineUp)));
}

// ---------------------------------------------------------------------------
// Terms and sides, the words of w and W. Each part of a formula (a line of
// math, a numerator, an exponent…) and each pair of brackets in it is a run
// of symbols, split into words at its signs and relations. Brackets typed
// as `(` and `)` are two symbols to the formula editor, not one with a part
// inside, so they are paired up here.

/** What a symbol does in a run of them. */
type Role = 'sign' | 'relation' | 'comma' | 'open' | 'close' | 'bar' | 'space' | 'other';

// Signs between the terms of a sum, of sets (∪, ∩) or of logic (∨, ∧).
const SIGN = /^(?:[+-]|\\(?:pm|mp|cup|cap|setminus|lor|land|vee|wedge|oplus|ominus))$/;
const RELATION =
  /^(?:[=<>:]|\\(?:lt|gt|le|leq|ge|geq|leqslant|geqslant|ll|gg|ne|neq|approx|equiv|sim|simeq|cong|propto|asymp|doteq|prec|succ|preceq|succeq|nless|ngtr|nleq|ngeq|nsim|ncong|to|gets|mapsto|longmapsto|rightarrow|leftarrow|leftrightarrow|longrightarrow|longleftarrow|longleftrightarrow|Rightarrow|Leftarrow|Leftrightarrow|Longrightarrow|Longleftarrow|Longleftrightarrow|implies|impliedby|iff|in|notin|ni|subset|subseteq|subsetneq|supset|supseteq|supsetneq|perp|parallel|mid|nmid|colon|coloneq|coloneqq|vdash|models))$/;
const COMMA = /^[,;]$/;
const OPEN = /^(?:\(|\[|\\\{|\\(?:lbrace|lbrack|langle|lfloor|lceil|lvert|lVert))$/;
const CLOSE = /^(?:\)|\]|\\\}|\\(?:rbrace|rbrack|rangle|rfloor|rceil|rvert|rVert))$/;
// Bars open or close: |x| and ‖v‖.
const BAR = /^(?:\||\\\||\\(?:vert|Vert))$/;
// Spacing is to a formula what spaces are to text: between words, not one.
const SPACE = /^(?:~|\\(?:[ ,:;>!]|quad|qquad|enspace|thinspace|medspace|thickspace|negthinspace|negmedspace|negthickspace|hspace\*?\{[^}]*\}))$/;

function roleOf(latex: string): Role {
  if (SPACE.test(latex)) return 'space';
  if (SIGN.test(latex)) return 'sign';
  if (RELATION.test(latex)) return 'relation';
  if (COMMA.test(latex)) return 'comma';
  if (OPEN.test(latex)) return 'open';
  if (CLOSE.test(latex)) return 'close';
  if (BAR.test(latex)) return 'bar';
  return 'other';
}

/** A stop as w, W, f and the text objects see it. */
interface Place {
  at: number;
  depth: number;
  /** Its symbol, as `f` matches it. */
  latex: string;
  role: Role;
  /** The part or pair of brackets it is directly in, as a number. */
  group: number;
  /** How deep it is in fractions, roots, brackets and the like. */
  level: number;
  /**
   * In a part of another structure than the stop before it, at the same
   * depth, with nothing of the level around them between: an exponent
   * straight after a bracket pair's insides, as in (x+1)².
   */
  detached?: boolean;
}

/** A pair of brackets typed as two symbols: which places open and close it (if it is closed). */
interface Brackets {
  open: number;
  close?: number;
}

/**
 * Every stop in the formula, in reading order, and the pairs of brackets
 * typed as two symbols, by the number of the group they make. Kept until
 * the formula changes: not to be changed by what reads it.
 */
function placesOf(mf: MathfieldElement): { places: Place[]; brackets: Map<number, Brackets> } {
  return remembered(mf, 'places', () => findPlaces(mf));
}

function findPlaces(mf: MathfieldElement): { places: Place[]; brackets: Map<number, Brackets> } {
  const places: Place[] = [];
  const brackets = new Map<number, Brackets>();
  // The parts the stop is in, outermost first, each with the brackets open in it.
  const frames: { depth: number; part: number; groups: { id: number; bar: boolean }[] }[] = [];
  let groups = 0;
  for (let q = firstStop(mf), i = 0; q !== null && i < 2000; q = nextStop(mf, q), i++) {
    const depth = depthAt(mf, q);
    const part = partEdge(mf, q, false);
    let left: number | undefined;
    for (let top = frames.at(-1); top && (top.depth > depth || (top.depth === depth && top.part !== part)); top = frames.at(-1)) {
      if (top.depth === depth) left = top.part;
      frames.pop();
    }
    // A numerator's stops go on into the denominator: parts of one structure.
    const detached = left !== undefined && depth > 0 && outside(mf, left, false) !== outside(mf, part, false);
    if ((frames.at(-1)?.depth ?? -1) < depth) frames.push({ depth, part, groups: [{ id: ++groups, bar: false }] });
    const frame = frames.at(-1)!;
    const end = symbolEnd(mf, q);
    const latex = end === null ? '' : mf.getValue(q, end).trim();
    let role = roleOf(latex);
    const bar = role === 'bar';
    if (bar) role = frame.groups.at(-1)!.bar ? 'close' : 'open';
    if (role === 'close') {
      // A bar left open inside other brackets, as in {x | x > 0}, closes with them.
      while (!bar && frame.groups.length > 1 && frame.groups.at(-1)!.bar) frame.groups.pop();
      if (frame.groups.length > 1) {
        const closed = brackets.get(frame.groups.pop()!.id);
        if (closed) closed.close = places.length;
      }
    }
    const level = depth + frames.reduce((sum, f) => sum + f.groups.length - 1, 0);
    places.push({ at: q, depth, latex, role, group: frame.groups.at(-1)!.id, level, detached });
    if (role === 'open') {
      frame.groups.push({ id: ++groups, bar });
      brackets.set(groups, { open: places.length - 1 });
    }
  }
  return { places, brackets };
}

/** The next (or previous) stop in the same part or brackets as stop `i`, or null. */
function sibling(places: Place[], i: number, forward: boolean): number | null {
  const { group, level } = places[i];
  for (let j = i + (forward ? 1 : -1); j >= 0 && j < places.length; j += forward ? 1 : -1) {
    if (places[j].level < level) return null;
    if (places[j].group === group) return j;
  }
  return null;
}

/** The nearest sibling that is not spacing. */
function word(places: Place[], i: number, forward: boolean): number | null {
  let j = sibling(places, i, forward);
  while (j !== null && places[j].role === 'space') j = sibling(places, j, forward);
  return j;
}

const standsAlone = (place: Place) => place.role === 'relation' || place.role === 'comma';

/**
 * Whether stop `i` starts a word: a term (with the sign before it), or for
 * `sides` all up to the next relation. A relation or comma is a word of its own.
 */
function startsWord(places: Place[], i: number, sides: boolean): boolean {
  if (places[i].role === 'space') return false;
  if (standsAlone(places[i])) return true;
  const before = word(places, i, false);
  if (before === null || standsAlone(places[before])) return true;
  return !sides && places[i].role === 'sign' && places[before].role !== 'sign';
}

function endsWord(places: Place[], i: number, sides: boolean): boolean {
  if (places[i].role === 'space') return false;
  const after = word(places, i, true);
  return after === null || startsWord(places, after, sides);
}

/**
 * The next (or previous) stop that is `wanted`, in reading order. It goes
 * on out of a fraction or brackets the search starts in, but never into
 * one: its insides are part of a term.
 */
function seek(places: Place[], i: number, forward: boolean, wanted: (j: number) => boolean): number | null {
  let floor = places[i].level;
  for (let j = i + (forward ? 1 : -1); j >= 0 && j < places.length; j += forward ? 1 : -1) {
    // Between a detached part and the stop before it is the level outside both.
    const between = places[forward ? j : j + 1];
    if (between.detached) floor = Math.min(floor, between.level - 1);
    floor = Math.min(floor, places[j].level);
    if (places[j].level === floor && wanted(j)) return j;
  }
  return null;
}

/** Where the part or brackets stop `i` is in end: the first stop after them, or the formula's end. */
function groupEnd(mf: MathfieldElement, places: Place[], i: number): number {
  const { group, level } = places[i];
  const after = places.slice(i + 1).find((p) => p.level < level || (p.level === level && p.group !== group));
  return after?.at ?? mf.lastOffset;
}

/**
 * w, b, e and ge by term; W, B, E and gE by side. For an operator they stay
 * in the part or brackets the cursor is in: `dw` on the last term of a
 * numerator takes it to the numerator's end, as vim's `dw` on the last word
 * of a line stops at the line's end.
 */
function wordMotion(mf: MathfieldElement, key: string, from: number, count: number, operating: boolean): Motion {
  const sides = /[WBE]$/.test(key);
  const forward = /^[wWeE]$/.test(key);
  const toEnd = /[eE]$/.test(key);
  const way: Way = forward ? 'forward' : 'backward';
  const kind = toEnd ? 'inclusive' : 'exclusive';
  const { places } = placesOf(mf);
  const wanted = (j: number) => (toEnd ? endsWord(places, j, sides) : startsWord(places, j, sides));
  let i = places.findIndex((p) => p.at === from);
  if (i < 0) return { to: from, kind, way, offEdge: false };
  for (let n = 0; n < count; n++) {
    let next: number | null;
    if (operating) {
      next = sibling(places, i, forward);
      while (next !== null && !wanted(next)) next = sibling(places, next, forward);
      if (next === null && forward && !toEnd) return { to: groupEnd(mf, places, i), kind, way, offEdge: false };
    } else {
      next = seek(places, i, forward, wanted);
      // Nothing more that way in the formula: on into the text.
      if (next === null && n === 0) return { to: from, kind, way, offEdge: true, acrossLines: true };
    }
    if (next === null) break;
    i = next;
  }
  return { to: places[i].at, kind, way, offEdge: false, acrossLines: true };
}

// ---------------------------------------------------------------------------
// f, F, t and T: to a symbol typed, on the line of math, at any depth (`f2`
// finds the 2 in an exponent too). Some keys find what can't be typed as a
// key: `/` a fraction, `^` and `_` an exponent or subscript (the first
// symbol in it), `<` and `>` ≤ and ≥ too, `*` · and ×, `'` a prime, and
// brackets those made with `\left`.

const FINDS_TOO: Record<string, RegExp> = {
  '/': /^\\[dtc]?frac(?![a-zA-Z])/,
  '(': /^\\left\s*\(/,
  '[': /^(?:\\lbrack$|\\left\s*(?:\[|\\lbrack))/,
  ']': /^\\rbrack$/,
  '{': /^(?:\\lbrace$|\\left\s*(?:\\\{|\\lbrace))/,
  '}': /^\\rbrace$/,
  '|': /^(?:\\(?:vert|lvert|rvert|mid)$|\\left\s*(?:\||\\vert|\\lvert))/,
  '<': /^(?:\\(?:lt|le|leq|leqslant|ll|langle)$|\\left\s*\\langle)/,
  '>': /^\\(?:gt|ge|geq|geqslant|gg|rangle)$/,
  '*': /^\\(?:cdot|times|ast)$/,
  "'": /^\\prime$/,
};

/** Whether `f` and `char` find the symbol at `place`. */
function finds(mf: MathfieldElement, place: Place, char: string): boolean {
  if (char === '^' || char === '_') {
    // The first symbol of an exponent (or subscript): its part is written
    // after `^` in its structure's LaTeX, as in `x^{2}`, `\sum_{i=1}^{n}`.
    if (place.depth === 0 || partEdge(mf, place.at, false) !== place.at) return false;
    const inside = mf.getValue(place.at, partEdge(mf, place.at, true));
    const structure = mf.getValue(outside(mf, place.at, false), outside(mf, place.at, true));
    return structure.includes(`${char}{${inside}}`) || (inside.length > 0 && structure.includes(char + inside));
  }
  // A letter in words or a style, as in `\mathrm{d}`, is the letter.
  const plain = /^\\(?:math[a-z]+|text[a-z]*|operatorname)\{(.)\}$/.exec(place.latex)?.[1] ?? place.latex;
  return plain === char || (FINDS_TOO[char]?.test(place.latex) ?? false);
}

/**
 * f, F, t and T to `char`; with `again` (`;` and `,`), a `t` standing just
 * before what it found goes on to the next one. Undefined if not found.
 */
function findMotion(mf: MathfieldElement, kind: string, char: string, again: boolean, from: number, count: number): Motion | undefined {
  const forward = kind === 'f' || kind === 't';
  const till = kind === 't' || kind === 'T';
  const { places } = placesOf(mf);
  const i = places.findIndex((p) => p.at === from);
  if (i < 0) return undefined;
  const start = lineEdge(mf, from, false);
  const end = lineEdge(mf, from, true);
  const step = forward ? 1 : -1;
  // What t lands on: the symbol just this side of the one found, or the
  // fraction or the like that symbol is the end of.
  const beside = (m: number) => {
    for (let j = m - step; j !== i; j -= step) if (places[j].depth <= places[m].depth) return j;
    return i;
  };
  let left = count;
  for (let j = i + step; j >= 0 && j < places.length; j += step) {
    const { at } = places[j];
    if (forward ? at > end || (at === end && at !== start) : at < start) break;
    if (!finds(mf, places[j], char)) continue;
    const there = till ? beside(j) : j;
    if (again && till && there === i && left === count) continue;
    if (--left === 0) return { to: places[there].at, kind: forward ? 'inclusive' : 'exclusive', way: forward ? 'forward' : 'backward', offEdge: false };
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// Text objects, for an operator (`ci(`, `daw`) or in visual mode (`vi{`):
//
// - i( a( (and ib), i[ a[, i| a|, i< a<: inside a pair of brackets, or all
//   of it with the brackets (and an exponent after them).
// - i{ a{ (and iB): inside the innermost {…} around the cursor, as the
//   LaTeX has it: a numerator, denominator, exponent, root's inside, or a
//   set's braces. a{ is the fraction, root or exponent whole.
// - iw aw: the term under the cursor, without or with its sign. A first
//   term, without one, takes a + after it instead: `daw` leaves a sum that
//   adds up as before.
// - iW aW: the side of an equation under the cursor, without or with the
//   relation before it (or after it, for the first side): `daW` on b in
//   a = b = c leaves a = c.

type BracketKind = 'round' | 'square' | 'curly' | 'bar' | 'angle';

const OBJECT_BRACKETS: Record<string, BracketKind> = {
  '(': 'round',
  ')': 'round',
  b: 'round',
  '[': 'square',
  ']': 'square',
  '{': 'curly',
  '}': 'curly',
  B: 'curly',
  '|': 'bar',
  '<': 'angle',
  '>': 'angle',
};

const OPENING_SYMBOL: Record<BracketKind, RegExp> = {
  round: /^\($/,
  square: /^(?:\[|\\lbrack)$/,
  curly: /^(?:\\\{|\\lbrace)$/,
  bar: /^(?:\||\\\||\\(?:vert|lvert|Vert|lVert))$/,
  angle: /^\\langle$/,
};

// The LaTeX of brackets made with `\left`, which have a part inside.
const LEFT: Record<BracketKind, RegExp> = {
  round: /^\\left\s*\(/,
  square: /^\\left\s*(?:\[|\\lbrack)/,
  curly: /^\\left\s*(?:\\\{|\\lbrace)/,
  bar: /^\\left\s*(?:\||\\\||\\(?:vert|lvert|Vert|lVert))/,
  angle: /^\\left\s*\\langle/,
};

/** The carets a text object runs between. */
type Span = [number, number];

const isTextObject = (key: string) => /^[ia][\s\S]$/.test(key);

/** A span taken whole, ending after the exponent or subscript of what it ends with, as in (x+1)². */
function withScripts(mf: MathfieldElement, [from, to]: Span): Span {
  return [from, afterScripts(mf, to)];
}

/** The first and last stops of a span at its outermost depth, for visual mode; null if it is empty. */
function spanStops(mf: MathfieldElement, [from, to]: Span): [number, number] | null {
  const inside = placesOf(mf).places.filter((p) => p.at >= from && p.at < to);
  if (inside.length === 0) return null;
  const depth = Math.min(...inside.map((p) => p.depth));
  const outer = inside.filter((p) => p.depth === depth);
  return [outer[0].at, outer[outer.length - 1].at];
}

/** The span of text object `key` (such as `i(` or `aw`) around stop `here`, or null if there is none. */
function textObject(mf: MathfieldElement, key: string, here: number): Span | null {
  const around = key[0] === 'a';
  const what = key.slice(1);
  const { places, brackets } = placesOf(mf);
  const i = places.findIndex((p) => p.at === here);
  if (i < 0) return null;
  if (what === 'w' || what === 'W') return wordObject(mf, places, i, around, what === 'W');
  const kind = OBJECT_BRACKETS[what];
  if (!kind) return null;

  const pair = (b: Brackets): Span => {
    const open = places[b.open].at;
    const close = b.close === undefined ? partEdge(mf, open, true) : places[b.close].at;
    return around ? withScripts(mf, [open, b.close === undefined ? close : close + 1]) : [open + 1, close];
  };
  const part = (at: number): Span =>
    around ? withScripts(mf, [outside(mf, at, false), outside(mf, at, true)]) : [partEdge(mf, at, false), partEdge(mf, at, true)];

  // On a bracket itself: that pair.
  for (const b of brackets.values()) {
    if ((b.open === i || b.close === i) && OPENING_SYMBOL[kind].test(places[b.open].latex)) return pair(b);
  }
  if (LEFT[kind].test(places[i].latex)) return part(here + 1);

  // Out from the cursor, through the brackets and parts it is in.
  let c = i;
  for (let n = 0; n < 64; n++) {
    const b = brackets.get(places[c].group);
    if (b) {
      if (OPENING_SYMBOL[kind].test(places[b.open].latex)) return pair(b);
      c = b.open;
      continue;
    }
    const { at, depth } = places[c];
    if (depth === 0) return null;
    const start = outside(mf, at, false);
    const structure = mf.getValue(start, outside(mf, at, true));
    const isLeft = structure.startsWith('\\left');
    if (isLeft ? LEFT[kind].test(structure) : kind === 'curly') return part(at);
    // On out, from the fraction or the like itself (or, for an exponent,
    // the symbol it is on).
    let owner = c - 1;
    while (owner >= 0 && (places[owner].depth >= depth || places[owner].at > start)) owner--;
    if (owner < 0) return null;
    c = owner;
  }
  return null;
}

/** iw, aw, iW and aW at stop `i`. */
function wordObject(mf: MathfieldElement, places: Place[], i: number, around: boolean, sides: boolean): Span {
  let start = i;
  for (let b: number | null; !startsWord(places, start, sides) && (b = sibling(places, start, false)) !== null; ) start = b;
  let end = i;
  for (let a: number | null; !endsWord(places, end, sides) && (a = sibling(places, end, true)) !== null; ) end = a;
  const sign = (j: number) => places[j].role === 'sign' || places[j].role === 'space';
  if (!standsAlone(places[start])) {
    if (!around && !sides) {
      if (sign(i)) {
        // On the sign: the sign alone.
        while (end !== i && !sign(end)) end = sibling(places, end, false)!;
      } else {
        while (start !== i && sign(start)) start = sibling(places, start, true)!;
      }
    } else if (around) {
      const before = word(places, start, false);
      const after = word(places, end, true);
      if (sides) {
        if (before !== null && standsAlone(places[before])) start = before;
        else if (after !== null && standsAlone(places[after])) end = after;
      } else if (places[start].role !== 'sign' && after !== null && places[after].latex === '+') {
        end = after;
      }
    }
  }
  return withScripts(mf, [places[start].at, symbolEnd(mf, places[end].at) ?? places[end].at]);
}

// ---------------------------------------------------------------------------
// Registers

/** Symbols taken from a formula, for a register: a formula, `$...$`. */
function symbolsAsRegister(mf: MathfieldElement, from: number, to: number, context: FormulaContext): RegisterText | null {
  const latex = formatInlineLatex(context.stored(mf.getValue(from, to, 'latex-without-placeholders')));
  return latex ? { text: `$${latex}$`, linewise: false } : null;
}

/** Lines of math taken from a formula, for a register: as a formula on lines of its own. */
function linesAsRegister(lines: string[], context: FormulaContext): RegisterText {
  const latex = context.stored(linesAsStored(lines));
  return context.block
    ? { text: `$$\n${formatDisplayLatex(latex)}\n$$`, linewise: true }
    : { text: `$${formatInlineLatex(latex)}$`, linewise: true };
}

// ---------------------------------------------------------------------------
// The cursor

/** Puts vim's cursor on `stop`: selects its symbol, or puts the caret in its empty part. */
function selectStop(mf: MathfieldElement, stop: number): void {
  const end = quietly(mf, () => symbolEnd(mf, stop));
  selectExactly(mf, stop, end ?? stop);
}

/**
 * The stop of the symbol a click at `x` was on, which put the caret at
 * `caret`: a click on the right half of a symbol puts the caret after it,
 * where the symbol after the caret is the next one.
 */
function stopClicked(mf: MathfieldElement, caret: number, x: number): number | null {
  const before = previousStop(mf, caret);
  if (before !== null && symbolEnd(mf, before) === caret) {
    const box = mf.getElementInfo(caret)?.bounds;
    if (box && x <= box.right) return before;
  }
  return stopAt(mf, caret);
}

/**
 * Puts vim's cursor in a formula on entering normal mode: on its first or
 * last symbol, the one at the caret, the one clicked (at `x`, which put the
 * caret there), or the one before the caret (Esc from insert mode, as in vim
 * the cursor steps back onto what was typed last). At the start of a line of
 * math, or of a numerator or the like, Esc stays on its first symbol, as
 * vim's does at the start of a line.
 */
export function placeVimCursor(mf: MathfieldElement, where: 'start' | 'end' | 'caret' | 'before' | { x: number }): void {
  const stop = quietly(mf, () => {
    const [from, to] = mf.selection.ranges[0];
    const caret = Math.min(from, to);
    if (typeof where === 'object') return stopClicked(mf, caret, where.x);
    switch (where) {
      case 'start':
        return firstStop(mf);
      case 'end':
        return lastStop(mf);
      case 'caret':
        return stopAt(mf, caret);
      case 'before': {
        // On an empty box (selected, as in a new fraction), or in an empty
        // part, stay there.
        if (from !== to || (isStop(mf, caret) && symbolEnd(mf, caret) === null)) return stopAt(mf, caret);
        const start = depthAt(mf, caret) > 0 ? partEdge(mf, caret, false) : lineEdge(mf, caret, false);
        const before = previousStop(mf, caret);
        if (before !== null && before >= start) return before;
        return isStop(mf, caret) ? caret : (nextStop(mf, caret) ?? before);
      }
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
  showVisualHead(mf, null);
  showSelectionAsCursor(mf, normal);
}

/** The carets a visual selection runs between: both ends' symbols, widened to whole parts. */
function visualRange(mf: MathfieldElement, visual: NonNullable<NormalState['visual']>): [number, number] {
  const { anchor, head } = visual;
  if (visual.lines) {
    const starts = lineStarts(mf);
    const first = Math.min(lineOf(mf, anchor), lineOf(mf, head));
    const last = Math.max(lineOf(mf, anchor), lineOf(mf, head));
    return [starts[first], (starts[last + 1] ?? mf.lastOffset + 1) - 1];
  }
  const forward = head >= anchor;
  const from = forward ? anchor : (symbolEnd(mf, anchor) ?? anchor);
  const to = forward ? (symbolEnd(mf, head) ?? head) : head;
  const [a, h] = wholeParts(mf, from, to, to - from);
  return [Math.min(a, h), Math.max(a, h)];
}

/** Draws visual mode: the selection, and the cursor on the symbol at its moving end. */
function showVisual(mf: MathfieldElement, visual: NonNullable<NormalState['visual']>): void {
  const [range, head] = quietly(mf, () => [visualRange(mf, visual), symbolEnd(mf, visual.head)] as const);
  showSelectionAsCursor(mf, false);
  selectExactly(mf, range[0], range[1]);
  showVisualHead(mf, [visual.head, head ?? visual.head]);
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

/** Handles a key pressed in normal (or visual) mode, moving the cursor or editing as it says. */
export function normalModeKey(
  mf: MathfieldElement,
  event: KeyboardEvent,
  state: NormalState,
  context: FormulaContext,
): NormalAction {
  let key = event.key;
  const ctrlOnly = event.ctrlKey && !event.metaKey && !event.altKey;
  if (ctrlOnly && key === '[') key = 'Escape';
  else if (ctrlOnly && key === 'r') key = 'redo';
  else if (event.metaKey || event.ctrlKey || event.altKey) return { type: 'pass' };
  // Shift and an arrow selects, as without vim mode.
  if (event.shiftKey && key.startsWith('Arrow')) return { type: 'pass' };
  if (key.length > 1 && !NAMED_KEYS.has(key) && key !== 'redo') return { type: 'pass' };

  // The second key of `"a`, `r` and `gg`.
  const prefix = state.prefix;
  state.prefix = '';
  if (prefix === '"') {
    if (key.length === 1) state.register = key;
    return { type: 'done' };
  }
  if (key === 'Escape') {
    if (state.typed || prefix) {
      state.clear();
    } else if (state.visual) {
      const { head } = state.visual;
      state.visual = undefined;
      showNormalCursor(mf, true);
      selectStop(mf, head);
    } else {
      return { type: 'leave' };
    }
    return { type: 'done' };
  }
  if (prefix === 'r') {
    const outcome = quietly(mf, () => replaceSymbol(mf, key, state));
    if (outcome.stop !== undefined && outcome.stop !== null) selectStop(mf, outcome.stop);
    return outcome.action;
  }
  if (prefix === 'g') {
    if (key === 'e' || key === 'E') {
      // `ge` and `gE`: a motion like any other.
      key = `g${key}`;
    } else {
      const keys = key === 'g' && !state.operator && !state.visual ? [...state.count, 'g', 'g'] : null;
      state.clear();
      return keys ? { type: 'text', keys } : { type: 'done' };
    }
  } else if (/^[fFtTia]$/.test(prefix)) {
    // The symbol to find, or the text object: `f=`, `i(`. Becomes one key, as `f=` or `i(`.
    if (key.length !== 1) {
      state.clear();
      return { type: 'done' };
    }
    if (prefix !== 'i' && prefix !== 'a') state.lastFind = { kind: prefix, char: key };
    key = prefix + key;
  } else if (key === ';' || key === ',') {
    const last = state.lastFind;
    if (!last) {
      state.clear();
      return { type: 'done' };
    }
    // `,` the other way; both as `;` and the find, such as `;t=`.
    const kind = key === ';' ? last.kind : last.kind === last.kind.toLowerCase() ? last.kind.toUpperCase() : last.kind.toLowerCase();
    key = `;${kind}${last.char}`;
  }
  if (/^[1-9]$/.test(key) || (key === '0' && (state.operator ? state.operatorCount : state.count) !== '')) {
    if (state.operator) state.operatorCount += key;
    else state.count += key;
    return { type: 'done' };
  }
  const textObjectNext = (key === 'i' || key === 'a') && (!!state.operator || !!state.visual);
  if (key === 'g' || /^[fFtT]$/.test(key) || textObjectNext || (!state.operator && (key === '"' || (key === 'r' && !state.visual)))) {
    state.prefix = key;
    return { type: 'done' };
  }

  // Finding the way moves the caret about; the cursor is put back after.
  const [from, to] = mf.selection.ranges[0];
  const outcome = quietly(mf, () => (state.visual ? visualCommand(mf, key, state, context) : command(mf, key, state, context)));
  if (state.visual) showVisual(mf, state.visual);
  else if (outcome.caret !== undefined) selectExactly(mf, outcome.caret, outcome.caret);
  else if (outcome.stop !== undefined && outcome.stop !== null) selectStop(mf, outcome.stop);
  else if (outcome.action.type !== 'insert') selectExactly(mf, Math.min(from, to), Math.max(from, to));
  return outcome.action;
}

/** A motion: where it goes, and what an operator then takes. */
interface Motion {
  to: number;
  /** An operator takes the symbol it ends on too (`e`, `$`), or whole lines (`j`, `k`). */
  kind: 'exclusive' | 'inclusive' | 'lines';
  way: Way;
  /** Nothing that way in the formula: a plain motion leaves it. */
  offEdge: boolean;
  acrossLines?: boolean;
}

/**
 * Where a motion key goes from stop `from`, or undefined if the key is not
 * a motion. `operating`: for an operator, such as the `w` of `dw`.
 */
function motion(mf: MathfieldElement, key: string, from: number, count: number, operating = false): Motion | undefined {
  // `f=`, `T(`; `;f=` for `;` and `,`.
  const find = /^(;?)([fFtT])([\s\S])$/.exec(key);
  if (find) return findMotion(mf, find[2], find[3], find[1] === ';', from, count);
  switch (key) {
    case 'h':
    case 'ArrowLeft':
    case 'Backspace':
    case 'l':
    case 'ArrowRight':
    case ' ': {
      // Along the line of math, not on to another one.
      const forward = key === 'l' || key === 'ArrowRight' || key === ' ';
      const way = forward ? 'forward' : 'backward';
      let stop = from;
      // Short of the count at the end of the line, an operator takes the
      // symbol there too: `3x` on the last two deletes both.
      let short = false;
      for (let i = 0; i < count; i++) {
        const next = forward ? nextStop(mf, stop) : previousStop(mf, stop);
        if (next === null && i === 0) return { to: stop, kind: 'exclusive', way, offEdge: true, acrossLines: key === 'Backspace' };
        if (next === null || (forward ? next > lineEdge(mf, stop, true) : next < lineEdge(mf, stop, false))) {
          short = true;
          break;
        }
        stop = next;
      }
      return { to: stop, kind: forward && short ? 'inclusive' : 'exclusive', way, offEdge: false };
    }
    case 'j':
    case 'ArrowDown':
    case 'Enter':
    case 'k':
    case 'ArrowUp': {
      const down = key !== 'k' && key !== 'ArrowUp';
      const way = down ? 'downward' : 'upward';
      let stop = from;
      for (let i = 0; i < count; i++) {
        const next = stopBelow(mf, stop, down);
        if (next === null) return { to: stop, kind: 'lines', way, offEdge: i === 0 };
        stop = next;
      }
      return { to: stop, kind: 'lines', way, offEdge: false };
    }
    case 'w':
    case 'W':
    case 'e':
    case 'E':
    case 'b':
    case 'B':
    case 'ge':
    case 'gE':
      return wordMotion(mf, key, from, count, operating);
    case '0':
    case '^':
    case 'Home': {
      const start = lineEdge(mf, from, false);
      const first = isStop(mf, start) ? start : nextStop(mf, start);
      const to = first !== null && first <= lineEdge(mf, from, true) ? first : from;
      return { to, kind: 'exclusive', way: 'backward', offEdge: false };
    }
    case '$':
    case 'End': {
      const end = lineEdge(mf, from, true);
      const last = isStop(mf, end) ? end : previousStop(mf, end);
      const to = last !== null && last >= lineEdge(mf, from, false) ? last : from;
      return { to, kind: 'inclusive', way: 'forward', offEdge: false };
    }
  }
  return undefined;
}

/**
 * What an operator takes when moving from stop `here`: the carets it runs
 * between, or null for nothing. It stays in the part of the formula `here`
 * is in (`d$` in a numerator stops at the numerator's end), and takes
 * fractions and the like, and a letter with its exponent, whole.
 */
function operatorRange(mf: MathfieldElement, here: number, move: Motion): [number, number] | null {
  let from: number;
  let to: number;
  if (move.to === here) {
    // Nowhere to go: forward (l, e, $ on the last symbol) takes the symbol under the cursor.
    if (move.way !== 'forward') return null;
    [from, to] = [here, symbolEnd(mf, here) ?? here];
  } else if (move.to > here) {
    [from, to] = [here, move.kind === 'inclusive' ? (symbolEnd(mf, move.to) ?? move.to) : move.to];
  } else {
    // Back to there; with `ge`, the symbol under the cursor too.
    [from, to] = [move.to, move.kind === 'inclusive' ? (symbolEnd(mf, here) ?? here) : here];
  }
  // Within the part (and the line of math) the cursor is in.
  from = Math.max(from, partEdge(mf, here, false));
  to = Math.min(to, partEdge(mf, here, true));
  if (from >= to) return null;
  const [a, h] = move.to >= here ? wholeParts(mf, from, to, 1) : wholeParts(mf, to, from, -1);
  return [Math.min(a, h), Math.max(a, h)];
}

/**
 * Deletes the symbols between two carets. Taking all that is inside a
 * bracket pair, root or the like leaves it empty, to type in (the formula
 * editor's own delete would take it too); an exponent or subscript emptied
 * goes, unless `keepScripts` (for `c` and `r`, which type in it next).
 */
function deleteSymbols(mf: MathfieldElement, from: number, to: number, keepScripts: boolean): void {
  let keep = depthAt(mf, from) > 0 && partEdge(mf, from, false) === from && partEdge(mf, from, true) === to;
  if (keep && !keepScripts) keep = !SCRIPTS.test(mf.getValue(outside(mf, from, false), outside(mf, from, true)));
  mf.selection = { ranges: [[from, to]], direction: 'forward' };
  if (keep) mf.insert('', { insertionMode: 'replaceSelection', selectionMode: 'after' });
  else mf.executeCommand('deleteForward');
}

/**
 * Applies an operator to the symbols between two carets; the cursor (or
 * caret, for `c`) goes to the start. `keepScripts`: something is typed or
 * put there next.
 */
function operateOnSymbols(
  mf: MathfieldElement,
  operator: Operator,
  [from, to]: [number, number],
  register: string | undefined,
  context: FormulaContext,
  keepScripts = operator === 'c',
): Outcome {
  const taken = symbolsAsRegister(mf, from, to, context);
  if (taken) context.writeRegister(register, OPERATIONS[operator], taken);
  if (operator === 'y') return { action: { type: 'done' }, stop: stopAt(mf, from) };
  deleteSymbols(mf, from, to, keepScripts);
  if (operator === 'c') return { action: { type: 'insert', changed: true }, caret: from };
  return { action: { type: 'done', changed: true }, stop: stopAt(mf, Math.min(from, mf.lastOffset)) };
}

/** Applies an operator to lines of math `first` to `last` (`dd`, `yj`, `V` then `d`…). */
function operateOnLines(
  mf: MathfieldElement,
  operator: Operator,
  first: number,
  last: number,
  register: string | undefined,
  context: FormulaContext,
): Outcome {
  const lines = formulaLines(mf.getValue());
  const plain = formulaLines(mf.getValue('latex-without-placeholders'));
  last = Math.min(last, lines.length - 1);
  if (first < 0 || first > last) return { action: { type: 'done' } };
  context.writeRegister(register, OPERATIONS[operator], linesAsRegister(plain.slice(first, last + 1), context));
  if (operator === 'y') return { action: { type: 'done' }, stop: firstStopOnLine(mf, first) };
  const wasLinedUp = isLinedUp(mf);
  // `c` leaves one empty line to type on; `d` takes the lines away.
  const kept = [...lines.slice(0, first), ...(operator === 'c' ? [''] : []), ...lines.slice(last + 1)];
  setLines(mf, kept, context, wasLinedUp);
  const line = Math.min(first, Math.max(kept.length - 1, 0));
  if (operator === 'c') {
    const start = lineStarts(mf)[line] ?? 0;
    return { action: { type: 'insert', changed: true, relined: true }, caret: start };
  }
  return { action: { type: 'done', changed: true, relined: true }, stop: firstStopOnLine(mf, line) };
}

/** What a register holds, as LaTeX for the formula editor. */
function registerLatex(held: RegisterText, context: FormulaContext): string {
  return context.editable(formulaFromNote(held.text));
}

/**
 * Puts LaTeX in the formula at caret `at`, as one line. Returns the stop of
 * the last symbol put, where vim's cursor goes.
 */
function putSymbols(mf: MathfieldElement, at: number, latex: string): number | null {
  mf.position = at;
  mf.insert(formulaLines(latex).join(' '), { format: 'latex', selectionMode: 'after', insertionMode: 'replaceSelection' });
  return previousStop(mf, mf.position) ?? stopAt(mf, mf.position);
}

/** Puts what a register holds after (or before) the cursor's symbol: `p` and `P`. */
function put(mf: MathfieldElement, here: number, before: boolean, register: string | undefined, context: FormulaContext): Outcome {
  const held = context.readRegister(register);
  if (!held) return { action: { type: 'done' }, stop: here };
  const latex = registerLatex(held, context);
  if (held.linewise && context.block) {
    // Whole lines, as lines of math below (or above) the cursor's line.
    const lines = formulaLines(mf.getValue());
    const line = lineOf(mf, here);
    const at = before ? line : line + 1;
    lines.splice(at, 0, ...formulaLines(latex));
    setLines(mf, lines, context, isLinedUp(mf));
    return { action: { type: 'done', changed: true, relined: true }, stop: firstStopOnLine(mf, at) };
  }
  const caret = before ? here : (symbolEnd(mf, here) ?? here);
  return { action: { type: 'done', changed: true }, stop: putSymbols(mf, caret, latex) };
}

// What typing a key puts in a formula, as the formula editor types it: the
// characters LaTeX keeps for itself are written as commands. `^`, `_` and
// the space bar type no symbol (they move into an exponent, a subscript, or
// on), so `r` with one of them changes nothing.
const TYPED_AS: Record<string, string> = {
  '{': '\\lbrace',
  '}': '\\rbrace',
  '&': '\\&',
  '#': '\\#',
  $: '\\$',
  '%': '\\%',
  '~': '\\~',
  '\\': '\\backslash',
};
const TYPES_NO_SYMBOL = new Set(['^', '_', ' ']);

/** `r` and a key: the symbol under the cursor becomes what the key types. */
function replaceSymbol(mf: MathfieldElement, key: string, state: NormalState): Outcome {
  state.clear();
  const here = currentStop(mf);
  if (here === null || key.length !== 1 || TYPES_NO_SYMBOL.has(key)) return { action: { type: 'done' } };
  const end = symbolEnd(mf, here);
  if (end !== null) deleteSymbols(mf, here, end, true);
  mf.position = here;
  mf.insert(TYPED_AS[key] ?? key, { format: 'latex', selectionMode: 'after' });
  return { action: { type: 'done', changed: true }, stop: stopAt(mf, here) };
}

/** Keys short for an operator and a motion. */
const SHORTCUTS = new Map<string, [Operator, string]>([
  ['x', ['d', 'l']],
  ['Delete', ['d', 'l']],
  ['X', ['d', 'h']],
  ['s', ['c', 'l']],
  ['D', ['d', '$']],
  ['C', ['c', '$']],
]);

function command(mf: MathfieldElement, key: string, state: NormalState, context: FormulaContext): Outcome {
  const done = (stop: number | null, changed = false): Outcome => ({ action: { type: 'done', changed }, stop });
  const here = currentStop(mf);
  const count = state.times;
  const operator = state.operator;
  const register = state.register;
  if (here === null) {
    state.clear();
    return { action: { type: 'done' } };
  }

  // An operator waiting for its motion: `dw`, `c$`, `dd`, `yj`…
  if (operator) {
    state.clear();
    if (key === operator) return operateOnLines(mf, operator, lineOf(mf, here), lineOf(mf, here) + count - 1, register, context);
    if (isTextObject(key)) {
      const span = textObject(mf, key, here);
      if (!span) return done(here);
      // Nothing inside, as in `ci(` on (): `c` types there.
      if (span[0] === span[1]) return operator === 'c' ? { action: { type: 'insert' }, caret: span[0] } : done(here);
      return operateOnSymbols(mf, operator, span, register, context);
    }
    const move = motion(mf, key, here, count, true);
    if (!move) return done(here);
    if (move.kind === 'lines') {
      if (move.to === here) return done(here);
      const [a, b] = [lineOf(mf, here), lineOf(mf, move.to)];
      return operateOnLines(mf, operator, Math.min(a, b), Math.max(a, b), register, context);
    }
    const range = operatorRange(mf, here, move);
    return range ? operateOnSymbols(mf, operator, range, register, context) : done(here);
  }

  if (key === 'd' || key === 'c' || key === 'y') {
    // Its count and register stay for the motion.
    state.operator = key;
    return { action: { type: 'done' } };
  }
  state.clear();

  // Short for an operator and a motion.
  const shortcut = SHORTCUTS.get(key);
  if (shortcut) {
    const [op, motionKey] = shortcut;
    const move = motion(mf, motionKey, here, motionKey === '$' ? 1 : count)!;
    const range = operatorRange(mf, here, move);
    return range ? operateOnSymbols(mf, op, range, register, context) : done(here);
  }
  if (key === 'Y' || key === 'S') {
    return operateOnLines(mf, key === 'Y' ? 'y' : 'c', lineOf(mf, here), lineOf(mf, here) + count - 1, register, context);
  }
  if (key === 'p' || key === 'P') return put(mf, here, key === 'P', register, context);
  if (key === 'v' || key === 'V') {
    state.visual = { anchor: here, head: here, lines: key === 'V' };
    state.register = register;
    return { action: { type: 'done' } };
  }

  // A motion; off the formula's first or last symbol (or line), out of it.
  const move = motion(mf, key, here, count);
  if (move) {
    if (move.offEdge) return { action: { type: 'leave', way: move.way, acrossLines: move.acrossLines } };
    return done(move.to);
  }

  switch (key) {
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
    case 'redo':
      return { action: { type: 'undo', redo: true } };
    case 'G':
      return { action: { type: 'text', keys: ['G'] } };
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

/** A key in visual mode: motions move the cursor end of the selection; operators act on all of it. */
function visualCommand(mf: MathfieldElement, key: string, state: NormalState, context: FormulaContext): Outcome {
  const visual = state.visual!;
  const count = state.times;
  const register = state.register;
  state.clear();
  state.register = register;

  const leaveVisual = (outcome: Outcome): Outcome => {
    state.visual = undefined;
    state.register = undefined;
    showNormalCursor(mf, outcome.action.type !== 'insert');
    return outcome;
  };
  const operator: Operator | undefined =
    key === 'd' || key === 'x' || key === 'Delete' ? 'd' : key === 'c' || key === 's' ? 'c' : key === 'y' ? 'y' : undefined;
  if (operator) {
    if (visual.lines) {
      const [a, b] = [lineOf(mf, visual.anchor), lineOf(mf, visual.head)];
      return leaveVisual(operateOnLines(mf, operator, Math.min(a, b), Math.max(a, b), register, context));
    }
    return leaveVisual(operateOnSymbols(mf, operator, visualRange(mf, visual), register, context));
  }
  if (key === 'p' || key === 'P') {
    // What the register holds is put in place of what is selected, which
    // goes in the register in turn. With nothing to put, nothing changes.
    const held = context.readRegister(register);
    if (!held) return leaveVisual({ action: { type: 'done' }, stop: visual.head });
    const range = visualRange(mf, visual);
    operateOnSymbols(mf, 'd', range, register, context, true);
    return leaveVisual({ action: { type: 'done', changed: true }, stop: putSymbols(mf, range[0], registerLatex(held, context)) });
  }
  if (key === 'o' || key === 'O') {
    [visual.anchor, visual.head] = [visual.head, visual.anchor];
    return { action: { type: 'done' } };
  }
  if (key === 'v' || key === 'V') {
    const lines = key === 'V';
    if (visual.lines === lines) return leaveVisual({ action: { type: 'done' }, stop: visual.head });
    visual.lines = lines;
    return { action: { type: 'done' } };
  }
  if (key === 'u' || key === 'redo') {
    return leaveVisual({ action: { type: 'undo', redo: key === 'redo' } });
  }
  if (isTextObject(key)) {
    // `vi(`: the selection becomes the text object.
    const span = textObject(mf, key, visual.head);
    const stops = span && spanStops(mf, span);
    if (stops) {
      [visual.anchor, visual.head] = stops;
      visual.lines = false;
    }
    return { action: { type: 'done' } };
  }
  // A motion moves the cursor end; it never leaves the formula.
  const move = motion(mf, key, visual.head, count);
  if (move) visual.head = move.to;
  return { action: { type: 'done' } };
}
