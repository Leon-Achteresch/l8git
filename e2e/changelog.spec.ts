import { expect, test } from '@playwright/test';

test('long release notes scroll inside their card', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto('/?scene=performance-app');
  await page.waitForFunction(() => !!window.__L8GIT_PERF__);
  await page.evaluate(() => {
    const { update, router } = window.__L8GIT_PERF__!;
    update.setState({
      phase: 'available', version: '9.9.9', currentVersion: '1.0.0',
      notes: Array.from({ length: 120 }, (_, i) => `- Release note entry ${i}`).join('\n'),
    });
    return router.navigate({ to: '/changelog' });
  });
  const first = page.getByText('Release note entry 0', { exact: true });
  const last = page.getByText('Release note entry 119', { exact: true });
  await expect(first).toBeInViewport();
  await expect(last).not.toBeInViewport();
  const viewport = page.locator('main [data-slot="scroll-area-viewport"]').filter({ has: first });
  const card = page.locator('main [data-slot="scroll-area"]').filter({ has: first });
  const overflow = () => viewport.evaluate(node => node.scrollHeight - node.clientHeight);
  expect(await overflow()).toBeGreaterThan(1000);
  const [cardBox, viewportBox] = [await card.boundingBox(), await viewport.boundingBox()];
  expect(viewportBox!.height).toBeLessThanOrEqual(cardBox!.height + 1);
  await first.hover();
  await page.mouse.wheel(0, 100_000);
  await expect(last).toBeInViewport();
  await expect(page.getByRole('heading', { level: 1 })).toBeInViewport();
});
