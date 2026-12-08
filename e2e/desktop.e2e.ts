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
  emit(event: string, payload?: unknown): void;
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
      const app = (kept ? JSON.parse(kept) : { files, opened, answers: [], asked: [], title: '' }) as FakeApp;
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
