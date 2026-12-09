import type { Page } from '@playwright/test';
import { expect, noteText, press, test } from './helpers';
import type { Note } from '../src/notes/store';

// The desktop app's files. The page runs as in the app, with a stand-in for
// the app's side (src-tauri/): a disk of its own, and dialogs that answer as
// the test tells them to. It keeps its disk when the page reloads, as when
// the app is started again.

interface FakeApp {
  files: Record<string, string>;
  /** Files the system asks the app to open. */
  opened: string[];
  /** What the next dialogs answer: a path, paths, or a button's label. */
  answers: unknown[];
  /** The dialogs shown. */
  asked: string[];
  title: string;
  /** The last right-click menu shown: `—` a line, `(Save)` an item that is off. */
  menu: string[];
  /** Files shown in Finder or Explorer. */
  revealed: string[];
  /** Files moved to the Trash. */
  trashed: string[];
  clipboard: string;
  emit(event: string, payload?: unknown): void;
  /** Chooses an item of the right-click menu shown. */
  choose(text: string): void;
}

interface FakeMenuItem {
  text?: string;
  enabled?: boolean;
  item?: string;
  handler?: { id: number };
}

declare global {
  interface Window {
    fakeApp: FakeApp;
  }
}

interface Start {
  files?: Record<string, string>;
  opened?: string[];
  notes?: Partial<Note>[];
  vimMode?: boolean;
}

async function startApp(page: Page, { files = {}, opened = [], notes = [], vimMode = false }: Start): Promise<void> {
  await page.addInitScript(
    ([files, opened, notes, vimMode]) => {
      const kept = sessionStorage.getItem('fake-app');
      const app = (
        kept ? JSON.parse(kept) : { files, opened, answers: [], asked: [], title: '', menu: [], revealed: [], trashed: [], clipboard: '' }
      ) as FakeApp;
      if (!kept) {
        localStorage.clear();
        const now = Date.now();
        const full = notes.map((note, i) => ({ id: `note${i}`, content: '', created: now, updated: now - i, ...note }));
        localStorage.setItem('vimath/notes', JSON.stringify(full));
        localStorage.setItem('vimath/settings', JSON.stringify({ vimMode }));
      }
      window.addEventListener('pagehide', () =>
        sessionStorage.setItem('fake-app', JSON.stringify({ ...app, opened: [], answers: [] })),
      );

      const callbacks = new Map<number, (event: unknown) => void>();
      const listeners: Record<string, number[]> = {};
      let nextId = 1;
      app.emit = (event, payload) => {
        for (const id of listeners[event] ?? []) callbacks.get(id)?.({ event, id, payload });
      };
      const menus = new Map<number, FakeMenuItem[]>();
      let shownMenu: FakeMenuItem[] = [];
      app.choose = (text) => {
        const item = shownMenu.find((i) => i.text === text && i.enabled !== false);
        if (!item?.handler) throw new Error(`No ${text} in the menu`);
        callbacks.get(item.handler.id)?.({ index: 0, message: text });
      };
      window.fakeApp = app;

      const commands: Record<string, (args: Record<string, string>) => unknown> = {
        'plugin:event|listen': ({ event, handler }) => {
          (listeners[event] ??= []).push(Number(handler));
          return handler;
        },
        'plugin:window|set_title': ({ value }) => {
          app.title = value;
          return null;
        },
        take_opened_files: () => app.opened.splice(0),
        read_text_file: ({ path }) => {
          if (!(path in app.files)) throw new Error(`Couldn't open ${path}`);
          return app.files[path];
        },
        write_text_file: ({ path, content }) => {
          app.files[path] = content;
          return null;
        },
        save_file_as: ({ fileName, content }) => {
          app.asked.push(`save as ${fileName}`);
          const path = (app.answers.shift() as string | undefined) ?? null;
          if (path) app.files[path] = content;
          return path;
        },
        open_files_dialog: () => {
          app.asked.push('open');
          return app.answers.shift() ?? [];
        },
        'plugin:dialog|message': ({ title, message }) => {
          app.asked.push(title ?? message);
          return app.answers.shift() ?? 'Cancel';
        },
        rename_file: ({ path, name }) => {
          const to = path.replace(/[^/]*$/, name);
          if (to in app.files) throw new Error(`There is already a file named “${name}” in that folder`);
          app.files[to] = app.files[path];
          delete app.files[path];
          return to;
        },
        trash_file: ({ path }) => {
          if (!(path in app.files)) throw new Error(`Couldn't move ${path} to the Trash`);
          delete app.files[path];
          app.trashed.push(path);
          return null;
        },
        reveal_file: ({ path }) => {
          app.revealed.push(path);
          return null;
        },
        copy_text: ({ text }) => {
          app.clipboard = text;
          return null;
        },
        'plugin:path|resolve_directory': () => '/home/me',
        'plugin:menu|new': (args) => {
          const rid = nextId++;
          menus.set(rid, (args.options as unknown as { items: FakeMenuItem[] }).items);
          return [rid, `menu${rid}`];
        },
        'plugin:menu|popup': (args) => {
          shownMenu = menus.get(Number(args.rid)) ?? [];
          app.menu = shownMenu.map((i) => (i.item ? '—' : i.enabled === false ? `(${i.text})` : i.text!));
          return null;
        },
        'plugin:resources|close': () => null,
      };
      Object.assign(window, {
        isTauri: true,
        __TAURI_INTERNALS__: {
          metadata: { currentWindow: { label: 'main' }, currentWebview: { windowLabel: 'main', label: 'main' } },
          transformCallback(callback: (event: unknown) => void) {
            callbacks.set(nextId, callback);
            return nextId++;
          },
          async invoke(command: string, args: Record<string, string>) {
            if (!(command in commands)) throw new Error(`No command ${command}`);
            return commands[command](args);
          },
        },
      });
    },
    [files, opened, notes, vimMode] as const,
  );
  await page.goto('/');
  await page.waitForFunction(() => window.editorView !== undefined);
}

const fakeApp = (page: Page) => page.evaluate(() => window.fakeApp);
const answer = (page: Page, ...answers: unknown[]) =>
  page.evaluate((answers) => window.fakeApp.answers.push(...answers), answers);
const listed = (page: Page) => page.locator('#note-list .title');

async function typeAtEnd(page: Page, text: string): Promise<void> {
  await page.evaluate(() => {
    const view = window.editorView;
    view.dispatch({ selection: { anchor: view.state.doc.length } });
    view.focus();
  });
  await page.keyboard.type(text);
}

async function expectTitle(page: Page, title: string): Promise<void> {
  await expect.poll(async () => (await fakeApp(page)).title).toBe(title);
}

const LIMITS = '/notes/limits.md';

test('opens a file the system gives it, as a note of its own', async ({ page }) => {
  await startApp(page, { files: { [LIMITS]: '# Limits\n' }, opened: [LIMITS], notes: [{ content: 'Other' }] });
  await expect.poll(() => noteText(page)).toBe('# Limits\n');
  await expect(listed(page)).toHaveText(['limits.md', 'Other']);
  await expectTitle(page, 'limits.md');
  await expect(page.locator('#download')).toHaveText('Save');
  await expect(page.locator('#delete-note')).toHaveText('Close');
});

test('opening a file that is open already goes to its note', async ({ page }) => {
  await startApp(page, { files: { [LIMITS]: '# Limits\n' }, notes: [{ content: 'Other' }, { path: LIMITS, saved: '# Limits\n', content: '# Limits\n' }] });
  await page.evaluate((path) => {
    window.fakeApp.opened.push(path);
    window.fakeApp.emit('files-opened');
  }, LIMITS);
  await expect.poll(() => noteText(page)).toBe('# Limits\n');
  await expect(listed(page)).toHaveText(['Other', 'limits.md']);
});

test.describe('saving', () => {
  const start = (page: Page, vimMode = false) =>
    startApp(page, { files: { [LIMITS]: '# Limits\n' }, notes: [{ path: LIMITS, saved: '# Limits\n', content: '# Limits\n' }], vimMode });

  test('changes are unsaved until saved to the file', async ({ page }) => {
    await start(page);
    await typeAtEnd(page, 'More');
    await expectTitle(page, 'limits.md — Edited');
    await expect(page.locator('#note-list li.unsaved')).toHaveCount(1);
    expect((await fakeApp(page)).files[LIMITS]).toBe('# Limits\n');

    await page.keyboard.press('ControlOrMeta+s');
    await expectTitle(page, 'limits.md');
    await expect(page.locator('#note-list li.unsaved')).toHaveCount(0);
    expect((await fakeApp(page)).files[LIMITS]).toBe('# Limits\nMore');
    expect((await fakeApp(page)).asked).toEqual([]);
  });

  test('with :w in vim mode', async ({ page }) => {
    await start(page, true);
    await press(page, 'A, more<Esc>:w<CR>');
    await expect.poll(async () => (await fakeApp(page)).files[LIMITS]).toBe('# Limits, more\n');
    await expectTitle(page, 'limits.md');
  });

  test('as another file, from the File menu', async ({ page }) => {
    await start(page);
    await typeAtEnd(page, 'More');
    await answer(page, '/notes/limits 2.md');
    await page.evaluate(() => window.fakeApp.emit('menu', 'save-as'));
    await expectTitle(page, 'limits 2.md');
    const app = await fakeApp(page);
    expect(app.asked).toEqual(['save as limits.md']);
    expect(app.files).toEqual({ [LIMITS]: '# Limits\n', '/notes/limits 2.md': '# Limits\nMore' });
    await expect(listed(page)).toHaveText(['limits 2.md']);
  });

  test('a note that is no file asks where, and is that file then', async ({ page }) => {
    await startApp(page, { notes: [{ content: '# Derivatives\n' }] });
    await expect(page.locator('#delete-note')).toHaveText('Delete');
    await answer(page, '/notes/Derivatives.md');
    await page.locator('#download').click();
    await expectTitle(page, 'Derivatives.md');
    const app = await fakeApp(page);
    expect(app.asked).toEqual(['save as Derivatives.md']);
    expect(app.files['/notes/Derivatives.md']).toBe('# Derivatives\n');
    await expect(page.locator('#delete-note')).toHaveText('Close');
  });

  test('not at all if the save dialog is cancelled', async ({ page }) => {
    await startApp(page, { notes: [{ content: '# Derivatives\n' }] });
    await page.keyboard.press('ControlOrMeta+s');
    await expect.poll(async () => (await fakeApp(page)).asked).toEqual(['save as Derivatives.md']);
    await expect(listed(page)).toHaveText(['Derivatives']);
    await expect(page.locator('#delete-note')).toHaveText('Delete');
  });

  test('unsaved changes are still there when the app starts again', async ({ page }) => {
    await start(page);
    await typeAtEnd(page, 'More');
    await expectTitle(page, 'limits.md — Edited');
    await page.reload();
    await page.waitForFunction(() => window.editorView !== undefined);
    await expect.poll(() => noteText(page)).toBe('# Limits\nMore');
    await expect(page.locator('#note-list li.unsaved')).toHaveCount(1);
    expect((await fakeApp(page)).files[LIMITS]).toBe('# Limits\n');
  });
});

test.describe('closing a file', () => {
  const start = (page: Page) =>
    startApp(page, {
      files: { [LIMITS]: '# Limits\n' },
      notes: [{ path: LIMITS, saved: '# Limits\n', content: '# Limits\n' }, { content: 'Other' }],
    });

  test('leaves the file on the disk, and asks nothing if it is saved', async ({ page }) => {
    await start(page);
    await page.locator('#delete-note').click();
    await expect(listed(page)).toHaveText(['Other']);
    const app = await fakeApp(page);
    expect(app.asked).toEqual([]);
    expect(app.files[LIMITS]).toBe('# Limits\n');
  });

  for (const [button, kept, onDisk] of [
    ['Cancel', true, '# Limits\n'],
    ["Don't Save", false, '# Limits\n'],
    ['Save', false, '# Limits\nMore'],
  ] as const) {
    test(`with unsaved changes asks first: ${button}`, async ({ page }) => {
      await start(page);
      await typeAtEnd(page, 'More');
      await answer(page, button);
      await page.locator('#delete-note').click();
      await expect.poll(async () => (await fakeApp(page)).asked).toEqual([
        'Do you want to save the changes you made to “limits.md”?',
      ]);
      await expect(listed(page)).toHaveText(kept ? ['limits.md', 'Other'] : ['Other']);
      expect((await fakeApp(page)).files[LIMITS]).toBe(onDisk);
    });
  }
});

test('deleting a note that is no file asks with the app’s dialog', async ({ page }) => {
  await startApp(page, { notes: [{ content: 'First' }, { content: 'Second' }] });
  await answer(page, 'Delete');
  await page.locator('#delete-note').click();
  await expect(listed(page)).toHaveText(['Second']);
  expect((await fakeApp(page)).asked).toEqual(['Delete “First”? This can\'t be undone.']);
});

test.describe('a file changed by another app', () => {
  const start = (page: Page) =>
    startApp(page, {
      files: { [LIMITS]: '# Limits\n' },
      notes: [{ path: LIMITS, saved: '# Limits\n', content: '# Limits\n' }, { content: 'Other' }],
    });
  const changeOnDisk = (page: Page, content: string | undefined) =>
    page.evaluate(
      ([path, content]) => {
        if (content === undefined) delete window.fakeApp.files[path];
        else window.fakeApp.files[path] = content;
        window.dispatchEvent(new Event('focus'));
      },
      [LIMITS, content] as const,
    );

  test('is read again when the app comes back to the front', async ({ page }) => {
    await start(page);
    await changeOnDisk(page, '# Limits, changed\n');
    await expect.poll(() => noteText(page)).toBe('# Limits, changed\n');
    await expect(page.locator('#note-list li.unsaved')).toHaveCount(0);
    await expectTitle(page, 'limits.md');
  });

  test('is not read again over unsaved changes', async ({ page }) => {
    await start(page);
    await typeAtEnd(page, 'More');
    await changeOnDisk(page, '# Limits, changed\n');
    await page.waitForTimeout(200);
    expect(await noteText(page)).toBe('# Limits\nMore');
  });

  test('leaves the list when it is gone', async ({ page }) => {
    await start(page);
    await changeOnDisk(page, undefined);
    await expect(listed(page)).toHaveText(['Other']);
  });
});

test('opens files from the Open dialog', async ({ page }) => {
  await startApp(page, { files: { [LIMITS]: '# Limits\n', '/notes/sums.md': '# Sums\n' }, notes: [{ content: 'Other' }] });
  await answer(page, [LIMITS, '/notes/sums.md']);
  await page.keyboard.press('ControlOrMeta+o');
  await expect.poll(() => noteText(page)).toBe('# Sums\n');
  await expect(listed(page)).toHaveCount(3);
  expect((await fakeApp(page)).asked).toEqual(['open']);
});

test.describe('right-click menu', () => {
  const SUMS = '/notes/sums.md';
  const start = (page: Page) =>
    startApp(page, {
      files: { [LIMITS]: '# Limits\n', [SUMS]: '# Sums\n' },
      notes: [
        { path: LIMITS, saved: '# Limits\n', content: '# Limits\n' },
        { path: SUMS, saved: '# Sums\n', content: '# Sums\n' },
        { content: 'Other' },
      ],
    });
  const rightClick = (page: Page, name: string) => listed(page).getByText(name, { exact: true }).click({ button: 'right' });
  const choose = (page: Page, text: string) => page.evaluate((text) => window.fakeApp.choose(text), text);
  // Its name on the system the test runs on, as the page tells it.
  const reveal = { darwin: 'Reveal in Finder', win32: 'Show in Explorer' }[process.platform as string] ?? 'Show in Folder';
  const trash = process.platform === 'win32' ? 'Move to Recycle Bin' : 'Move to Trash';

  test('of a file', async ({ page }) => {
    await start(page);
    await rightClick(page, 'sums.md');
    await expect.poll(async () => (await fakeApp(page)).menu).toEqual([
      '(Save)',
      'Save As…',
      '—',
      'Rename…',
      reveal,
      'Copy Path',
      '—',
      'Close',
      trash,
    ]);
  });

  test('of a note that is no file', async ({ page }) => {
    await start(page);
    await rightClick(page, 'Other');
    await expect.poll(async () => (await fakeApp(page)).menu).toEqual(['Save As…', '—', 'Delete']);
  });

  test('closes the file right-clicked, not the one open', async ({ page }) => {
    await start(page);
    await rightClick(page, 'sums.md');
    await choose(page, 'Close');
    await expect(listed(page)).toHaveText(['limits.md', 'Other']);
    expect(await noteText(page)).toBe('# Limits\n');
    expect((await fakeApp(page)).files[SUMS]).toBe('# Sums\n');
  });

  test('saves unsaved changes', async ({ page }) => {
    await start(page);
    await typeAtEnd(page, 'More');
    await rightClick(page, 'limits.md');
    await expect.poll(async () => (await fakeApp(page)).menu[0]).toBe('Save');
    await choose(page, 'Save');
    await expect.poll(async () => (await fakeApp(page)).files[LIMITS]).toBe('# Limits\nMore');
    await expectTitle(page, 'limits.md');
  });

  test('copies the path, and shows the file in Finder or Explorer', async ({ page }) => {
    await start(page);
    await rightClick(page, 'sums.md');
    await choose(page, 'Copy Path');
    await expect.poll(async () => (await fakeApp(page)).clipboard).toBe(SUMS);
    await choose(page, reveal);
    await expect.poll(async () => (await fakeApp(page)).revealed).toEqual([SUMS]);
  });

  test('moves the file to the Trash, asking first', async ({ page }) => {
    await start(page);
    await answer(page, trash);
    await rightClick(page, 'sums.md');
    await choose(page, trash);
    await expect(listed(page)).toHaveText(['limits.md', 'Other']);
    const app = await fakeApp(page);
    expect(app.asked).toEqual([`${trash.replace('Move to', 'Move “sums.md” to the')}?`]);
    expect(app.trashed).toEqual([SUMS]);
    expect(app.files).toEqual({ [LIMITS]: '# Limits\n' });
  });

  test('not after Cancel; the question says unsaved changes would be lost', async ({ page }) => {
    await start(page);
    await typeAtEnd(page, 'More');
    await answer(page, 'Cancel');
    await rightClick(page, 'limits.md');
    await choose(page, trash);
    await expect.poll(async () => (await fakeApp(page)).asked).toEqual([
      `${trash.replace('Move to', 'Move “limits.md” to the')}? Its unsaved changes will be lost.`,
    ]);
    await page.waitForTimeout(100);
    await expect(listed(page)).toHaveText(['limits.md', 'sums.md', 'Other']);
    expect(await noteText(page)).toBe('# Limits\nMore');
    expect((await fakeApp(page)).trashed).toEqual([]);
  });

  test('marks the note while it is shown', async ({ page }) => {
    await start(page);
    // A menu that stays open, as it does on a Mac until an item is chosen.
    await page.evaluate(() => {
      const internals = (window as unknown as { __TAURI_INTERNALS__: { invoke: (c: string, a: unknown) => unknown } })
        .__TAURI_INTERNALS__;
      const invoke = internals.invoke;
      internals.invoke = (command, args) => (command === 'plugin:menu|popup' ? new Promise(() => {}) : invoke(command, args));
    });
    await rightClick(page, 'sums.md');
    await expect(page.locator('#note-list li.menu-open')).toHaveText(/sums\.md/);
  });

  test('of the path above the note, for the file open', async ({ page }) => {
    await start(page);
    await page.locator('#note-path').click({ button: 'right' });
    await expect.poll(async () => (await fakeApp(page)).menu).toContain('Copy Path');
    await choose(page, 'Copy Path');
    await expect.poll(async () => (await fakeApp(page)).clipboard).toBe(LIMITS);
  });

  test.describe('renaming the file', () => {
    const dialog = (page: Page) => page.locator('#rename');

    test('keeps its extension', async ({ page }) => {
      await start(page);
      await rightClick(page, 'limits.md');
      await choose(page, 'Rename…');
      await expect(dialog(page)).toBeVisible();
      await expect(page.locator('#rename-name')).toHaveValue('limits');
      await expect(page.locator('#rename-extension')).toHaveText('.md');
      // The name is selected, so typing replaces it.
      await page.keyboard.type('Limits of functions');
      await page.keyboard.press('Enter');
      await expect(dialog(page)).toBeHidden();
      await expectTitle(page, 'Limits of functions.md');
      await expect(listed(page)).toHaveText(['Limits of functions.md', 'sums.md', 'Other']);
      await expect(page.locator('#note-path')).toHaveText('/notes/Limits of functions.md');
      const app = await fakeApp(page);
      expect(Object.keys(app.files).sort()).toEqual(['/notes/Limits of functions.md', SUMS]);

      // and stays the file after that
      await typeAtEnd(page, 'More');
      await page.keyboard.press('ControlOrMeta+s');
      await expect.poll(async () => (await fakeApp(page)).files['/notes/Limits of functions.md']).toBe('# Limits\nMore');
    });

    test('not over another file', async ({ page }) => {
      await start(page);
      await rightClick(page, 'limits.md');
      await choose(page, 'Rename…');
      await page.keyboard.type('sums');
      await page.keyboard.press('Enter');
      await expect.poll(async () => (await fakeApp(page)).asked).toEqual([
        'Error: There is already a file named “sums.md” in that folder',
      ]);
      await expect(listed(page)).toHaveText(['limits.md', 'sums.md', 'Other']);
      expect((await fakeApp(page)).files).toEqual({ [LIMITS]: '# Limits\n', [SUMS]: '# Sums\n' });
    });

    for (const [name, cancel] of [
      ['Esc', (page: Page) => page.keyboard.press('Escape')],
      ['Cancel', (page: Page) => page.getByRole('button', { name: 'Cancel' }).click()],
    ] as const) {
      test(`not after ${name}`, async ({ page }) => {
        await start(page);
        await rightClick(page, 'limits.md');
        await choose(page, 'Rename…');
        await page.keyboard.type('Other name');
        await cancel(page);
        await expect(dialog(page)).toBeHidden();
        await page.waitForTimeout(100);
        await expect(listed(page)).toHaveText(['limits.md', 'sums.md', 'Other']);
        expect(Object.keys((await fakeApp(page)).files).sort()).toEqual([LIMITS, SUMS]);
      });
    }
  });
});

test('shows the path of the file open, from the home folder as ~', async ({ page }) => {
  const path = '/home/me/notes/limits.md';
  await startApp(page, {
    files: { [path]: '# Limits\n' },
    notes: [{ path, saved: '# Limits\n', content: '# Limits\n' }, { content: 'Other' }],
  });
  const shown = page.locator('#note-path');
  await expect(shown).toHaveText('~/notes/limits.md');
  await expect(shown).toHaveAttribute('title', path);
  await listed(page).getByText('Other').click();
  await expect(shown).toBeHidden();
});
