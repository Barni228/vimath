import type { MathfieldElement } from 'mathlive';
import { inkBoxes } from './mathfield';

// Selections in a formula, as in MathQuill or Word's equation editor: within
// a numerator a selection stays in the numerator, and once it reaches out of
// a fraction (or root, exponent, matrix...) it takes all of it. The formula
// editor's own selection follows reading order instead, so it could hold the
// end of a numerator and the start of a denominator. A selection is then
// always side-by-side pieces of one line, drawn as one box per line.

/** How deep in the formula a caret position is: 0 on a line itself, 1 in a numerator, and so on. */
export function depthAt(mf: MathfieldElement, position: number): number {
  return mf.getElementInfo(position)?.depth ?? 0;
}

/** Where the part a caret position is in (a numerator, an exponent, a line) starts. */
function partStart(mf: MathfieldElement, position: number): number {
  mf.position = position;
  mf.executeCommand('moveToGroupStart');
  return mf.position;
}

/** The caret position just outside the fraction, root or the like that `position` is in. */
export function outside(mf: MathfieldElement, position: number, forward: boolean): number {
  const depth = depthAt(mf, position);
  mf.position = position;
  for (let i = 0; i < 16; i++) {
    mf.executeCommand(forward ? 'moveToGroupEnd' : 'moveToGroupStart');
    // Never off either end of the formula, which would leave it.
    if (forward ? mf.position >= mf.lastOffset : mf.position <= 0) break;
    // From a numerator this goes on into the denominator; then out.
    mf.executeCommand(forward ? 'moveToNextChar' : 'moveToPreviousChar');
    if (depthAt(mf, mf.position) < depth) break;
  }
  return mf.position;
}

/**
 * A selection from `anchor` to `head` widened to whole parts of the formula.
 * The anchor's end widens away from the head. The head's end moves on the
 * way it was going (`moved`), so moving back out of a fraction deselects
 * all of it rather than catching on it.
 */
export function wholeParts(mf: MathfieldElement, anchor: number, head: number, moved: number): [number, number] {
  let a = anchor;
  let h = head;
  const forward = h > a;
  const headForward = moved !== 0 ? moved > 0 : forward;
  for (let i = 0; i < 32 && a !== h; i++) {
    const depthA = depthAt(mf, a);
    const depthH = depthAt(mf, h);
    if (depthA > depthH) a = outside(mf, a, !forward);
    else if (depthH > depthA) h = outside(mf, h, headForward);
    // Same depth but different parts, such as numerator and denominator.
    // (Different lines of a formula are fine: a selection may span lines.)
    else if (depthA > 0 && partStart(mf, a) !== partStart(mf, h)) {
      a = outside(mf, a, !forward);
      h = outside(mf, h, headForward);
    } else break;
  }

  // A letter's exponent and subscript come right after it, as parts of it:
  // a selection takes the letter with them, and them with the letter.
  if (a !== h) {
    const start = Math.min(a, h);
    let end = Math.max(a, h);
    const scripts = /^\s*[_^]/;
    const newStart = scripts.test(mf.getValue(start, end)) ? start - 1 : start;
    // Only an exponent of the last symbol taken, not of the bracket pair or
    // the like that the selection ends inside, as in (x+1)².
    const ownScripts = end < mf.lastOffset && depthAt(mf, end + 1) > depthAt(mf, end);
    if (ownScripts && scripts.test(mf.getValue(end, mf.lastOffset))) end = outside(mf, end + 1, true);
    [a, h] = a < h ? [newStart, end] : [end, newStart];
  }
  return [a, h];
}

// Vim's normal mode in a formula keeps a selection of exactly the symbol
// under its cursor, set with selectExactly; and it moves the caret about to
// find its way (quietly), which is not the reader's selection changing.
let exact = false;
let quiet = 0;

interface Layer {
  layer: HTMLElement;
  redraw: () => void;
}
const layers = new WeakMap<MathfieldElement, Layer>();

/**
 * Selects `from` to `to` as given, not widened to whole parts (or puts the
 * caret at `from`). It is drawn again even if it was already there: the
 * formula editor tells nothing then, and a probe may have left it there.
 */
export function selectExactly(mf: MathfieldElement, from: number, to: number): void {
  exact = true;
  try {
    if (from === to) mf.position = from;
    else mf.selection = { ranges: [[from, to]], direction: 'forward' };
  } finally {
    exact = false;
  }
  layers.get(mf)?.redraw();
}

/** Runs `probe`, which moves the caret about, without the selection being redrawn or widened. */
export function quietly<T>(probe: () => T): T {
  quiet++;
  try {
    return probe();
  } finally {
    quiet--;
  }
}

/**
 * Draws the selection as vim's cursor (in its color, and as a small box in
 * an empty part, such as an empty numerator), or as a selection again.
 */
export function showSelectionAsCursor(mf: MathfieldElement, cursor: boolean): void {
  const drawn = layers.get(mf);
  if (!drawn) return;
  drawn.layer.classList.toggle('vim-cursor', cursor);
  drawn.redraw();
}

// Symbols drawn taller than the box the formula editor gives them: tall
// bars (as in `\Big|`) and brackets, root signs, integrals and sums. And the
// characters they are drawn with.
const TALL_SYMBOL =
  /^\\(?:left|right|[bB]igg?[lrm]?|sqrt|i+nt|oint|sum|prod|coprod|big(?:cup|cap|vee|wedge|oplus|otimes|odot|sqcup))(?![a-zA-Z])/;
const TALL_PIECES = /^[|∣‖∥()[\]{}⟨⟩⌊⌋⌈⌉√∫∬∭∮∯∰∑∏∐⋃⋂⋁⋀⨀⨁⨂⨆\u239b-\u23b3\u23d0]+$/;

/**
 * A tall symbol's box, grown to take in what it draws: the pieces of a bar,
 * bracket, root sign or integral whose middle is over its box and that reach
 * into it.
 */
function withInk(box: DOMRect, ink: DOMRect[]): DOMRect {
  let { left, top, right, bottom } = box;
  for (const glyph of ink) {
    const middle = (glyph.left + glyph.right) / 2;
    if (middle < box.left || middle > box.right || glyph.bottom <= box.top || glyph.top >= box.bottom) continue;
    left = Math.min(left, glyph.left);
    top = Math.min(top, glyph.top);
    right = Math.max(right, glyph.right);
    bottom = Math.max(bottom, glyph.bottom);
  }
  return new DOMRect(left, top, right - left, bottom - top);
}

/** A box where an empty part of the formula is (the caret there), as big as a small symbol. */
function emptyPartBox(mf: MathfieldElement, caret: number): DOMRect | undefined {
  const bounds = mf.getElementInfo(caret)?.bounds;
  if (!bounds) return undefined;
  const size = parseFloat(getComputedStyle(mf).fontSize) || 16;
  const width = Math.max(bounds.width, size * 0.45);
  const height = Math.max(bounds.height, size * 0.7);
  // Over a box with no width (an empty line), from where the line starts.
  const x = bounds.width > 0 ? bounds.left + bounds.width / 2 - width / 2 : bounds.left;
  const y = bounds.top + bounds.height / 2 - height / 2;
  return new DOMRect(x, y, width, height);
}

interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** The boxes of the symbols from caret `from` to caret `to`, with how deep in the formula each is. */
function symbolBoxes(mf: MathfieldElement, from: number, to: number): { box: DOMRect; depth: number }[] {
  const boxes: { box: DOMRect; depth: number }[] = [];
  let ink: DOMRect[] | undefined;
  for (let offset = Math.min(from, to) + 1; offset <= Math.max(from, to); offset++) {
    const info = mf.getElementInfo(offset);
    const bounds = info?.bounds;
    if (!info || !bounds || bounds.width + bounds.height <= 0) continue;
    let box = bounds;
    if (info.latex && TALL_SYMBOL.test(info.latex)) {
      ink ??= mf.shadowRoot ? inkBoxes(mf.shadowRoot.querySelector('.ML__latex') ?? mf.shadowRoot, TALL_PIECES) : [];
      box = withInk(bounds, ink);
    }
    boxes.push({ box, depth: info.depth ?? 0 });
  }
  return boxes;
}

/**
 * One box per line of math. The symbols on the line itself that overlap
 * from top to bottom are a line (lines can touch, a fraction's foot on the
 * next line's head, by a pixel). Limits, exponents and the like then go with
 * the line nearest them, though they reach above or below it.
 */
function boxesAsLines(boxes: { box: DOMRect; depth: number }[]): Box[] {
  const lines: Box[] = [];
  const grow = (line: Box, box: DOMRect) => {
    line.left = Math.min(line.left, box.left);
    line.right = Math.max(line.right, box.right);
    line.top = Math.min(line.top, box.top);
    line.bottom = Math.max(line.bottom, box.bottom);
  };
  const level = Math.min(...boxes.map((b) => b.depth));
  for (const { box } of boxes.filter((b) => b.depth === level).sort((a, b) => a.box.top - b.box.top)) {
    const line = lines.find((l) => Math.min(box.bottom, l.bottom) - Math.max(box.top, l.top) > 3);
    if (line) grow(line, box);
    else lines.push({ left: box.left, right: box.right, top: box.top, bottom: box.bottom });
  }
  const lineSpans = lines.map((l) => ({ top: l.top, bottom: l.bottom }));
  for (const { box } of boxes.filter((b) => b.depth > level)) {
    const middle = (box.top + box.bottom) / 2;
    const distance = (i: number) => Math.max(lineSpans[i].top - middle, middle - lineSpans[i].bottom, 0);
    let nearest = 0;
    for (let i = 1; i < lines.length; i++) if (distance(i) < distance(nearest)) nearest = i;
    grow(lines[nearest], box);
  }
  // A pixel of room around each line; lines that then overlap meet halfway.
  for (const line of lines) {
    line.left -= 1;
    line.right += 1;
    line.top -= 1;
    line.bottom += 1;
  }
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].top < lines[i - 1].bottom) {
      lines[i].top = lines[i - 1].bottom = (lines[i].top + lines[i - 1].bottom) / 2;
    }
  }
  return lines;
}

/**
 * In vim's visual mode, the symbol at the moving end of the selection, drawn
 * as the cursor over the selection (or null).
 */
const heads = new WeakMap<MathfieldElement, [number, number]>();

export function showVisualHead(mf: MathfieldElement, head: [number, number] | null): void {
  if (head) heads.set(mf, head);
  else heads.delete(mf);
  layers.get(mf)?.redraw();
}

/**
 * Sets up whole-part selections in a formula editor placed in `host`, drawn
 * as one box per line behind the formula in place of a box per symbol.
 */
export function setUpSelection(mf: MathfieldElement, host: HTMLElement): void {
  const layer = document.createElement('span');
  layer.className = 'cm-math-selection';
  layer.setAttribute('aria-hidden', 'true');
  host.prepend(layer);

  const draw = () => {
    if (!layer.isConnected) return;
    const [from, to] = mf.selection.ranges[0];
    const lines = boxesAsLines(symbolBoxes(mf, from, to));
    if (lines.length === 0 && layer.classList.contains('vim-cursor')) {
      const box = emptyPartBox(mf, mf.position);
      if (box) lines.push(box);
    }
    const head = heads.get(mf);
    let headBox: Box | undefined;
    if (head) {
      const boxes = boxesAsLines(symbolBoxes(mf, head[0], head[1]));
      headBox = boxes.length > 0 ? boxes.reduce((a, b) => ({ left: Math.min(a.left, b.left), right: Math.max(a.right, b.right), top: Math.min(a.top, b.top), bottom: Math.max(a.bottom, b.bottom) })) : emptyPartBox(mf, head[0]);
    }
    const origin = host.getBoundingClientRect();
    const span = (box: Box, className = '') => {
      const element = document.createElement('span');
      element.className = className;
      element.style.left = `${box.left - origin.left}px`;
      element.style.top = `${box.top - origin.top}px`;
      element.style.width = `${box.right - box.left}px`;
      element.style.height = `${box.bottom - box.top}px`;
      return element;
    };
    layer.replaceChildren(...lines.map((line) => span(line)), ...(headBox ? [span(headBox, 'vim-head')] : []));
  };
  // Draw now, and again once the formula editor has laid out any change.
  const redraw = () => {
    draw();
    requestAnimationFrame(draw);
  };
  layers.set(mf, { layer, redraw });

  let adjusting = false;
  let lastHead = mf.position;
  mf.addEventListener('selection-change', () => {
    if (adjusting || quiet > 0) return;
    if (exact) {
      lastHead = mf.selection.ranges[0][1];
      return;
    }
    const { ranges, direction } = mf.selection;
    const [from, to] = ranges[0];
    if (ranges.length === 1 && from !== to) {
      adjusting = true;
      const backward = direction === 'backward';
      const anchor = backward ? to : from;
      const head = backward ? from : to;
      const [a, h] = wholeParts(mf, anchor, head, Math.sign(head - lastHead));
      // Finding the parts moved the caret about; put the selection back, widened.
      mf.selection = { ranges: [[Math.min(a, h), Math.max(a, h)]], direction: h < a ? 'backward' : 'forward' };
      adjusting = false;
      lastHead = h;
    } else {
      lastHead = from;
    }
    redraw();
  });
  mf.addEventListener('input', redraw);
}
