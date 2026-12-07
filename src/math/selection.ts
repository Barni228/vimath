import type { MathfieldElement } from 'mathlive';
import { formulaBox, inkBoxes } from './mathfield';

// Selections in a formula, as in MathQuill or Word's equation editor: within
// a numerator a selection stays in the numerator, and once it reaches out of
// a fraction (or root, exponent, matrix...) it takes all of it. The formula
// editor's own selection follows reading order instead, so it could hold the
// end of a numerator and the start of a denominator. A selection is then
// always side-by-side pieces of one line, drawn as one box per line.

/** How deep in the formula a caret position is: 0 on a line itself, 1 in a numerator, and so on. */
export function depthAt(mf: MathfieldElement, position: number): number {
  return remembered(mf, `depth ${position}`, () => mf.getElementInfo(position)?.depth ?? 0);
}

/** The caret position at the start or end of the part (a numerator, an exponent, a line) that `position` is in. */
export function partEdge(mf: MathfieldElement, position: number, end: boolean): number {
  return remembered(mf, `partEdge ${position} ${end}`, () => {
    mf.position = position;
    mf.executeCommand(end ? 'moveToGroupEnd' : 'moveToGroupStart');
    return mf.position;
  });
}

/** The caret position just outside the fraction, root or the like that `position` is in. */
export function outside(mf: MathfieldElement, position: number, forward: boolean): number {
  return remembered(mf, `outside ${position} ${forward}`, () => {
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
  });
}

/** LaTeX that starts with an exponent or a subscript, as `^{2}` of `x^{2}`. */
export const SCRIPTS = /^\s*[_^]/;

/**
 * The caret after the exponent and subscript of the symbol that ends at caret
 * `end` (a letter, or a bracket pair as in (x+1)²), or `end` if it has none.
 */
export function afterScripts(mf: MathfieldElement, end: number): number {
  const ownScripts = end < mf.lastOffset && depthAt(mf, end + 1) > depthAt(mf, end);
  return ownScripts && SCRIPTS.test(mf.getValue(end, mf.lastOffset)) ? outside(mf, end + 1, true) : end;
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
    else if (depthA > 0 && partEdge(mf, a, false) !== partEdge(mf, h, false)) {
      a = outside(mf, a, !forward);
      h = outside(mf, h, headForward);
    } else break;
  }

  // A letter's exponent and subscript come right after it, as parts of it:
  // a selection takes the letter with them, and them with the letter.
  if (a !== h) {
    const start = Math.min(a, h);
    const end = Math.max(a, h);
    const newStart = SCRIPTS.test(mf.getValue(start, end)) ? start - 1 : start;
    // Only an exponent of the last symbol taken, not of the bracket pair or
    // the like that the selection ends inside, as in (x+1)².
    const newEnd = afterScripts(mf, end);
    [a, h] = a < h ? [newStart, newEnd] : [newEnd, newStart];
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

/**
 * The formula editor behind the element, which its public API does not
 * give. Each caret move made through the element has it draw the whole
 * formula again and tell of the new selection, though moving the caret
 * changes nothing drawn but the caret: probing a formula of a few lines
 * with hundreds of moves took seconds a key. These are what it does that
 * with. Undefined if the formula editor no longer has them.
 */
interface Inner {
  scrollIntoView(): void;
  onSelectionDidChange(): void;
  dirty: boolean;
  /** The formula's root is new for a new value, and counts its changes. */
  model: { selection: unknown; root: { changeCounter: number } };
}

function innerOf(mf: MathfieldElement): Inner | undefined {
  const inner = (mf as unknown as { _mathfield?: Partial<Inner> })._mathfield;
  if (
    typeof inner?.scrollIntoView !== 'function' ||
    typeof inner.onSelectionDidChange !== 'function' ||
    typeof inner.dirty !== 'boolean' ||
    typeof inner.model?.root?.changeCounter !== 'number'
  ) {
    return undefined;
  }
  return inner as Inner;
}

/** A formula editor being probed (with `quietly`). */
interface Probe {
  inner: Inner;
  /** Where the caret is drawn, if it is drawn as a caret and that is known. */
  caret: number | undefined;
  /** Drawn with the caret elsewhere than where the selection is put back. */
  redrawn: boolean;
  /** Draws the formula as it now is, with nothing scrolled. */
  draw(): void;
}
const probing = new WeakMap<MathfieldElement, Probe>();

/** Where the caret is, if the selection is only a caret. */
function caretOf(mf: MathfieldElement): number | undefined {
  const [from, to] = mf.selection.ranges[0];
  return from === to ? from : undefined;
}

/** What probes found in a formula, as it was when they found it. */
interface Found {
  root: Inner['model']['root'];
  changes: number;
  values: Map<string, unknown>;
}
const found = new WeakMap<MathfieldElement, Found>();

/**
 * What `probe` finds out about the formula, kept for as long as the formula
 * stays as it is, so that it is found out once rather than at every key:
 * where its parts start and end, its lines, its stops. Only for a probe
 * whose answer depends on nothing else, not on where things are drawn (a
 * window grown wider moves them), and only while probing (`quietly`), as
 * a kept answer leaves the caret where it was. `key` names the question.
 */
export function remembered<T>(mf: MathfieldElement, key: string, probe: () => T): T {
  const inner = probing.get(mf)?.inner;
  if (!inner) return probe();
  const { root } = inner.model;
  let kept = found.get(mf);
  if (kept?.root !== root || kept.changes !== root.changeCounter) {
    kept = { root, changes: root.changeCounter, values: new Map() };
    found.set(mf, kept);
  }
  if (kept.values.has(key)) return kept.values.get(key) as T;
  const value = probe();
  if (inner.model.root === kept.root && kept.root.changeCounter === kept.changes) kept.values.set(key, value);
  return value;
}

/**
 * The box of the caret at `position` in an empty part of the formula (an
 * empty cell of cases or a matrix, an empty line), as it is drawn with the
 * caret in it: there the caret is drawn in place of the empty part, which
 * has a box of its own otherwise, as high as its row. That is how vim's
 * cursor on an empty part is drawn. While probing it is drawn so to find
 * out, once for as long as the formula stays as it is.
 */
export function caretBox(mf: MathfieldElement, position: number): DOMRect | undefined {
  const probe = probing.get(mf);
  const formula = formulaBox(mf);
  if (!probe || probe.caret === position || !formula) return mf.getElementInfo(position)?.bounds;
  // Where in the typeset formula, so that it is the same wherever the
  // formula is scrolled to.
  const box = remembered(mf, `caretBox ${position} ${formula.width} ${formula.height}`, () => {
    mf.position = position;
    probe.draw();
    const drawn = formulaBox(mf);
    const bounds = mf.getElementInfo(position)?.bounds;
    if (!drawn || !bounds) return undefined;
    return { x: bounds.x - drawn.x, y: bounds.y - drawn.y, width: bounds.width, height: bounds.height };
  });
  return box && new DOMRect(formula.x + box.x, formula.y + box.y, box.width, box.height);
}

/**
 * Puts `value` in place of `object[name]`, until the function returned puts
 * back what was there (usually nothing of the object's own: its class's).
 */
function override<T extends object, K extends keyof T>(object: T, name: K, value: T[K]): () => void {
  const own = Object.getOwnPropertyDescriptor(object, name);
  object[name] = value;
  return () => {
    if (own) Object.defineProperty(object, name, own);
    else Reflect.deleteProperty(object, name);
  };
}

/**
 * Runs `probe`, which moves the caret about, without the selection being
 * redrawn or widened. Moves alone are not drawn or told of: after them the
 * selection is put back as it was, unnoticed. A change to the formula is
 * drawn as usual, and is followed by the selection it leaves.
 */
export function quietly<T>(mf: MathfieldElement, probe: () => T): T {
  const inner = probing.has(mf) ? undefined : innerOf(mf);
  quiet++;
  if (!inner) {
    try {
      return probe();
    } finally {
      quiet--;
    }
  }
  const { model } = inner;
  const selection = model.selection;
  const changes = model.root.changeCounter;
  // What is drawn may be behind the formula, if it was waiting to be drawn.
  const wasDirty = inner.dirty;
  let current = !wasDirty;
  let drawn = changes;
  const { scrollIntoView } = inner;
  const state: Probe = {
    inner,
    caret: wasDirty ? undefined : caretOf(mf),
    redrawn: false,
    draw: () => {
      // Drawing it scrolls it to the caret too, and what was measured
      // before would no longer be where it is: not scrolled.
      const content = mf.shadowRoot?.querySelector('[part=content]');
      const unscrolled = [mf, content].filter((element): element is HTMLElement => element instanceof HTMLElement);
      const restore = unscrolled.flatMap((element) => [
        override(element, 'scroll', () => {}),
        override(element, 'scrollIntoView', () => {}),
      ]);
      inner.dirty = true;
      try {
        scrollIntoView.call(inner);
      } finally {
        for (const undo of restore) undo();
      }
      current = true;
      drawn = model.root.changeCounter;
      state.caret = caretOf(mf);
      state.redrawn = true;
    },
  };
  const restore = [
    override(inner, 'scrollIntoView', () => {
      // Drawn again only when the formula has changed, as where things are
      // drawn is then needed.
      if (current && model.root.changeCounter === drawn) return;
      current = true;
      drawn = model.root.changeCounter;
      scrollIntoView.call(inner);
      state.caret = caretOf(mf);
    }),
    override(inner, 'onSelectionDidChange', () => {}),
  ];
  probing.set(mf, state);
  try {
    return probe();
  } finally {
    const changed = model.root.changeCounter !== changes;
    if (!changed) model.selection = selection;
    for (const undo of restore) undo();
    probing.delete(mf);
    if (changed) inner.onSelectionDidChange();
    // Drawn with the caret elsewhere: drawn again as it is.
    if (state.redrawn) inner.dirty = true;
    if (inner.dirty) {
      // Only moved about and put back: what is drawn is still right. (Moves
      // leave the formula editor waiting to draw, and it would not then
      // draw the next change.) Otherwise drawn now, as each move would have.
      if (!changed && !wasDirty && !state.redrawn) inner.dirty = false;
      // In view, as each move would have had it.
      inner.scrollIntoView();
    }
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

/** The smallest box around both. */
function union(a: Box, b: Box): Box {
  return {
    left: Math.min(a.left, b.left),
    right: Math.max(a.right, b.right),
    top: Math.min(a.top, b.top),
    bottom: Math.max(a.bottom, b.bottom),
  };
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
  const grow = (line: Box, box: DOMRect) => Object.assign(line, union(line, box));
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
      headBox = boxes.length > 0 ? boxes.reduce(union) : emptyPartBox(mf, head[0]);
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
      const backward = direction === 'backward';
      const anchor = backward ? to : from;
      const head = backward ? from : to;
      adjusting = true;
      try {
        const [a, h] = quietly(mf, () => wholeParts(mf, anchor, head, Math.sign(head - lastHead)));
        // Finding the parts moved the caret about; put the selection back, widened.
        mf.selection = { ranges: [[Math.min(a, h), Math.max(a, h)]], direction: h < a ? 'backward' : 'forward' };
        lastHead = h;
      } finally {
        adjusting = false;
      }
    } else {
      lastHead = from;
    }
    redraw();
  });
  mf.addEventListener('input', redraw);
}
