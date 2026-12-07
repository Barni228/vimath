import 'mathlive/static.css';
import { MathfieldElement, convertLatexToMarkup } from 'mathlive';
import type { InlineShortcutDefinitions } from 'mathlive';
import { getSettings } from '../settings';
import { fullSizeFractions, gatheredAsAligned, joinLinedUpLines, tidyLatex, toEditorLatex } from './latex';
import { internalsOf, override } from './internals';
import { withNoteShortcuts } from './shortcuts';

// The fonts come from mathlive/static.css, bundled with the app, so the
// formula editor must not look for them itself. No key click sounds, and
// no audio device opened for them: the formula editor opens one for its
// first sound even with none to play, which held up the first key in a
// formula for a moment.
MathfieldElement.fontsDirectory = null;
MathfieldElement.soundsDirectory = null;
MathfieldElement.playSound = async () => {};

const shortcuts = new Map<boolean, InlineShortcutDefinitions>();

/**
 * A stored formula as it is given to the formula editor: lined up at `=` if
 * `align`, and with full-size fractions if the settings say so.
 */
export function editorValue(latex: string, display: boolean, align: boolean): string {
  const value = display ? toEditorLatex(latex, align) : latex;
  return getSettings().fullSizeFractions ? fullSizeFractions(value) : value;
}

/**
 * Puts a formula editor set up for notes in `parent`, replacing what was
 * there. Some of its settings can only be made once it is on the page. With
 * `align`, a formula of several lines is lined up at its `=` signs.
 */
export function mountMathfield(parent: HTMLElement, display: boolean, latex: string, align = false): MathfieldElement {
  const mf = new MathfieldElement();
  mf.defaultMode = display ? 'math' : 'inline-math';
  parent.replaceChildren(mf);
  mf.value = editorValue(latex, display, align);
  mf.smartFence = true;
  mf.smartSuperscript = true;
  mf.mathVirtualKeyboardPolicy = 'auto';
  mf.menuItems = [];

  // With full-size fractions, `/` and the shortcuts make full-size ones.
  const fullSize = getSettings().fullSizeFractions;
  const toFullSize = (text: string) => (fullSize ? fullSizeFractions(text) : text);
  let ours = shortcuts.get(fullSize);
  if (!ours) {
    ours = withNoteShortcuts(mf.inlineShortcuts);
    for (const [key, value] of Object.entries(ours)) {
      ours[key] = typeof value === 'string' ? toFullSize(value) : { ...value, value: toFullSize(value.value) };
    }
    shortcuts.set(fullSize, ours);
  }
  mf.inlineShortcuts = ours;
  if (fullSize) {
    mf.keybindings = mf.keybindings.map((binding) =>
      Array.isArray(binding.command) && binding.command[0] === 'insert' && typeof binding.command[1] === 'string'
        ? { ...binding, command: ['insert', toFullSize(binding.command[1]), ...binding.command.slice(2)] }
        : binding,
    );
  }

  typeTextToWrite(mf);
  keepDigitsInExponent(mf);
  onScreenKeysAsPhysical(mf);
  return mf;
}

/** What of the formula editor's insides its on-screen keyboard's keys need. */
interface OnScreenKeys {
  /** Handles events, among them the on-screen keyboard's messages, each a command to run. */
  handleEvent(event: Event): unknown;
  /** The keys typed lately, which a shortcut such as `lim` is matched against. */
  inlineShortcutBuffer: unknown[];
  flushInlineShortcutBuffer(options?: { defer?: boolean }): void;
}

/**
 * The command a message from the on-screen keyboard runs, as an array such
 * as `['typedText', 'x', {…}]` or `['commit']`, or undefined for any other
 * event. An array the message holds is returned as it is: changing it
 * changes what is run.
 */
function onScreenKeyboardCommand(event: Event): unknown[] | undefined {
  if (!(event instanceof MessageEvent)) return undefined;
  const data: unknown = event.data;
  if (typeof data !== 'object' || data === null) return undefined;
  const { type, action, command } = data as Record<string, unknown>;
  if (type !== 'mathlive#virtual-keyboard-message' || action !== 'execute-command') return undefined;
  const parts = Array.isArray(command) ? command : [command];
  // A key's command with a click and a sound: `['performWithFeedback', 'commit']`.
  if (parts[0] !== 'performWithFeedback') return parts;
  return Array.isArray(parts[1]) ? parts[1] : [parts[1]];
}

// Commands only the formula editor knows, which some of its on-screen keys
// insert (its keys for e and i), as other apps write them.
const EDITOR_ONLY: Record<string, string> = {
  '\\exponentialE': 'e',
  '\\imaginaryI': 'i',
  '\\doubleprime': '\\prime\\prime',
};

function withoutEditorOnlyCommands(latex: string): string {
  return latex.replace(/\\(?:exponentialE|imaginaryI|doubleprime)(?![a-zA-Z])/g, (command) => EDITOR_ONLY[command]);
}

/**
 * The on-screen math keyboard (as on an iPad) works as a physical one does.
 * The formula editor runs each of its keys as a command, not as a key
 * pressed, so:
 *
 * - Shortcuts such as `lim` and `sin` work. After any command the formula
 *   editor forgets the keys typed lately, which shortcuts are matched
 *   against: here what a key typed is kept, and Backspace takes back the
 *   last key, as a physical keyboard's does.
 * - Enter is pressed as Enter is, for the note to handle: a new line of math,
 *   or back to the text. Only if nothing does is it the formula editor's own.
 * - The keys for e and i put the letters, as typing them does, rather than
 *   commands only the formula editor knows (`\exponentialE`): an exponent
 *   then goes on them as on any letter, and other apps can read the note.
 */
function onScreenKeysAsPhysical(mf: MathfieldElement): void {
  const inner = internalsOf(mf) as Partial<OnScreenKeys> | undefined;
  if (
    typeof inner?.handleEvent !== 'function' ||
    typeof inner.flushInlineShortcutBuffer !== 'function' ||
    !Array.isArray(inner.inlineShortcutBuffer)
  ) {
    return;
  }
  const keys = inner as OnScreenKeys;
  const { handleEvent, flushInlineShortcutBuffer: flush } = keys;
  // An event listener object's method is looked up at each event.
  keys.handleEvent = (event) => {
    const command = onScreenKeyboardCommand(event);
    const name = command?.[0];
    if (name === 'insert' && typeof command?.[1] === 'string') command[1] = withoutEditorOnlyCommands(command[1]);
    if (name === 'commit') {
      const enter = new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, composed: true, cancelable: true });
      if (!mf.dispatchEvent(enter)) return undefined;
    }
    if (name === 'deleteBackward') keys.inlineShortcutBuffer.pop();
    if (name !== 'typedText') return handleEvent.call(keys, event);
    // The keys typed so far once the key is typed, before the command
    // forgets them, last of all.
    let typed: unknown[] | undefined;
    const restore = override(keys, 'flushInlineShortcutBuffer', (options) => {
      if (!options?.defer) typed = [...keys.inlineShortcutBuffer];
      flush.call(keys, options);
    });
    try {
      return handleEvent.call(keys, event);
    } finally {
      restore();
      if (typed) keys.inlineShortcutBuffer.splice(0, keys.inlineShortcutBuffer.length, ...typed);
    }
  };
}

/**
 * Typing `text` in a formula switches to writing words. (On English keyboards
 * `"` does the same, and switches back.)
 */
function typeTextToWrite(mf: MathfieldElement): void {
  let recent = '';
  mf.addEventListener('input', (event) => {
    const { inputType, data } = event as InputEvent;
    const letter = inputType === 'insertText' && data && /^[a-z]$/.test(data) && mf.mode === 'math';
    recent = letter ? (recent + data).slice(-4) : '';
    if (recent !== 'text') return;
    recent = '';
    for (let i = 0; i < 4; i++) mf.executeCommand('deleteBackward');
    mf.executeCommand(['switchMode', 'text', '', '']);
  });
}

/**
 * After `x^2` the cursor leaves the exponent by itself, so `x^2+1` needs no
 * arrow key. A second digit right away means a longer exponent, as in
 * `2^10`: it goes into the exponent too, which then stays open.
 */
function keepDigitsInExponent(mf: MathfieldElement): void {
  let previousDigit = '';
  let previousValue = mf.getValue();
  mf.addEventListener('input', (event) => {
    const { inputType, data } = event as InputEvent;
    const digit = inputType === 'insertText' && data && /^\d$/.test(data) ? data : '';
    const before = previousDigit;
    const beforeValue = previousValue;
    previousDigit = digit;
    previousValue = mf.getValue();
    if (!digit || !before || mf.mode !== 'math') return;
    // Did this digit land right after an exponent that is just the digit
    // before it? Then that digit closed the exponent, and this one belongs in it.
    for (const match of beforeValue.matchAll(new RegExp(`\\^(?:${before}|\\{${before}\\})`, 'g'))) {
      const end = match.index + match[0].length;
      if (beforeValue.slice(0, end) + digit + beforeValue.slice(end) !== previousValue) continue;
      mf.executeCommand('deleteBackward');
      mf.executeCommand('moveToPreviousChar');
      mf.insert(digit);
      previousDigit = '';
      previousValue = mf.getValue();
      return;
    }
  });
}

/**
 * Starts a new line of math after the caret's line, carrying what follows the
 * caret onto it. From inside a fraction, root or exponent, it first steps out
 * to the line itself. Returns false if no line could be added.
 */
export function addLine(mf: MathfieldElement): boolean {
  for (let depth = 0; depth < 8; depth++) {
    const before = mf.getValue();
    mf.executeCommand('addRowAfter');
    if (mf.getValue() !== before) return true;
    if (mf.position === mf.lastOffset) return false;
    mf.executeCommand('moveToGroupEnd');
    mf.executeCommand('moveToNextChar');
  }
  return false;
}

/**
 * Moves the caret to the line above or below in a formula of several lines,
 * keeping it at about the same place across. The formula editor itself only
 * moves up and down within fractions and the like. Returns false on the
 * first or last line.
 */
export function moveToAdjacentLine(mf: MathfieldElement, down: boolean): boolean {
  // Where the caret is, from what is just before it: the caret itself is
  // only drawn a moment after it moves.
  const caret = mf.getElementInfo(mf.position)?.bounds;
  if (!caret) return false;
  const field = mf.getBoundingClientRect();
  const step = down ? 4 : -4;
  for (let y = down ? caret.bottom + 2 : caret.top - 2; down ? y < field.bottom : y > field.top; y += step) {
    const offset = mf.getOffsetFromPoint(caret.right, y);
    const bounds = offset >= 0 ? mf.getElementInfo(offset)?.bounds : undefined;
    if (!bounds) continue;
    // Only a place wholly past the caret's line counts as the next line.
    if (down ? bounds.top >= caret.bottom - 2 : bounds.bottom <= caret.top + 2) {
      mf.position = offset;
      return true;
    }
  }
  return false;
}

/** Whether the formula has more than one line of math. */
export function hasSeveralLines(mf: MathfieldElement): boolean {
  return /^\\(?:displaylines|begin\{(?:align|aligned|gathered)\})/.test(mf.getValue());
}

/** Whether the formula is lined up at its `=` signs. */
export function isLinedUp(mf: MathfieldElement): boolean {
  return mf.getValue().startsWith('\\begin{align}');
}

/**
 * Sets the formula editor's value. Once a formula is lined up (`align`), the
 * formula editor keeps it lined up whatever value it is given next, except
 * `\\displaylines`, which it turns into one line when there is only one.
 */
export function setFormulaValue(mf: MathfieldElement, value: string): void {
  mf.value = isLinedUp(mf) && !/^\\(?:begin\{align\}|displaylines)/.test(value) ? `\\displaylines{${value}}` : value;
}

/**
 * Turns a formula of one line into two lines lined up at `=`, split at the
 * caret, with the caret at the start of the second line.
 */
export function splitIntoLinedUpLines(mf: MathfieldElement): void {
  for (let i = 0; i < 8 && (mf.getElementInfo(mf.position)?.depth ?? 0) > 0; i++) {
    mf.executeCommand('moveToGroupEnd');
    mf.executeCommand('moveToNextChar');
  }
  const head = tidyLatex(mf.getValue(0, mf.position, 'latex-without-placeholders'));
  const tail = tidyLatex(mf.getValue(mf.position, mf.lastOffset, 'latex-without-placeholders'));
  const lines = gatheredAsAligned(`\\begin{gathered}${head}\\\\${tail}\\end{gathered}`, 'align');
  if (!lines) return;
  mf.value = lines;
  mf.executeCommand('moveToMathfieldEnd');
  if (tail.trim()) moveToLineEdge(mf, false);
}

/**
 * Steps from the edge of one part of a line to the next part of the same
 * line (a line lined up at `=` is in two parts). Returns false, without
 * moving, if there is no other part that way.
 */
export function stepWithinLine(mf: MathfieldElement, forward: boolean): boolean {
  const start = mf.position;
  if (forward ? start >= mf.lastOffset : start <= 0) return false;
  const here = mf.getElementInfo(start)?.bounds;
  mf.executeCommand(forward ? 'moveToNextChar' : 'moveToPreviousChar');
  const info = mf.getElementInfo(mf.position);
  const there = info?.bounds;
  if (here && there && info.depth === 0 && there.top < here.bottom && there.bottom > here.top) return true;
  mf.position = start;
  return false;
}

/**
 * Moves the caret to the start or end of its line of math, from wherever in
 * the line it is. With `extend`, selects up to there instead.
 */
export function moveToLineEdge(mf: MathfieldElement, end: boolean, extend = false): void {
  const { ranges, direction } = mf.selection;
  const anchor = direction === 'backward' ? ranges[0][1] : ranges[0][0];
  for (let i = 0; i < 12; i++) {
    mf.executeCommand(end ? 'moveToGroupEnd' : 'moveToGroupStart');
    if ((mf.getElementInfo(mf.position)?.depth ?? 0) > 0) {
      // In a fraction, root or exponent: step out of it and carry on.
      mf.executeCommand(end ? 'moveToNextChar' : 'moveToPreviousChar');
    } else if (!stepWithinLine(mf, end)) {
      break;
    }
  }
  if (extend) {
    const head = mf.position;
    mf.selection = {
      ranges: [[Math.min(anchor, head), Math.max(anchor, head)]],
      direction: head < anchor ? 'backward' : 'forward',
    };
  }
}

/** Which line of the formula the caret is on, counting from 0. */
function lineIndex(mf: MathfieldElement): number {
  const start = mf.position;
  let index = 0;
  while (index < 1000 && moveToAdjacentLine(mf, false)) index++;
  mf.position = start;
  return index;
}

/** Whether the caret is at the start (or end) of one part of a line, not in a fraction or the like. */
function atPartEdge(mf: MathfieldElement, end: boolean): boolean {
  if (!mf.selectionIsCollapsed || (mf.getElementInfo(mf.position)?.depth ?? 0) > 0) return false;
  const start = mf.position;
  mf.executeCommand(end ? 'moveToGroupEnd' : 'moveToGroupStart');
  const atEdge = mf.position === start;
  mf.position = start;
  return atEdge;
}

/**
 * Joins line `index` of lined-up lines onto the line before it, with the
 * caret where they meet: what Backspace at the start of a line does. (The
 * formula editor does this itself for lines that are not lined up.)
 */
function joinLinedUpLine(mf: MathfieldElement, index: number): boolean {
  const joined = joinLinedUpLines(mf.getValue(), index);
  if (!joined) return false;
  mf.value = joined;
  mf.executeCommand('moveToMathfieldStart');
  mf.executeCommand('moveToNextPlaceholder');
  mf.executeCommand('deleteBackward');
  return true;
}

/**
 * Backspace or Delete in lined-up lines, where the formula editor neither
 * deletes across the line-up point nor joins lines. Returns false when the
 * formula editor can handle the key itself.
 */
export function deleteInLinedUpLines(mf: MathfieldElement, forward: boolean): boolean {
  if (!isLinedUp(mf) || !atPartEdge(mf, forward)) return false;
  // Across the line-up point, and past a part with nothing in it, to the
  // next character in the line; failing that, join the lines.
  while (stepWithinLine(mf, forward)) {
    if (!atPartEdge(mf, forward)) {
      mf.executeCommand(forward ? 'deleteForward' : 'deleteBackward');
      return true;
    }
  }
  const index = lineIndex(mf);
  return joinLinedUpLine(mf, forward ? index + 1 : index);
}

/**
 * Moves the caret past the line-up point when nothing follows it in the line,
 * so that a new line started there begins after the point too.
 */
export function skipEmptyPartsToLineEnd(mf: MathfieldElement): void {
  while (isLinedUp(mf) && atPartEdge(mf, true)) {
    const start = mf.position;
    if (!stepWithinLine(mf, true)) return;
    if (!atPartEdge(mf, true)) {
      mf.position = start;
      return;
    }
  }
}

/**
 * Deletes from the caret back to the start of its line of math (⌘⌫). At the
 * start of a line, joins it to the line before, so an empty line goes away.
 */
export function deleteToLineStart(mf: MathfieldElement): void {
  moveToLineEdge(mf, false, true);
  const [from] = mf.selection.ranges[0];
  // Only the empty part before the line-up point: already at the line's start.
  if (!mf.selectionIsCollapsed && mf.getValue(mf.selection, 'latex-without-placeholders').replace(/[&\s]/g, '') === '') {
    mf.position = from;
  }
  if (!mf.selectionIsCollapsed) {
    mf.executeCommand('deleteBackward');
  } else if (hasSeveralLines(mf) && !deleteInLinedUpLines(mf, false)) {
    // Lines that are not lined up: the formula editor joins them itself.
    if (!isLinedUp(mf)) mf.executeCommand('deleteBackward');
  }
}

/**
 * The boxes of what a typeset formula draws: its characters, and the shapes
 * of root signs and the like. A symbol's own box from the formula editor is
 * only as tall as a line of text, though a tall bar (as in `\Big|`) or a
 * limit above it reaches further. With `only`, just the characters it matches.
 */
export function inkBoxes(root: ParentNode, only?: RegExp): DOMRect[] {
  const boxes: DOMRect[] = [];
  const range = document.createRange();
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
    // Spacing is drawn with zero-width spaces.
    const text = node.data.replace(/[\s\u200b]/g, '');
    if (!text || (only && !only.test(text))) continue;
    range.selectNodeContents(node);
    for (const box of range.getClientRects()) if (box.width > 0 && box.height > 0) boxes.push(box);
  }
  for (const svg of root.querySelectorAll('svg')) {
    const box = svg.getBoundingClientRect();
    if (box.width > 0 && box.height > 0) boxes.push(box);
  }
  return boxes;
}

/** The typeset formula inside the formula editor, without its padding. */
export function formulaBox(mf: MathfieldElement): DOMRect | undefined {
  return mf.shadowRoot?.querySelector('.ML__latex')?.getBoundingClientRect();
}

/** Whether a point is on the typeset formula, where the formula editor handles clicks itself. */
export function isOnFormula(mf: MathfieldElement, x: number, y: number): boolean {
  const box = formulaBox(mf);
  return !!box && x >= box.left && x <= box.right && y >= box.top && y <= box.bottom;
}

/**
 * Puts the caret where a click at (x, y) lands. Beside the formula, that is
 * the nearer end of the line next to the click; the formula editor on its
 * own would go to the start or end of the whole formula.
 */
export function placeCaretAtPoint(mf: MathfieldElement, x: number, y: number): void {
  const box = formulaBox(mf);
  if (!box) return;
  const within = (value: number, low: number, high: number) => Math.min(Math.max(value, low + 1), high - 1);
  const offset = mf.getOffsetFromPoint(within(x, box.left, box.right), within(y, box.top, box.bottom));
  if (offset < 0) return;
  mf.position = offset;
  if (x < box.left || x > box.right) moveToLineEdge(mf, x > box.right);
}

const markupCache = new Map<string, string>();

/**
 * The formula typeset as HTML, looking the same as in the formula editor. A
 * display formula of several lines is lined up at `=` if the settings say so.
 */
export function renderLatex(latex: string, display: boolean): string {
  const align = display && getSettings().alignAtEquals;
  const fullSize = getSettings().fullSizeFractions;
  const key = (display ? 'D' : 'I') + (align ? 'A' : '') + (fullSize ? 'F' : '') + latex;
  let markup = markupCache.get(key);
  if (markup === undefined) {
    let shown = align ? (gatheredAsAligned(latex) ?? latex) : latex;
    if (fullSize) shown = fullSizeFractions(shown);
    // Inline formulas are set smaller, as in the formula editor. (The
    // converter's own option for this has no effect.)
    markup = convertLatexToMarkup(display ? shown : `\\textstyle ${shown}`);
    if (markupCache.size > 2000) markupCache.clear();
    markupCache.set(key, markup);
  }
  return markup;
}

/**
 * Focuses the formula editor right away. On its own it waits a moment before
 * taking the keyboard, and keys typed meanwhile would land in the note.
 */
export function focusMathfield(mf: MathfieldElement): void {
  mf.focus();
  mf.shadowRoot?.querySelector<HTMLElement>('.ML__keyboard-sink')?.focus({ preventScroll: true });
}
