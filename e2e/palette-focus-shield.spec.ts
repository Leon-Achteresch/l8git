import { expect, test, type Page } from '@playwright/test';

const TRIGGER = 'Jump to branch, commit, file…';

const trigger = (page: Page) => page.getByRole('button', { name: TRIGGER, exact: true });
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Search', exact: true });
const input = (page: Page) => page.getByRole('combobox', { name: 'Search', exact: true });
const focusInDialog = (page: Page) =>
  page.evaluate(() => !!document.activeElement?.closest('[role="dialog"]'));

async function openPalette(page: Page) {
  await page.goto('/?scene=palette');
  await expect(trigger(page)).toBeVisible({ timeout: 15_000 });
  await trigger(page).focus();
  await page.keyboard.press('ControlOrMeta+K');
  await expect(input(page)).toBeFocused();
}

test('the open palette hides the app from assistive technology and restores it on close', async ({ page }) => {
  await openPalette(page);
  await expect(dialog(page)).toHaveAttribute('aria-modal', 'true');
  await expect(dialog(page)).toHaveAccessibleDescription(/\S/);
  await expect(trigger(page)).toHaveCount(0);
  await expect(page.locator('main').first()).toBeAttached();
  await expect(page.getByRole('main')).toHaveCount(0);
  expect(await page.evaluate(() => [...document.querySelectorAll('[aria-live]')].filter(el => el.closest('[aria-hidden="true"]')).length)).toBe(0);

  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(trigger(page)).toBeVisible();
  await expect(page.getByRole('main').first()).toBeVisible();
});

test('focus cannot leave the palette by Tab, Shift+Tab or script, and returns to the trigger on Escape', async ({ page }) => {
  await openPalette(page);
  for (const key of ['Tab', 'Tab', 'Shift+Tab', 'Shift+Tab', 'Shift+Tab']) {
    await page.keyboard.press(key);
    expect(await focusInDialog(page)).toBe(true);
  }
  await page.locator('button', { hasText: TRIGGER }).evaluate((el: HTMLElement) => el.focus());
  expect(await focusInDialog(page)).toBe(true);
  await page.keyboard.type('login');
  await expect(input(page)).toHaveValue('login');

  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(trigger(page)).toBeFocused();
});

test('the backdrop takes clicks and the wheel: a left click closes, a right click does not, the app below reacts to neither', async ({ page }) => {
  await openPalette(page);
  const point = await page.locator('button', { hasText: TRIGGER }).evaluate(el => {
    const box = el.getBoundingClientRect();
    return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  });
  expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.getAttribute('data-slot'), point)).toBe('dialog-overlay');

  const scrolled = () => page.evaluate(() => [...document.querySelectorAll('#root *')].reduce((sum, el) => sum + el.scrollTop, 0));
  const before = await scrolled();
  await page.mouse.move(100, 500);
  await page.mouse.wheel(0, 400);
  await page.waitForTimeout(100);
  expect(await scrolled()).toBe(before);

  await page.mouse.click(point.x, point.y, { button: 'right' });
  await expect(dialog(page)).toBeVisible();
  await expect(input(page)).toBeFocused();

  await page.mouse.click(point.x, point.y);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(trigger(page)).toBeFocused();
});

test('the result list scrolls with the wheel while the palette is open', async ({ page }) => {
  await openPalette(page);
  const list = page.locator('[data-slot="command-list"]');
  const box = (await list.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 300);
  await expect.poll(() => list.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
});

test('reopening during the exit animation focuses the input, and a dialog opened from the palette gets the focus', async ({ page }) => {
  await openPalette(page);
  await page.keyboard.press('Escape');
  await page.keyboard.press('ControlOrMeta+Shift+B');
  for (let round = 0; round < 2; round++) {
    await expect(page.getByRole('combobox')).toBeFocused();
    await page.keyboard.press('ControlOrMeta+Enter');
    const branchDialog = page.getByRole('dialog', { name: 'New branch', exact: true });
    await expect(page.locator('[cmdk-input]')).toHaveCount(0);
    await expect(branchDialog.getByRole('textbox', { name: 'Name', exact: true })).toBeFocused();
    await branchDialog.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.keyboard.press('ControlOrMeta+Shift+B');
  }
});

test('above another modal dialog the palette stays modal: clicks and Escape in it leave the dialog below open', async ({ page }) => {
  await page.goto('/?scene=palette');
  await expect(trigger(page)).toBeVisible({ timeout: 15_000 });
  await page.keyboard.press('ControlOrMeta+/');
  const below = page.locator('[role="dialog"]', { hasText: 'Keyboard shortcuts' });
  await expect(below).toBeVisible();
  await page.keyboard.press('ControlOrMeta+K');
  await expect(input(page)).toBeFocused();
  await expect(below).toHaveAttribute('aria-hidden', 'true');

  const list = page.locator('[data-slot="command-list"]');
  const box = (await list.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 300);
  await expect.poll(() => list.evaluate(el => el.scrollTop)).toBeGreaterThan(0);
  await input(page).click();
  await expect(input(page)).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(page.locator('[cmdk-input]')).toHaveCount(0);
  await expect(below).toBeVisible();
  await expect(below).not.toHaveAttribute('aria-hidden', 'true');
});
