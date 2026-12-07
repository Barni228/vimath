import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import { Compartment, EditorState, Prec } from '@codemirror/state';
import type { Extension } from '@codemirror/state';
import { EditorView, drawSelection, dropCursor, keymap, placeholder } from '@codemirror/view';
import { tags as t } from '@lezer/highlight';
import { getSettings } from '../settings';
import { markdownMath, mathTags } from './markdown-math';
import { mathEditing } from './math-widgets';
import { noteSelection } from './selection';
import { vimMode } from './vim';

// How a note's Markdown looks: headings large, bold bold, and the Markdown
// marks themselves (`#`, `**`, `-`) faded.
const noteStyle = HighlightStyle.define([
  { tag: t.heading1, fontSize: '1.7em', fontWeight: '700' },
  { tag: t.heading2, fontSize: '1.4em', fontWeight: '700' },
  { tag: t.heading3, fontSize: '1.2em', fontWeight: '650' },
  { tag: [t.heading4, t.heading5, t.heading6], fontWeight: '650' },
  { tag: t.strong, fontWeight: '700' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: t.link, color: 'var(--accent)' },
  { tag: t.url, color: 'var(--muted)' },
  { tag: t.monospace, fontFamily: 'var(--mono)', fontSize: '0.9em' },
  { tag: t.quote, color: 'var(--muted)' },
  { tag: [t.processingInstruction, t.contentSeparator, t.meta], color: 'var(--faint)' },
]);

// How the note's source looks: its Markdown and LaTeX as plain text in a code
// font, with headings and formulas picked out in color.
const sourceStyle = HighlightStyle.define([
  { tag: [t.heading1, t.heading2, t.heading3, t.heading4, t.heading5, t.heading6], fontWeight: '700', color: 'var(--accent)' },
  { tag: t.strong, fontWeight: '700' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: [t.link, t.url], color: 'var(--accent)' },
  { tag: t.quote, color: 'var(--muted)' },
  { tag: [t.processingInstruction, t.contentSeparator, t.meta], color: 'var(--faint)' },
  { tag: mathTags.formula, color: 'var(--source-math)' },
  { tag: mathTags.mark, color: 'var(--faint)' },
]);

const sourceTheme = EditorView.theme({
  '.cm-scroller': { fontFamily: 'var(--mono)', lineHeight: '1.6' },
  '.cm-content': { fontSize: '0.88em' },
});

// Formulas drawn and edited as math, or the note's source as plain text.
const viewMode = new Compartment();
const preview = (): Extension => [syntaxHighlighting(noteStyle), mathEditing()];
const source = (): Extension => [syntaxHighlighting(sourceStyle), Prec.highest(sourceTheme)];

/** Shows the note's source (Markdown and LaTeX as text), or its formulas drawn. */
export function showSource(view: EditorView, on: boolean): void {
  view.dispatch({ effects: viewMode.reconfigure(on ? source() : preview()) });
}

// Colors come from the page's CSS variables, so light and dark both work.
const noteTheme = EditorView.theme({
  '&': { height: '100%', fontSize: 'var(--note-font-size, 17px)', color: 'var(--text)', backgroundColor: 'var(--bg)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--sans)', lineHeight: '1.7' },
  '.cm-content': {
    maxWidth: '43em', // grows with the text size
    margin: '0 auto',
    padding: '2rem 1.25rem calc(40vh + var(--keyboard-height))',
    caretColor: 'var(--accent)',
  },
  '@media (max-width: 760px)': {
    '.cm-content': { padding: '1rem 1rem calc(40vh + var(--keyboard-height))' },
  },
  '.cm-cursor, .cm-dropCursor': { borderLeft: '2px solid var(--accent)' },
  // The selection is drawn by noteSelection(); hide the editor's own pieces.
  '& > .cm-scroller > .cm-selectionLayer': { display: 'none' },
  '.cm-noteSelection': { background: 'var(--selection)' },
  '&:not(.cm-focused) .cm-noteSelection': { background: 'var(--selection-unfocused)' },
  '.cm-placeholder': { color: 'var(--faint)' },
  // Vim mode's status line, and its prompt for `:` and `/`
  '.cm-panels': { backgroundColor: 'var(--bg)', color: 'var(--muted)' },
  '.cm-panels-bottom': { borderTop: '1px solid var(--border)' },
  '.cm-vim-panel': { fontFamily: 'var(--mono)', fontSize: '12px', padding: '3px 12px', minHeight: '1.6em' },
  '.cm-vim-panel input': { color: 'var(--text)', fontFamily: 'var(--mono)', fontSize: '12px' },
});

/** Everything a note's editor needs; one state per note keeps its own undo. */
export function createNoteState(content: string, onChange: (content: string) => void): EditorState {
  return EditorState.create({
    doc: content,
    extensions: [
      // Vim's keys, if on, come before every other keymap.
      vimMode(getSettings().vimMode),
      history(),
      drawSelection(),
      noteSelection(),
      dropCursor(),
      EditorView.lineWrapping,
      noteTheme,
      EditorView.contentAttributes.of({ spellcheck: 'true', autocapitalize: 'sentences' }),
      markdown({ base: markdownLanguage, extensions: [markdownMath] }),
      viewMode.of(preview()),
      keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
      placeholder('Start typing. Press $ for a formula.'),
      EditorView.updateListener.of((update) => {
        if (update.docChanged) onChange(update.state.doc.toString());
      }),
    ],
  });
}

export function createEditor(parent: HTMLElement, state: EditorState): EditorView {
  return new EditorView({ parent, state });
}
