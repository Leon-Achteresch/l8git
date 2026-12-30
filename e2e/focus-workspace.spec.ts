import { expect, test, type Page } from '@playwright/test';
import { chooseDiffOption } from './helpers';

const hash = (index: number) => (0xabc0000 + index * 7919).toString(16).padStart(40, '3');
const list = (page: Page) => page.getByRole('listbox', { name: 'Changes and commits', exact: true });
const changes = (page: Page) => page.locator('#changes-option');
const commit = (page: Page, index: number) => page.locator(`#commit-option-${hash(index)}`);
const details = (page: Page) => page.getByRole('region', { name: 'Details', exact: true });
const message = (page: Page) => details(page).getByRole('textbox', { name: 'Commit message', exact: true });
const sidebar = (page: Page) => page.getByTestId('locations-sidebar');
const header = (page: Page) => page.getByRole('banner');
const calls = (page: Page, command: string) =>
  page.evaluate(name => (window.__L8GIT_TEST_CALLS__ ?? []).filter(call => call.command === name).map(call => call.args), command);

async function open(page: Page, scene = 'focus', viewport = { width: 1440, height: 900 }) {
  await page.setViewportSize(viewport);
  await page.goto(`/?scene=${scene}`);
  await expect(commit(page, 0)).toBeVisible({ timeout: 15_000 });
}

async function expectSelected(page: Page, index: number) {
  await expect(commit(page, index)).toHaveAttribute('aria-selected', 'true');
  await expect(list(page)).toHaveAttribute('aria-activedescendant', `commit-option-${hash(index)}`);
  await expect(details(page).locator('[data-detail]')).toHaveAttribute('data-detail', hash(index));
}

test('opens on the changes and walks through changes and commits with the keyboard', async ({ page }) => {
  await open(page);
  await expect(changes(page)).toHaveText('3 changes1 staged');
  await expect(changes(page)).toHaveAttribute('aria-selected', 'true');
  await expect(message(page)).toBeVisible();
  await expect(page.getByRole('option', { selected: true })).toHaveCount(1);
  await expect(list(page)).toBeFocused();

  await page.keyboard.press('ArrowDown');
  await expect(list(page)).toBeFocused();
  await expectSelected(page, 0);
  await expect(changes(page)).toHaveAttribute('aria-selected', 'false');
  await expect(details(page).getByText('Show branches, commits and details in one calm view', { exact: true })).toBeVisible();
  await expect(message(page)).toHaveCount(0);

  await page.keyboard.press('ArrowDown');
  await expectSelected(page, 1);
  await page.keyboard.press('PageDown');
  await expect(commit(page, 1)).toHaveAttribute('aria-selected', 'false');
  await page.keyboard.press('Home');
  await expect(changes(page)).toHaveAttribute('aria-selected', 'true');
  await expect(list(page)).toHaveAttribute('aria-activedescendant', 'changes-option');
  await page.keyboard.press('ArrowUp');
  await expect(changes(page)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('End');
  await expect(page.getByRole('option', { selected: true })).toBeInViewport({ ratio: 1 });
  await expect(changes(page)).toHaveAttribute('aria-selected', 'false');
});

test('goes into the details with Enter or the right arrow and comes back with Escape or the left arrow', async ({ page }) => {
  await open(page);
  await list(page).focus();
  await page.keyboard.press('Enter');
  await expect(details(page).locator('[data-change-row-id]').first()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(list(page)).toBeFocused();

  await page.keyboard.press('ArrowDown');
  await expectSelected(page, 0);
  await page.keyboard.press('ArrowRight');
  const files = details(page).locator('[data-file-path]');
  await expect(files.nth(0)).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(files.nth(1)).toBeFocused();
  await expectSelected(page, 0);
  await page.keyboard.press('ArrowLeft');
  await expect(list(page)).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(files.nth(1)).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(list(page)).toBeFocused();
  await expectSelected(page, 0);
});

test('keeps the commit selected on a second click and offers no close button', async ({ page }) => {
  await open(page);
  await commit(page, 3).click();
  await expectSelected(page, 3);
  await expect(list(page)).toBeFocused();
  await commit(page, 3).click();
  await expectSelected(page, 3);
  await expect(details(page).getByRole('button', { name: 'Close', exact: true })).toHaveCount(0);

  await commit(page, 5).click({ modifiers: ['Shift'] });
  await expect(page.getByRole('option', { selected: true })).toHaveCount(3);
  await expect(details(page).getByRole('toolbar', { name: '3 commits selected', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('option', { selected: true })).toHaveCount(1);
  await expectSelected(page, 3);
});

test('rows and tabs react to the press, buttons inside them only to the click', async ({ page }) => {
  await open(page, 'focus-tabs');
  const tabs = header(page).locator('[data-repo-path]');
  await commit(page, 2).hover();
  await page.mouse.down();
  await expectSelected(page, 2);
  const file = details(page).locator('[data-file-path]').nth(1);
  await commit(page, 4).hover();
  await page.mouse.up();
  await expectSelected(page, 2);
  await expect(list(page)).toBeFocused();

  await commit(page, 5).hover();
  await page.mouse.down({ button: 'right' });
  await page.mouse.up({ button: 'right' });
  await expect(page.getByRole('menu')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expectSelected(page, 2);

  await file.hover();
  await page.mouse.down();
  await expect(file).toHaveAttribute('aria-pressed', 'true');
  await expect(file).toHaveAttribute('tabindex', '0');
  await page.mouse.up();
  const first = details(page).locator('[data-file-path]').first();
  await first.focus();
  await page.keyboard.press('Enter');
  await expect(first).toHaveAttribute('aria-pressed', 'true');

  const api = tabs.filter({ hasText: 'atlas-api' });
  await api.hover();
  await api.getByRole('button', { name: /^Close/ }).hover();
  await page.mouse.down();
  await expect(tabs.filter({ hasText: 'atlas-web' })).toHaveAttribute('aria-current', 'true');
  await api.hover({ position: { x: 20, y: 12 } });
  await page.mouse.up();
  await expect(tabs).toHaveCount(3);
  await page.mouse.down();
  await expect(api).toHaveAttribute('aria-current', 'true');
  await expect(list(page)).toBeFocused();
  await page.mouse.up();
  await page.keyboard.press('ArrowDown');
  await expect(changes(page)).toHaveAttribute('aria-selected', 'false');
});

test('uses one workspace for changes and commits and keeps the scroll position', async ({ page }) => {
  await open(page);
  const scroller = list(page).locator('ul').locator('..');
  await scroller.evaluate(element => { element.scrollTop = 900; element.dataset.instance = 'first'; });
  await page.keyboard.press('ControlOrMeta+1');
  await expect(message(page)).toBeVisible();
  await page.keyboard.press('ControlOrMeta+2');
  await expect(message(page)).toHaveCount(0);
  await expect(scroller).toHaveAttribute('data-instance', 'first');
  expect(await scroller.evaluate(element => element.scrollTop)).toBe(900);
});

test('jumps to HEAD and to the commit message', async ({ page }) => {
  await open(page);
  await commit(page, 6).click();
  await page.keyboard.press('ControlOrMeta+0');
  await expectSelected(page, 1);
  await expect(list(page)).toBeFocused();
  await page.keyboard.press('ControlOrMeta+9');
  await expect(message(page)).toBeFocused();
  await expect(changes(page)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Escape');
  await expect(list(page)).toBeFocused();
});

test('opens the search with a shortcut, steps through matches, and closes and clears it', async ({ page }) => {
  await open(page);
  const field = page.getByRole('textbox', { name: 'Commit search', exact: true });
  await expect(field).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+f');
  await expect(field).toBeFocused();
  await field.fill('stash');
  await expect.poll(async () => (await calls(page, 'repo_search_commits')).length).toBeGreaterThan(0);
  await expect(page.getByRole('button', { name: 'Next search match', exact: true })).toBeEnabled();
  await page.keyboard.press('Enter');
  await expectSelected(page, 8);
  await expect(field).toBeFocused();
  await page.keyboard.press('Enter');
  await expectSelected(page, 9);
  await page.keyboard.press('Escape');
  await expect(field).toHaveCount(0);
  await expect(list(page)).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expectSelected(page, 10);

  const button = page.getByRole('button', { name: 'Search and filter commits', exact: true });
  await button.click();
  await page.getByRole('search').getByRole('button', { name: 'Filters', exact: true }).click();
  const author = page.getByLabel('Author', { exact: true });
  await author.fill('Sam');
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page.getByRole('status').filter({ hasText: /commits loaded/ })).toBeVisible();
  await expect(commit(page, 0)).toHaveCount(0);
  await expect(commit(page, 6)).toBeVisible();
  await author.press('Escape');
  await expect(page.getByRole('search')).toHaveCount(0);
  await expect(commit(page, 0)).toBeVisible();
});

test('leaves the view behind an open palette alone', async ({ page }) => {
  await open(page);
  await commit(page, 6).click();
  await expectSelected(page, 6);
  await page.keyboard.press('ControlOrMeta+k');
  const palette = page.getByRole('dialog');
  await expect(palette.getByRole('combobox')).toBeFocused();
  for (const keys of ['f', 'Shift+f', 'Alt+s', '0', '9']) await page.keyboard.press(`ControlOrMeta+${keys}`);
  await page.keyboard.press('Escape');
  await expect(palette).toHaveCount(0);
  await expectSelected(page, 6);
  await expect(page.getByRole('search')).toHaveCount(0);
  await expect(sidebar(page)).toBeVisible();
  await expect(sidebar(page).getByRole('searchbox')).toHaveCount(0);
});

test('shows branches first and the other places only when there is something in them', async ({ page }) => {
  await open(page);
  const places = sidebar(page);
  const section = (name: string) => places.getByRole('button', { name: new RegExp(`^${name}\\s*\\d+$`) });
  await expect(section('Local')).toHaveAttribute('aria-expanded', 'true');
  await expect(section('Remote')).toHaveAttribute('aria-expanded', 'false');
  await expect(section('Tags')).toHaveAttribute('aria-expanded', 'false');
  await expect(places.locator('[data-location-row]')).toHaveText(['Commits', 'Pull requests', 'CI', 'Stash1']);
  await expect(places.getByText('Stacks')).toHaveCount(0);

  await expect(places.getByRole('searchbox')).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+Shift+f');
  await expect(places.getByRole('searchbox', { name: 'Filter branches', exact: true })).toBeFocused();
  await page.keyboard.type('rel');
  await expect(section('Local')).toHaveText('Local1');
  await expect(section('Remote')).toHaveAttribute('aria-expanded', 'true');
  await expect(section('Tags')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(places.getByRole('searchbox')).toHaveCount(0);
  await expect(section('Local')).toHaveText('Local6');
  await expect(section('Tags')).toHaveAttribute('aria-expanded', 'false');

  await page.keyboard.press('ControlOrMeta+Alt+s');
  await expect(places).toHaveCount(0);
  await page.reload();
  await expect(commit(page, 0)).toBeVisible();
  await expect(places).toHaveCount(0);
  await page.getByRole('button', { name: 'Show or hide the sidebar', exact: true }).click();
  await expect(places).toBeVisible();
});

test('selects the tip of a branch, also when it is far down in the history', async ({ page }) => {
  await open(page);
  await sidebar(page).locator('[data-branch-name="release/2.4"]').click();
  await expectSelected(page, 12);
  await sidebar(page).locator('[data-branch-name="archive/2023"]').click();
  await expect(details(page).getByText('Archive the 2023 prototype')).toBeVisible();
  await expect(page.getByRole('option', { selected: true })).toHaveCount(0);
  await commit(page, 12).click();
  await expectSelected(page, 12);
});

test('shows what is waiting for pull and push and runs both', async ({ page }) => {
  await open(page);
  const pull = header(page).getByRole('button', { name: /^Pull changes/ });
  const push = header(page).getByRole('button', { name: /^Push(?!: Options)/ });
  await expect(pull).toHaveText('Pull3');
  await expect(push).toHaveText('Push2');
  await pull.click();
  await expect(pull).toHaveAttribute('aria-busy', 'true');
  await expect(push).toHaveAttribute('aria-disabled', 'true');
  await expect(pull).toHaveText('Pull');
  await expect(pull).not.toHaveAttribute('aria-busy');
  expect(await calls(page, 'git_pull')).toEqual([expect.objectContaining({ path: '/tmp/atlas-web', strategy: 'merge' })]);

  await header(page).getByRole('button', { name: 'Push: Options', exact: true }).click();
  await page.getByRole('menuitemcheckbox', { name: /--dry-run/ }).click();
  await page.keyboard.press('Escape');
  await expect(push).toHaveAccessibleName(/dry run/i);
  await push.click();
  await expect(push).toHaveText('Push');
  expect(await calls(page, 'git_push')).toEqual([expect.objectContaining({ path: '/tmp/atlas-web', dryRun: true })]);
});

test('shows one repository as a name and several as tabs, and restores each one', async ({ page }) => {
  await open(page);
  await expect(header(page).locator('[data-repo-path]')).toHaveCount(0);
  await expect(header(page).getByRole('button', { name: /atlas-web/ })).toBeVisible();

  await open(page, 'focus-tabs');
  const tabs = header(page).locator('[data-repo-path]');
  await expect(tabs).toHaveCount(3);
  await expect(tabs.filter({ hasText: 'atlas-web' })).toHaveAttribute('aria-current', 'true');
  await expect(header(page).getByRole('button', { name: /Browse open repositories/ })).toHaveCount(0);
  await commit(page, 2).click();
  await expectSelected(page, 2);
  const secondFile = details(page).locator('[data-file-path]').nth(1);
  await secondFile.click();
  await expect(secondFile).toHaveAttribute('aria-pressed', 'true');
  await tabs.filter({ hasText: 'atlas-api' }).click();
  await expect(changes(page)).toHaveText('No changes');
  await expect(list(page).getByText('Return the page size with every list')).toBeVisible();
  await expect(details(page).getByText('Return the page size with every list', { exact: true })).toBeVisible();
  await tabs.filter({ hasText: 'atlas-web' }).click();
  await expectSelected(page, 2);
  await expect(secondFile).toHaveAttribute('aria-pressed', 'true');
});

test('shows the page name and a way back outside the repository', async ({ page }) => {
  await open(page);
  await commit(page, 4).click();
  await expectSelected(page, 4);
  await page.keyboard.press('ControlOrMeta+,');
  await expect(header(page).getByText('Settings', { exact: true })).toBeVisible();
  await expect(header(page).getByRole('button', { name: /^Pull changes/ })).toHaveCount(0);
  await expect(sidebar(page)).toHaveCount(0);
  await header(page).getByRole('link', { name: 'Back to atlas-web', exact: true }).click();
  await expectSelected(page, 4);
});

test('waits for the status before it picks a row and does not override the user', async ({ page }) => {
  await page.addInitScript(() => {
    const original = window.setTimeout;
    window.setTimeout = ((run: TimerHandler, delay?: number, ...args: unknown[]) => (delay === 1500 ? 0 : original(run, delay, ...args))) as typeof window.setTimeout;
  });
  await open(page, 'focus-slow-status');
  await expect(page.getByRole('option', { selected: true })).toHaveCount(0);
  await expect(details(page).locator('[aria-busy="true"]')).toHaveCount(1);
  await page.evaluate(() => window.dispatchEvent(new Event('release-status')));
  await expect(changes(page)).toHaveAttribute('aria-selected', 'true');
  await expect(details(page).locator('[aria-busy="true"]')).toHaveCount(0);

  await page.goto('/?scene=focus-slow-status');
  await commit(page, 4).click();
  await page.evaluate(() => window.dispatchEvent(new Event('release-status')));
  await expect(changes(page)).toHaveText('3 changes1 staged');
  await expectSelected(page, 4);
});

test('has no changes row in a bare repository', async ({ page }) => {
  await open(page, 'focus-bare');
  await expect(changes(page)).toHaveCount(0);
  await expectSelected(page, 0);
  await expect(details(page).getByRole('status').filter({ hasText: 'This bare repository has no working copy.' })).toBeVisible();
});

test('stays quiet in a clean repository', async ({ page }) => {
  await open(page, 'focus-clean');
  await expect(changes(page)).toHaveText('No changes');
  await expectSelected(page, 0);
  await expect(header(page).getByRole('button', { name: 'Pull changes', exact: true })).toHaveText('Pull');
  const controls = header(page).getByRole('button').filter({ visible: true });
  expect(await controls.count()).toBeLessThanOrEqual(9);
});

test('commit files sit above the diff in a narrow window and next to it in a wide one', async ({ page }) => {
  await open(page, 'focus', { width: 1280, height: 800 });
  await commit(page, 1).click();
  await expectSelected(page, 1);
  const file = details(page).locator('[data-file-path]').last();
  const diff = details(page).locator('[data-diff-scroller]');
  const boxes = async () => ({ file: (await file.boundingBox())!, diff: (await diff.boundingBox())! });
  await expect(diff).toBeVisible();
  const narrow = await boxes();
  expect(narrow.file.y + narrow.file.height).toBeLessThan(narrow.diff.y);
  expect(narrow.diff.y - narrow.file.y - narrow.file.height).toBeLessThan(80);
  expect(Math.abs(narrow.file.width - narrow.diff.width)).toBeLessThan(24);
  await page.setViewportSize({ width: 1800, height: 900 });
  await expect.poll(async () => { const wide = await boxes(); return wide.file.x + wide.file.width <= wide.diff.x; }).toBe(true);
});

test('single keys act on the selected row while the list has the keyboard, but never while typing', async ({ page }) => {
  await open(page);
  await commit(page, 2).click();
  await expect(list(page)).toBeFocused();
  await page.keyboard.press('c');
  const question = page.getByRole('alertdialog');
  await expect(question).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(question).toHaveCount(0);
  await expect(list(page)).toBeFocused();
  await page.keyboard.press('ControlOrMeta+f');
  await page.keyboard.type('cry');
  await expect(page.locator('input:focus')).toHaveValue('cry');
  await expect(question).toHaveCount(0);
  await page.keyboard.press('Escape');
  await changes(page).click();
  await expect(message(page)).toBeVisible();
  const staged = () => calls(page, 'unstage_files');
  await page.keyboard.press('s');
  await expect.poll(async () => (await staged()).length).toBe(1);
  await message(page).fill('');
  await page.keyboard.type('s');
  await expect(message(page)).toHaveValue('s');
  expect(await staged()).toHaveLength(1);
});

test('Escape closes blame first and then goes back to the list', async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    const invoke = window.__L8GIT_TEST_INVOKE__!;
    window.__L8GIT_TEST_INVOKE__ = async (command, args) => command === 'repo_blame'
      ? [{ commit_hash: '3'.repeat(40), short_hash: '3333333', author: 'Mira Vogt', date: '', timestamp: 1_760_000_000, summary: 'Start', line_no: 1, content: 'first line' }]
      : invoke(command, args);
  });
  await commit(page, 2).click();
  await expectSelected(page, 2);
  await details(page).locator('[data-file-path]').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: /blame/i }).click();
  await expect(details(page).getByText('first line', { exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Close blame', exact: true })).toHaveCount(0);
  expect(await details(page).evaluate(node => node.contains(document.activeElement))).toBe(true);
  await page.keyboard.press('Escape');
  await expect(list(page)).toBeFocused();
  await expectSelected(page, 2);
});

test('finishes a commit although another row is clicked right after the shortcut', async ({ page }) => {
  await open(page);
  await message(page).fill('Commit and move on');
  await page.evaluate(() => {
    const invoke = window.__L8GIT_TEST_INVOKE__!;
    window.__L8GIT_TEST_INVOKE__ = async (command, args) => {
      if (command === 'repo_status') await new Promise<void>(resolve => window.addEventListener('release-commit', () => resolve(), { once: true }));
      return command === 'commit_changes' ? null : invoke(command, args);
    };
    const seen = window.__L8GIT_TEST_INVOKE__;
    window.__L8GIT_TEST_INVOKE__ = async (command, args) => {
      if (command === 'commit_changes') window.__L8GIT_TEST_CALLS__?.push({ command, args });
      return seen(command, args);
    };
  });
  await page.keyboard.press('ControlOrMeta+Enter');
  await commit(page, 4).click();
  await expectSelected(page, 4);
  await expect(message(page)).toHaveCount(0);
  await page.evaluate(() => window.dispatchEvent(new Event('release-commit')));
  await expect.poll(() => calls(page, 'commit_changes')).toMatchObject([{ message: 'Commit and move on' }]);
});

test('a running commit stays locked after leaving and coming back', async ({ page }) => {
  await open(page);
  await message(page).fill('Commit with a slow hook');
  await page.evaluate(() => {
    const invoke = window.__L8GIT_TEST_INVOKE__!;
    window.__L8GIT_TEST_INVOKE__ = async (command, args) => {
      if (command !== 'commit_changes') return invoke(command, args);
      window.__L8GIT_TEST_CALLS__?.push({ command, args });
      await new Promise<void>(resolve => window.addEventListener('release-hook', () => resolve(), { once: true }));
      return null;
    };
  });
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect.poll(() => calls(page, 'commit_changes')).toHaveLength(1);
  await commit(page, 2).click();
  await expectSelected(page, 2);
  await changes(page).click();
  await expect(message(page)).toHaveValue('Commit with a slow hook');
  await expect(message(page)).not.toBeEditable();
  await page.keyboard.press('ControlOrMeta+Enter');
  await page.evaluate(() => window.dispatchEvent(new Event('release-hook')));
  await expect(message(page)).toHaveValue('');
  await expect(message(page)).toBeEditable();
  expect(await calls(page, 'commit_changes')).toHaveLength(1);
});

test('says why a commit did not happen although the panel was left', async ({ page }) => {
  await open(page);
  await message(page).fill('Commit without files');
  await page.evaluate(() => {
    const invoke = window.__L8GIT_TEST_INVOKE__!;
    window.__L8GIT_TEST_INVOKE__ = async (command, args) => {
      if (command !== 'repo_status') return invoke(command, args);
      await new Promise<void>(resolve => window.addEventListener('release-commit', () => resolve(), { once: true }));
      return [];
    };
  });
  await page.keyboard.press('ControlOrMeta+Enter');
  await commit(page, 3).click();
  await expectSelected(page, 3);
  await page.evaluate(() => window.dispatchEvent(new Event('release-commit')));
  await expect(page.locator('[data-sonner-toast]').filter({ hasText: 'Stage the changes you want to commit.' })).toBeVisible();
  expect(await calls(page, 'commit_changes')).toEqual([]);
});

test('keeps unsaved text of the file editor while another commit is shown', async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    const invoke = window.__L8GIT_TEST_INVOKE__!;
    window.__L8GIT_TEST_INVOKE__ = async (command, args) => {
      if (command === 'repo_file_content_at') return 'committed';
      return command === 'repo_read_file' ? 'working' : invoke(command, args);
    };
  });
  await chooseDiffOption(page, 'Edit', 'menuitemradio');
  const modified = page.locator('.monaco-diff-editor .modified .view-lines[role="presentation"]');
  const save = page.getByRole('button', { name: 'Save', exact: true });
  await expect(modified).toContainText('working');
  await modified.click();
  await page.keyboard.press('End');
  await page.keyboard.insertText(' draft');
  await expect(save).toBeEnabled();
  await commit(page, 2).click();
  await expectSelected(page, 2);
  await changes(page).click();
  await expect(modified).toContainText('working draft');
  await expect(save).toBeEnabled();
  await modified.click();
  await page.keyboard.press(`${await page.evaluate(() => navigator.userAgent.includes('Macintosh') ? 'Meta' : 'Control')}+z`);
  await expect(save).toHaveCount(0);
  await expect(modified).not.toContainText('draft');
});

test('unsaved text never hides that the file changed on disk meanwhile', async ({ page }) => {
  await open(page);
  await page.evaluate(() => {
    let disk = 'working';
    window.addEventListener('agent-writes', () => { disk = 'written by an agent'; });
    const invoke = window.__L8GIT_TEST_INVOKE__!;
    window.__L8GIT_TEST_INVOKE__ = async (command, args) => {
      if (command === 'repo_file_content_at') return 'committed';
      return command === 'repo_read_file' ? disk : invoke(command, args);
    };
  });
  await chooseDiffOption(page, 'Edit', 'menuitemradio');
  const modified = page.locator('.monaco-diff-editor .modified .view-lines[role="presentation"]');
  await expect(modified).toContainText('working');
  await modified.click();
  await page.keyboard.press('End');
  await page.keyboard.insertText(' draft');
  await commit(page, 2).click();
  await expectSelected(page, 2);
  await page.evaluate(() => window.dispatchEvent(new Event('agent-writes')));
  await changes(page).click();
  await expect(modified).toContainText('working draft');
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: 'Compare with disk', exact: true }).click();
  await expect(page.locator('.monaco-diff-editor .original .view-lines[role="presentation"]')).toContainText('written by an agent');
});

test('a remembered file filter does not take the keyboard away from the list', async ({ page }) => {
  await open(page);
  await expect(message(page)).toBeVisible();
  await page.keyboard.press('ControlOrMeta+Alt+KeyF');
  const filter = details(page).getByRole('textbox', { name: /filter/i });
  await expect(filter).toBeFocused();
  await page.keyboard.type('tsx');
  await commit(page, 1).click();
  await expectSelected(page, 1);
  await page.keyboard.press('ArrowUp');
  await page.keyboard.press('ArrowUp');
  await expect(changes(page)).toHaveAttribute('aria-selected', 'true');
  await expect(filter).toHaveValue('tsx');
  await expect(list(page)).toBeFocused();
  await filter.press('Escape');
  await expect(filter).toHaveCount(0);
  await expect(details(page).locator('[data-change-row-id]:focus')).toHaveCount(1);
});
