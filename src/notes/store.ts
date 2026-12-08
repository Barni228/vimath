// Notes are kept in the browser's local storage, one entry for the list and
// one for which note was open. Every write re-reads the list first, so two
// open tabs only overwrite each other when editing the same note.

export interface Note {
  id: string;
  content: string;
  created: number;
  updated: number;
  /** In the desktop app, the file the note is, if it is one. */
  path?: string;
  /** For a file, its content as last opened or saved, to tell unsaved changes. */
  saved?: string;
}

const NOTES_KEY = 'vimath/notes';
const CURRENT_KEY = 'vimath/current';

function isNote(value: unknown): value is Note {
  const note = value as Note;
  return (
    typeof note === 'object' &&
    note !== null &&
    typeof note.id === 'string' &&
    typeof note.content === 'string' &&
    typeof note.created === 'number' &&
    typeof note.updated === 'number' &&
    (note.path === undefined || typeof note.path === 'string') &&
    (note.saved === undefined || typeof note.saved === 'string')
  );
}

export function loadNotes(): Note[] {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(NOTES_KEY) ?? '[]');
    return Array.isArray(parsed) ? parsed.filter(isNote) : [];
  } catch {
    return [];
  }
}

function writeNotes(notes: Note[]): boolean {
  try {
    localStorage.setItem(NOTES_KEY, JSON.stringify(notes));
    return true;
  } catch {
    return false; // storage full or blocked
  }
}

/** Saves one note, adding it if new. Returns false if it could not be saved. */
export function putNote(note: Note): boolean {
  const notes = loadNotes();
  const index = notes.findIndex((n) => n.id === note.id);
  if (index >= 0) notes[index] = note;
  else notes.push(note);
  return writeNotes(notes);
}

export function removeNote(id: string): void {
  writeNotes(loadNotes().filter((n) => n.id !== id));
}

export function createNote(content = ''): Note {
  const now = Date.now();
  const id = crypto.randomUUID?.() ?? `${now}-${Math.random().toString(36).slice(2)}`;
  return { id, content, created: now, updated: now };
}

export function getCurrentId(): string | null {
  try {
    return localStorage.getItem(CURRENT_KEY);
  } catch {
    return null;
  }
}

export function setCurrentId(id: string): void {
  try {
    localStorage.setItem(CURRENT_KEY, id);
  } catch {
    // not remembered; harmless
  }
}

/**
 * The note's first line of text, without Markdown marks. Formulas on lines of
 * their own are skipped; `$...$` formulas in the line are kept, so they can be
 * shown typeset.
 */
export function noteTitle(content: string): string {
  let inFormula = false;
  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (inFormula) {
      if (trimmed.endsWith('$$')) inFormula = false;
      continue;
    }
    if (trimmed.startsWith('$$')) {
      inFormula = trimmed.length < 4 || !trimmed.endsWith('$$');
      continue;
    }
    const text = line
      .replace(/^\s*(#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/, '')
      .split(/(\$[^$]+\$)/)
      .map((part, i) => (i % 2 ? part : part.replace(/[*_`~]/g, '')))
      .join('')
      .trim();
    if (text) return text;
  }
  return 'Untitled';
}

/** The title as plain text, formulas as their LaTeX, at most `max` long. */
export function plainTitle(content: string, max = 60): string {
  const text = noteTitle(content).replace(/\$/g, '');
  return text.length > max ? `${text.slice(0, max - 3)}...` : text;
}

/** A file name for downloading the note. */
export function noteFileName(content: string): string {
  const title = plainTitle(content)
    .replace(/\.\.\.$/, '')
    .replace(/[\\/:*?"<>|]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return `${title || 'Untitled'}.md`;
}

/** The name of the file at `path`, as `limits.md`. */
export function fileName(path: string): string {
  return path.split(/[\\/]/).pop() || path;
}

/** Whether the note is a file with changes not saved to it. */
export function isUnsaved(note: Note): boolean {
  return note.path !== undefined && note.content !== note.saved;
}
