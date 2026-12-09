// The desktop app (src-tauri/) runs this same page in a window of its own,
// where a note can be a Markdown file. There, a few things go through the
// system instead of the browser: files, asking before deleting or closing a
// note, the window's title, the File menu and right-click menus.

import { invoke, isTauri } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';
import { Menu } from '@tauri-apps/api/menu';
import { homeDir } from '@tauri-apps/api/path';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { confirm as confirmDialog, message } from '@tauri-apps/plugin-dialog';

/** True in the desktop app, false in a browser. */
export const desktop = isTauri();

/** Downloads `content` as a file named `fileName`, in a browser. */
export function download(fileName: string, content: string): void {
  const link = document.createElement('a');
  link.href = URL.createObjectURL(new Blob([content], { type: 'text/markdown' }));
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

/** Asks before doing something that can't be undone. */
export async function confirmAction(question: string, action: string): Promise<boolean> {
  if (!desktop) return confirm(question);
  return confirmDialog(question, { kind: 'warning', okLabel: action, cancelLabel: 'Cancel' });
}

let windowTitle = '';

/** Shows `title` as the window's title (a browser does that by itself). */
export function setWindowTitle(title: string): void {
  if (!desktop || title === windowTitle) return;
  windowTitle = title;
  void getCurrentWindow().setTitle(title);
}

// ---------------------------------------------------------------------------
// The desktop app only

/** Asks which files to open, and gives their paths. */
export const openFilesDialog = () => invoke<string[]>('open_files_dialog');

export const readTextFile = (path: string) => invoke<string>('read_text_file', { path });

export const writeTextFile = (path: string, content: string) => invoke<void>('write_text_file', { path, content });

/** Asks where to save, then saves there. Gives the file's path, or null if cancelled. */
export const saveFileAs = (fileName: string, content: string) =>
  invoke<string | null>('save_file_as', { fileName, content });

/** Renames a file to `name`, in its folder, and gives its new path. */
export const renameFile = (path: string, name: string) => invoke<string>('rename_file', { path, name });

/** Shows the file in Finder or Explorer. */
export const revealFile = (path: string) => invoke<void>('reveal_file', { path });

/** Moves the file to the Trash, or the Recycle Bin. */
export const trashFile = (path: string) => invoke<void>('trash_file', { path });

/** What the Trash is called on this system. */
export const TRASH = navigator.userAgent.includes('Windows') ? 'Recycle Bin' : 'Trash';

export const copyText = (text: string) => invoke<void>('copy_text', { text });

/** What showing a file in Finder or Explorer is called on this system. */
export const REVEAL_FILE = navigator.userAgent.includes('Mac')
  ? 'Reveal in Finder'
  : navigator.userAgent.includes('Windows')
    ? 'Show in Explorer'
    : 'Show in Folder';

/** The user's home folder, or null if it can't be told. */
export async function homeFolder(): Promise<string | null> {
  try {
    return await homeDir();
  } catch {
    return null;
  }
}

/** An item of a right-click menu; null is a line between items. */
export type MenuChoice = { text: string; action: () => void; enabled?: boolean } | null;

let lastMenu: Menu | undefined;

/**
 * Shows a menu of `choices` at the mouse, as a right click does. Resolves
 * once it is closed (on Linux, once it is shown).
 */
export async function showContextMenu(choices: MenuChoice[]): Promise<void> {
  void lastMenu?.close();
  lastMenu = await Menu.new({
    items: choices.map((choice) =>
      choice ? { text: choice.text, enabled: choice.enabled ?? true, action: choice.action } : { item: 'Separator' },
    ),
  });
  await lastMenu.popup();
}

/**
 * Calls `open` with the files the system asks the app to open: from Finder or
 * Explorer, dropped on the app's icon, or given on the command line.
 */
export async function onFilesOpened(open: (paths: string[]) => void): Promise<void> {
  const take = async () => {
    const paths = await invoke<string[]>('take_opened_files');
    if (paths.length) open(paths);
  };
  await listen('files-opened', () => void take());
  await take(); // those given as the app started
}

/** Calls `choose` with the id of each File menu item chosen (on a Mac). */
export function onMenu(choose: (id: string) => void): void {
  void listen<string>('menu', (event) => choose(event.payload));
}

/** Asks whether to save a file's changes before closing it. */
export async function askToSave(name: string): Promise<'save' | 'discard' | 'cancel'> {
  const answer = await message("Your changes will be lost if you don't save them.", {
    title: `Do you want to save the changes you made to “${name}”?`,
    kind: 'warning',
    buttons: { yes: 'Save', no: "Don't Save", cancel: 'Cancel' },
  });
  return answer === 'Save' ? 'save' : answer === "Don't Save" ? 'discard' : 'cancel';
}

export async function showError(text: string): Promise<void> {
  await message(text, { kind: 'error' });
}
