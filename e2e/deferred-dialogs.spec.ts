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

test('remote progress appears for a running fetch, follows its events and disappears at the end', async ({ page }) => {
  await page.evaluate(() => {
    const invoke = window.__L8GIT_TEST_INVOKE__!;
    window.__L8GIT_TEST_INVOKE__ = (command, args) => command === 'git_fetch'
      ? new Promise(resolve => { Object.assign(window, { __fetch: { args, finish: () => resolve('') } }); })
      : invoke(command, args);
  });
  await page.keyboard.press('ControlOrMeta+K');
  await page.getByRole('combobox').fill('>fetch');
  await page.getByRole('option', { name: en.appSearch.actionFetch }).first().click();

  const card = page.getByRole('status', { name: new RegExp(en.remoteProgress.op_fetch) });
  await expect(card).toContainText(en.remoteProgress.starting);
  await page.evaluate(() => {
    const { opId, path } = (window as unknown as { __fetch: { args: { opId: string; path: string } } }).__fetch.args;
    window.dispatchEvent(new CustomEvent('l8git-test:git-progress', { detail: { opId, repoPath: path, op: 'fetch', phase: 'Receiving objects', percent: 42, detail: '' } }));
  });
  await expect(card).toContainText('42%');
  await page.evaluate(() => (window as unknown as { __fetch: { finish: () => void } }).__fetch.finish());
  await expect(card).toHaveCount(0);
});

test('the repository overview loads on first use, filters and closes with Escape', async ({ page }) => {
  await page.evaluate(() => {
    const key = 'l8git-workspace-prefs';
    const saved = JSON.parse(localStorage.getItem(key) ?? '{"state":{},"version":0}');
    localStorage.setItem(key, JSON.stringify({ ...saved, state: { ...saved.state, shellLayout: 'expose' } }));
  });
  await page.reload();
  const button = page.getByRole('button', { name: en.shellLayout.exposeOpen, exact: true });
  await button.click();
  const overview = page.getByRole('dialog', { name: en.shellLayout.exposeOpen, exact: true });
  await expect(overview.getByRole('textbox')).toBeFocused();
  await overview.getByRole('textbox').fill('no-such-repository');
  await expect(overview).toContainText(en.repoTabPicker.empty);
  await page.keyboard.press('Escape');
  await expect(overview).toHaveCount(0);
  await button.click();
  await expect(overview).toBeVisible();
});

test('pending check reminders are polled after startup, also while the window never paints', async ({ page }) => {
  await page.addInitScript(() => {
    window.requestAnimationFrame = () => 0;
    window.requestIdleCallback = () => 0;
    const account = { provider: 'github', host: 'github.com', login: 'octo', name: null, avatarUrl: null };
    localStorage.setItem('l8git.hub.v1', JSON.stringify({ state: { accounts: [account], activeKey: 'octo@github.com', pinned: [] }, version: 0 }));
    const subject = JSON.stringify([JSON.stringify(['github', 'github.com', 'octo', 'acme/app']), 'pull', 7]);
    localStorage.setItem('l8git-github-workspace-v1', JSON.stringify({ state: { reminders: { r: { subject, headSha: 'a'.repeat(40), checkName: 'build', when: 'completed', deliveredAt: null } } }, version: 0 }));
  });
  await page.goto('/?scene=palette');
  await expect.poll(() => page.evaluate(() => (window.__L8GIT_TEST_CALLS__ ?? []).filter(call => call.command === 'pr_checks').map(call => call.args?.number)), { timeout: 15_000 }).toEqual([7]);
});

test('a branch switch before the deferred branch context has loaded still saves the view of the old branch', async ({ page }) => {
  let release = () => {};
  const released = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/*github-background*', async route => { await released; await route.continue(); });
  await page.goto('/?scene=palette');
  await expect(page.getByTestId('repository-sidebar')).toBeVisible();
  await page.evaluate(() => {
    const invoke = window.__L8GIT_TEST_INVOKE__!;
    window.__L8GIT_TEST_INVOKE__ = async (command, args) => {
      const result = await invoke(command, args);
      return command === 'open_repo' ? { ...result as object, branch: 'feature/login' } : result;
    };
  });
  await page.keyboard.press('ControlOrMeta+B');
  await page.getByRole('combobox').fill('feature/login');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: en.branchMenu.pickAria })).toContainText('feature/login');
  const contexts = () => page.evaluate(() => Object.keys(JSON.parse(localStorage.getItem('l8git-github-workspace-v1') ?? '{}').state?.branchContexts ?? {}).map(key => JSON.parse(key)[1]));
  expect(await contexts()).toEqual([]);
  release();
  await expect.poll(contexts).toEqual(['main']);
});

test('toasts stay available to assistive technology when the palette opens before the toaster has loaded', async ({ page }) => {
  let release = () => {};
  const released = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/*sonner*', async route => { await released; await route.continue(); });
  await page.goto('/?scene=palette');
  await page.getByRole('button', { name: en.appSearch.triggerPlaceholder, exact: true }).click();
  await expect(page.getByRole('combobox')).toBeFocused();
  await expect(page.getByRole('main')).toHaveCount(0);
  const toaster = page.locator('section[aria-live="polite"]');
  await expect(toaster).toHaveCount(0);
  release();
  await expect(toaster).toHaveCount(1);
  expect(await toaster.evaluate(element => !!element.closest('[aria-hidden="true"]'))).toBe(false);
});
