import { expect, test, type Page } from '@playwright/test';
import { chooseDiffOption, openFileFilter } from './helpers';

const files = (page: Page) => page.getByTestId('files');
const message = (page: Page) => page.getByRole('textbox', { name: 'Commit message', exact: true });
const row = (page: Page, checkbox: string) => files(page).getByRole('button', { name: checkbox, exact: true }).locator('..');
const calls = (page: Page, command: string) => page.evaluate(
  name => (window.__L8GIT_TEST_CALLS__ ?? []).filter(call => call.command === name).map(call => call.args), command,
);

async function chooseCommitOption(page: Page, ...names: (string | RegExp)[]) {
  await page.getByRole('button', { name: 'Commit options', exact: true }).click();
  for (const name of names) {
    await page.getByRole('menuitem', { name }).or(page.getByRole('menuitemcheckbox', { name })).press('Enter');
  }
}

const visibleControls = (page: Page, landmarks: string[]) => page.evaluate(selectors => {
  let root = document.querySelector<HTMLElement>(selectors[0])!;
  while (selectors.some(selector => !root.matches(selector) && !root.querySelector(selector))) root = root.parentElement!;
  return [...root.querySelectorAll<HTMLElement>('button, input, textarea, select, a[href], [role="button"], [role="tab"]')]
    .filter(control => control.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) && !control.closest('[data-file-path], [data-diff-scroller]'))
    .map(control => control.getAttribute('aria-label') ?? control.innerText.replace(/\s+/g, ' ').trim());
}, landmarks);

test('the working copy shows one message field, one button and one menu per area', async ({ page }) => {
  await page.goto('/?scene=git-workflow&lang=en');
  await expect(page.locator('[data-diff-scroller]')).toBeVisible();
  await expect.poll(() => visibleControls(page, ['[data-testid="files"]', '[data-commit-message-input]'])).toEqual([
    'Filter files...', 'File list options', 'Unstaged 1', 'Stage all', 'Stage example.txt',
    'Diff display options',
    'Commit message', 'Commit options', 'Stage all and commit',
  ]);
  const diff = page.locator('[data-diff-scroller]');
  const stageHunk = diff.getByRole('button', { name: 'Stage hunk', exact: true });
  await expect(stageHunk.locator('..')).toHaveCSS('opacity', '0');
  await stageHunk.focus();
  await expect(stageHunk.locator('..')).toHaveCSS('opacity', '1');
  await message(page).focus();
  await expect(stageHunk.locator('..')).toHaveCSS('opacity', '0');
  await diff.getByText('reviewed content', { exact: true }).hover();
  await expect(stageHunk.locator('..')).toHaveCSS('opacity', '1');
  await expect(files(page).getByText('Nothing staged yet', { exact: true })).toBeVisible();
  await expect(page.getByRole('status').filter({ hasText: /\S/ })).toHaveCount(0);

  const subject = message(page);
  await subject.fill('x'.repeat(73));
  await expect(page.getByText('The subject has 73 characters. Aim for 72 or fewer so history is easy to scan.')).toBeVisible();
  await subject.fill('Short enough');
  await expect(page.getByText(/The subject has/)).toHaveCount(0);
  await subject.press('Enter');
  await expect(page.getByRole('textbox', { name: 'Description (optional)', exact: true })).toBeFocused();
});

test('active commit options are visible as chips and end with one click', async ({ page }) => {
  await page.goto('/?scene=git-workflow&lang=en');
  const subject = message(page);
  await subject.fill('show the active options');
  await chooseCommitOption(page, 'Conventional commit type', /^feat /);
  await expect(subject).toHaveValue('feat: show the active options');
  await expect(subject).toBeFocused();
  await chooseCommitOption(page, 'Breaking change');
  await expect(subject).toHaveValue('feat!: show the active options');
  await page.getByRole('button', { name: 'Remove: Breaking change', exact: true }).click();
  await expect(subject).toHaveValue('feat: show the active options');
  await page.getByRole('button', { name: 'Remove: feat', exact: true }).click();
  await expect(subject).toHaveValue('show the active options');
  await expect(page.getByRole('button', { name: /^Remove: / })).toHaveCount(0);

  await chooseCommitOption(page, 'Amend last commit (--amend)');
  await expect(page.getByRole('button', { name: 'Amend', exact: true })).toBeVisible();
  await page.getByRole('button', { name: /^Remove: Amending previous commit · a{7}/ }).click();
  await expect(page.getByRole('button', { name: 'Stage all and commit', exact: true })).toBeVisible();
  await expect(subject).toHaveValue('show the active options');
});

test('file headers are sentences and never raw Git lines', async ({ page }) => {
  await page.goto('/?scene=git-workflow&lang=en');
  const diff = page.locator('[data-diff-scroller]');
  await expect(diff).toBeVisible();
  for (const [header, sentence] of [
    ['similarity index 91%\nrename from docs/old name.txt\nrename to example.txt\nindex 1111111..2222222 100644', 'Renamed from docs/old name.txt'],
    ['old mode 100644\nnew mode 100755\nindex 1111111..2222222', 'File mode changed: 100644 → 100755'],
    ['new file mode 100644\nindex 0000000..2222222', 'New file'],
    ['deleted file mode 100644\nindex 1111111..0000000', 'Deleted file'],
  ]) {
    const patch = `diff --git a/example.txt b/example.txt\n${header}\n--- a/example.txt\n+++ b/example.txt\n@@ -7 +7 @@ function example() {\n-before\n+after\n`;
    await page.evaluate(unstaged => {
      const invoke = window.__L8GIT_TEST_INVOKE__!;
      window.__L8GIT_TEST_INVOKE__ = async (command, args) => command === 'repo_file_diff'
        ? { staged: null, unstaged, untracked_plain: null, is_binary: false, fingerprint: null } : invoke(command, args);
    }, patch);
    await chooseDiffOption(page, 'Reload diff');
    await expect(diff.getByText(sentence, { exact: true })).toBeVisible();
    await expect(diff.getByText('function example() {', { exact: true })).toBeVisible();
    await expect(diff).not.toContainText(/diff --git|index [01]{7}|^--- |\+\+\+ |similarity|rename (?:from|to)|(?:old|new|deleted file) mode|@@/m);
  }
});

test('one click stages everything and commits once a subject exists', async ({ page }) => {
  await page.goto('/?scene=git-workflow&lang=en');
  const button = page.getByRole('button', { name: 'Stage all and commit', exact: true });
  await button.click();
  await expect(message(page)).toBeFocused();
  await expect(page.getByRole('status').filter({ hasText: 'Write a commit subject first.' })).toBeVisible();
  expect(await calls(page, 'stage_files')).toHaveLength(0);
  await message(page).fill('Commit without staging first');
  await button.click();
  await expect(page.getByText('Working tree clean', { exact: true })).toBeVisible();
  expect(await calls(page, 'stage_files')).toHaveLength(1);
  expect(await calls(page, 'commit_changes')).toMatchObject([{ message: 'Commit without staging first' }]);
  await expect(message(page)).toHaveValue('');
  await expect(page.getByRole('button', { name: 'Commit to main', exact: true })).toHaveAttribute('aria-disabled', 'true');
});

test('a commit waits for a running stage call and takes only what was staged', async ({ page }) => {
  await page.goto('/?scene=performance&lang=en');
  await message(page).fill('Commit one file');
  await page.evaluate(() => {
    const invoke = window.__L8GIT_TEST_INVOKE__!;
    window.__L8GIT_TEST_INVOKE__ = async (command, args) => {
      if (command === 'stage_files') await new Promise<void>(resolve => window.addEventListener('finish-stage', () => resolve(), { once: true }));
      return invoke(command, args);
    };
  });
  await files(page).getByRole('button', { name: 'Stage files/file-0000.txt', exact: true }).click();
  await page.keyboard.press('ControlOrMeta+Enter');
  await page.waitForTimeout(150);
  expect(await calls(page, 'commit_changes')).toEqual([]);
  await page.evaluate(() => window.dispatchEvent(new Event('finish-stage')));
  await expect.poll(() => calls(page, 'commit_changes')).toMatchObject([{ message: 'Commit one file' }]);
  expect((await calls(page, 'stage_files')).map(args => args?.files)).toEqual([['files/file-0000.txt']]);
});

test('a commit stops when the stage call it waited for fails', async ({ page }) => {
  await page.goto('/?scene=performance&lang=en');
  await message(page).fill('Commit one file');
  await page.evaluate(() => {
    const invoke = window.__L8GIT_TEST_INVOKE__!;
    window.__L8GIT_TEST_INVOKE__ = async (command, args) => {
      if (command !== 'stage_files') return invoke(command, args);
      await new Promise<void>(resolve => window.addEventListener('finish-stage', () => resolve(), { once: true }));
      throw 'index.lock exists';
    };
  });
  await files(page).getByRole('button', { name: 'Stage files/file-0000.txt', exact: true }).click();
  await page.keyboard.press('ControlOrMeta+Enter');
  await page.evaluate(() => window.dispatchEvent(new Event('finish-stage')));
  await expect(page.getByRole('alert').filter({ hasText: 'index.lock exists' })).toBeVisible();
  expect(await calls(page, 'commit_changes')).toEqual([]);
  await expect(message(page)).toHaveValue('Commit one file');
});

test('a failed commit takes back what it staged itself', async ({ page }) => {
  await page.goto('/?scene=git-workflow&lang=en');
  await message(page).fill('Commit that a hook refuses');
  await page.evaluate(() => {
    const invoke = window.__L8GIT_TEST_INVOKE__!;
    window.__L8GIT_TEST_INVOKE__ = async (command, args) => {
      if (command === 'commit_changes') throw Error('hook refused');
      return invoke(command, args);
    };
  });
  await page.getByRole('button', { name: 'Stage all and commit', exact: true }).click();
  await expect.poll(async () => (await calls(page, 'unstage_files')).map(args => args?.files)).toHaveLength(1);
  expect((await calls(page, 'unstage_files'))[0]?.files).toEqual((await calls(page, 'stage_files'))[0]?.files);
  await expect(page.getByRole('button', { name: 'Stage all and commit', exact: true })).toBeVisible();
  await expect(message(page)).toHaveValue('Commit that a hook refuses');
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

test('the file filter opens from its icon or shortcut and leaves no trace', async ({ page }) => {
  await page.goto('/?scene=working-rename&lang=en');
  const other = files(page).getByRole('button', { name: 'Stage other.txt', exact: true });
  const current = files(page).getByRole('button', { name: 'Stage src/current.ts', exact: true });
  await expect(other).toBeVisible();
  const filter = await openFileFilter(page);
  await expect(filter).toBeFocused();
  await filter.fill('other');
  await expect(current).toHaveCount(0);
  await filter.press('ArrowDown');
  await expect(other.locator('..')).toBeFocused();
  await page.keyboard.press('ControlOrMeta+Alt+KeyF');
  await expect(filter).toBeFocused();
  await filter.press('Escape');
  await expect(filter).toHaveCount(0);
  await expect(current).toBeVisible();
  await page.keyboard.press('ControlOrMeta+Alt+KeyF');
  await expect(filter).toBeFocused();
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
