import { expect, test, type Page } from '@playwright/test';

declare global {
  interface Window {
    __overrides: Record<string, (args: Record<string, unknown>) => unknown>;
    __copied: string[];
  }
}

async function overrideCommands(page: Page) {
  await page.addInitScript(() => {
    type Invoke = (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
    window.__overrides = {};
    let inner: Invoke | undefined;
    Object.defineProperty(window, '__L8GIT_TEST_INVOKE__', {
      configurable: true,
      set(next: Invoke) { inner = next; },
      get() {
        const current = inner;
        return current && (async (cmd: string, args?: Record<string, unknown>) =>
          window.__overrides[cmd] ? window.__overrides[cmd](args ?? {}) : current(cmd, args));
      },
    });
  });
}

async function openApp(page: Page) {
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto('/?scene=performance-app&lang=en');
  await expect(page.getByTestId('files')).toBeVisible({ timeout: 15_000 });
}

const setTab = (page: Page, tab: string) => page.evaluate(tab =>
  (window as unknown as { __L8GIT_PERF__: { ui: { getState: () => { setSidebarTab: (tab: string) => void } } } }).__L8GIT_PERF__.ui.getState().setSidebarTab(tab), tab);

test('the branch menu renders nearby branches only and keyboard access still reaches all of them', async ({ page }) => {
  await openApp(page);
  const trigger = page.getByRole('button', { name: 'Choose branch', exact: true });
  await expect(trigger).toBeEnabled();
  await trigger.press('ArrowDown');
  const menu = page.getByRole('menu');
  const items = menu.getByRole('menuitem');
  await expect(items.first()).toBeVisible();
  expect(await items.count()).toBeLessThan(200);
  const size = () => menu.evaluate(node => ({ height: node.scrollHeight, width: node.clientWidth }));
  const before = await size();

  await expect(items.nth(1)).toBeFocused();
  for (let i = 0; i < 40; i++) {
    await page.keyboard.press('ArrowDown');
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 10)));
  }
  const reached = await page.evaluate(() => document.activeElement!.textContent);
  const order = await items.allTextContents();
  expect(order.indexOf(reached!)).toBe(41);

  await page.keyboard.press('End');
  await expect(items.last()).toBeFocused();
  await expect(items).toHaveCount(1601);
  const after = await size();
  expect(Math.abs(after.height - before.height)).toBeLessThan(3);
  expect(after.width).toBe(before.width);
  await page.keyboard.press('Home');
  await expect(items.nth(1)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(trigger).toBeFocused();

  await trigger.press('ArrowDown');
  await expect(items.first()).toBeVisible();
  expect(await items.count()).toBeLessThan(200);
  await page.keyboard.type('user');
  await expect(page.locator(':focus')).toHaveText(/^user\//);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);

  await trigger.click();
  await expect(items.first()).toBeVisible();
  await page.keyboard.press('ArrowUp');
  await expect(items.last()).toBeFocused();
});

test('Enter and Space open the header branch menu and leave it open', async ({ page }) => {
  await openApp(page);
  const trigger = page.getByRole('button', { name: 'Choose branch', exact: true });
  await expect(trigger).toBeEnabled();
  const menu = page.getByRole('menu');
  for (const key of ['Enter', 'Space']) {
    await trigger.press(key);
    await expect(menu.getByRole('menuitem').nth(1)).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu).toHaveCount(0);
    await expect(trigger).toBeFocused();
  }
  await trigger.click();
  await expect(menu.getByRole('menuitem').first()).toBeVisible();
});

test('branch selects in dialogs keep their value while other fields change', async ({ page }) => {
  await openApp(page);
  await page.getByTestId('repository-sidebar').getByRole('button', { name: 'New branch', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const base = dialog.getByRole('combobox');
  await expect(base).toHaveText('main');
  await base.press('Enter');
  await page.getByRole('option', { name: 'feature/topic-0008', exact: true }).click();
  await expect(base).toHaveText('feature/topic-0008');
  await dialog.locator('#nb-name').fill('feature/next');
  await expect(base).toHaveText('feature/topic-0008');
  await expect(dialog.getByText('feature/topic-0008', { exact: false }).last()).toBeVisible();
  await base.focus();
  await page.keyboard.type('main');
  await expect(base).toHaveText('main');
  await expect(dialog.locator('#nb-name')).toHaveValue('feature/next');
});

test('the rebase dialog keeps its target while options change', async ({ page }) => {
  await openApp(page);
  await page.getByText('feature/topic-0008', { exact: true }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: /Rebase/ }).first().click();
  const dialog = page.getByRole('dialog');
  const target = dialog.locator('#rebase-target');
  await expect(target).toHaveText('feature/topic-0008');
  await dialog.getByRole('checkbox').first().click();
  await expect(target).toHaveText('feature/topic-0008');
  await target.press('Enter');
  await page.getByRole('option', { name: 'fix/topic-0001', exact: true }).click();
  await expect(target).toHaveText('fix/topic-0001');
});

test('the worktree dialog keeps a separate branch per mode', async ({ page }) => {
  await openApp(page);
  await setTab(page, 'worktrees');
  await page.getByRole('button', { name: /Add worktree/ }).first().click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('#wt-path').fill('/tmp/worktrees/next');
  const existing = dialog.locator('#wt-existing-branch');
  await existing.press('Enter');
  await expect(page.getByRole('option', { name: /^main/ })).toHaveCount(0);
  await page.getByRole('option', { name: 'feature/topic-0008', exact: true }).click();
  await expect(existing).toHaveText('feature/topic-0008');
  await dialog.getByRole('button', { name: 'New branch', exact: true }).click();
  const base = dialog.locator('#wt-base-branch');
  await dialog.locator('#wt-new-branch').fill('next');
  await base.press('Enter');
  await page.getByRole('option', { name: /^main/ }).click();
  await expect(base).toHaveText(/^main/);
  await expect(dialog.locator('#wt-new-branch')).toHaveValue('next');
  await expect(dialog.locator('#wt-path')).toHaveValue('/tmp/worktrees/next');
});

test('the pull request branch picker reaches, filters and picks its last branch', async ({ page }) => {
  await openApp(page);
  await setTab(page, 'pr');
  await page.getByRole('button', { name: /^(New PR|New|Create pull request)$/ }).first().click();
  const base = page.getByRole('button', { name: 'Choose base branch', exact: true });
  await base.click();
  const list = page.getByRole('listbox');
  const options = list.getByRole('option');
  await expect(options.first()).toBeVisible();
  expect(await options.count()).toBeLessThan(200);
  await list.locator('.overflow-auto').evaluate(node => { node.scrollTop = node.scrollHeight; });
  const last = options.last();
  await expect(last).toBeInViewport();
  const name = (await last.textContent())!;
  expect(name).toMatch(/^origin\//);
  await list.getByRole('textbox').fill(name);
  await expect(options).toHaveCount(1);
  await options.first().click();
  await expect(list).toHaveCount(0);
  await expect(base).toContainText(name);
});

async function openRebaseEditor(page: Page) {
  await overrideCommands(page);
  await openApp(page);
  await page.evaluate(() => {
    window.__overrides.rebase_todo_preview = async () => Array.from({ length: 60 }, (_, i) => ({
      hash: (i + 1).toString(16).padStart(40, 'a'), short_hash: String(1000 + i), subject: `Rework module ${i} now`,
      author: 'Fixture', email: 'fixture@example.com', date: '2026-11-01T12:00:00Z',
    }));
    window.__overrides.commit_full_message = async args => `Subject ${String(args.hash).slice(-2)}\n\nBody`;
    window.__overrides.rebase_status = async () => ({ in_progress: false, kind: 'none', step: 0, total: 0, conflicted_paths: [], todo: [] });
  });
  await page.keyboard.press('ControlOrMeta+K');
  await page.getByRole('dialog', { name: 'Search', exact: true }).getByRole('combobox').fill('Interactive rebase');
  await page.getByRole('option', { name: 'Interactive rebase…' }).first().click();
  const rows = page.getByRole('dialog').getByRole('list').first().getByRole('listitem');
  await expect(rows).toHaveCount(60);
  const row = (n: number) => rows.filter({ hasText: `Rework module ${n} now` });
  return { rows, row };
}

test('rebase entries change action, message and place by keyboard without losing focus or text', async ({ page }) => {
  const { rows, row } = await openRebaseEditor(page);
  const start = (await rows.allTextContents()).findIndex(text => text.includes('Rework module 5 now'));
  await row(5).focus();
  await page.keyboard.press('r');
  await expect(row(5).getByRole('combobox')).toHaveText(/^reword/);
  const message = row(5).getByRole('textbox');
  await message.fill('Explain the rework');
  await row(5).focus();
  await page.keyboard.press('Alt+ArrowDown');
  await expect(row(5)).toBeFocused();
  await page.keyboard.press('Alt+ArrowDown');
  await expect(row(5)).toBeFocused();
  expect((await rows.allTextContents()).findIndex(text => text.includes('Rework module 5 now'))).toBe(start + 2);
  await expect(message).toHaveValue('Explain the rework');
  await page.keyboard.press('ArrowDown');
  await expect(rows.nth(start + 3)).toBeFocused();
  await page.keyboard.press('ArrowUp');
  await expect(row(5)).toBeFocused();
});

test('rebase action selects work by mouse, arrow keys and typeahead', async ({ page }) => {
  const { row } = await openRebaseEditor(page);
  const action = (n: number) => row(n).getByRole('combobox');
  await expect(action(3)).toHaveText(/^pick/);
  await action(3).click();
  await expect(page.getByRole('option', { selected: true })).toHaveText(/^pick/);
  await page.getByRole('option', { name: /^drop/ }).click();
  await expect(action(3)).toHaveText(/^drop/);
  await action(4).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('option', { selected: true })).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('option', { name: /^reword/ })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(action(4)).toHaveText(/^reword/);
  await expect(action(4)).toBeFocused();
  await page.keyboard.type('dr');
  await expect(action(4)).toHaveText(/^drop/);
  await expect(action(5)).toHaveText(/^pick/);
});

test('rebase entries can be dragged to a new place', async ({ page }) => {
  const { rows, row } = await openRebaseEditor(page);
  const first = (await rows.first().textContent())!;
  const n = Number(/Rework module (\d+) now/.exec(first)![1]);
  const handle = row(n).getByRole('button').first();
  const from = (await handle.boundingBox())!;
  const to = (await rows.nth(3).boundingBox())!;
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + from.width / 2, from.y + 30, { steps: 5 });
  await page.mouse.move(from.x + from.width / 2, to.y + to.height / 2, { steps: 10 });
  await page.mouse.up();
  await expect.poll(async () => (await rows.allTextContents()).findIndex(text => text.includes(`Rework module ${n} now`))).toBe(3);
});

test('Escape puts a lifted rebase entry back before it closes the editor', async ({ page }) => {
  const { rows, row } = await openRebaseEditor(page);
  const order = await rows.allTextContents();
  const n = Number(/Rework module (\d+) now/.exec(order[2])![1]);
  await row(n).getByRole('button').first().focus();
  await page.keyboard.press('Space');
  await expect(page.locator('[id^="DndLiveRegion"]')).not.toBeEmpty();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  await expect(rows).toHaveCount(60);
  expect(await rows.allTextContents()).toEqual(order);
  await page.keyboard.press('Escape');
  await expect(rows).toHaveCount(0);
});

test('a large split group reaches its last unit and toggles selection', async ({ page }) => {
  await overrideCommands(page);
  await page.addInitScript(() => {
    const files = Array.from({ length: 80 }, (_, i) => `src/file-${String(i).padStart(3, '0')}.ts`);
    const entries = () => files.map(path => ({ path, index_status: ' ', worktree_status: 'M', staged: false, unstaged: true, untracked: false, additions_staged: 0, deletions_staged: 0, additions_unstaged: 1, deletions_unstaged: 1, binary: false, embedded_repo: false }));
    window.__overrides.repo_status = async () => entries();
    window.__overrides.repo_status_paths = async () => entries();
    window.__overrides.repo_full_status = async () => ({ entries: entries(), upstream_sync: { ahead: 0, behind: 0 }, has_upstream: true });
    window.__overrides.repo_file_diff = async args => ({ staged: null, untracked_plain: null, is_binary: false, unstaged: [`diff --git a/${args.file} b/${args.file}`, 'index 1111111..2222222 100644', `--- a/${args.file}`, `+++ b/${args.file}`, '@@ -1,3 +1,3 @@', ' before', '-old', '+new', ' after', ''].join('\n') });
  });
  await page.goto('/?scene=split&lang=en');
  const dialog = page.getByRole('dialog');
  const boxes = dialog.getByRole('checkbox');
  await expect(boxes.first()).toBeVisible({ timeout: 15_000 });
  const row = (n: number) => dialog.getByRole('listitem').filter({ hasText: `file-${String(n).padStart(3, '0')}.ts` });
  await expect(row(79)).toHaveCount(0);
  await row(0).getByRole('checkbox').click();
  await expect(row(0).getByRole('checkbox')).toBeChecked();
  await dialog.locator('ul').first().evaluate(node => {
    let el: HTMLElement | null = node as HTMLElement;
    while (el && !(el.scrollHeight > el.clientHeight + 16 && /auto|scroll/.test(getComputedStyle(el).overflowY))) el = el.parentElement;
    el!.scrollTop = el!.scrollHeight;
  });
  await expect(row(79)).toBeVisible();
  await row(79).getByRole('checkbox').click();
  await expect(row(79).getByRole('checkbox')).toBeChecked();
  await expect(row(78).getByRole('checkbox')).not.toBeChecked();
});

test('settings search filters sections, survives fast retyping and clears', async ({ page }) => {
  await openApp(page);
  await page.evaluate(() => (window as unknown as { __L8GIT_PERF__: { router: { navigate: (to: { to: string }) => void } } }).__L8GIT_PERF__.router.navigate({ to: '/settings' }));
  const search = page.getByRole('searchbox');
  const headings = page.getByRole('main').getByRole('heading', { level: 2 });
  await expect(search).toBeVisible();
  await expect(headings).toHaveCount(1);
  const single = await headings.first().textContent();
  await search.pressSequentially('notif');
  await expect(search).toHaveValue('notif');
  await expect(headings.filter({ hasText: 'Notifications' })).toBeVisible();
  await search.fill('');
  await search.fill('zzzz-nothing');
  await expect(headings).toHaveCount(0);
  await search.fill('notif');
  await expect(headings.filter({ hasText: 'Notifications' })).toBeVisible();
  const clear = page.getByRole('complementary').getByRole('button').filter({ has: page.locator('.lucide-x') });
  await clear.click();
  await expect(search).toHaveValue('');
  await expect(headings).toHaveText([single!]);
});

test('a large CI log mounts nearby lines only and stays searchable, selectable and scrollable to its end', async ({ page }) => {
  await overrideCommands(page);
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.addInitScript(() => {
    window.__copied = [];
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (text: string) => { window.__copied.push(text); } } });
    const lines = Array.from({ length: 2500 }, (_, i) =>
      `2026-11-01T10:00:00.0000000Z ${i === 40 ? '##[error]first failure' : `line ${i}${i === 700 ? ' needle' : ''}${i === 900 ? ' wide'.repeat(80) : ''}${i === 2300 ? ' needle' : ''}`}`);
    window.__overrides.hub_download = () => ({ base64: btoa(lines.join('\n')), content_type: 'text/plain', file_name: 'log.txt', size: 1 });
  });
  await page.goto('/?scene=ghfx-ci&lang=en');
  await expect(page.locator('#ghci-run')).toHaveValue('1', { timeout: 60_000 });
  await page.getByRole('button', { name: 'Load log' }).click();
  const log = page.getByRole('log');
  const line = (i: number) => log.locator(`[data-line="${i}"]`);
  await expect(line(0)).toBeVisible();
  expect(await log.locator('[data-line]').count()).toBeLessThan(250);
  const width = await log.evaluate(element => element.scrollWidth);
  expect(width).toBeGreaterThan(2000);

  await page.getByRole('textbox', { name: 'Search log' }).fill('needle');
  await page.keyboard.press('Enter');
  await expect(line(700)).toBeInViewport();
  await expect(line(690)).toBeInViewport();
  await expect(line(700)).toHaveClass(/outline-primary/);
  await page.keyboard.press('Enter');
  await expect(line(2300)).toBeInViewport();
  await page.keyboard.press('Shift+Enter');
  await expect(line(700)).toBeInViewport();

  await line(700).getByRole('button').click();
  await line(704).getByRole('button').click({ modifiers: ['Shift'] });
  await expect(log.locator('.bg-primary\\/20')).toHaveCount(5);
  await page.getByRole('button', { name: 'Copy selection' }).click();
  await expect.poll(() => page.evaluate(() => window.__copied)).toEqual(['line 700 needle\nline 701\nline 702\nline 703\nline 704']);

  await page.getByRole('switch', { name: 'Timestamps' }).click();
  await expect(line(700)).toContainText('2026-11-01T10:00:00');
  await page.getByRole('switch', { name: 'Timestamps' }).click();

  for (let i = 0; i < 3; i++) {
    const earlier = page.getByRole('button', { name: 'Earlier' });
    if (await earlier.isEnabled()) await earlier.click();
  }
  await log.evaluate(element => { element.scrollTop = 0; });
  await expect(line(0)).toBeInViewport();
  expect(await log.evaluate(element => element.scrollWidth)).toBe(width);
  await log.evaluate(element => { element.scrollTop = element.scrollHeight; });
  await expect(line(999)).toBeInViewport();
  await page.getByRole('button', { name: 'Later' }).click();
  await log.evaluate(element => { element.scrollTop = 0; });
  await expect(line(1000)).toBeInViewport();
  await page.evaluate(() => (document.activeElement as HTMLElement).blur());
  await page.keyboard.press('ControlOrMeta+a');
  const selected = await page.evaluate(() => getSelection()!.toString());
  for (const i of [1000, 1300, 1600, 1999]) expect(selected).toContain(`line ${i}\n`);
  await log.evaluate(element => { element.scrollTop = element.scrollHeight; });
  await expect(line(1999)).toBeInViewport();
  await page.getByRole('button', { name: 'Later' }).click();
  await expect(line(2499)).toBeInViewport();
});

test('submodule rows keep selection, menus and the problem filter in a large list', async ({ page }) => {
  await overrideCommands(page);
  await openApp(page);
  await page.evaluate(() => {
    window.__overrides.list_submodules = () => Array.from({ length: 200 }, (_, i) => ({
      name: `lib-${i}`, path: `vendor/lib-${String(i).padStart(3, '0')}`, url: `https://example.com/lib-${i}.git`, commit: 'a'.repeat(40),
      status: i % 50 === 49 ? 'uninitialized' : 'initialized', branch: 'main', description: null, remote_commit: null, behind_count: i % 10 === 1 ? 2 : 0, local_changes: 0, is_detached: false, gitmodules_raw: '',
    }));
  });
  await setTab(page, 'submodules');
  const row = (i: number) => page.locator('button', { hasText: `lib-${String(i).padStart(3, '0')}` });
  const rows = page.locator('button', { hasText: /lib-\d{3}/ });
  await expect(row(0)).toBeVisible();

  await row(0).evaluate(element => { const scroller = element.closest('[data-radix-scroll-area-viewport]')!; scroller.scrollTop = scroller.scrollHeight; });
  await expect(row(199)).toBeInViewport();
  await row(198).click();
  await expect(row(198).and(page.locator('[data-active=true]'))).toBeVisible();
  await row(197).click();
  await expect(row(197).and(page.locator('[data-active=true]'))).toBeVisible();
  await expect(row(198).and(page.locator('[data-active=true]'))).toHaveCount(0);
  await row(196).first().click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Copy URL' })).toBeVisible();
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: /with issues/ }).click();
  await expect(rows.first()).toContainText('lib-001');
  await expect(row(11).first()).toBeVisible();
  await expect(row(2)).toHaveCount(0);
});

test('worktree cards keep selection, menus and a locked state after a refresh', async ({ page }) => {
  await overrideCommands(page);
  await openApp(page);
  await page.evaluate(() => {
    const entries = Array.from({ length: 80 }, (_, i) => ({
      path: `/tmp/worktrees/card-${String(i).padStart(2, '0')}`, branch: `topic/${i}`, head: 'b'.repeat(40), head_oid: 'b'.repeat(40),
      is_main: i === 0, is_bare: false, is_locked: false, lock_reason: null as string | null, is_prunable: false, prunable_reason: null,
    }));
    window.__overrides.list_worktrees = () => entries.map(entry => ({ ...entry }));
    window.__overrides.git_worktree_unlock = () => { entries[2].is_locked = false; return ''; };
    window.__overrides.lock_card = () => { entries[2].is_locked = true; entries[2].lock_reason = 'busy'; return ''; };
  });
  await setTab(page, 'worktrees');
  const card = (i: number) => page.locator(`[data-worktree-path="/tmp/worktrees/card-${String(i).padStart(2, '0')}"]`);
  await expect(card(0)).toBeVisible();
  await card(1).click();
  await expect(card(1)).toHaveAttribute('aria-pressed', 'true');
  await card(2).click();
  await expect(card(1)).toHaveAttribute('aria-pressed', 'false');
  await card(2).click();
  await expect(card(2)).toHaveAttribute('aria-pressed', 'false');

  await card(2).click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Lock…' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menuitem')).toHaveCount(0);
  await page.evaluate(() => window.__overrides.lock_card({}));
  await page.getByRole('button', { name: 'Refresh', exact: true }).last().click();
  await expect(card(2)).toContainText('Locked');
  await card(2).click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Unlock' })).toBeVisible();
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: 'Show more entries' }).click();
  await expect(card(60)).toBeFocused();
  await expect(card(79)).toBeAttached();
});
