import './style.css';
import type { EditorState } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';
import { Vim } from '@replit/codemirror-vim';
import {
  askToSave,
  confirmAction,
  copyText,
  desktop,
  download,
  homeFolder,
  onFilesOpened,
  onMenu,
  openFilesDialog,
  readTextFile,
  renameFile,
  REVEAL_FILE,
  revealFile,
  saveFileAs,
  setWindowTitle,
  showContextMenu,
  showError,
  TRASH,
  trashFile,
  writeTextFile,
} from './desktop';
import { createEditor, createNoteState, showSource } from './editor/editor';
import { closeActiveMath, insertDisplayMath, insertInlineMath, redrawMath } from './editor/math-widgets';
import { setVimMode } from './editor/vim';
import { renderLatex } from './math/mathfield';
import { SHORTCUT_HELP } from './math/shortcuts';
import {
  createNote,
  fileName,
  getCurrentId,
  isUnsaved,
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
import { version } from '../package.json';

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

const app = $('app');
const noteList = $<HTMLUListElement>('note-list');
const titleEl = $('note-title');
const pathEl = $('note-path');
const deleteButton = $('delete-note');
const fileInput = $<HTMLInputElement>('file-input');
const help = $<HTMLDialogElement>('help');
const settingsDialog = $<HTMLDialogElement>('settings');
const fontSizeInput = $<HTMLInputElement>('font-size');
const fontSizeValue = $<HTMLOutputElement>('font-size-value');
const alignInput = $<HTMLInputElement>('align-equals');
const fullSizeInput = $<HTMLInputElement>('full-size-fractions');
const vimInput = $<HTMLInputElement>('vim-mode');
const vimConfirm = $<HTMLDialogElement>('vim-confirm');
const renameDialog = $<HTMLDialogElement>('rename');
const renameInput = $<HTMLInputElement>('rename-name');
const renameExtension = $('rename-extension');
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

/** A new note; with `path`, the note that file is, as just read or saved. */
function addNote(content = '', path?: string): Note {
  const note = createNote(content);
  if (path !== undefined) {
    note.path = path;
    note.saved = content;
  }
  notes.push(note);
  putNote(note);
  return note;
}

/** Takes a note off the list, and opens another if it was open. */
function dropNote(note: Note): void {
  removeNote(note.id);
  states.delete(note.id);
  notes = notes.filter((n) => n !== note);
  if (note !== current) {
    renderList();
    return;
  }
  closeActiveMath();
  clearTimeout(saveTimer);
  saveTimer = undefined;
  const next = notes.length ? mostRecent(notes) : addNote();
  current = next; // so openNote doesn't save the dropped note
  setCurrentId(next.id);
  view.setState(stateFor(next));
  showSource(view, sourceShown);
  setVimMode(view, getSettings().vimMode);
  renderTitle();
  renderList();
}

/** Deletes a note, or closes it if it is a file: the file stays. */
async function closeNote(note: Note): Promise<void> {
  if (note.path === undefined) {
    if (!(await confirmAction(`Delete “${plainTitle(note.content)}”? This can't be undone.`, 'Delete'))) return;
  } else if (isUnsaved(note)) {
    const answer = await askToSave(fileName(note.path));
    if (answer === 'cancel' || (answer === 'save' && !(await saveNote(note)))) return;
  }
  if (notes.includes(note)) dropNote(note);
}

/** Moves a note's file to the Trash, asking first, and takes it off the list. */
async function trashNote(note: Note): Promise<void> {
  const { path } = note;
  if (path === undefined) return;
  const lost = isUnsaved(note) ? ' Its unsaved changes will be lost.' : '';
  if (!(await confirmAction(`Move “${fileName(path)}” to the ${TRASH}?${lost}`, `Move to ${TRASH}`))) return;
  try {
    await trashFile(path);
  } catch (error) {
    await showError(String(error));
    return;
  }
  if (notes.includes(note) && note.path === path) dropNote(note);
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

// The user's home folder, shown as ~ in a file's path (on a Mac and Linux).
let home: string | null = null;

function shownPath(path: string): string {
  return home && path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

function renderTitle(): void {
  showTitle(titleEl, noteTitle(current.content));
  const { path } = current;
  // A file's path, after its title: its folder, cut short where there isn't
  // room, then the file's name.
  const [, folder = '', name = ''] = /^(.*[\\/])?(.*)$/.exec(path === undefined ? '' : shownPath(path)) ?? [];
  pathEl.hidden = path === undefined;
  pathEl.querySelector('bdi')!.textContent = folder;
  pathEl.querySelector('.file')!.textContent = name;
  pathEl.title = path ?? '';
  document.title =
    path === undefined
      ? `${plainTitle(current.content)} – vimath`
      : `${fileName(path)}${isUnsaved(current) ? ' — Edited' : ''}`;
  setWindowTitle(document.title);
  deleteButton.textContent = path === undefined ? 'Delete' : 'Close';
  deleteButton.title = path === undefined ? 'Delete this note' : 'Close this file (it stays on the disk)';
}

function renderList(): void {
  const sorted = [...notes].sort((a, b) => b.updated - a.updated);
  noteList.replaceChildren(
    ...sorted.map((note) => {
      const item = document.createElement('li');
      item.className = note.id === current.id ? 'current' : '';
      item.classList.toggle('unsaved', isUnsaved(note));
      const title = document.createElement('span');
      title.className = 'title';
      if (note.path === undefined) {
        showTitle(title, noteTitle(note.content));
      } else {
        title.textContent = fileName(note.path);
        item.title = note.path;
      }
      const date = document.createElement('span');
      date.className = 'date';
      date.textContent = when(note.updated);
      item.append(title, date);
      item.addEventListener('click', () => openNote(note));
      item.addEventListener('contextmenu', (event) => showNoteMenu(event, note, item));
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

/** Adds copies of files as notes: those opened or dropped in a browser. */
async function importFiles(files: Iterable<File>): Promise<void> {
  let last: Note | undefined;
  for (const file of files) {
    if (!/\.(md|markdown|txt)$/i.test(file.name) && !file.type.startsWith('text/')) continue;
    last = addNote(await file.text());
  }
  if (last) openNote(last);
  renderList();
}

// In the desktop app, a note can be a file: one opened, or a note saved as
// one. Its changes are kept in the app until saved to the file, like any
// note's, so quitting loses nothing; the list and the window's title show
// which have unsaved changes.

/** Opens files as notes, or the notes they are already. */
async function openFiles(paths: string[]): Promise<void> {
  let last: Note | undefined;
  for (const path of paths) {
    const open = notes.find((n) => n.path === path);
    if (open) {
      if (await reloadFile(open)) last = open;
      continue;
    }
    try {
      last = addNote(await readTextFile(path), path);
    } catch (error) {
      await showError(String(error));
    }
  }
  if (last) openNote(last);
  renderList();
}

/**
 * Reads a file again, for changes made to it by other apps, unless the note
 * has changes of its own. Takes the note off the list if the file is gone,
 * and returns false then.
 */
async function reloadFile(note: Note): Promise<boolean> {
  if (note.path === undefined || isUnsaved(note)) return true;
  let content: string;
  try {
    content = await readTextFile(note.path);
  } catch {
    if (notes.includes(note)) dropNote(note);
    return false;
  }
  // Unless it changed while the file was read.
  if (content === note.content || isUnsaved(note) || !notes.includes(note)) return true;
  note.saved = content;
  if (note === current) {
    closeActiveMath();
    view.dispatch({
      changes: { from: 0, to: view.state.doc.length, insert: content },
      selection: { anchor: Math.min(view.state.selection.main.head, content.length) },
    });
  } else {
    note.content = content;
    note.updated = Date.now();
    states.delete(note.id);
    putNote(note);
    renderList();
  }
  return true;
}

function reloadFiles(): void {
  for (const note of [...notes]) void reloadFile(note);
}

/**
 * Saves the note to its file, or as a new file, asking where, if it isn't
 * one yet or `as` is true. Returns false if it wasn't saved.
 */
async function saveNote(note: Note, as = false): Promise<boolean> {
  const { content } = note;
  let path = note.path;
  try {
    if (path === undefined || as) {
      path = (await saveFileAs(path === undefined ? noteFileName(content) : fileName(path), content)) ?? undefined;
      if (path === undefined) return false;
    } else {
      await writeTextFile(path, content);
    }
  } catch (error) {
    await showError(String(error));
    return false;
  }
  if (!notes.includes(note)) return true;
  // A note that was that file already has just been written over.
  const replaced = notes.find((n) => n !== note && n.path === path);
  if (replaced) dropNote(replaced);
  note.path = path;
  note.saved = content;
  putNote(note);
  if (note === current) renderTitle();
  renderList();
  return true;
}

/**
 * The menu a right click on a note gives in the desktop app, in the list or
 * on the file's path above the note. `target` is marked while it is shown.
 */
function showNoteMenu(event: MouseEvent, note: Note, target: HTMLElement): void {
  if (!desktop) return; // the browser's own menu
  event.preventDefault();
  const failed = (error: unknown) => void showError(String(error));
  const withPath = (act: (path: string) => Promise<unknown>) => () => {
    if (note.path !== undefined) act(note.path).catch(failed);
  };
  const choices =
    note.path === undefined
      ? [
          { text: 'Save As…', action: () => void saveNote(note, true) },
          null,
          { text: 'Delete', action: () => void closeNote(note) },
        ]
      : [
          { text: 'Save', enabled: isUnsaved(note), action: () => void saveNote(note) },
          { text: 'Save As…', action: () => void saveNote(note, true) },
          null,
          { text: 'Rename…', action: () => askToRename(note) },
          { text: REVEAL_FILE, action: withPath(revealFile) },
          { text: 'Copy Path', action: withPath(copyText) },
          null,
          { text: 'Close', action: () => void closeNote(note) },
          { text: `Move to ${TRASH}`, action: () => void trashNote(note) },
        ];
  target.classList.add('menu-open');
  showContextMenu(choices)
    .catch(failed)
    .finally(() => target.classList.remove('menu-open'));
}

// Renaming a file: its name is asked for without its extension, which stays.

let renaming: Note | undefined;

function askToRename(note: Note): void {
  if (note.path === undefined || !notes.includes(note)) return;
  const name = fileName(note.path);
  const dot = name.lastIndexOf('.');
  renaming = note;
  renameInput.value = dot > 0 ? name.slice(0, dot) : name;
  renameExtension.textContent = dot > 0 ? name.slice(dot) : '';
  renameDialog.returnValue = '';
  renameDialog.showModal();
  renameInput.select();
}

renameDialog.addEventListener('close', () => {
  const note = renaming;
  renaming = undefined;
  const base = renameInput.value.trim();
  const name = base + renameExtension.textContent;
  if (renameDialog.returnValue !== 'rename' || !note?.path || !base || name === fileName(note.path)) return;
  void renameNote(note, note.path, name);
});

async function renameNote(note: Note, from: string, name: string): Promise<void> {
  let path: string;
  try {
    path = await renameFile(from, name);
  } catch (error) {
    await showError(String(error));
    return;
  }
  if (!notes.includes(note) || note.path !== from) return;
  note.path = path;
  putNote(note);
  if (note === current) renderTitle();
  renderList();
}

/** The File menu's items, and their shortcuts, in the desktop app. */
function runFileCommand(id: string): void {
  if (id === 'new') openNote(addNote());
  else if (id === 'open') void openFilesDialog().then(openFiles);
  else if (id === 'save') void saveNote(current);
  else if (id === 'save-as') void saveNote(current, true);
}

// ---------------------------------------------------------------------------
// Wiring

// The list of notes. ☰ and ⌘\ hide it, for more room for the note, or show
// it again (kept for next time). On a small screen, it is hidden anyway, and
// they slide it over the note instead.
const smallScreen = window.matchMedia('(max-width: 760px)');
const sidebarButton = $('toggle-sidebar');

function sidebarShown(): boolean {
  return smallScreen.matches ? app.classList.contains('sidebar-open') : !getSettings().sidebarHidden;
}

function renderSidebarButton(): void {
  const shown = sidebarShown();
  sidebarButton.title = `${shown ? 'Hide' : 'Show'} the notes (⌘\\)`;
  sidebarButton.setAttribute('aria-expanded', String(shown));
}

function setSidebarOpen(open: boolean): void {
  app.classList.toggle('sidebar-open', open);
  scrim.hidden = !open;
  renderSidebarButton();
}

function closeSidebar(): void {
  setSidebarOpen(false);
}

function toggleSidebar(): void {
  if (smallScreen.matches) setSidebarOpen(!sidebarShown());
  else updateSettings({ sidebarHidden: sidebarShown() });
}

// On a big screen, the note keeps its cursor (as with the formula buttons).
sidebarButton.addEventListener('mousedown', (event) => {
  if (!smallScreen.matches) event.preventDefault();
});
sidebarButton.addEventListener('click', toggleSidebar);
smallScreen.addEventListener('change', closeSidebar);
scrim.addEventListener('click', closeSidebar);
// ⌘\ (Ctrl+\) from anywhere, also while editing a formula. The key is
// told by where it is too, for keyboards where it types another character.
document.addEventListener(
  'keydown',
  (event) => {
    if (event.key !== '\\' && event.code !== 'Backslash') return;
    if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
    event.preventDefault();
    event.stopPropagation();
    toggleSidebar();
  },
  { capture: true },
);
pathEl.addEventListener('contextmenu', (event) => showNoteMenu(event, current, pathEl));
$('new-note').addEventListener('click', () => openNote(addNote()));
$('open-file').addEventListener('click', () => (desktop ? runFileCommand('open') : fileInput.click()));
fileInput.addEventListener('change', () => {
  if (fileInput.files) void importFiles(fileInput.files);
  fileInput.value = '';
});
$('download').addEventListener('click', () =>
  desktop ? runFileCommand('save') : download(noteFileName(current.content), current.content),
);
if (desktop) {
  $('download').textContent = 'Save';
  $('download').title = 'Save to its file, or as a file (⌘S)';
}
deleteButton.addEventListener('click', () => void closeNote(current));
$('show-help').addEventListener('click', () => help.showModal());
$('show-settings').addEventListener('click', () => settingsDialog.showModal());
for (const dialog of [help, settingsDialog, vimConfirm, renameDialog]) {
  dialog.querySelector('.close-dialog')?.addEventListener('click', () => dialog.close());
  // A click on the dimmed page around the dialog closes it.
  dialog.addEventListener('click', (event) => {
    if (event.target === dialog) dialog.close();
  });
}

// ---------------------------------------------------------------------------
// Settings

function showSettings(): void {
  const { fontSize, alignAtEquals, fullSizeFractions, vimMode, sidebarHidden } = getSettings();
  document.documentElement.style.setProperty('--note-font-size', `${fontSize}px`);
  app.classList.toggle('sidebar-hidden', sidebarHidden);
  renderSidebarButton();
  fontSizeInput.value = String(fontSize);
  fontSizeValue.textContent = `${fontSize} px`;
  alignInput.checked = alignAtEquals;
  fullSizeInput.checked = fullSizeFractions;
  vimInput.checked = vimMode;
  $('vim-help').hidden = !vimMode;
}

// The version released, as package.json has it (see "Releasing a version"
// in the README); the desktop app's is the same.
$('version').textContent = `vimath ${version}`;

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

// The desktop app's File menu: ⌘S saves, ⇧⌘S saves as, ⌘O opens and ⌘N
// makes a new note (Ctrl on Windows and Linux), also while editing a
// formula. On a Mac, the page has these keys before the menu does.
const FILE_SHORTCUTS: Record<string, string | undefined> = { s: 'save', 'shift+s': 'save-as', o: 'open', n: 'new' };
if (desktop) {
  const mac = navigator.userAgent.includes('Mac');
  document.addEventListener(
    'keydown',
    (event) => {
      if (event.altKey || (mac ? !event.metaKey || event.ctrlKey : !event.ctrlKey || event.metaKey)) return;
      const command = FILE_SHORTCUTS[`${event.shiftKey ? 'shift+' : ''}${event.key.toLowerCase()}`];
      if (!command) return;
      event.preventDefault();
      event.stopPropagation();
      runFileCommand(command);
    },
    { capture: true },
  );
  onMenu(runFileCommand);
}
// Vim's :w saves too. In a browser, a note is saved as it changes anyway.
Vim.defineEx('write', 'w', () => (desktop ? runFileCommand('save') : saveNow()));

// Dropping Markdown files on the page adds copies of them as notes. (In the
// desktop app, the page can't tell where a dropped file is, to open it.)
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

if (desktop) {
  $('file-help').hidden = false;
  void homeFolder().then((folder) => {
    home = folder?.replace(/[\\/]+$/, '') || null;
    renderTitle();
  });
  void onFilesOpened((paths) => void openFiles(paths));
  // Files changed by other apps since the app last read them.
  reloadFiles();
  window.addEventListener('focus', reloadFiles);
}

// For poking at the editor from the browser console while developing.
if (import.meta.env.DEV) Object.assign(window, { editorView: view });
