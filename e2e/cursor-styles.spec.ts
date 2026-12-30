import { expect, test } from "@playwright/test";

test("controls keep the arrow and only web links show a hand", async ({ page }) => {
  await page.goto("/?scene=ci&lang=en&theme=light");
  await expect(page.locator(".ci-run-row")).toHaveCount(12, { timeout: 20_000 });
  const cursors = await page.evaluate(() => {
    const host = document.createElement("div");
    host.innerHTML = `
      <button data-c="default">a</button>
      <button disabled data-c="default">a</button>
      <div role="menuitem" data-c="default">a</div>
      <label data-c="default"><input type="checkbox" data-c="default">a</label>
      <label data-c="default">a<input type="text" data-c="text"></label>
      <a href="/settings" data-c="default">a</a>
      <a href="https://git-scm.com" data-c="pointer">a</a>
      <span data-slot="tooltip-trigger" data-c="default">a</span>`;
    document.body.append(host);
    return [...host.querySelectorAll<HTMLElement>("[data-c]")].map((el) => ({
      html: el.outerHTML,
      expected: el.dataset.c,
      actual: getComputedStyle(el).cursor.replace("auto", el.matches("input") ? "text" : "default"),
    }));
  });
  for (const { html, expected, actual } of cursors) expect(actual, html).toBe(expected);
});
