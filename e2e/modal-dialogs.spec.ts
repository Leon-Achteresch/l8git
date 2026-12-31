import { expect, test, type Page } from '@playwright/test';

const commits = (page: Page) => page.locator('[data-commit-hash]');
const details = (page: Page) => page.getByRole('region', { name: 'Commit details', exact: true });
const newBranch = (page: Page) => page.getByRole('dialog', { name: 'New branch', exact: true });
const calls = (page: Page, command: string) =>
  page.evaluate(name => (window.__L8GIT_TEST_CALLS__ ?? []).filter(call => call.command === name).map(call => call.args), command);

async function open(page: Page) {
  await page.goto('/?scene=performance-app&layout=rail&lang=en&menu=html');
  await expect(page.getByTestId('repository-sidebar')).toBeVisible({ timeout: 15_000 });
  await page.evaluate(() => window.__L8GIT_PERF__!.ui.getState().setSidebarTab('history'));
  await expect(commits(page).first()).toBeVisible();
}

async function branchFromCommit(page: Page) {
  await open(page);
  await commits(page).nth(3).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Branch from here', exact: true }).click();
  await expect(newBranch(page)).toBeVisible();
}

test('a dialog opened from a commit takes the focus, keeps it and gives it back', async ({ page }) => {
  await open(page);
  await commits(page).nth(3).click();
  await expect(details(page)).toBeVisible();
  const opened = await details(page).getByRole('heading').first().innerText();
  await commits(page).nth(3).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Branch from here', exact: true }).click();
  const name = newBranch(page).getByRole('textbox').first();
  await expect(name).toBeFocused();
  await page.keyboard.type('feature/quiet n');
  await expect(name).toHaveValue('feature/quiet n');
  for (let step = 0; step < 9; step++) {
    await page.keyboard.press('Tab');
    expect(await newBranch(page).evaluate(node => node.contains(document.activeElement))).toBe(true);
  }
  await newBranch(page).getByRole('button', { name: 'Cancel', exact: true }).focus();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ControlOrMeta+1');
  await expect(details(page).getByRole('heading').first()).toHaveText(opened);
  await page.keyboard.press('Escape');
  await expect(newBranch(page)).toHaveCount(0);
  await expect(details(page)).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await expect(details(page).getByRole('heading').first()).not.toHaveText(opened);
});

test('every dialog dims the page behind it', async ({ page }) => {
  await open(page);
  const dimmed = page.locator('[data-slot="dialog-overlay"]');
  await page.keyboard.press('ControlOrMeta+K');
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(dimmed).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await page.keyboard.press('Escape');
  await expect(dimmed).toHaveCount(0);
  await commits(page).nth(3).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Branch from here', exact: true }).click();
  await expect(newBranch(page)).toBeVisible();
  await expect(dimmed).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
});

test('no tooltip of the page lies above a dialog', async ({ page }) => {
  await page.goto('/?scene=compare-qualified&layout=rail&lang=en&menu=html');
  const repository = page.locator('[data-repo-path="/tmp/l8git-compare-other"]');
  await repository.click({ button: 'right' });
  const entry = page.getByRole('menuitem', { name: 'Show language stats', exact: true });
  await entry.click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(entry).toHaveCount(0);
  await page.waitForTimeout(400);
  await expect(page.locator('[data-slot="tooltip-content"]')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(repository).toBeFocused();
});

test('a dialog opened by a shortcut closes the tooltip under the mouse', async ({ page }) => {
  await open(page);
  const tooltip = page.locator('[data-slot="tooltip-content"]');
  await page.locator('[data-repo-path]').first().hover();
  await expect(tooltip).toHaveCount(1);
  await page.keyboard.press('ControlOrMeta+K');
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(tooltip).toHaveCount(0);
});

test('Escape in an open list closes only the list', async ({ page }) => {
  await branchFromCommit(page);
  const base = newBranch(page).getByRole('combobox');
  await base.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('option').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('option')).toHaveCount(0);
  await expect(newBranch(page)).toBeVisible();
  await expect(base).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(newBranch(page)).toHaveCount(0);
});

test('Enter confirms a dialog that asks only one question', async ({ page }) => {
  await open(page);
  await page.locator('[data-branch-name="feature/topic-0000"]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Merge into current branch…', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect.poll(() => calls(page, 'git_merge')).toMatchObject([{ branch: 'feature/topic-0000', strategy: 'ff' }]);
});

test('a dialog closes when another repository is shown', async ({ page }) => {
  await page.goto('/?scene=compare-qualified&layout=rail&lang=en');
  await page.getByRole('button', { name: 'New branch', exact: true }).first().click();
  await expect(newBranch(page)).toBeVisible();
  await page.locator('[data-repo-path="/tmp/l8git-compare-other"]').dispatchEvent('click');
  await expect(newBranch(page)).toHaveCount(0);
});

test('a message can be used while a dialog from a confirm box is open', async ({ page }) => {
  await open(page);
  await commits(page).nth(3).click();
  await expect(details(page)).toBeVisible();
  await page.evaluate(() => {
    const invoke = window.__L8GIT_TEST_INVOKE__!;
    window.__L8GIT_TEST_INVOKE__ = async (command, args) => {
      if (command === 'git_create_branch') throw 'branch taken already exists';
      return invoke(command, args);
    };
  });
  await page.keyboard.press('c');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Create branch', exact: true }).click();
  const name = newBranch(page).getByRole('textbox').first();
  await name.fill('taken');
  await page.keyboard.press('Enter');
  const toast = page.locator('[data-sonner-toast]').filter({ hasText: 'already exists' });
  await toast.getByRole('button', { name: 'Copy', exact: true }).click();
  await page.waitForTimeout(200);
  await expect(name).toHaveValue('taken');
});

test('the search shortcut searches the page that is on screen', async ({ page }) => {
  await open(page);
  await page.keyboard.press('ControlOrMeta+k');
  await page.keyboard.type('command log');
  await page.getByRole('option', { name: /command log/i }).first().click();
  const log = page.getByRole('textbox', { name: /status:failed/ });
  await expect(log).toBeVisible();
  await page.getByRole('button', { name: 'Close', exact: true }).last().focus();
  await page.keyboard.press('ControlOrMeta+f');
  await expect(log).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(log).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+f');
  await expect(page.locator('input:focus')).toHaveCount(1);
  await page.keyboard.type('Merge');
  await expect(page.locator('input:focus')).toHaveValue('Merge');
});
