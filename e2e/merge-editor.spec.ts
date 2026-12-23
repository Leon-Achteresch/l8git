import { expect, test, type Page } from '@playwright/test';

declare global {
  interface Window {
    __finishSave?: (error?: string) => void;
  }
}

const block = (i: number) => [`<<<<<<< HEAD`, `ours ${i}`, '=======', `theirs ${i}`, '>>>>>>> feature'];
const conflicted = Array.from({ length: 40 }, (_, i) => [...Array.from({ length: 20 }, (_, l) => `line ${i}.${l}`), ...block(i)]).flat().join('\n') + '\n';

async function openEditor(page: Page, mode: string) {
  await page.goto('/?scene=conflict&lang=en');
  const open = page.getByRole('button', { name: 'Open conflict editor', exact: true });
  await expect(open).toBeVisible({ timeout: 15_000 });
  await page.evaluate(current => {
    const original = window.__L8GIT_TEST_INVOKE__!;
    window.__L8GIT_TEST_INVOKE__ = async (command, args) => command === 'git_get_conflict_versions'
      ? { base: 'base content\n', ours: 'local content\n', theirs: 'incoming content\n', current }
      : original(command, args);
  }, conflicted);
  await open.click();
  await page.getByRole('radio', { name: mode, exact: true }).click();
  await expect(page.getByText('40 conflicts', { exact: true })).toBeVisible();
  await expect(page.locator('.monaco-editor').getByText('incoming content', { exact: true })).toBeVisible();
}

for (const mode of ['3-way', '2-way']) {
  test(`${mode} result editor keeps its place while blocks are accepted, undone and saved`, async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await openEditor(page, mode);
    const result = page.locator('.monaco-editor').last();
    const next = page.getByRole('button', { name: /^Next conflict/ });
    for (let i = 0; i < 20; i++) await next.click();
    await expect(result.getByText('ours 20', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: /^Theirs/ }).click();
    await expect(page.getByText('39 conflicts', { exact: true })).toBeVisible();
    await expect(result.getByText('ours 20', { exact: true })).toHaveCount(0);
    await expect(result.getByText('theirs 20', { exact: true })).toBeVisible();

    await result.getByText('line 20.19', { exact: true }).click();
    await page.keyboard.press('Control+z');
    await expect(page.getByText('40 conflicts', { exact: true })).toBeVisible();
    await expect(result.getByText('ours 20', { exact: true })).toBeVisible();
    await page.keyboard.press('Control+y');
    await expect(page.getByText('39 conflicts', { exact: true })).toBeVisible();

    await page.getByRole('button', { name: 'All ours', exact: true }).click();
    await page.getByRole('button', { name: 'Save & stage', exact: true }).click();
    const saved = () => page.evaluate(() => window.__L8GIT_TEST_CALLS__!.find(call => call.command === 'git_save_resolved_file')?.args?.content);
    await expect.poll(saved).toBe(Array.from({ length: 40 }, (_, i) => [
      ...Array.from({ length: 20 }, (_, l) => `line ${i}.${l}`), i === 20 ? 'theirs 20' : `ours ${i}`,
    ]).flat().join('\n') + '\n');
    await page.getByRole('button', { name: 'Close', exact: true }).last().click();
    await expect(page.locator('.monaco-editor')).toHaveCount(0);
    expect(errors).toEqual([]);
  });

  test(`${mode} conflict shortcuts stay out of the result editor`, async ({ page }) => {
    await openEditor(page, mode);
    const result = page.locator('.monaco-editor').last();
    await expect(page.getByText('1/40', { exact: true })).toBeVisible();
    await result.click();
    await page.keyboard.press('Control+Home');
    await page.keyboard.press('End');
    await page.keyboard.type(' 123');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.press('ArrowRight');
    await page.keyboard.type('x');
    await expect(result.getByText('line 0.0 12x3', { exact: true })).toBeVisible();
    await expect(page.getByText('40 conflicts', { exact: true })).toBeVisible();
    await expect(page.getByText('1/40', { exact: true })).toBeVisible();

    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await page.keyboard.press('ArrowRight');
    await expect(page.getByText('2/40', { exact: true })).toBeVisible();
    await page.keyboard.press('2');
    await expect(page.getByText('39 conflicts', { exact: true })).toBeVisible();
    await expect(result.getByText('theirs 1', { exact: true })).toBeVisible();
  });

  test(`${mode} result editor shows the saved text after leaving the file`, async ({ page }) => {
    await page.addInitScript(() => {
      type Invoke = NonNullable<typeof window.__L8GIT_TEST_INVOKE__>;
      let inner: Invoke | undefined;
      Object.defineProperty(window, '__L8GIT_TEST_INVOKE__', {
        configurable: true,
        set(next: Invoke) { inner = next; },
        get() {
          const current = inner;
          return current && (async (command: string, args?: Record<string, unknown>) => command === 'merge_state'
            ? { in_progress: true, merge_head: 'c'.repeat(40), conflicted_paths: ['example.txt', 'other.txt'] }
            : current(command, args));
        },
      });
    });
    await openEditor(page, mode);
    const result = page.locator('.monaco-editor').last();
    const file = (name: string) => page.locator('aside').getByRole('button', { name });
    await page.getByRole('button', { name: 'All theirs', exact: true }).click();
    await result.click();
    await page.keyboard.press('Control+Home');
    await page.keyboard.type('edited ');
    await page.getByRole('button', { name: 'Save & stage', exact: true }).click();
    await expect(page.getByText('File saved and staged.', { exact: true })).toBeVisible();

    await file('other.txt').click();
    await expect(page.getByText('40 conflicts', { exact: true })).toBeVisible();
    await file('example.txt').click();
    await expect(page.getByText('All conflicts resolved', { exact: true })).toBeVisible();
    await expect(result.getByText('edited line 0.0', { exact: true })).toBeVisible();

    await page.getByRole('radio', { name: mode === '3-way' ? '2-way' : '3-way', exact: true }).click();
    await expect(page.getByText('All conflicts resolved', { exact: true })).toBeVisible();
    await expect(page.locator('.monaco-editor').last().getByText('edited line 0.0', { exact: true })).toBeVisible();
  });

  test(`${mode} result editor keeps text typed during a save and reopens with the last saved text`, async ({ page }) => {
    await openEditor(page, mode);
    await page.evaluate(() => {
      const original = window.__L8GIT_TEST_INVOKE__!;
      window.__L8GIT_TEST_INVOKE__ = (command, args) => command === 'git_save_resolved_file'
        ? new Promise((resolve, reject) => { window.__finishSave = error => error ? reject(error) : resolve(null); })
        : original(command, args);
    });
    const result = page.locator('.monaco-editor').last();
    const typeAtTop = async (text: string) => {
      await result.click();
      await page.keyboard.press('Control+Home');
      await page.keyboard.type(text);
    };
    const save = page.getByRole('button', { name: 'Save & stage', exact: true });
    await page.getByRole('button', { name: 'All ours', exact: true }).click();
    await typeAtTop('first ');
    await save.click();
    await expect.poll(() => page.evaluate(() => typeof window.__finishSave)).toBe('function');
    await typeAtTop('late ');
    await page.evaluate(() => { window.__finishSave!(); window.__finishSave = undefined; });
    await expect(page.getByText('File saved and staged.', { exact: true })).toBeVisible();
    await expect(result.getByText('late first line 0.0', { exact: true })).toBeVisible();

    await save.click();
    await expect.poll(() => page.evaluate(() => typeof window.__finishSave)).toBe('function');
    await page.evaluate(() => window.__finishSave!('disk full'));
    await expect(page.getByText('disk full').first()).toBeVisible();
    await expect(result.getByText('late first line 0.0', { exact: true })).toBeVisible();

    await page.getByRole('radio', { name: mode === '3-way' ? '2-way' : '3-way', exact: true }).click();
    await expect(page.locator('.monaco-editor').last().getByText('first line 0.0', { exact: true })).toBeVisible();
  });
}
