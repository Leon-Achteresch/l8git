import { expect, test, type Page } from '@playwright/test';
import { countRenders, renders, resetRenders } from './helpers';

const inbox = (page: Page) => page.getByRole('dialog', { name: 'Inbox', exact: true });
const cards = (page: Page) => inbox(page).getByRole('article').or(inbox(page).locator('article'));
const unread = (page: Page) => inbox(page).locator('article[aria-label$="(Unread)"]');

async function open(page: Page) {
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto('/?scene=performance-app');
  await page.getByRole('button', { name: /^Inbox/ }).click();
  await expect(cards(page).first()).toBeVisible();
}

test('the inbox mounts only the group in view and still reaches every group by scrolling', async ({ page }) => {
  await open(page);
  const sections = inbox(page).locator('section');
  await expect(sections).toHaveCount(3);
  expect(await sections.nth(0).locator('article').count()).toBeGreaterThan(5);
  await expect(sections.nth(1).locator('article')).toHaveCount(0);
  await expect(sections.nth(2).locator('article')).toHaveCount(0);
  await sections.nth(1).locator('header').scrollIntoViewIfNeeded();
  await expect(sections.nth(1).locator('article').first()).toBeVisible();
  await sections.nth(2).locator('header').scrollIntoViewIfNeeded();
  await expect(sections.nth(2).locator('article').first()).toBeVisible();
});

test('Tab walks from the last card of a group into the next group', async ({ page }) => {
  await open(page);
  const sections = inbox(page).locator('section');
  await sections.nth(1).locator('header').scrollIntoViewIfNeeded();
  const last = sections.nth(0).locator('article[aria-label^="#4401 "]');
  await last.focus();
  await page.keyboard.press('Tab');
  await expect(last.getByRole('button')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(sections.nth(1).locator('article').first()).toBeFocused();
});

test('small inbox groups are all visible without scrolling', async ({ page }) => {
  await page.goto('/?scene=performance-app');
  await page.waitForFunction(() => !!window.__L8GIT_PERF__);
  await page.evaluate(() => {
    const { sections } = window.__L8GIT_PERF__!.inbox.getState();
    window.__L8GIT_PERF__!.inbox.setState({ sections: {
      myPrs: sections.myPrs.slice(0, 2), reviewRequested: sections.reviewRequested.slice(0, 1), redRuns: sections.redRuns.slice(0, 1),
    } });
  });
  await page.getByRole('button', { name: /^Inbox/ }).click();
  await expect(cards(page)).toHaveCount(4);
  for (let i = 0; i < 4; i++) await expect(cards(page).nth(i)).toBeInViewport();
});

test('marking everything read clears the unread cards, and a background refresh leaves the cards alone', async ({ page }) => {
  await countRenders(page);
  await open(page);
  expect(await unread(page).count()).toBeGreaterThan(5);
  await inbox(page).getByRole('button', { name: 'Mark all read' }).click();
  await expect(unread(page)).toHaveCount(0);
  await page.waitForTimeout(500);
  await resetRenders(page);
  await page.evaluate(() => window.__L8GIT_PERF__!.inbox.setState({ errors: [] }));
  await page.waitForTimeout(200);
  expect(await renders(page)).toBeLessThan(150);
});

test('opening a card marks it read and leaves the inbox', async ({ page }) => {
  await open(page);
  const card = cards(page).nth(2);
  const title = (await card.getAttribute('aria-label'))!.replace(' (Unread)', '');
  await card.focus();
  await page.keyboard.press('Enter');
  await expect(inbox(page)).toHaveCount(0);
  await page.getByRole('button', { name: /^Inbox/ }).click();
  await expect(inbox(page).locator('article').filter({ hasText: title })).toHaveAttribute('aria-label', title);
});
