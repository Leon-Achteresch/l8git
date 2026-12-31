import { expect, test, type Page } from '@playwright/test';

const files = (page: Page) => page.getByTestId('files');
const message = (page: Page) => page.getByRole('textbox', { name: 'Commit message', exact: true });
const row = (page: Page, checkbox: string) => files(page).getByRole('button', { name: checkbox, exact: true }).locator('..');
const calls = (page: Page, command: string) => page.evaluate(
  name => (window.__L8GIT_TEST_CALLS__ ?? []).filter(call => call.command === name).map(call => call.args), command,
);

const visibleControls = (page: Page, landmarks: string[]) => page.evaluate(selectors => {
  let root = document.querySelector<HTMLElement>(selectors[0])!;
  while (selectors.some(selector => !root.matches(selector) && !root.querySelector(selector))) root = root.parentElement!;
  return [...root.querySelectorAll<HTMLElement>('button, input, textarea, select, a[href], [role="button"], [role="tab"]')]
    .filter(control => control.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && !control.closest('[data-file-path], [data-diff-scroller]'))
    .map(control => control.getAttribute('aria-label') ?? control.innerText.replace(/\s+/g, ' ').trim());
}, landmarks);

async function commitWhileStaging(page: Page, failure = '') {
  await page.goto('/?scene=performance&lang=en');
  await message(page).fill('Commit two files');
  await files(page).getByRole('button', { name: 'Stage files/file-0000.txt', exact: true }).click();
  await expect(files(page).getByRole('button', { name: 'Unstage files/file-0000.txt', exact: true })).toBeVisible();
  await page.evaluate(error => {
    const invoke = window.__L8GIT_TEST_INVOKE__!;
    window.__L8GIT_TEST_INVOKE__ = async (command, args) => {
      if (command !== 'stage_files') return invoke(command, args);
      await new Promise<void>(resolve => window.addEventListener('finish-stage', () => resolve(), { once: true }));
      if (error) throw error;
      return invoke(command, args);
    };
  }, failure);
  await files(page).getByRole('button', { name: 'Stage files/file-0001.txt', exact: true }).click();
  await page.keyboard.press('ControlOrMeta+Enter');
  await page.waitForTimeout(150);
  expect(await calls(page, 'commit_changes')).toEqual([]);
  await page.evaluate(() => window.dispatchEvent(new Event('finish-stage')));
}

test('a commit waits for a running stage call and takes only what was staged', async ({ page }) => {
  await commitWhileStaging(page);
  await expect.poll(() => calls(page, 'commit_changes')).toMatchObject([{ message: 'Commit two files' }]);
  expect((await calls(page, 'stage_files')).map(args => args?.files)).toEqual([['files/file-0000.txt'], ['files/file-0001.txt']]);
});

test('a commit stops when the stage call it waited for fails', async ({ page }) => {
  await commitWhileStaging(page, 'index.lock exists');
  await expect(page.getByRole('alert').filter({ hasText: 'index.lock exists' })).toBeVisible();
  expect(await calls(page, 'commit_changes')).toEqual([]);
  await expect(message(page)).toHaveValue('Commit two files');
});

test('files can be staged, reviewed, discarded and committed without a mouse', async ({ page }) => {
  await page.goto('/?scene=performance&lang=en');
  const name = (index: number) => `files/file-${String(index).padStart(4, '0')}.txt`;
  const staged = async () => (await calls(page, 'stage_files')).map(args => args?.files);
  await row(page, `Stage ${name(0)}`).click();
  await page.keyboard.press('ArrowDown');
  await expect(row(page, `Stage ${name(1)}`)).toBeFocused();
  await page.keyboard.press('Space');
  await expect(row(page, `Unstage ${name(1)}`)).toBeVisible();
  await expect(row(page, `Stage ${name(2)}`)).toBeFocused();
  await page.keyboard.press('Shift+ArrowDown');
  await page.keyboard.press('Enter');
  await expect(row(page, `Unstage ${name(3)}`)).toBeVisible();
  expect(await staged()).toEqual([[name(1)], [name(2), name(3)]]);

  await expect(row(page, `Stage ${name(4)}`)).toBeFocused();
  await page.keyboard.press('ArrowRight');
  await expect(page.locator('[data-diff-scroller]')).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(row(page, `Stage ${name(4)}`)).toBeFocused();
  await page.keyboard.press('Backspace');
  const dialog = page.getByRole('alertdialog', { name: 'Discard changes?', exact: true });
  await expect(dialog).toContainText(name(4));
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  await message(page).fill('Commit from the keyboard');
  await row(page, `Stage ${name(4)}`).click();
  await page.keyboard.press('ControlOrMeta+Enter');
  await expect.poll(() => calls(page, 'commit_changes')).toMatchObject([{ message: 'Commit from the keyboard' }]);
  expect(await staged()).toHaveLength(2);
});

test('the file filter answers to its shortcut', async ({ page }) => {
  await page.goto('/?scene=working-rename&lang=en');
  const other = files(page).getByRole('button', { name: 'Stage other.txt', exact: true });
  const current = files(page).getByRole('button', { name: 'Stage src/current.ts', exact: true });
  await expect(other).toBeVisible();
  await page.keyboard.press('ControlOrMeta+Alt+KeyF');
  const filter = files(page).getByRole('textbox', { name: 'Filter files...', exact: true });
  await expect(filter).toBeFocused();
  await filter.fill('other');
  await expect(current).toHaveCount(0);
  await filter.press('ArrowDown');
  await expect(other.locator('..')).toBeFocused();
  await page.keyboard.press('ControlOrMeta+Alt+KeyF');
  await expect(filter).toBeFocused();
  await filter.press('Escape');
  await expect(filter).toHaveValue('');
  await expect(current).toBeVisible();
});

test('a commit shows its message, one meta line and one menu for everything else', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 860 });
  await page.goto('/?scene=performance-inspect&lang=en');
  await page.locator('[data-commit-hash]').first().click();
  const detail = page.getByRole('region', { name: 'Commit details', exact: true });
  await detail.locator('[data-file-path]').first().click();
  await expect(detail.locator('[data-diff-scroller]')).toBeVisible();
  await expect(detail.getByRole('heading', { level: 2 })).toHaveCSS('font-size', '15px');
  await expect.poll(() => visibleControls(page, ['section[aria-label="Commit details"]'])).toEqual([
    'Commit actions', 'Close', 'Copy hash: 00000000', 'Filter file paths…', 'Diff display options',
  ]);
  await expect(detail).not.toContainText(/diff --git|index 1111111|AuthorDate|@@/);

  await detail.getByRole('button', { name: 'Commit actions', exact: true }).click();
  await expect(page.getByRole('menuitem').or(page.getByRole('menuitemcheckbox'))).toHaveText([
    'Explain this commit', 'Local Git note', 'Metadata', 'Refresh',
  ]);
  await page.getByRole('menuitemcheckbox', { name: 'Metadata', exact: true }).click();
  const metadata = detail.getByRole('region', { name: 'Metadata', exact: true });
  await expect(metadata).toBeFocused();
  await expect(metadata).toContainText('AuthorDate:');
  await metadata.getByRole('button', { name: 'Close: Metadata', exact: true }).click();
  await expect(metadata).toHaveCount(0);
  await expect(detail).toBeFocused();
});

test('commit details name file changes in sentences and never show raw Git lines', async ({ page }) => {
  await page.setViewportSize({ width: 1400, height: 860 });
  await page.goto('/?scene=performance-inspect&lang=en');
  await page.locator('[data-commit-hash]').first().click();
  const detail = page.getByRole('region', { name: 'Commit details', exact: true });
  await detail.locator('[data-file-path]').first().click();
  const diff = detail.locator('[data-diff-scroller]');
  await expect(diff).toBeVisible();
  for (const [index, [header, sentence]] of [
    ['similarity index 91%\nrename from docs/old name.txt\nrename to example.txt\nindex 1111111..2222222 100644', 'Renamed from docs/old name.txt'],
    ['old mode 100644\nnew mode 100755\nindex 1111111..2222222', 'File mode changed: 100644 → 100755'],
    ['new file mode 100644\nindex 0000000..2222222', 'New file'],
    ['deleted file mode 100644\nindex 1111111..0000000', 'Deleted file'],
  ].entries()) {
    const patch = `diff --git a/example.txt b/example.txt\n${header}\n--- a/example.txt\n+++ b/example.txt\n@@ -7 +7 @@ function example() {\n-before\n+after\n`;
    await page.evaluate(text => {
      const invoke = window.__L8GIT_TEST_INVOKE__!;
      window.__L8GIT_TEST_INVOKE__ = async (command, args) => command === 'repo_commit_file_diff' ? { diff: text, is_binary: false } : invoke(command, args);
    }, patch);
    await detail.locator('[data-file-path]').nth(index + 1).click();
    await expect(diff.getByText(sentence, { exact: true })).toBeVisible();
    await expect(diff.getByText('function example() {', { exact: true })).toBeVisible();
    await expect(diff).not.toContainText(/diff --git|index [01]{7}|^--- |\+\+\+ |similarity|rename (?:from|to)|(?:old|new|deleted file) mode|@@/m);
  }
});
