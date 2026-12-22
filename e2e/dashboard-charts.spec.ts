import { expect, test } from '@playwright/test';

test('dashboard charts keep their hover details with few SVG nodes', async ({ page }) => {
  await page.goto('/?scene=performance-app');
  await page.getByRole('link', { name: 'Dashboard', exact: true }).click();
  const tooltip = page.locator('div.pointer-events-none.absolute.z-10');

  const heatmap = page.locator('svg.block').filter({ hasText: 'Mon' });
  await heatmap.scrollIntoViewIfNeeded();
  expect(await heatmap.locator('*').count()).toBeLessThan(40);
  await heatmap.hover({ position: { x: 30 + 5, y: 18 + 5 } });
  await expect(tooltip).toContainText('Commits');
  const firstDay = await tooltip.textContent();
  await heatmap.hover({ position: { x: 30 + 14 + 5, y: 18 + 5 } });
  await expect(tooltip).not.toHaveText(firstDay!);
  await heatmap.hover({ position: { x: 30 + 12, y: 18 + 12 } });
  await expect(tooltip).toHaveCount(0);

  const bars = page.locator('svg.block').filter({ has: page.locator('line') }).first();
  await bars.scrollIntoViewIfNeeded();
  expect(await bars.locator('*').count()).toBeLessThan(40);
  const paths = await bars.locator('path').count();
  await bars.hover({ position: { x: 120, y: 60 } });
  await expect(tooltip).toContainText('Lines added');
  await expect(bars.locator('path')).toHaveCount(paths + 2);
  await page.mouse.move(0, 0);
  await expect(tooltip).toHaveCount(0);
});
