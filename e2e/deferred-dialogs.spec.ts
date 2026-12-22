import { readFileSync } from 'node:fs';
import { expect, test } from '@playwright/test';

const en = JSON.parse(readFileSync(new URL('../src/locales/en.json', import.meta.url), 'utf8'));

test.beforeEach(async ({ page }) => {
  await page.goto('/?scene=performance-app');
  await expect(page.getByTestId('repository-sidebar')).toBeVisible();
});

test('the sidebar loads its branch dialogs on first use', async ({ page }) => {
  const sidebar = page.getByTestId('repository-sidebar');
  await sidebar.getByRole('button', { name: en.sidebar.newBranchAria, exact: true }).click();
  const create = page.getByRole('dialog', { name: en.newBranchDialog.dialogAria });
  await create.getByRole('textbox').first().fill('feature/deferred');
  await create.getByRole('button', { name: en.newBranchDialog.closeAria }).click();
  await expect(create).toHaveCount(0);

  await page.evaluate(() => {
    const invoke = window.__L8GIT_TEST_INVOKE__!;
    window.__L8GIT_TEST_INVOKE__ = async (command, args) => {
      if (command === 'delete_branch') throw 'error: the branch is not fully merged';
      return invoke(command, args);
    };
  });
  await sidebar.getByText('topic-0000', { exact: false }).first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: en.branch.delete, exact: true }).click();
  const force = page.getByRole('alertdialog', { name: en.sidebar.branchForceDeleteTitle });
  await expect(force).toContainText('feature/topic-0000');
  await force.getByRole('button', { name: en.common.cancel }).click();
  await expect(force).toHaveCount(0);
});

test('repository tab and header dialogs load on first use', async ({ page }) => {
  const tab = page.locator('[data-repo-path]').first();
  await tab.click({ button: 'right' });
  await page.getByRole('menuitem', { name: en.repoTab.showLanguages }).click();
  const languages = page.getByRole('dialog', { name: en.languageStats.dialogAria });
  await expect(languages).toContainText('TypeScript');
  await languages.getByRole('button', { name: en.languageStats.closeAria }).click();

  await tab.click({ button: 'right' });
  await page.getByRole('menuitem', { name: en.repoGroup.createFromRepo }).click();
  const group = page.getByRole('dialog').filter({ hasText: en.repoGroup.createTitle });
  await group.getByRole('textbox').fill('Work');
  await group.getByRole('button', { name: en.common.cancel }).click();
  await expect(group).toHaveCount(0);

  await page.getByRole('button', { name: en.audit.activity, exact: true }).click();
  await page.getByRole('dialog', { name: en.audit.activity }).getByRole('button', { name: en.undo.buttonLabel }).click();
  await expect(page.getByRole('alertdialog')).toBeVisible();
});
