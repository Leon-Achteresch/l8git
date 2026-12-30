import { expect, test, type Page } from '@playwright/test';

const hash = (index: number) => (0xabc0000 + index * 7919).toString(16).padStart(40, '3');
const list = (page: Page) => page.getByRole('listbox', { name: 'Changes and commits', exact: true });
const commit = (page: Page, index: number) => page.locator(`#commit-option-${hash(index)}`);
const newBranch = (page: Page) => page.getByRole('dialog', { name: 'New branch', exact: true });
const calls = (page: Page, command: string) =>
  page.evaluate(name => (window.__L8GIT_TEST_CALLS__ ?? []).filter(call => call.command === name).map(call => call.args), command);

async function open(page: Page, scene = 'focus') {
  await page.goto(`/?scene=${scene}`);
  await expect(list(page)).toBeVisible({ timeout: 15_000 });
}

async function branchFromCommit(page: Page, scene?: string) {
  await open(page, scene);
  await commit(page, 3).click();
  await expect(list(page)).toBeFocused();
  await commit(page, 3).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Branch from here', exact: true }).click();
  await expect(newBranch(page)).toBeVisible();
}

test('a dialog opened from a commit takes the focus, keeps it and gives it back', async ({ page }) => {
  await branchFromCommit(page);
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
  await expect(commit(page, 3)).toHaveAttribute('aria-selected', 'true');
  await page.keyboard.press('Escape');
  await expect(newBranch(page)).toHaveCount(0);
  await expect(list(page)).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(commit(page, 4)).toHaveAttribute('aria-selected', 'true');
});

test('Escape in an open list closes only the list', async ({ page }) => {
  await branchFromCommit(page);
  const base = newBranch(page).getByRole('combobox');
  await base.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('option', { name: 'main', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('option', { name: 'main', exact: true })).toHaveCount(0);
  await expect(newBranch(page)).toBeVisible();
  await expect(base).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(newBranch(page)).toHaveCount(0);
});

test('Enter confirms a dialog that asks only one question', async ({ page }) => {
  await open(page);
  await page.locator('[data-branch-name="fix/stash-order"]').click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Merge into current branch…', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect.poll(() => calls(page, 'git_merge')).toMatchObject([{ branch: 'fix/stash-order', strategy: 'ff' }]);
});

test('a dialog closes when another repository is shown', async ({ page }) => {
  await branchFromCommit(page, 'focus-tabs');
  await page.locator('[data-repo-path]').filter({ hasText: 'atlas-api' }).dispatchEvent('click');
  await expect(newBranch(page)).toHaveCount(0);
});
