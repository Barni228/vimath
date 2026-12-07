import { StateEffect } from '@codemirror/state';
import type { Extension } from '@codemirror/state';
import { RectangleMarker, ViewPlugin, layer } from '@codemirror/view';
import type { EditorView } from '@codemirror/view';
import { getCM } from '@replit/codemirror-vim';
import { mathState } from './math-widgets';
import { layerOrigin } from './selection';

// Vim's normal-mode cursor in the text, drawn the way a selection is: a box
// behind the character under it, the character drawn as usual (in place of
// vim's own box drawn over the character). On a formula, the formula itself
// is highlighted instead (see vim.ts), and in an open formula the symbol
// under the cursor is selected (math/vim.ts).

/** Vim changed mode, or is part way through a command: draw the cursor again. */
const redrawCursor = StateEffect.define<null>();

function cursorMarkers(view: EditorView): RectangleMarker[] {
  const cm = getCM(view);
  const vim = cm?.state.vim;
  if (!cm || !vim || vim.visualMode) return [];
  const replacing = vim.insertMode && !!cm.state.overwrite;
  if (vim.insertMode && !replacing) return [];
  if (view.contentDOM.querySelector('.cm-math-editing')) return [];
  const { state } = view;
  const { head } = state.selection.main;
  if (state.field(mathState, false)?.ranges.some((r) => r.from === head)) return [];

  // The character's own box; at the end of a line, on an empty line or on a
  // tab, a box a character wide.
  const line = state.doc.lineAt(head);
  const char = state.sliceDoc(head, head + 1);
  const glyph = head < line.to && char !== '\t' ? view.coordsForChar(head) : null;
  const caret = glyph ?? view.coordsAtPos(head, 1);
  if (!caret) return [];
  const width = glyph ? glyph.right - glyph.left : view.defaultCharacterWidth;
  const height = caret.bottom - caret.top;
  // Part way through a command (as after `d`), the lower half, as in vim;
  // in replace mode (R), a bar along the bottom.
  const part = replacing ? 0.2 : vim.status ? 0.5 : 1;
  const origin = layerOrigin(view);
  return [
    new RectangleMarker(
      'cm-vimCursor',
      (caret.left - origin.left) / view.scaleX,
      (caret.top - origin.top + height * (1 - part)) / view.scaleY,
      width / view.scaleX,
      (height * part) / view.scaleY,
    ),
  ];
}

const cursorLayer = layer({
  above: false,
  class: 'cm-vimCursorBand',
  markers: cursorMarkers,
  update(update) {
    return (
      update.selectionSet ||
      update.docChanged ||
      update.viewportChanged ||
      update.geometryChanged ||
      update.focusChanged ||
      update.transactions.some((tr) => tr.effects.some((effect) => effect.is(redrawCursor)))
    );
  },
});

// Vim changes mode, and takes keys of a command, without changing the note.
const redrawOnVimChanges = ViewPlugin.define((view) => {
  const redraw = () =>
    queueMicrotask(() => {
      if (getCM(view)) view.dispatch({ effects: redrawCursor.of(null) });
    });
  const cm = getCM(view);
  for (const event of ['vim-mode-change', 'vim-keypress', 'vim-command-done']) cm?.on(event, redraw);
  return {};
});

/** Draws vim's normal-mode cursor in the text as a box behind the character. */
export function vimCursor(): Extension {
  return [cursorLayer, redrawOnVimChanges];
}
