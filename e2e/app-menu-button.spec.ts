import { expect, test, type Locator, type Page } from '@playwright/test';

test.describe.configure({ timeout: 60_000 });

const menuButton = (page: Page) => page.getByRole('button', { name: 'Menu', exact: true });
const item = (page: Page, name: string) => page.getByRole('menuitem', { name, exact: true });
const checkItem = (page: Page, name: string) => page.getByRole('menuitemcheckbox', { name });
const calls = (page: Page, command: string) =>
  page.evaluate(name => (window.__L8GIT_TEST_CALLS__ ?? []).filter(call => call.command === name), command);

async function openScene(page: Page, query = 'scene=palette&menu=web') {
  await page.goto(`/?${query}`);
  await expect(menuButton(page)).toBeVisible({ timeout: 30_000 });
}

async function openGroup(page: Page, group: string) {
  await menuButton(page).click();
  await item(page, group).hover({ timeout: 30_000 });
}

async function choose(page: Page, group: string, entry: Locator) {
  await openGroup(page, group);
  await expect(entry).toBeVisible();
  const [from, to] = [await item(page, group).boundingBox(), await entry.boundingBox()];
  if (!from || !to) throw new Error('The menu has no box');
  const row = from.y + from.height / 2;
  await page.mouse.move(from.x + 4, row, { steps: 3 });
  await page.mouse.move(to.x + to.width - 12, row);
  await entry.click();
}

test('opens all command groups, runs a command and gives focus back', async ({ page }) => {
  await openScene(page);
  await openGroup(page, 'Repository');
  await expect(page.getByRole('menu', { name: 'Menu' }).getByRole('menuitem')).toHaveText(
    ['File', 'Edit', 'View', 'Repository', 'Branch', 'Commit', 'Help'],
  );
  await expect(item(page, 'Fetch Options')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);

  await choose(page, 'Repository', page.getByRole('menuitem', { name: /^Fetch\s*(⌘|Ctrl|⌥|⇧)/ }));
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect.poll(async () => (await calls(page, 'git_fetch')).length).toBe(1);
  await expect(menuButton(page)).toBeFocused();
});

test('works with the keyboard alone and starts guided steps in the palette', async ({ page }) => {
  await openScene(page);
  await menuButton(page).focus();
  await page.keyboard.press('Enter');
  await expect(item(page, 'File')).toBeFocused({ timeout: 30_000 });
  await page.keyboard.type('b');
  await expect(item(page, 'Branch')).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(page.getByRole('menuitem', { name: /^Switch…/ })).toBeFocused();
  await page.keyboard.type('me');
  await expect(item(page, 'Merge…')).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('navigation', { name: 'Command steps', exact: true })).toContainText('Merge Branch…');
  await expect(page.getByRole('combobox')).toBeFocused();
  await expect(page.getByRole('menu')).toHaveCount(0);

  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await menuButton(page).focus();
  await page.keyboard.press('ArrowDown');
  await expect(item(page, 'File')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await expect(menuButton(page)).toBeFocused();
});

test('marks the open view and opens the activity dialog', async ({ page }) => {
  await openScene(page);
  await choose(page, 'View', checkItem(page, 'Commits'));
  await openGroup(page, 'View');
  await expect(checkItem(page, 'Commits')).toHaveAttribute('aria-checked', 'true');
  await expect(checkItem(page, 'Dashboard')).toHaveAttribute('aria-checked', 'false');
  await expect(checkItem(page, 'Hub')).toHaveAttribute('aria-checked', 'false');
  await expect(item(page, 'Inbox')).toBeVisible();
  await page.keyboard.press('Escape');

  await choose(page, 'View', item(page, 'Activity'));
  await expect(page.getByRole('dialog', { name: 'Activity & recovery' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
});

test('keeps the pages reachable that have no header icon', async ({ page }) => {
  await openScene(page);
  await choose(page, 'Help', page.getByRole('menuitem', { name: /^l8git Help/ }));
  await expect(page.getByRole('heading', { name: 'Help & workflows' })).toBeVisible();
  await choose(page, 'File', page.getByRole('menuitem', { name: /^Settings…/ }));
  await expect(page.getByRole('searchbox', { name: 'Search settings' })).toBeVisible();
  await choose(page, 'View', checkItem(page, 'Dashboard'));
  await expect(page.getByRole('heading', { name: 'Dashboard', exact: true })).toBeVisible();
});

test('disables repository commands when no repository is open', async ({ page }) => {
  await openScene(page, 'scene=app&menu=web');
  await openGroup(page, 'Repository');
  await expect(page.getByRole('menuitem', { name: /^Push/ }).first()).toHaveAttribute('aria-disabled', 'true');
  await expect(item(page, 'Fetch Options')).not.toHaveAttribute('aria-disabled', 'true');
  await item(page, 'File').hover();
  await expect(item(page, 'Close Repository')).toHaveAttribute('aria-disabled', 'true');
  await expect(item(page, 'Clone Repository…')).not.toHaveAttribute('aria-disabled', 'true');
});

test('menu shortcuts push, stash and zoom but leave an open dialog alone, and the menu finds the history search', async ({ page }) => {
  await openScene(page);
  await expect.poll(async () => {
    await page.keyboard.press('ControlOrMeta+Alt+ArrowUp');
    return (await calls(page, 'git_push')).length;
  }).toBeGreaterThan(0);

  await choose(page, 'Edit', page.getByRole('menuitem', { name: /^Find in History/ }));
  await expect(page.getByLabel('Commit search').or(page.getByRole('combobox'))).toBeFocused();
  await expect(async () => {
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0, { timeout: 500 });
  }).toPass();

  const scale = () => page.evaluate(() => Number.parseFloat(getComputedStyle(document.documentElement).fontSize));
  const normal = await scale();
  await page.keyboard.press('ControlOrMeta+Equal');
  await expect.poll(scale).toBeGreaterThan(normal);
  await page.keyboard.press('ControlOrMeta+Minus');
  await expect.poll(scale).toBe(normal);

  const pushes = (await calls(page, 'git_push')).length;
  const dialogs = {
    'ControlOrMeta+K': page.getByRole('combobox'),
    'ControlOrMeta+Shift+S': page.getByRole('dialog', { name: 'Create stash', exact: true }),
  };
  for (const [key, dialog] of Object.entries(dialogs)) {
    await page.keyboard.press(key);
    await expect(dialog).toBeVisible();
    await page.keyboard.press('ControlOrMeta+Alt+ArrowUp');
    await page.keyboard.press('ControlOrMeta+Equal');
    await expect.poll(scale).toBeGreaterThan(normal);
    await page.keyboard.press('ControlOrMeta+Minus');
    await expect.poll(scale).toBe(normal);
    await page.keyboard.press('Escape');
  }
  expect(await calls(page, 'git_push')).toHaveLength(pushes);
});
