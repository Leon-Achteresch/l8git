import { expect, test, type Page } from '@playwright/test';

const GERMAN_TRIGGER = 'Springe zu Branch, Commit, Datei …';
type Call = { command: string; args?: Record<string, unknown> };

async function openScene(page: Page, query = '', trigger = 'Jump to branch, commit, file…') {
  await page.goto(`/?scene=palette${query}`);
  await expect(page.getByRole('button', { name: trigger, exact: true })).toBeVisible({ timeout: 15_000 });
}

const calls = (page: Page, command: string) =>
  page.evaluate(name => (window.__L8GIT_TEST_CALLS__ ?? []).filter((call: Call) => call.command === name), command);

const input = (page: Page) => page.getByRole('combobox');
const breadcrumb = (page: Page) => page.getByRole('navigation', { name: 'Command steps', exact: true });
const selected = (page: Page) => page.locator('[cmdk-item][data-selected="true"]');

async function openCommands(page: Page) {
  await page.keyboard.press('ControlOrMeta+Shift+P');
  await expect(input(page)).toHaveAttribute('placeholder', 'Type a command — e.g. merge, checkout, stash…');
}

test('commands palette: fuzzy "mb" finds Merge Branch, picks a branch in a second step and merges it', async ({ page }) => {
  await openScene(page);
  await openCommands(page);
  await input(page).fill('mb');
  await expect(selected(page)).toContainText('Merge Branch…');
  await expect(selected(page)).toContainText('git merge');
  await page.keyboard.press('Enter');

  await expect(breadcrumb(page)).toContainText('Merge Branch…');
  await expect(breadcrumb(page)).toContainText('Merge into main');
  const options = page.locator('[cmdk-item]');
  await expect(options.first()).toContainText('feature/login');
  await expect(page.getByRole('option', { name: /origin\/HEAD/ })).toHaveCount(0);
  await expect(page.getByRole('option', { name: /^main/ })).toHaveCount(0);

  await input(page).fill('logn');
  await expect(selected(page)).toContainText('feature/login');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(async () => (await calls(page, 'git_merge')).at(-1)?.args?.branch).toBe('feature/login');
  await expect(page.getByText('Merged feature/login')).toBeVisible();

  await openCommands(page);
  await expect(page.getByRole('group', { name: 'Recently used' })).toBeVisible();
  await expect(selected(page)).toContainText('Merge Branch…');
});

test('Cmd+K stays the universal search: "merge log" stages the picked branch and needs a second Enter', async ({ page }) => {
  await openScene(page);
  await page.keyboard.press('ControlOrMeta+K');
  await expect(input(page)).toHaveAttribute('placeholder', 'Search commands, branches, commits or files…');
  await input(page).fill('merge log');
  const hits = page.getByRole('group', { name: 'Commands', exact: true }).getByRole('option');
  await expect(hits.first()).toContainText('Merge Branch…');
  await expect(page.getByRole('group', { name: 'Recently used' })).toHaveCount(0);
  const logout = hits.filter({ hasText: 'feature/logout' });
  await expect(logout).toContainText('git merge feature/logout');
  await logout.click();

  await expect(breadcrumb(page)).toContainText('Merge Branch…');
  await expect(input(page)).toHaveValue('feature/logout');
  await expect(selected(page)).toContainText('feature/logout');
  expect(await calls(page, 'git_merge')).toHaveLength(0);
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await calls(page, 'git_merge')).at(-1)?.args?.branch).toBe('feature/logout');
});

test('Cmd+Enter on a command that needs a branch opens its first step; in the step it opens the rebase dialog for that branch', async ({ page }) => {
  await openScene(page);
  await openCommands(page);
  await input(page).fill('rebase branch');
  await expect(selected(page)).toContainText('Rebase');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(breadcrumb(page)).toContainText('Rebase');
  await input(page).fill('login');
  await expect(selected(page)).toContainText('feature/login');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page.getByRole('dialog', { name: /rebase/i })).toBeVisible();
  expect(await calls(page, 'rebase_start')).toHaveLength(0);
});

test('">" switches Cmd+K to commands only and hides branches and commits', async ({ page }) => {
  await openScene(page);
  await page.keyboard.press('ControlOrMeta+K');
  await input(page).fill('login');
  await expect(page.getByRole('group', { name: 'Branches' })).toBeVisible();
  await input(page).fill('>checkout');
  await expect(page.getByRole('group', { name: 'Branches' })).toHaveCount(0);
  await expect(selected(page)).toContainText('Checkout…');
});

test('Backspace on an empty step goes back and restores the previous query; rename validates names', async ({ page }) => {
  await openScene(page);
  await openCommands(page);
  await input(page).fill('rename');
  await page.keyboard.press('Enter');
  await expect(breadcrumb(page)).toContainText('Select Branch');
  await expect(input(page)).toHaveValue('');
  await page.keyboard.press('Backspace');
  await expect(breadcrumb(page)).toHaveCount(0);
  await expect(input(page)).toHaveValue('rename');

  await page.keyboard.press('Enter');
  await input(page).fill('feature/login');
  await page.keyboard.press('Enter');
  await expect(breadcrumb(page)).toContainText('New Branch Name');
  await expect(input(page)).toHaveValue('feature/login');
  await expect(page.getByRole('option', { name: 'Enter a different name' })).toHaveAttribute('aria-disabled', 'true');
  await input(page).fill('max-assignment');
  await expect(page.getByRole('option', { name: 'A branch named “max-assignment” already exists' })).toBeVisible();
  await input(page).fill('bad name');
  await expect(page.getByRole('option', { name: 'Names cannot contain spaces' })).toBeVisible();
  await page.keyboard.press('Enter');
  expect(await calls(page, 'rename_branch')).toHaveLength(0);

  await input(page).fill('feature/sign-in');
  await expect(selected(page)).toContainText('Rename “feature/login” to “feature/sign-in”');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await calls(page, 'rename_branch')).at(-1)?.args).toEqual({
    path: expect.any(String),
    oldName: 'feature/login',
    newName: 'feature/sign-in',
  });
});

test('destructive steps start on Cancel, so a double Enter never deletes; unmerged branches ask again', async ({ page }) => {
  await openScene(page);
  await openCommands(page);
  await input(page).fill('delete branch');
  await page.keyboard.press('Enter');
  await input(page).fill('logout');
  await page.keyboard.press('Enter');
  await expect(breadcrumb(page)).toContainText('Confirm Delete');
  await expect(selected(page)).toContainText('Cancel');
  await page.keyboard.press('Enter');
  await expect(breadcrumb(page)).toContainText('Select Branch');
  expect(await calls(page, 'delete_branch')).toHaveLength(0);

  await input(page).fill('logout');
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowDown');
  await expect(selected(page)).toContainText('Delete “feature/logout”');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await calls(page, 'delete_branch')).map(call => call.args?.force)).toEqual([false]);

  await expect(breadcrumb(page)).toContainText('Confirm Force Delete');
  await expect(page.getByText('“feature/logout” is not fully merged.', { exact: false })).toBeVisible();
  await expect(selected(page)).toContainText('Cancel');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await calls(page, 'delete_branch')).map(call => call.args?.force)).toEqual([false, true]);
});

test('Cmd+B opens Checkout directly, offers to create a missing branch, and Escape closes it', async ({ page }) => {
  await openScene(page);
  await page.keyboard.press('ControlOrMeta+B');
  await expect(breadcrumb(page)).toContainText('Select or Create Branch');
  await expect(page.getByRole('option', { name: /^feature\/remote-only/ })).toHaveCount(0);
  await expect(page.getByRole('option', { name: /origin\/feature\/remote-only/ })).toBeVisible();
  await expect(page.getByRole('option', { name: /origin\/main/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);

  await page.keyboard.press('ControlOrMeta+B');
  await input(page).fill('feature/brand-new');
  await expect(selected(page)).toContainText('Create and check out “feature/brand-new”');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await calls(page, 'git_checkout')).at(-1)?.args).toMatchObject({ refName: 'feature/brand-new', create: true });

  await page.keyboard.press('ControlOrMeta+B');
  await input(page).fill('remote-only');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await calls(page, 'git_checkout')).at(-1)?.args).toMatchObject({ refName: 'feature/remote-only', fromRemote: 'origin/feature/remote-only' });
});

test('Cmd+Shift+B creates a branch inline; Cmd+Enter opens the full dialog instead', async ({ page }) => {
  await openScene(page);
  await page.keyboard.press('ControlOrMeta+Shift+B');
  await expect(breadcrumb(page)).toContainText('New Branch Name');
  await expect(page.getByText('More options…')).toBeVisible();
  await input(page).fill('feature/new-thing');
  await expect(selected(page)).toContainText('Create and check out “feature/new-thing” from main');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await calls(page, 'git_create_branch')).at(-1)?.args).toMatchObject({ name: 'feature/new-thing', checkout: true });

  await page.keyboard.press('ControlOrMeta+Shift+B');
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect(page.getByRole('dialog', { name: /branch/i })).toBeVisible();
});

test('Push… with two remotes asks for the remote and confirms a force push', async ({ page }) => {
  await openScene(page, '&remotes=2');
  await openCommands(page);
  await input(page).fill('push…');
  await expect(selected(page)).toContainText('Push…');
  await page.keyboard.press('Enter');
  await expect(page.locator('[cmdk-item]', { hasText: 'git push --force-with-lease' })).toBeVisible();
  await input(page).fill('lease');
  await page.keyboard.press('Enter');
  await expect(breadcrumb(page)).toContainText('Select Remote');
  await input(page).fill('upstream');
  await page.keyboard.press('Enter');
  await expect(breadcrumb(page)).toContainText('Confirm Force Push');
  await expect(selected(page)).toContainText('Cancel');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await calls(page, 'git_push')).at(-1)?.args).toMatchObject({ forceMode: 'lease', remote: 'upstream', setUpstream: false });
});

test('stash commands pick a stash and drop only after confirmation', async ({ page }) => {
  await openScene(page);
  await openCommands(page);
  await input(page).fill('apply stash');
  await expect(selected(page)).toContainText('Apply Stash…');
  await page.keyboard.press('Enter');
  await expect(selected(page)).toContainText('stash@{0}: WIP on login form');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await calls(page, 'git_stash_apply')).at(-1)?.args).toMatchObject({ index: 0 });

  await openCommands(page);
  await input(page).fill('drop stash');
  await expect(selected(page)).toContainText('Drop Stash…');
  await page.keyboard.press('Enter');
  await expect(selected(page)).toContainText('stash@{0}: WIP on login form');
  await page.keyboard.press('Enter');
  await expect(breadcrumb(page)).toContainText('Confirm Stash Drop');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await calls(page, 'git_stash_drop')).length).toBe(1);
});

test('Reset to Commit… asks for the mode and guards --hard', async ({ page }) => {
  await openScene(page);
  await openCommands(page);
  await input(page).fill('reset to');
  await page.keyboard.press('Enter');
  await expect(breadcrumb(page)).toContainText('Reset main to');
  await page.keyboard.press('Enter');
  await expect(breadcrumb(page)).toContainText('Reset Mode');
  await input(page).fill('hard');
  await page.keyboard.press('Enter');
  await expect(breadcrumb(page)).toContainText('Confirm Hard Reset');
  await page.keyboard.press('Backspace');
  await expect(breadcrumb(page)).toContainText('Reset Mode');
  await input(page).fill('hard');
  await page.keyboard.press('Enter');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await calls(page, 'git_reset')).at(-1)?.args).toMatchObject({ mode: 'hard' });
});

test('tags: create inline and delete with confirmation; shortcuts and git commands are shown', async ({ page }) => {
  await openScene(page);
  await openCommands(page);
  await input(page).fill('create tag');
  await page.keyboard.press('Enter');
  await input(page).fill('v1.0.0');
  await expect(page.getByRole('option', { name: 'A tag named “v1.0.0” already exists' })).toBeVisible();
  await input(page).fill('v2.0.0');
  await page.keyboard.press('Enter');
  await expect.poll(async () => (await calls(page, 'git_tag_commit')).at(-1)?.args).toMatchObject({ name: 'v2.0.0' });

  await openCommands(page);
  await input(page).fill('open repository');
  await expect(selected(page).locator('kbd')).toHaveText(/O/);
  await input(page).fill('checkout…');
  await expect(selected(page)).toContainText('Checkout…');
  await expect(selected(page).locator('kbd')).toHaveText(/B/);
});

test('German UI keeps English command words working', async ({ page }) => {
  await openScene(page, '&lang=de', GERMAN_TRIGGER);
  await page.keyboard.press('ControlOrMeta+Shift+P');
  await input(page).fill('merge');
  await expect(selected(page)).toContainText('Branch mergen…');
  await page.keyboard.press('Enter');
  const steps = page.getByRole('navigation', { name: 'Befehlsschritte', exact: true });
  await expect(steps).toContainText('In main mergen');
  await page.keyboard.press('Escape');
  await expect(steps).toHaveCount(0);
  await expect(input(page)).toHaveValue('merge');
});

test('merge in progress: Continue Merge is blocked by conflicts and Abort Merge asks first', async ({ page }) => {
  await page.goto('/?scene=conflict');
  await expect(page.getByRole('button', { name: 'Jump to branch, commit, file…', exact: true })).toBeVisible({ timeout: 15_000 });
  await openCommands(page);
  await input(page).fill('continue merge');
  await expect(page.getByRole('option', { name: /Continue Merge/ })).toHaveAttribute('aria-disabled', 'true');
  await input(page).fill('abort merge');
  await expect(selected(page)).toContainText('Abort Merge');
  await page.keyboard.press('Enter');
  await expect(breadcrumb(page)).toContainText('Confirm');
  await expect(selected(page)).toContainText('Cancel');
  await page.keyboard.press('Enter');
  expect(await calls(page, 'git_merge_abort')).toHaveLength(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('Amend is disabled without staged changes and Run Git Command validates its input', async ({ page }) => {
  await openScene(page);
  await openCommands(page);
  await input(page).fill('amend');
  await expect(page.getByRole('option', { name: /Amend Last Commit/ })).toHaveAttribute('aria-disabled', 'true');
  await input(page).fill('run git');
  await page.keyboard.press('Enter');
  await expect(breadcrumb(page)).toContainText('Git Command');
  await expect(page.getByRole('option', { name: 'e.g. log --oneline -5' })).toHaveAttribute('aria-disabled', 'true');
  await input(page).fill('git');
  await expect(page.getByRole('option', { name: 'Enter a git command' })).toHaveAttribute('aria-disabled', 'true');
  await input(page).fill('git log --oneline -3');
  await expect(selected(page)).toContainText('Run “git log --oneline -3” in the terminal');
});

test('arrows, Home, End and Page keys move through the listbox and keep aria-activedescendant on the selected option', async ({ page }) => {
  await openScene(page);
  await openCommands(page);
  const list = page.getByRole('listbox');
  const options = list.getByRole('option');
  const enabled = list.locator('[role="option"]:not([aria-disabled="true"])');
  const expectActive = async (target: number | 'last') => {
    const option = target === 'last' ? enabled.last() : enabled.nth(target);
    await expect(option).toHaveAttribute('aria-selected', 'true');
    await expect(option).toBeInViewport();
    await expect(list.locator('[aria-selected="true"]')).toHaveCount(1);
    await expect(input(page)).toHaveAttribute('aria-activedescendant', (await option.getAttribute('id'))!);
    await expect(input(page)).toBeFocused();
  };
  await expect(input(page)).toHaveAttribute('aria-controls', (await list.getAttribute('id'))!);
  await expectActive(0);
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expectActive(2);
  await page.keyboard.press('ArrowUp');
  await expectActive(1);
  await page.keyboard.press('PageDown');
  await page.keyboard.press('PageUp');
  await expectActive(1);
  await page.keyboard.press('End');
  expect(await options.count()).toBeGreaterThan(30);
  await expectActive('last');
  await page.keyboard.press('ArrowDown');
  await expectActive('last');
  await page.keyboard.press('Home');
  await expectActive(0);
  await page.keyboard.press('ArrowUp');
  await expectActive(0);
  await page.keyboard.press('End');
  await input(page).fill('stash');
  await expectActive(0);
});

test('typing and Enter right after opening run the first match without waiting for the rows', async ({ page }) => {
  await openScene(page);
  await openCommands(page);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  for (const confirm of ['Enter', 'ControlOrMeta+Enter']) {
    await page.keyboard.press('ControlOrMeta+Shift+P');
    await page.keyboard.press('m');
    await page.keyboard.press('b');
    await page.keyboard.press(confirm);
    await expect(breadcrumb(page)).toContainText('Merge Branch…');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }
});

test('a query without results shows the empty state and clears aria-activedescendant', async ({ page }) => {
  await openScene(page);
  await openCommands(page);
  await input(page).fill('zzzzqqqq');
  await expect(page.locator('[data-slot="command-empty"]')).toBeVisible();
  await expect(page.getByRole('option')).toHaveCount(0);
  await expect(input(page)).not.toHaveAttribute('aria-activedescendant', /./);
  await page.keyboard.press('Enter');
  await expect(input(page)).toBeFocused();
});

test('Enter while closing does not re-run a command or execute after Escape', async ({ page }) => {
  await openScene(page);
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur?.();
  });

  await openCommands(page);
  await input(page).fill('pull');
  await expect(selected(page)).toContainText('Pull');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(await calls(page, 'git_pull')).toHaveLength(0);

  await openCommands(page);
  await input(page).fill('pull');
  await expect(selected(page)).toContainText('Pull');
  await page.keyboard.press('Enter');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(async () => (await calls(page, 'git_pull')).length).toBe(1);
  await page.waitForTimeout(150);
  expect(await calls(page, 'git_pull')).toHaveLength(1);
});
