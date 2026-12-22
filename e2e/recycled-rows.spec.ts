import { expect, test, type Locator, type Page } from '@playwright/test';

async function openInspect(page: Page) {
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto('/?scene=performance-inspect');
  await page.locator('[data-commit-hash]').first().click();
  const list = page.getByRole('group', { name: 'Changed files', exact: true });
  await expect(list.locator('[data-file-path]').first()).toBeVisible({ timeout: 15_000 });
  return list;
}

async function openPrs(page: Page) {
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto('/?scene=performance-app');
  await expect(page.getByTestId('files')).toBeVisible({ timeout: 15_000 });
  await page.evaluate(() => (window as unknown as { __L8GIT_PERF__: { ui: { getState: () => { setSidebarTab: (tab: string) => void } } } }).__L8GIT_PERF__.ui.getState().setSidebarTab('pr'));
  const rows = page.locator('[data-pr-number]');
  await expect(rows.first()).toBeVisible({ timeout: 15_000 });
  return rows;
}

const scrollBy = (locator: Locator, by: number) => locator.evaluate((node, by) => {
  let element: HTMLElement | null = node as HTMLElement;
  while (element && !(element.scrollHeight > element.clientHeight + 100 && /auto|scroll/.test(getComputedStyle(element).overflowY))) element = element.parentElement;
  if (!element) throw new Error('No scroll container');
  element.scrollTop += by;
  return new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
}, by);

const rowGaps = (rows: Locator) => rows.evaluateAll(nodes => {
  const boxes = nodes.map(node => node.getBoundingClientRect()).sort((a, b) => a.top - b.top);
  return boxes.slice(1).map((box, i) => box.top - boxes[i].bottom);
});

test('recycled file rows keep the menu on the file that was right-clicked', async ({ page }) => {
  const list = await openInspect(page);
  await list.locator('[data-file-path="src/module-2/file-0002.ts"]').click({ button: 'right' });
  await expect(page.getByRole('menuitem').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menuitem')).toHaveCount(0);

  await scrollBy(list, 24 * 200);
  const row = list.locator('[data-file-path="src/module-5/file-0205.ts"]');
  await expect(row).toBeVisible();
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: /reset|restore/i }).click();
  await expect(page.getByRole('alertdialog')).toContainText('src/module-5/file-0205.ts');
});

test('a recycled file row never keeps the focus of the file it used to show', async ({ page }) => {
  const list = await openInspect(page);
  const row = list.locator('[data-file-path="src/module-3/file-0003.ts"]');
  await row.click();
  await row.focus();
  await scrollBy(list, 24);
  await expect(row).toBeFocused();
  await scrollBy(list, 24 * 250);
  await expect(row).toHaveCount(0);
  await expect(list.locator('[data-file-path]:focus')).toHaveCount(0);
  await expect(list.locator('[aria-pressed="true"]')).toHaveCount(0);
  await scrollBy(list, -24 * 260);
  await expect(row).toHaveAttribute('aria-pressed', 'true');
});

test('file rows stay gapless and a press that ends on another file selects nothing', async ({ page }) => {
  const list = await openInspect(page);
  for (const gap of await rowGaps(list.locator('[data-file-path]'))) expect(Math.abs(gap)).toBeLessThan(0.5);
  const selected = list.locator('[aria-pressed="true"]');
  await expect(selected).toHaveAttribute('data-file-path', 'src/module-0/file-0000.ts');
  await scrollBy(list, 24 * 100);
  const box = await list.locator('[data-file-path="src/module-5/file-0105.ts"]').boundingBox();
  if (!box) throw new Error('Missing row');
  await page.mouse.move(box.x + 40, box.y + 10);
  await page.mouse.down();
  await scrollBy(list, 24 * 100);
  await page.mouse.up();
  await expect(list.locator('[data-file-path="src/module-5/file-0205.ts"]')).toHaveAttribute('aria-pressed', 'false');
  await scrollBy(list, -24 * 200);
  await expect(selected).toHaveAttribute('data-file-path', 'src/module-0/file-0000.ts');
});

test('recycled pull request rows open the request they show and drop stale focus', async ({ page }) => {
  const rows = await openPrs(page);
  const first = rows.first();
  const start = await first.getAttribute('data-pr-number');
  await first.focus();
  await scrollBy(first, 78 * 300);
  await expect(page.locator(`[data-pr-number="${start}"]`)).toHaveCount(0);
  await expect(page.locator('[data-pr-number]:focus')).toHaveCount(0);

  const target = rows.nth(6);
  const number = await target.getAttribute('data-pr-number');
  await target.click();
  await expect.poll(() => page.evaluate(() => window.__L8GIT_TEST_CALLS__!.filter(call => call.command === 'pr_detail').map(call => call.args?.number)))
    .toEqual([Number(number)]);
});

test('recycled pull request rows show the reviewers and labels of their own request', async ({ page }) => {
  const rows = await openPrs(page);
  const shown = () => rows.evaluateAll(nodes => Object.fromEntries(nodes.map(node => [
    node.getAttribute('data-pr-number'),
    [node.className, ...[...node.querySelectorAll('*')].flatMap(element => [
      element.nodeName, element.getAttribute('class'), element.getAttribute('title'), element.children.length ? '' : element.textContent,
    ])].join('|'),
  ])));
  const before = await shown();
  await scrollBy(rows.first(), 78 * 60);
  const far = await shown();
  expect(Object.keys(far).filter(number => number in before)).toEqual([]);
  for (let step = 0; step < 20; step++) await scrollBy(rows.first(), -78 * 3);
  const after = await shown();
  const both = Object.keys(before).filter(number => number in after);
  expect(both.length).toBeGreaterThan(8);
  for (const number of both) expect(after[number]).toBe(before[number]);
});

test('pull request rows fill their computed height at every text scale', async ({ page }) => {
  for (const scale of [0.85, 1, 1.25]) {
    await page.addInitScript(uiScale => localStorage.setItem('l8git-workspace-prefs', JSON.stringify({ state: { uiScale }, version: 0 })), scale);
    const rows = await openPrs(page);
    const spare = await rows.evaluateAll(nodes => nodes.map(node => {
      const content = node.parentElement as HTMLElement;
      return (content.parentElement as HTMLElement).getBoundingClientRect().height - content.getBoundingClientRect().height;
    }));
    for (const gap of spare) expect(Math.abs(gap)).toBeLessThan(2);
  }
});

test('recycled diff lines take the look of their own line without fading from the previous one', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await openInspect(page);
  const lines = page.locator('[data-index]').filter({ hasText: 'computeSomething' });
  await expect(lines.nth(12)).toBeVisible({ timeout: 15_000 });
  const shown = () => lines.evaluateAll(nodes => Object.fromEntries(nodes.map(node => {
    const line = node.querySelector<HTMLElement>('.whitespace-pre')!;
    const style = getComputedStyle(line);
    return [node.getAttribute('data-index'), [
      node.textContent, (node as HTMLElement).offsetTop, line.className, style.backgroundColor, style.color, style.borderLeftColor,
      ...[...line.querySelectorAll('span')].map(span => span.className),
    ].join('|')];
  })));
  const before = await shown();
  await scrollBy(lines.first(), 20 * 301);
  expect(Object.keys(await shown()).filter(index => index in before)).toEqual([]);
  await scrollBy(lines.first(), -20 * 301);
  const after = await shown();
  const both = Object.keys(before).filter(index => index in after);
  expect(both.length).toBeGreaterThan(12);
  for (const index of both) expect(after[index]).toBe(before[index]);
});

test('scrolling a diff never moves a text selection onto other lines', async ({ page }) => {
  await openInspect(page);
  const lines = page.locator('[data-index]').filter({ hasText: 'computeSomething' });
  await expect(lines.nth(12)).toBeVisible({ timeout: 15_000 });
  const selected = await lines.evaluateAll(nodes => {
    const range = document.createRange();
    range.setStart(nodes[2], 0);
    range.setEnd(nodes[8], nodes[8].childNodes.length);
    const walker = document.createTreeWalker(nodes[2], NodeFilter.SHOW_TEXT);
    let first = walker.nextNode() as Text;
    while (!first.data.includes('const')) first = walker.nextNode() as Text;
    range.setStart(first, 2);
    const selection = document.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    return nodes.slice(2, 9).map(node => /value\d+_\d+/.exec(node.textContent ?? '')?.[0]);
  });
  const names = () => page.evaluate(() => document.getSelection()?.toString().match(/value\d+_\d+/g) ?? []);
  expect(await names()).toEqual(selected);
  await scrollBy(lines.first(), 40);
  expect(await names()).toEqual(selected);
  for (const jump of [4000, 4000, 200, 200]) {
    await scrollBy(lines.first(), jump);
    for (const name of await names()) expect(selected).toContain(name);
  }
});
