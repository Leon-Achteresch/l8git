import { expect, test } from '@playwright/test';
import { countRenders, renders, resetRenders } from './helpers';

test('scrolling the blame sheet renders only new lines, and the commit card leaves the lines alone', async ({ page }) => {
  await countRenders(page);
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto('/?scene=performance-inspect&lang=en');
  await page.locator('[data-commit-hash]').first().click();
  const files = page.getByRole('group', { name: 'Changed files' });
  await expect(files).toBeVisible();
  await page.evaluate(() => {
    const invoke = window.__L8GIT_TEST_INVOKE__!;
    window.__L8GIT_TEST_INVOKE__ = async (command, args) => {
      if (command !== 'repo_blame') return invoke(command, args);
      return Array.from({ length: 3000 }, (_, index) => {
        const group = Math.floor(index / 2);
        return {
          commit_hash: group.toString(16).padStart(40, '0'), short_hash: group.toString(16), author: `Author ${group}`,
          date: '', timestamp: 1_760_000_000 - group * 3600, summary: `Change ${group}`, line_no: index + 1, content: `line ${index + 1}`,
        };
      });
    };
  });
  await files.getByRole('button').first().click({ button: 'right' });
  await page.getByRole('menuitem', { name: /blame/i }).click();
  const line = (n: number) => page.getByText(`line ${n}`, { exact: true });
  await expect(line(1)).toBeVisible();
  const scroller = (await page.locator('.overflow-auto').filter({ has: line(1) }).last().elementHandle())!;
  await page.waitForTimeout(300);

  await resetRenders(page);
  await scroller.evaluate(async (node: Element) => {
    for (let i = 0; i < 20; i++) {
      node.scrollTop += 24;
      await new Promise(requestAnimationFrame);
    }
  });
  await expect(line(30)).toBeInViewport();
  await expect(line(1)).not.toBeInViewport();
  expect(await renders(page)).toBeLessThan(200);

  await page.waitForTimeout(300);
  await resetRenders(page);
  await page.getByText('Author 12', { exact: true }).click();
  await expect(page.getByText('Change 12', { exact: true })).toBeVisible();
  expect(await renders(page)).toBeLessThan(20);
  await line(28).click();
  await expect(page.getByText('Change 12', { exact: true })).toHaveCount(0);

  await scroller.evaluate((node: Element) => { node.scrollTop = node.scrollHeight; });
  await expect(line(3000)).toBeInViewport();
});
