import { expect, test, type Page } from '@playwright/test';

async function openApp(page: Page) {
  await page.goto('/?scene=performance-app&lang=en');
  await expect(page.getByTestId('files')).toBeVisible();
}

function scrollToEnd(page: Page, text: string) {
  return page.getByText(text, { exact: true }).first().evaluate(start => {
    let el: HTMLElement | null = start.parentElement;
    while (el && !(el.scrollHeight > el.clientHeight + 16 && /auto|scroll/.test(getComputedStyle(el).overflowY))) el = el.parentElement;
    if (!el) throw new Error('Missing scroller');
    el.scrollTop = el.scrollHeight;
  });
}

test('hub repositories keep two columns, reach the last repository and open it', async ({ page }) => {
  await openApp(page);
  await page.evaluate(() => {
    window.__L8GIT_PERF__!.seedHub();
    return window.__L8GIT_PERF__!.router.navigate({ to: '/hub', search: { view: 'repos' } });
  });
  const main = page.getByRole('main').last();
  const row = (name: string) => main.getByRole('button', { name: new RegExp(`acme/${name}\\b`) });
  await expect(row('repo-0000')).toBeVisible();
  const [left, right] = await Promise.all([row('repo-0000').boundingBox(), row('repo-0001').boundingBox()]);
  expect(left!.y).toBe(right!.y);
  expect(right!.x).toBeGreaterThan(left!.x);
  expect(await main.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
  await expect(row('repo-0999')).toHaveCount(0);
  await expect.poll(async () => {
    await scrollToEnd(page, 'acme/repo-0000');
    return row('repo-0999').count();
  }).toBe(1);
  await main.getByPlaceholder('Filter').fill('number 99');
  await expect(main.getByRole('button', { name: /acme\/repo-/ })).toHaveCount(11);
  await row('repo-0999').click();
  await expect.poll(() => page.evaluate(() => (window.__L8GIT_PERF__!.router.state.location.search as { repo?: string }).repo)).toBe('acme/repo-0999');
});

test('command log reaches its oldest entry', async ({ page }) => {
  await openApp(page);
  await page.evaluate(() => window.__L8GIT_PERF__!.ui.getState().openCommandLog());
  await expect(page.getByText('500 commands · newest first', { exact: true })).toBeVisible();
  const rows = page.getByRole('button', { name: 'Copy command for Bash or Zsh' });
  await expect(rows.first()).toBeVisible();
  expect(await rows.count()).toBeLessThan(200);
  const oldest = page.locator('[data-chunk]').last().locator('code');
  await expect(oldest).toHaveCount(0);
  await page.locator('[data-chunk]').last().scrollIntoViewIfNeeded();
  await expect(oldest).toHaveCount(25);
  await expect(oldest.last()).toBeAttached();
});

test('reflog keeps only nearby rows rendered and still reaches the oldest loaded entry', async ({ page }) => {
  await openApp(page);
  await page.evaluate(() => {
    const original = window.__L8GIT_TEST_INVOKE__!;
    const log = Array.from({ length: 400 }, (_, i) => {
      const hash = i.toString(16).padStart(40, '0');
      return { selector: `HEAD@{${i}}`, hash, short_hash: hash.slice(-7), action: 'commit', subject: `Entry ${i}`, message: `Entry ${i}`, date: '2026-01-01T12:00:00Z' };
    });
    window.__L8GIT_TEST_INVOKE__ = async (command, args) => command === 'reflog_list'
      ? log.slice(Number(args?.skip), Number(args?.skip) + Number(args?.limit))
      : original(command, args);
    window.__L8GIT_PERF__!.ui.getState().openReflogView('/tmp/l8git-audit-fixture');
  });
  await expect(page.getByRole('button', { name: 'Entry 0', exact: true })).toBeVisible();
  const more = page.getByRole('button', { name: 'Load more', exact: true });
  for (const total of [120, 180, 240]) {
    await more.click();
    await expect(page.getByText(new RegExp(`\\b${total}\\b`)).first()).toBeVisible();
  }
  await more.scrollIntoViewIfNeeded();
  await expect(page.getByRole('button', { name: 'Entry 239', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Entry 239', exact: true }).click({ button: 'right' });
  await expect(page.getByRole('menuitem', { name: 'Copy hash' })).toBeVisible();
});

test('compare reference picker lists every branch and tag and keeps keyboard access to the last one', async ({ page }) => {
  await openApp(page);
  await page.getByRole('button', { name: 'Jump to branch, commit, file…', exact: true }).click();
  await page.getByRole('combobox').fill('compare');
  await page.getByRole('option', { name: 'Compare commits and branches', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Compare commits and branches', exact: true });
  await dialog.getByRole('button', { name: 'Choose reference for Base', exact: true }).press('Enter');
  const items = page.getByRole('menuitemradio');
  await expect(items.first()).toBeFocused();
  await expect(items).toHaveCount(2001, { timeout: 15_000 });
  await page.keyboard.press('End');
  await expect(items.last()).toBeFocused();
  const name = await items.last().getAttribute('title');
  await page.keyboard.press('Enter');
  await expect(dialog.getByRole('combobox', { name: 'Base', exact: true })).toHaveAttribute('title', name!);
});

test('switching files in the split diff disposes the editor before its models', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.addInitScript(() => localStorage.setItem('l8git-commit-prefs', JSON.stringify({ state: { diffLayoutMode: 'sideBySide' }, version: 0 })));
  await page.goto('/?scene=performance-inspect&lang=en');
  await page.locator('[data-commit-hash]').first().click();
  const line = page.locator('.monaco-diff-editor .view-line').first();
  await expect(line).toBeVisible();
  const files = page.getByRole('group', { name: 'Changed files' }).getByRole('button');
  for (const index of [1, 2, 1]) {
    await files.nth(index).click();
    await expect(line).toBeVisible();
  }
  await page.locator('[data-commit-hash]').nth(1).click();
  await expect(line).toBeVisible();
  expect(errors).toEqual([]);
});

test('branch folders far below the view stay unrendered until they are scrolled to, focused or reopened', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await openApp(page);
  const sidebar = page.getByTestId('repository-sidebar');
  const rows = sidebar.locator('[data-branch-name]');
  await expect(sidebar.locator('[data-branch-name="feature/topic-0000"]')).toBeVisible();
  const settled = async () => {
    let previous = -1;
    await expect.poll(async () => {
      const count = await rows.count();
      const same = count === previous;
      previous = count;
      return same;
    }, { intervals: [500] }).toBe(true);
    return previous;
  };
  expect(await settled()).toBeLessThan(200);

  const folder = sidebar.getByRole('button', { name: /^chore\s*50$/ });
  const first = sidebar.locator('[data-branch-name="chore/topic-0002"]');
  await expect(first).toHaveCount(0);
  await folder.focus();
  await expect(first).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(first).toBeFocused();

  await folder.click();
  await expect(first).toHaveCount(0);
  await folder.click();
  await expect(first).toBeAttached({ timeout: 100 });

  const last = sidebar.locator('[data-branch-name="origin/user/bob/remote-1197"]');
  await expect.poll(async () => {
    await sidebar.getByRole('button', { name: /^Tags/ }).evaluate(tags => tags.scrollIntoView({ block: 'end' }));
    return last.count();
  }).toBe(1);
  await expect(last).toBeVisible();
  expect(errors).toEqual([]);
});

test('branch folders render and filter cleanly at 90% UI scale', async ({ page }) => {
  await page.addInitScript(() =>
    localStorage.setItem('l8git-workspace-prefs', JSON.stringify({ state: { uiScale: 0.9 }, version: 0 })),
  );
  await openApp(page);
  const sidebar = page.getByTestId('repository-sidebar');
  const folder = sidebar.getByRole('button', { name: /^chore\s*50$/ });
  const first = sidebar.locator('[data-branch-name="chore/topic-0002"]');
  await folder.focus();
  await expect(first).toBeVisible();
  await page.keyboard.press('Tab');
  await expect(first).toBeFocused();

  const filter = sidebar.getByRole('searchbox');
  await filter.fill('chore/');
  await expect(first).toBeVisible();
  expect(await sidebar.locator('[data-branch-name^="chore/"]').count()).toBeGreaterThan(0);
});

test('commit details fill the panel beside the history and follow a resized window', async ({ page }) => {
  await page.goto('/?scene=performance-inspect&lang=en');
  await page.locator('[data-commit-hash]').first().click();
  const group = page.getByRole('group', { name: 'Changed files' });
  await expect(group).toBeVisible();
  await expect(page.locator('#inspect [data-diff-scroller]')).toBeVisible();
  const boxes = async () => {
    const [history, details] = await Promise.all([page.locator('#commits').boundingBox(), page.locator('#inspect').boundingBox()]);
    return { history: history!, details: details!, diff: (await page.locator('#inspect [data-diff-scroller]').boundingBox())! };
  };
  for (const height of [860, 640]) {
    await page.setViewportSize({ width: 1280, height });
    await expect.poll(async () => Math.round((await boxes()).details.y + (await boxes()).details.height)).toBeLessThanOrEqual(height);
    const { history, details, diff } = await boxes();
    expect(details.height).toBeCloseTo(history.height, 0);
    expect(details.height).toBeGreaterThan(height / 2);
    expect(Math.abs(diff.y + diff.height - (details.y + details.height))).toBeLessThan(12);
  }
});
