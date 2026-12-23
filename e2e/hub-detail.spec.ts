import { expect, test, type Page } from '@playwright/test';

const COMMENTS = 60;

type Fiber = { alternate: Fiber | null; child: Fiber | null; sibling: Fiber | null; flags: number; type: unknown };

async function countRenders(page: Page) {
  await page.addInitScript(() => {
    const work = { renders: 0 };
    Object.assign(window, { __renderWork: work });
    const walk = (fiber: Fiber, previous: Fiber | null) => {
      if (typeof fiber.type !== 'string' && fiber.flags & 1) work.renders += 1;
      if (previous && fiber.child === previous.child) return;
      for (let child = fiber.child; child; child = child.sibling) walk(child, child.alternate);
    };
    Object.assign(window, {
      __REACT_DEVTOOLS_GLOBAL_HOOK__: {
        renderers: new Map(),
        supportsFiber: true,
        inject: () => 1,
        onScheduleFiberRoot() {},
        onCommitFiberUnmount() {},
        onPostCommitFiberRoot() {},
        onCommitFiberRoot(_id: number, root: { current: Fiber }) {
          walk(root.current, root.current.alternate);
        },
      },
    });
  });
}

const resetRenders = (page: Page) =>
  page.evaluate(() => { (window as unknown as { __renderWork: { renders: number } }).__renderWork.renders = 0; });
const renders = (page: Page) =>
  page.evaluate(() => (window as unknown as { __renderWork: { renders: number } }).__renderWork.renders);

async function openIssue(page: Page) {
  await countRenders(page);
  await page.addInitScript(count => {
    let scripted: typeof window.__L8GIT_TEST_INVOKE__;
    const comments = Array.from({ length: count }, (_, i) => ({
      id: i + 1,
      body: `Finding **number ${i}** in \`writer.ts\`\n\n- first\n- second`,
      user: { login: `dev-${i}`, id: i, avatar_url: '', html_url: '' },
      created_at: '2026-11-01T11:00:00Z',
      updated_at: '2026-11-01T11:00:00Z',
      html_url: '',
    }));
    Object.defineProperty(window, '__L8GIT_TEST_INVOKE__', {
      configurable: true,
      set(value) { scripted = value; },
      get() {
        const answer = scripted;
        return answer && (async (command: string, args: Record<string, unknown> = {}) => {
          const result = await answer(command, args);
          if (command !== 'hub_api' || !String(args.path).startsWith('/repos/o/r/issues/42/comments')) return result;
          if (args.method === 'GET') return { status: 200, data: comments };
          comments.push({ ...comments[0], id: comments.length + 1, body: (args.body as { body: string }).body });
          return { status: 201, data: comments.at(-1) };
        });
      },
    });
  }, COMMENTS);
  await page.goto('/?scene=ghtf-issue&lang=en');
  await expect(page.getByText(`number ${COMMENTS - 1}`, { exact: true })).toBeAttached({ timeout: 60_000 });
}

const writes = (page: Page) =>
  page.evaluate(() => window.__ghtf.calls.filter(call => call.cmd === 'hub_api' && call.args.method !== 'GET' && call.args.path !== '/graphql').map(call => [call.args.method, call.args.path, call.args.body]));

test('typing an issue comment leaves the other comments alone, sends once and clears the draft', async ({ page }) => {
  await openIssue(page);
  const reply = page.getByPlaceholder('Write a comment… (# and @ autocomplete)');
  await reply.click();
  await reply.pressSequentially('S');
  await resetRenders(page);
  await reply.pressSequentially('ame here');
  await expect(reply).toHaveValue('Same here');
  expect(await renders(page)).toBeLessThan(8 * COMMENTS);

  await page.getByRole('button', { name: 'Comment', exact: true }).click();
  await expect(page.getByRole('listitem').filter({ hasText: 'Same here' })).toHaveCount(1);
  await expect(reply).toHaveValue('');
  expect(await writes(page)).toEqual([['POST', '/repos/o/r/issues/42/comments', { body: 'Same here' }]]);
});

test('editing an issue keeps the reply draft, restarts from the saved text and sends the trimmed title', async ({ page }) => {
  await openIssue(page);
  const reply = page.getByPlaceholder('Write a comment… (# and @ autocomplete)');
  await reply.fill('unfinished reply');
  const edit = page.getByRole('button', { name: 'Edit', exact: true });
  const title = page.getByRole('textbox', { name: 'Title', exact: true });
  await edit.click();
  await expect(title).toHaveValue('Crash on save');
  await title.fill('discarded');
  await edit.click();
  await expect(title).toHaveValue('Crash on save');
  await title.fill('discarded');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(title).toHaveCount(0);
  await edit.click();
  await resetRenders(page);
  await title.fill('');
  await expect(page.getByRole('button', { name: 'Save', exact: true })).toBeDisabled();
  await title.pressSequentially(' Crash ');
  expect(await renders(page)).toBeLessThan(8 * COMMENTS);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect(title).toHaveCount(0);
  await expect(reply).toHaveValue('unfinished reply');
  expect(await writes(page)).toEqual([['PATCH', '/repos/o/r/issues/42', { title: 'Crash', body: 'Steps: save twice.' }]]);
});

async function openContributors(page: Page) {
  await countRenders(page);
  await page.goto('/?scene=performance-app&lang=en');
  await expect(page.getByTestId('files')).toBeVisible({ timeout: 60_000 });
  await page.evaluate(() => {
    const perf = window.__L8GIT_PERF__;
    perf?.seedHub();
    return perf?.router.navigate({ to: '/hub', search: { view: 'repo', repo: 'acme/big' } });
  });
  await page.getByRole('button', { name: 'Contributors', exact: true }).click();
}

test('contributors show every person and panel, filter, sort and select', async ({ page }) => {
  await openContributors(page);
  const rows = page.locator('button[aria-pressed]');
  await expect(rows).toHaveCount(100);
  await expect(page.getByRole('heading', { name: 'Highlights' })).toBeAttached();
  const detail = page.locator('aside').last();

  await resetRenders(page);
  await rows.nth(3).click();
  await expect(rows.nth(3)).toHaveAttribute('aria-pressed', 'true');
  await expect(rows.nth(0)).toHaveAttribute('aria-pressed', 'false');
  expect(await renders(page)).toBeLessThan(100);
  const picked = (await rows.nth(3).locator('span.truncate').first().textContent()) ?? '';
  await expect(detail.getByText(picked, { exact: true })).toBeVisible();

  await page.getByPlaceholder(/filter/i).last().fill('dev-01');
  await expect(rows).toHaveCount(10);
  await expect(detail.getByText(picked, { exact: true })).toBeVisible();
  await page.getByPlaceholder(/filter/i).last().fill('');
  await expect(rows).toHaveCount(100);

  const ranks = () => rows.evaluateAll(all => all.map(row => Number(row.firstElementChild?.textContent)));
  const byCommits = await ranks();
  expect(byCommits).toEqual(Array.from({ length: 100 }, (_, i) => i + 1));
  await page.getByRole('button', { name: '+', exact: true }).click();
  const byAdditions = await ranks();
  expect(byAdditions).not.toEqual(byCommits);
  expect([...byAdditions].sort((a, b) => a - b)).toEqual(byCommits);
});
