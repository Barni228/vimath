import { RectangleMarker, layer } from '@codemirror/view';
import type { EditorView } from '@codemirror/view';
import type { Extension, SelectionRange } from '@codemirror/state';

// The editor draws a selection as pieces of text height. Next to formulas,
// which make lines taller and split lines into several pieces, those pieces
// overlap (showing darker) and leave gaps. This draws it instead as one
// band per line, as tall as the line's formulas, the bands meeting cleanly.

interface Band {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

/** Where layer coordinates start on the page, as the editor's own layers measure them. */
export function layerOrigin(view: EditorView): { left: number; top: number } {
  const rect = view.scrollDOM.getBoundingClientRect();
  return {
    left: rect.left - view.scrollDOM.scrollLeft * view.scaleX,
    top: rect.top - view.scrollDOM.scrollTop * view.scaleY,
  };
}

function bandsForRange(view: EditorView, range: SelectionRange): Band[] {
  // The editor's pieces, gathered into bands: pieces at the same height are one line.
  const bands: Band[] = [];
  for (const piece of RectangleMarker.forRange(view, 'cm-selectionBackground', range)) {
    const top = piece.top;
    const bottom = piece.top + piece.height;
    const right = piece.left + (piece.width ?? 0);
    const band = bands.find((b) => Math.abs(b.top - top) < 1 && Math.abs(b.bottom - bottom) < 1);
    if (band) {
      band.left = Math.min(band.left, piece.left);
      band.right = Math.max(band.right, right);
    } else {
      bands.push({ left: piece.left, right, top, bottom });
    }
  }
  bands.sort((a, b) => a.top - b.top);
  if (bands.length === 0) return bands;

  // The first and last lines grow to the height of the formulas in them.
  const origin = layerOrigin(view);
  const formulas = [...view.contentDOM.querySelectorAll('.cm-math-inline')].map((el) => {
    const rect = el.getBoundingClientRect();
    return { top: rect.top - origin.top, bottom: rect.bottom - origin.top };
  });
  for (const band of [bands[0], bands[bands.length - 1]]) {
    const { top, bottom } = band;
    for (const formula of formulas) {
      if (formula.top < bottom && formula.bottom > top) {
        band.top = Math.min(band.top, formula.top);
        band.bottom = Math.max(band.bottom, formula.bottom);
      }
    }
  }

  // Each band starts where the one above ends: no overlaps, no thin gaps.
  for (let i = 1; i < bands.length; i++) {
    const above = bands[i - 1];
    if (bands[i].top < above.bottom || bands[i].top - above.bottom < 12) bands[i].top = above.bottom;
  }
  return bands.filter((band) => band.bottom - band.top > 0.5 && band.right - band.left > 0.5);
}

export function noteSelection(): Extension {
  return layer({
    above: false,
    class: 'cm-noteSelectionLayer',
    markers(view) {
      return view.state.selection.ranges
        .filter((range) => !range.empty)
        .flatMap((range) => bandsForRange(view, range))
        .map((b) => new RectangleMarker('cm-noteSelection', b.left, b.top, b.right - b.left, b.bottom - b.top));
    },
    update(update) {
      return update.docChanged || update.selectionSet || update.viewportChanged || update.geometryChanged;
    },
  });
}
