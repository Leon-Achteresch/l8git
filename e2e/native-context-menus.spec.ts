import { expect, test, type Locator, type Page } from '@playwright/test';

type NativeItem = {
  text?: string;
  item?: unknown;
  id?: string;
  enabled?: boolean;
  checked?: boolean;
  accelerator?: string;
  items?: NativeItem[];
  handler?: { onmessage: (id: string) => void };
};
type NativeCall = { command: string; args: Record<string, unknown>; time: number };

declare global {
  interface Window {
    __nativeMenu: {
      calls: NativeCall[];
      items: NativeItem[] | null;
      rejectPopup: boolean;
      rightClick: { x: number; y: number; time: number };
      close: (path?: string[]) => void;
    };
  }
}

test.describe.configure({ timeout: 60_000 });

async function mockNativeMenus(page: Page) {
  await page.addInitScript(() => {
    let nextId = 1;
    let created: NativeItem[] = [];
    let closePopup = () => {};
    const native = {
      calls: [] as NativeCall[],
      items: null as NativeItem[] | null,
      rejectPopup: false,
      rightClick: { x: 0, y: 0, time: 0 },
      close(path: string[] = []) {
        let level = native.items ?? [];
        let picked: NativeItem | undefined;
        for (const text of path) {
          picked = level.find(item => item.text === text);
          level = picked?.items ?? [];
        }
        closePopup();
        if (picked) setTimeout(() => picked.handler!.onmessage(picked.id ?? ''), 10);
      },
    };
    window.__nativeMenu = native;
    window.addEventListener('contextmenu', event => {
      native.rightClick = { x: event.clientX, y: event.clientY, time: event.timeStamp };
    }, true);
    Object.assign(window, {
      __TAURI_INTERNALS__: {
        transformCallback: () => nextId++,
        invoke: (command: string, args: Record<string, unknown>) => {
          const at = JSON.parse(JSON.stringify(args.at ?? null));
          native.calls.push({ command, args: { ...args, at }, time: performance.now() });
          if (command === 'plugin:menu|new') created = (args.options as { items: NativeItem[] }).items;
          if (command === 'plugin:menu|new') return Promise.resolve([nextId++, String(nextId)]);
          if (command === 'plugin:menu|get') return Promise.resolve([nextId++, args.id, 'Submenu']);
          if (command !== 'plugin:menu|popup') return Promise.resolve(null);
          if (native.rejectPopup) return Promise.reject(new Error('popup is not allowed'));
          native.items = created;
          return new Promise<void>(resolve => {
            closePopup = () => { native.items = null; resolve(); };
          });
        },
      },
    });
  });
}

async function open(page: Page) {
  await mockNativeMenus(page);
  await page.goto('/?scene=native-menus&menu=native');
  await expect(target(page, 'Plain')).toBeVisible({ timeout: 30_000 });
}

const log = (page: Page) => page.getByLabel('Log', { exact: true });
const target = (page: Page, name: string) => page.getByRole('button', { name, exact: true });
const htmlMenu = (page: Page) => page.getByRole('menu');
const close = (page: Page, ...path: string[]) => page.evaluate(names => window.__nativeMenu.close(names), path);
const popupPoint = (page: Page) => page.evaluate(() =>
  (window.__nativeMenu.calls.find(call => call.command === 'plugin:menu|popup')!.args.at as { Logical: { x: number; y: number } }).Logical);
const callsOf = (page: Page, command: string) =>
  page.evaluate(name => window.__nativeMenu.calls.filter(call => call.command === name).length, command);

async function nativeItems(page: Page) {
  await expect.poll(() => page.evaluate(() => window.__nativeMenu.items !== null)).toBe(true);
  return page.evaluate(() => {
    const plain = (items: NativeItem[]): NativeItem[] => items.map(({ handler, id, items: nested, ...item }) =>
      JSON.parse(JSON.stringify({ ...item, items: nested && plain(nested) })));
    return plain(window.__nativeMenu.items!);
  });
}

test('collects every part of a menu, runs the picked handlers and closes in the usual order', async ({ page }) => {
  await open(page);
  await target(page, 'Plain').click({ button: 'right', position: { x: 20, y: 10 } });
  expect(await nativeItems(page)).toEqual([
    { text: 'Branch main', enabled: false },
    { text: 'Checkout main, then pull', enabled: true, accelerator: 'Cmd+R' },
    { text: 'Fetch && merge', enabled: false },
    { item: 'Separator' },
    { text: 'Move to', enabled: true, items: [{ text: 'Group A', enabled: true }] },
    { text: 'Pinned', enabled: true, checked: true },
    { text: 'Merge', enabled: true, checked: true },
    { text: 'Rebase', enabled: true, checked: false },
    { text: 'Delete', enabled: true },
  ]);
  expect(await popupPoint(page)).toEqual(await page.evaluate(() => {
    const { x, y } = window.__nativeMenu.rightClick;
    return { x, y };
  }));
  await expect(target(page, 'Plain')).toHaveAttribute('data-state', 'open');
  await expect(htmlMenu(page)).toHaveCount(0);

  await close(page, 'Checkout main, then pull');
  await expect(log(page)).toHaveText('open checkout close focus');
  await expect(target(page, 'Plain')).toHaveAttribute('data-state', 'closed');

  await target(page, 'Plain').click({ button: 'right' });
  await nativeItems(page);
  await close(page, 'Move to', 'Group A');
  await expect(log(page)).toHaveText('open checkout close focus open group close focus');

  await target(page, 'Plain').click({ button: 'right' });
  await nativeItems(page);
  await close(page, 'Pinned');
  await expect(page.getByLabel('Pinned')).toHaveText('false');

  await target(page, 'Plain').click({ button: 'right' });
  expect(await nativeItems(page)).toContainEqual({ text: 'Pinned', enabled: true, checked: false });
  await close(page, 'Rebase');
  await expect(page.getByLabel('Mode')).toHaveText('rebase');
  await expect.poll(() => callsOf(page, 'plugin:resources|close')).toBe(4);
});

test('dismissing keeps focus and opens the next menu at once', async ({ page }) => {
  await open(page);
  await target(page, 'Plain').focus();
  await target(page, 'Plain').evaluate(element => element.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true })));
  await nativeItems(page);
  const box = await target(page, 'Plain').boundingBox();
  expect(await popupPoint(page)).toEqual({ x: box?.x, y: (box?.y ?? 0) + (box?.height ?? 0) });
  await close(page);
  await target(page, 'Keep open').click({ button: 'right' });
  expect(await nativeItems(page)).toEqual([{ text: 'Stay', enabled: true }, { text: 'Done', enabled: true }]);
  await expect(log(page)).toHaveText('open close focus');
  await close(page);
  await expect(target(page, 'Keep open')).toHaveAttribute('data-state', 'closed');
  await expect(target(page, 'Keep open')).toBeFocused();
});

test('falls back to the HTML menu for menus that stay open, load submenus or hold other controls', async ({ page }) => {
  await open(page);
  await target(page, 'Keep open').click({ button: 'right' });
  await nativeItems(page);
  await close(page, 'Stay');
  await expect(log(page)).toHaveText('kept');
  await expect(htmlMenu(page)).toBeVisible();
  await page.getByRole('menuitem', { name: 'Stay' }).click();
  await expect(log(page)).toHaveText('kept kept');
  await page.getByRole('menuitem', { name: 'Done' }).click();
  await expect(htmlMenu(page)).toHaveCount(0);
  await expect(target(page, 'Keep open')).toBeFocused();

  const popups = await callsOf(page, 'plugin:menu|popup');
  await target(page, 'Search field').click({ button: 'right' });
  await expect(page.getByRole('textbox', { name: 'Filter' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(htmlMenu(page)).toHaveCount(0);

  await target(page, 'Loaded submenu').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Branches' }).hover();
  await page.getByRole('menuitem', { name: 'topic' }).click();
  await expect(log(page)).toHaveText('kept kept done topic');
  expect(await callsOf(page, 'plugin:menu|popup')).toBe(popups);
});

test('a refused native popup shows the HTML menu and turns native menus off', async ({ page }) => {
  await open(page);
  await page.evaluate(() => { window.__nativeMenu.rejectPopup = true; });
  await target(page, 'Plain').click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Delete' })).toBeVisible();
  await page.keyboard.press('Escape');
  await target(page, 'Keep open').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Done' }).click();
  await expect(log(page)).toHaveText('open open close focus done');
  expect(await callsOf(page, 'plugin:menu|popup')).toBe(1);
});

test('repairs the first click after a native menu when the browser drops its pointerdown', async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    const seen: string[] = [];
    Object.assign(window, { __seen: seen });
    for (const type of ['pointerdown', 'mousedown']) {
      document.querySelector('button')!.addEventListener(type, event => seen.push(`${type}:${event.isTrusted}`));
    }
  });
  const seen = () => page.evaluate(() => (window as unknown as { __seen: string[] }).__seen.splice(0));
  await target(page, 'Keep open').click({ button: 'right' });
  await nativeItems(page);
  await close(page);
  const press = () => target(page, 'Plain').evaluate(element =>
    element.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 })));
  await press();
  expect(await seen()).toEqual(['pointerdown:false', 'mousedown:false']);
  await press();
  expect(await seen()).toEqual(['mousedown:false']);

  await target(page, 'Keep open').click({ button: 'right' });
  await nativeItems(page);
  await close(page);
  await target(page, 'Plain').click();
  expect(await seen()).toEqual(['pointerdown:true', 'mousedown:true']);
});

async function openApp(page: Page, query: string, ready: Locator) {
  test.setTimeout(120_000);
  await mockNativeMenus(page);
  await page.goto(`/?${query}&lang=en&menu=native`);
  await expect(ready).toBeVisible({ timeout: 60_000 });
}

async function expectNativeMenu(page: Page, row: Locator, item: string) {
  await row.click({ button: 'right' });
  expect((await nativeItems(page)).map(({ text }) => text)).toContain(item);
  await expect(htmlMenu(page)).toHaveCount(0);
  await close(page);
}

test('every list of the app opens its native menu', async ({ page, context }) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  const sidebar = page.getByTestId('repository-sidebar');
  await openApp(page, 'scene=performance-app&layout=rail', sidebar);
  await page.evaluate(() => {
    const hash = 'b'.repeat(40);
    const answers: Record<string, unknown> = {
      list_submodules: [{
        name: 'native-lib', path: 'vendor/native-lib', url: 'https://example.com/lib.git', commit: hash, status: 'initialized', branch: 'main',
        description: null, remote_commit: null, behind_count: 0, local_changes: 0, is_detached: false, gitmodules_raw: '',
      }],
      list_worktrees: [{
        path: '/tmp/worktrees/card', branch: 'topic/card', head: hash, head_oid: hash, is_main: false, is_bare: false,
        is_locked: false, lock_reason: null, is_prunable: false, prunable_reason: null,
      }],
      reflog_list: [{
        selector: 'HEAD@{0}', hash, short_hash: hash.slice(-7), action: 'commit', subject: 'Reflog entry', message: 'Reflog entry',
        date: '2026-01-01T12:00:00Z',
      }],
    };
    const invoke = window.__L8GIT_TEST_INVOKE__!;
    window.__L8GIT_TEST_INVOKE__ = async (command, args) => answers[command] ?? invoke(command, args);
  });
  const show = (tab: 'history' | 'stash' | 'submodules' | 'worktrees') =>
    page.evaluate(name => window.__L8GIT_PERF__!.ui.getState().setSidebarTab(name), tab);

  await expectNativeMenu(page, page.locator('[data-repo-path]').first(), 'Show language stats');
  await expectNativeMenu(page, sidebar.getByRole('button', { name: /^Local/ }).first(), 'Clean up');
  await expectNativeMenu(page, sidebar.getByText('topic-0000', { exact: false }).first(), 'Delete');
  await expectNativeMenu(page, sidebar.getByText('v0.0.0', { exact: true }).first(), 'Delete locally');
  await show('history');
  const commit = page.locator('[data-commit-hash]').first();
  await commit.click({ button: 'right' });
  const actions = (await nativeItems(page)).map(({ text }) => text);
  expect(actions.slice(0, 3)).toEqual(['Check out commit…', 'Branch from here', 'Add tag']);
  await close(page, 'Copy hash');
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(await commit.getAttribute('data-commit-hash'));
  await commit.click({ button: 'right' });
  await nativeItems(page);
  await close(page, 'Check out commit…');
  await expect(page.getByRole('alertdialog', { name: 'Check out commit' })).toBeVisible();
  await page.keyboard.press('Escape');
  await show('stash');
  await expectNativeMenu(page, page.getByRole('button', { name: /stash@\{0\}/ }).first(), 'Create branch…');
  await show('submodules');
  await expectNativeMenu(page, page.locator('button', { hasText: 'native-lib' }).first(), 'Sync URL');
  await show('worktrees');
  await expectNativeMenu(page, page.locator('[data-worktree-path]').first(), 'Copy path');
  await page.evaluate(() => window.__L8GIT_PERF__!.ui.getState().openReflogView('/tmp/l8git-audit-fixture'));
  await expectNativeMenu(page, page.getByRole('button', { name: 'Reflog entry', exact: true }), 'Copy hash');
});

test('changed files, folders and committed files open their native menu', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('l8git-commit-prefs', JSON.stringify({ state: { fileTreeView: true }, version: 0 })));
  const files = page.getByTestId('files');
  const file = files.getByRole('button', { name: 'Stage files/file-0000.txt', exact: true });
  await openApp(page, 'scene=performance&layout=rail', file);
  await expectNativeMenu(page, file.locator('..'), 'Discard changes');
  await expectNativeMenu(page, files.getByRole('button', { name: /^files/ }).first(), 'Stage folder');

  const commit = page.locator('[data-commit-hash]').first();
  await page.goto('/?scene=performance-inspect&layout=rail&lang=en&menu=native');
  await expect(commit).toBeVisible({ timeout: 60_000 });
  await commit.click();
  await expectNativeMenu(page, page.getByRole('group', { name: 'Changed files' }).getByRole('button').first(), 'Show Git blame');
});

test('the menu button opens the app commands as a native popup and runs the picked one', async ({ page }) => {
  const button = page.getByRole('button', { name: 'Menu', exact: true });
  await openApp(page, 'scene=palette', button);
  await button.click();
  expect((await nativeItems(page)).map(({ text }) => text)).toEqual(['File', 'Edit', 'View', 'Repository', 'Branch', 'Commit', 'Help']);
  await expect(htmlMenu(page)).toHaveCount(0);
  const box = (await button.boundingBox())!;
  expect(await popupPoint(page)).toEqual({ x: box.x, y: box.y + box.height + 4 });
  await close(page, 'Repository', 'Fetch');
  await expect.poll(() => page.evaluate(() => window.__L8GIT_TEST_CALLS__!.some(call => call.command === 'git_fetch'))).toBe(true);

  await page.evaluate(() => { window.__nativeMenu.rejectPopup = true; });
  await button.click();
  await expect(page.getByRole('menuitem', { name: 'Repository', exact: true })).toBeVisible();
});
