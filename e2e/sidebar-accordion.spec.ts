import { expect, test } from '@playwright/test';

test('sidebar sections collapse and expand without inherited size variables', async ({ page }) => {
  await page.goto('/?scene=performance-app&lang=en');
  const sidebar = page.getByTestId('repository-sidebar');
  const bodies = sidebar.locator('[data-slot="accordion-content"]');
  await expect(bodies.first()).toBeVisible({ timeout: 15_000 });
  const variables = () => bodies.evaluateAll(nodes => nodes.map(node => getComputedStyle(node).getPropertyValue('--radix-accordion-content-height')).join(''));
  expect(await variables()).toBe('');

  const trigger = sidebar.locator('[data-slot="accordion-trigger"][aria-expanded="true"]').first();
  const label = (await trigger.textContent()) ?? '';
  expect(label.length).toBeGreaterThan(0);
  const section = sidebar.locator('[data-slot="accordion-trigger"]').filter({ hasText: label }).first();
  const open = await bodies.count();
  await section.click();
  await expect(section).toHaveAttribute('aria-expanded', 'false');
  await expect.poll(() => bodies.count()).toBeLessThan(open);
  await section.click();
  await expect(section).toHaveAttribute('aria-expanded', 'true');
  await expect(bodies).toHaveCount(open);
  const body = page.locator(`[id="${await section.getAttribute('aria-controls')}"]`);
  await expect.poll(() => body.evaluate(node => node.scrollHeight - node.clientHeight)).toBeLessThanOrEqual(1);
  expect(await variables()).toBe('');
});
