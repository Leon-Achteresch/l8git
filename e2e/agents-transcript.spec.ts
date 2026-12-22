import { test, expect, type Page } from "@playwright/test";

const openLongThread = async (page: Page) => {
  await page.goto("/?scene=performance-agents");
  await page.getByRole("button", { name: /Wire the agents tab/ }).click();
  await expect(page.getByText("Done with step 199", { exact: false })).toBeInViewport();
};

const inTranscript = <T>(page: Page, read: (scroller: HTMLElement) => T) =>
  page.evaluate(
    source => {
      let scroller = document.querySelector("[data-chunk-pending]")?.parentElement ?? null;
      scroller ??= [...document.querySelectorAll("p")].find(node => node.textContent?.startsWith("Done with step"))?.parentElement ?? null;
      while (scroller && !/auto|scroll/.test(getComputedStyle(scroller).overflowY)) scroller = scroller.parentElement;
      return new Function("scroller", `return (${source})(scroller)`)(scroller) as T;
    },
    read.toString(),
  );

test("a long transcript opens pinned to the end and mounts only its tail", async ({ page }) => {
  await openLongThread(page);
  expect(await inTranscript(page, scroller => Math.round(scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight))).toBe(0);
  expect(await page.locator("p", { hasText: "Done with step" }).count()).toBeLessThan(30);
  await expect(page.getByText("Step 0: refactor", { exact: false })).toHaveCount(0);
});

test("scrolling up mounts older entries without moving what is on screen", async ({ page }) => {
  await openLongThread(page);
  const jumps = await inTranscript(page, async scroller => {
    scroller.style.setProperty("overflow-anchor", "none");
    const frame = () => new Promise(resolve => requestAnimationFrame(() => setTimeout(resolve)));
    const worst = { jump: 0, blank: 0 };
    for (let step = 0; step < 60; step++) {
      const top = scroller.getBoundingClientRect().top;
      const row = [...scroller.querySelectorAll("p")].find(node => node.getBoundingClientRect().top > top + 200);
      const before = row?.getBoundingClientRect().top ?? 0;
      scroller.scrollTop -= 300;
      await frame();
      await frame();
      if (!row) worst.blank += 1;
      else worst.jump = Math.max(worst.jump, Math.abs(row.getBoundingClientRect().top - before - 300));
    }
    return worst;
  });
  expect(jumps.blank).toBe(0);
  expect(jumps.jump).toBeLessThanOrEqual(1);
});

test("jumping to the start shows the first prompt and keeps the end mounted", async ({ page }) => {
  await openLongThread(page);
  await inTranscript(page, scroller => { scroller.scrollTop = 0; });
  await expect(page.getByText("Step 0: refactor", { exact: false })).toBeInViewport();
  await expect(page.getByText("Done with step 199", { exact: false })).toHaveCount(1);
});
