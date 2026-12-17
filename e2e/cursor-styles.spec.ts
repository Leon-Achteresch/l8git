import { expect, test } from "@playwright/test";

test("cursors reflect clickable, disabled, busy and dragged elements", async ({ page }) => {
  await page.goto("/?scene=ci&lang=en&theme=light");
  await expect(page.locator(".ci-run-row")).toHaveCount(12, { timeout: 20_000 });
  const cursors = await page.evaluate(() => {
    const host = document.createElement("div");
    host.innerHTML = `
      <button data-c="pointer">a</button>
      <div role="menuitem" data-c="pointer">a</div>
      <label data-c="pointer"><input type="checkbox" data-c="pointer">a</label>
      <label data-c="default">a<input type="text" data-c="text"></label>
      <button disabled class="cursor-pointer" data-c="not-allowed">a</button>
      <label data-c="not-allowed"><input type="checkbox" disabled data-c="not-allowed">a</label>
      <button disabled aria-busy="true" class="cursor-pointer" data-c="progress">a</button>
      <button disabled aria-roledescription="sortable" aria-pressed="true" data-c="grabbing">a</button>
      <span data-slot="tooltip-trigger" data-c="help">a</span>
      <button data-slot="tooltip-trigger" data-c="pointer">a</button>`;
    document.body.append(host);
    return [...host.querySelectorAll<HTMLElement>("[data-c]")].map((el) => ({
      html: el.outerHTML,
      expected: el.dataset.c,
      actual: getComputedStyle(el).cursor.replace("auto", el.matches("input") ? "text" : "default"),
    }));
  });
  for (const { html, expected, actual } of cursors) expect(actual, html).toBe(expected);
});
