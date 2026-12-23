import { expect, test, type Page } from '@playwright/test';
import { countRenders, renders, resetRenders } from './helpers';

const MERGED = 300;
const STALE = 100;

async function openCleanup(page: Page) {
  await countRenders(page);
  await page.addInitScript(({ merged, stale }) => {
    let scripted: typeof window.__L8GIT_TEST_INVOKE__;
    const deleted: string[] = [];
    Object.assign(window, { __deletedBranches: deleted });
    const candidates = Array.from({ length: merged + stale }, (_, i) => ({
      name: `${i < merged ? 'merged' : 'stale'}/branch-${i}`,
      tip: 'a'.repeat(40),
      reason: i < merged ? 'merged' : 'stale',
      lastCommitAt: new Date(Date.UTC(2023, 5, 1) + i * 86_400_000).toISOString(),
      isCurrent: false,
      remoteRef: i % 2 ? `origin/branch-${i}` : null,
      remoteMerged: true,
    }));
    Object.defineProperty(window, '__L8GIT_TEST_INVOKE__', {
      configurable: true,
      set(value) { scripted = value; },
      get() {
        const answer = scripted;
        return answer && (async (command: string, args: Record<string, unknown> = {}) => {
          if (command === 'branch_cleanup_candidates') return candidates;
          if (command === 'delete_branch') return void deleted.push(String(args.name));
          return answer(command, args);
        });
      },
    });
  }, { merged: MERGED, stale: STALE });
  await page.goto('/?scene=performance-app&lang=en');
  await expect(page.getByTestId('files')).toBeVisible({ timeout: 60_000 });
  await page.getByTestId('repository-sidebar').getByRole('button', { name: /^Local/ }).first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^Clean up/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Clean up branches' });
  await expect(dialog.getByRole('button', { name: `Archive (${MERGED})` })).toBeVisible();
  return dialog;
}

test('branch cleanup keeps clicks cheap and archives selected branches that were never scrolled into view', async ({ page }) => {
  const dialog = await openCleanup(page);
  const box = (name: string) => dialog.getByRole('checkbox', { name, exact: true });
  await expect(box('merged/branch-0')).toBeChecked();
  expect(await dialog.getByRole('checkbox').count()).toBeLessThan((MERGED + STALE) / 2);

  await box('merged/branch-0').focus();
  await expect(async () => {
    await resetRenders(page);
    await page.waitForTimeout(250);
    expect(await renders(page)).toBe(0);
  }).toPass();
  await box('merged/branch-0').click();
  await expect(box('merged/branch-0')).not.toBeChecked();
  await expect(dialog.getByRole('button', { name: `Archive (${MERGED - 1})` })).toBeVisible();
  expect(await renders(page)).toBeLessThan(150);

  const viewport = dialog.locator('[data-slot="scroll-area-viewport"]');
  const last = box(`stale/branch-${MERGED + STALE - 1}`);
  await expect(async () => {
    await viewport.evaluate(node => { node.scrollTop = node.scrollHeight; });
    await expect(last).toBeVisible({ timeout: 200 });
  }).toPass();
  await expect(last).not.toBeChecked();
  await last.click();
  await expect(last).toBeChecked();

  await dialog.getByRole('button', { name: `Archive (${MERGED})` }).click();
  await expect(dialog).toHaveCount(0);
  const deleted = await page.evaluate(() => (window as unknown as { __deletedBranches: string[] }).__deletedBranches);
  expect(deleted).toHaveLength(MERGED);
  expect(deleted).not.toContain('merged/branch-0');
  expect(deleted).toContain(`merged/branch-${MERGED / 2}`);
  expect(deleted.at(-1)).toBe(`stale/branch-${MERGED + STALE - 1}`);
});
