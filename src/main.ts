import './style.css';
import type { EditorState } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { createEditor, createNoteState, showSource } from './editor/editor';
import { closeActiveMath, insertDisplayMath, insertInlineMath, redrawMath } from './editor/math-widgets';
import { setVimMode } from './editor/vim';
import { renderLatex } from './math/mathfield';
import { SHORTCUT_HELP } from './math/shortcuts';
import {
  createNote,
  getCurrentId,
  loadNotes,
  noteFileName,
  noteTitle,
  plainTitle,
  putNote,
  removeNote,
  setCurrentId,
} from './notes/store';
import type { Note } from './notes/store';
import { FONT_SIZES, getSettings, onSettingsChange, updateSettings } from './settings';
import WELCOME_NOTE from './welcome.md?raw';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const app = $('app');
const noteList = $<HTMLUListElement>('note-list');
const titleEl = $('note-title');
const fileInput = $<HTMLInputElement>('file-input');
const help = $<HTMLDialogElement>('help');
const settingsDialog = $<HTMLDialogElement>('settings');
const fontSizeInput = $<HTMLInputElement>('font-size');
const fontSizeValue = $<HTMLOutputElement>('font-size-value');
const alignInput = $<HTMLInputElement>('align-equals');
const fullSizeInput = $<HTMLInputElement>('full-size-fractions');
const vimInput = $<HTMLInputElement>('vim-mode');
const vimConfirm = $<HTMLDialogElement>('vim-confirm');
const scrim = $('scrim');

// ---------------------------------------------------------------------------
// Notes

let notes: Note[] = loadNotes();
if (notes.length === 0) {
  const welcome = createNote(WELCOME_NOTE);
  putNote(welcome);
  notes = [welcome];
}

// Each note keeps its own editor state while the page is open, so undo
// history survives switching between notes.
const states = new Map<string, EditorState>();
let current: Note = notes.find((n) => n.id === getCurrentId()) ?? mostRecent(notes);
let saveTimer: number | undefined;

function mostRecent(list: Note[]): Note {
  return [...list].sort((a, b) => b.updated - a.updated)[0];
}

function stateFor(note: Note): EditorState {
  let state = states.get(note.id);
  if (!state) {
    state = createNoteState(note.content, (content) => onNoteChanged(note.id, content));
    states.set(note.id, state);
  }
  return state;
}

const view: EditorView = createEditor($('editor'), stateFor(current));

// Showing the note's source instead of its formulas drawn (the same for
// every note until switched back).
let sourceShown = false;
const sourceButton = $('toggle-source');

function setSourceShown(on: boolean): void {
  closeActiveMath();
  sourceShown = on;
  showSource(view, on);
  sourceButton.classList.toggle('on', on);
  sourceButton.setAttribute('aria-pressed', String(on));
  sourceButton.title = on ? 'Show formulas (⌘E)' : 'Show the source: Markdown and LaTeX (⌘E)';
}

function onNoteChanged(id: string, content: string): void {
  const note = notes.find((n) => n.id === id);
  if (!note) return;
  note.content = content;
  note.updated = Date.now();
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(saveNow, 400);
  renderTitle();
  renderList();
}

function saveNow(): void {
  clearTimeout(saveTimer);
  saveTimer = undefined;
  if (!putNote(current)) {
    titleEl.textContent = `${plainTitle(current.content)} (not saved: browser storage is full)`;
  }
}

function openNote(note: Note): void {
  if (note.id === current.id) return;
  closeActiveMath();
  if (saveTimer !== undefined) saveNow();
  states.set(current.id, view.state);
  current = note;
  setCurrentId(note.id);
  view.setState(stateFor(note));
  showSource(view, sourceShown);
  setVimMode(view, getSettings().vimMode);
  renderTitle();
  renderList();
  closeSidebar();
  view.focus();
}

function addNote(content = ''): Note {
  const note = createNote(content);
  notes.push(note);
  putNote(note);
  return note;
}

function deleteCurrentNote(): void {
  if (!confirm(`Delete “${plainTitle(current.content)}”? This can't be undone.`)) return;
  closeActiveMath();
  clearTimeout(saveTimer);
  saveTimer = undefined;
  removeNote(current.id);
  states.delete(current.id);
  notes = notes.filter((n) => n.id !== current.id);
  const next = notes.length ? mostRecent(notes) : addNote();
  current = next; // so openNote doesn't save the deleted note
  setCurrentId(next.id);
  view.setState(stateFor(next));
  showSource(view, sourceShown);
  setVimMode(view, getSettings().vimMode);
  renderTitle();
  renderList();
}

// ---------------------------------------------------------------------------
// Rendering

const dateFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric' });
const timeFormat = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

function when(time: number): string {
  const date = new Date(time);
  return date.toDateString() === new Date().toDateString() ? timeFormat.format(date) : dateFormat.format(date);
}

/** Shows a note's title, with its formulas typeset. */
function showTitle(el: HTMLElement, title: string): void {
  el.replaceChildren(
    ...title.split(/(\$[^$]+\$)/).map((part, i) => {
      if (i % 2 === 0) return document.createTextNode(part);
      const math = document.createElement('span');
      math.innerHTML = renderLatex(part.slice(1, -1), false);
      return math;
    }),
  );
}

function renderTitle(): void {
  showTitle(titleEl, noteTitle(current.content));
  document.title = `${plainTitle(current.content)} – Math Notes`;
}

function renderList(): void {
  const sorted = [...notes].sort((a, b) => b.updated - a.updated);
  noteList.replaceChildren(
    ...sorted.map((note) => {
      const item = document.createElement('li');
      item.className = note.id === current.id ? 'current' : '';
      const title = document.createElement('span');
      title.className = 'title';
      showTitle(title, noteTitle(note.content));
      const date = document.createElement('span');
      date.className = 'date';
      date.textContent = when(note.updated);
      item.append(title, date);
      item.addEventListener('click', () => openNote(note));
      return item;
    }),
  );
}

function renderHelp(): void {
  const table = $<HTMLTableElement>('shortcut-table');
  table.replaceChildren(
    ...SHORTCUT_HELP.map(({ typed, latex, note }) => {
      const row = document.createElement('tr');
      const keys = document.createElement('td');
      const code = document.createElement('code');
      code.textContent = typed;
      keys.append(code);
      const result = document.createElement('td');
      result.innerHTML = renderLatex(latex, false);
      const comment = document.createElement('td');
      comment.className = 'note';
      comment.textContent = note ?? '';
      row.append(keys, result, comment);
      return row;
    }),
  );
}

// ---------------------------------------------------------------------------
// Files

function download(): void {
  const blob = new Blob([current.content], { type: 'text/markdown' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = noteFileName(current.content);
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

async function importFiles(files: Iterable<File>): Promise<void> {
  let last: Note | undefined;
  for (const file of files) {
    if (!/\.(md|markdown|txt)$/i.test(file.name) && !file.type.startsWith('text/')) continue;
    last = addNote(await file.text());
  }
  if (last) openNote(last);
  renderList();
}

// ---------------------------------------------------------------------------
// Wiring

function closeSidebar(): void {
  app.classList.remove('sidebar-open');
  scrim.hidden = true;
}

$('toggle-sidebar').addEventListener('click', () => {
  const open = app.classList.toggle('sidebar-open');
  scrim.hidden = !open;
});
scrim.addEventListener('click', closeSidebar);
$('new-note').addEventListener('click', () => openNote(addNote()));
$('open-file').addEventListener('click', () => fileInput.click());
fileInput.addEventListener('change', () => {
  if (fileInput.files) void importFiles(fileInput.files);
  fileInput.value = '';
});
$('download').addEventListener('click', download);
$('delete-note').addEventListener('click', deleteCurrentNote);
$('show-help').addEventListener('click', () => help.showModal());
$('show-settings').addEventListener('click', () => settingsDialog.showModal());
for (const dialog of [help, settingsDialog, vimConfirm]) {
  dialog.querySelector('.close-dialog')?.addEventListener('click', () => dialog.close());
  // A click on the dimmed page around the dialog closes it.
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
}

// ---------------------------------------------------------------------------
// Settings

function showSettings(): void {
  const { fontSize, alignAtEquals, fullSizeFractions, vimMode } = getSettings();
  document.documentElement.style.setProperty('--note-font-size', `${fontSize}px`);
  fontSizeInput.value = String(fontSize);
  fontSizeValue.textContent = `${fontSize} px`;
  alignInput.checked = alignAtEquals;
  fullSizeInput.checked = fullSizeFractions;
  vimInput.checked = vimMode;
  $('vim-help').hidden = !vimMode;
}

fontSizeInput.min = String(FONT_SIZES.min);
fontSizeInput.max = String(FONT_SIZES.max);
fontSizeInput.addEventListener('input', () => updateSettings({ fontSize: Number(fontSizeInput.value) }));
alignInput.addEventListener('change', () => updateSettings({ alignAtEquals: alignInput.checked }));
fullSizeInput.addEventListener('change', () => updateSettings({ fullSizeFractions: fullSizeInput.checked }));
// Vim mode goes on only once confirmed: with it on, keys are commands until
// `i` is pressed, which would leave someone who doesn't know vim stuck.
vimInput.addEventListener('change', () => {
  if (!vimInput.checked) {
    updateSettings({ vimMode: false });
    return;
  }
  vimInput.checked = false;
  vimConfirm.returnValue = '';
  vimConfirm.showModal();
});
vimConfirm.addEventListener('close', () => {
  if (vimConfirm.returnValue === 'on') updateSettings({ vimMode: true });
});
onSettingsChange((settings, previous) => {
  showSettings();
  if (settings.alignAtEquals !== previous.alignAtEquals || settings.fullSizeFractions !== previous.fullSizeFractions) {
    closeActiveMath();
    view.dispatch({ effects: redrawMath.of(null) });
  }
  if (settings.vimMode !== previous.vimMode) {
    closeActiveMath();
    setVimMode(view, settings.vimMode);
  }
  view.requestMeasure();
});
showSettings();

// Buttons for starting a formula, for phones where `$` is hard to reach.
// mousedown is cancelled so the note keeps its cursor. In the source, they
// just type the dollar signs.
function insertSource(before: string, after: string, ownLines = false): void {
  const { from, to } = view.state.selection.main;
  if (ownLines) {
    // A formula on lines of its own, even from the middle of a line.
    const { doc } = view.state;
    if (doc.sliceString(doc.lineAt(from).from, from).trim()) before = `\n${before}`;
    if (doc.sliceString(to, doc.lineAt(to).to).trim()) after = `${after}\n`;
  }
  view.dispatch({
    changes: { from, to, insert: before + view.state.sliceDoc(from, to) + after },
    selection: { anchor: from + before.length, head: to + before.length },
  });
  view.focus();
}
for (const [id, insert] of [
  [
    'add-inline',
    () =>
      sourceShown
        ? insertSource('$', '$')
        : insertInlineMath(view, view.state.selection.main.from, view.state.selection.main.to),
  ],
  [
    'add-display',
    () =>
      sourceShown
        ? insertSource('$$\n', '\n$$', true)
        : insertDisplayMath(view, view.state.selection.main.from, view.state.selection.main.to, ''),
  ],
] as const) {
  const button = $(id);
  button.addEventListener('mousedown', (event) => event.preventDefault());
  button.addEventListener('click', insert);
}

sourceButton.addEventListener('mousedown', (event) => event.preventDefault());
sourceButton.addEventListener('click', () => {
  setSourceShown(!sourceShown);
  view.focus();
});
// ⌘E (Ctrl+E) from anywhere, also while editing a formula.
document.addEventListener(
  'keydown',
  (event) => {
    if (event.key.toLowerCase() !== 'e' || !(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
    event.preventDefault();
    event.stopPropagation();
    setSourceShown(!sourceShown);
    view.focus();
  },
  { capture: true },
);

// Dropping Markdown files on the page opens them as notes.
window.addEventListener('dragover', (event) => event.preventDefault());
window.addEventListener('drop', (event) => {
  event.preventDefault();
  if (event.dataTransfer?.files.length) void importFiles(event.dataTransfer.files);
});

// Save before the page goes away.
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && saveTimer !== undefined) saveNow();
});
window.addEventListener('pagehide', () => {
  if (saveTimer !== undefined) saveNow();
});

// Keep the text being edited above the on-screen math keyboard.
window.mathVirtualKeyboard?.addEventListener('geometrychange', () => {
  const height = window.mathVirtualKeyboard.visible ? window.mathVirtualKeyboard.boundingRect.height : 0;
  document.documentElement.style.setProperty('--keyboard-height', `${height}px`);
});

renderTitle();
renderList();
renderHelp();
view.focus();

// For poking at the editor from the browser console while developing.
if (import.meta.env.DEV) Object.assign(window, { editorView: view });
