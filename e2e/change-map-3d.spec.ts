import { expect, test } from '@playwright/test';

test.use({ launchOptions: { args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] } });

test('the 3D change map keeps one WebGL context while tiles are selected and releases it on close', async ({ page }) => {
  await page.addInitScript(() => {
    const contexts = new Set<WebGL2RenderingContext>();
    (window as unknown as { __CONTEXTS__: typeof contexts }).__CONTEXTS__ = contexts;
    const getContext = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (this: HTMLCanvasElement, ...args: unknown[]) {
      const context = getContext.apply(this, args as never);
      if (context instanceof WebGL2RenderingContext) contexts.add(context);
      return context;
    } as typeof getContext;
  });
  const contexts = () => page.evaluate(() => {
    const all = [...(window as unknown as { __CONTEXTS__: Set<WebGL2RenderingContext> }).__CONTEXTS__];
    return { created: all.length, live: all.filter(context => !context.isContextLost()).length };
  });
  await page.goto('/?scene=history-workflow&lang=en');
  const sidebar = page.getByTestId('repository-sidebar');
  await expect(sidebar).toBeVisible();
  await page.evaluate(() => {
    const original = window.__L8GIT_TEST_INVOKE__!;
    window.__L8GIT_TEST_INVOKE__ = async (command, args) => command === 'repo_list_files'
      ? Array.from({ length: 60 }, (_, i) => `file-${i}.txt`)
      : command === 'repo_status_paths' ? [] : original(command, args);
  });
  const tools = sidebar.getByRole('tab', { name: 'Tools', exact: true });
  if (!await tools.isVisible()) await sidebar.getByRole('button', { name: 'More', exact: true }).click();
  await tools.click();
  const map = page.getByRole('region', { name: 'Change workflows', exact: true });
  await expect(map.locator('button[data-row]').first()).toBeVisible();
  await map.getByRole('radio', { name: '3D', exact: true }).click();
  const canvas = map.locator('figure canvas');
  await expect(canvas).toBeVisible();
  await canvas.scrollIntoViewIfNeeded();
  const first = await canvas.elementHandle();
  const box = (await canvas.boundingBox())!;
  const selected = new Set<string>();
  for (const [x, y] of [[0.42, 0.5], [0.46, 0.3], [0.54, 0.45], [0.58, 0.6]]) {
    await page.mouse.click(box.x + box.width * x, box.y + box.height * y);
    selected.add((await map.getByRole('heading', { level: 4, name: /\.txt$/ }).textContent())!);
  }
  expect(selected.size).toBeGreaterThan(1);
  expect(await canvas.evaluate((node, before) => node === before, first)).toBe(true);
  expect(await contexts()).toEqual({ created: 1, live: 1 });
  await map.getByRole('radio', { name: 'List', exact: true }).click();
  await expect(canvas).toHaveCount(0);
  expect(await contexts()).toEqual({ created: 1, live: 0 });
});
