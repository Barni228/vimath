import type { MathfieldElement } from 'mathlive';

// Selections in a formula, as in MathQuill or Word's equation editor: within
// a numerator a selection stays in the numerator, and once it reaches out of
// a fraction (or root, exponent, matrix...) it takes all of it. The formula
// editor's own selection follows reading order instead, so it could hold the
// end of a numerator and the start of a denominator. A selection is then
// always side-by-side pieces of one line, drawn as one box per line.

/** How deep in the formula a caret position is: 0 on a line itself, 1 in a numerator, and so on. */
function depthAt(mf: MathfieldElement, position: number): number {
  return mf.getElementInfo(position)?.depth ?? 0;
}

/** Where the part a caret position is in (a numerator, an exponent, a line) starts. */
function partStart(mf: MathfieldElement, position: number): number {
  mf.position = position;
  mf.executeCommand('moveToGroupStart');
  return mf.position;
}

/** The caret position just outside the fraction, root or the like that `position` is in. */
function outside(mf: MathfieldElement, position: number, forward: boolean): number {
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
    if (end < mf.lastOffset && scripts.test(mf.getValue(end, mf.lastOffset))) end = outside(mf, end + 1, true);
    [a, h] = a < h ? [newStart, end] : [end, newStart];
  }
  return [a, h];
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
    const boxes: DOMRect[] = [];
    for (const [from, to] of mf.selection.ranges) {
      for (let offset = Math.min(from, to) + 1; offset <= Math.max(from, to); offset++) {
        const bounds = mf.getElementInfo(offset)?.bounds;
        if (bounds && bounds.width + bounds.height > 0) boxes.push(bounds);
      }
    }
    // One box per line: boxes that overlap from top to bottom are a line.
    // (Lines can touch, a fraction's foot on the next line's head, by a pixel.)
    const lines: { left: number; right: number; top: number; bottom: number }[] = [];
    for (const box of boxes.sort((a, b) => a.top - b.top)) {
      const line = lines.find((l) => Math.min(box.bottom, l.bottom) - Math.max(box.top, l.top) > 3);
      if (line) {
        line.left = Math.min(line.left, box.left);
        line.right = Math.max(line.right, box.right);
        line.top = Math.min(line.top, box.top);
        line.bottom = Math.max(line.bottom, box.bottom);
      } else {
        lines.push({ left: box.left, right: box.right, top: box.top, bottom: box.bottom });
      }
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
    const origin = host.getBoundingClientRect();
    layer.replaceChildren(
      ...lines.map((line) => {
        const box = document.createElement('span');
        box.style.left = `${line.left - origin.left}px`;
        box.style.top = `${line.top - origin.top}px`;
        box.style.width = `${line.right - line.left}px`;
        box.style.height = `${line.bottom - line.top}px`;
        return box;
      }),
    );
  };
  // Draw now, and again once the formula editor has laid out any change.
  const redraw = () => {
    draw();
    requestAnimationFrame(draw);
  };

  let adjusting = false;
  let lastHead = mf.position;
  mf.addEventListener('selection-change', () => {
    if (adjusting) return;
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
