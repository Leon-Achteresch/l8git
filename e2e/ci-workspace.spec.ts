import { test, expect } from "@playwright/test";

// The fixture loads the real lazy workspace. Allow its initial module load;
// subsequent filter/layout assertions keep the normal response timeout.
const ready = (page: import('@playwright/test').Page) => expect(page.locator('.ci-run-row')).toHaveCount(12, { timeout: 20_000 });

test("CI filters combine, preferences persist and details support keyboard navigation", async ({
  page,
}) => {
  await page.goto("/?scene=ci&lang=de&theme=light");
  await ready(page);
  await page.getByRole("button", { name: /^Fehler/ }).click();
  await expect(page.locator(".ci-run-row")).toHaveCount(3);
  await page
    .getByRole("combobox", { name: "Alle Branches" })
    .selectOption("main");
  await expect(page.locator(".ci-run-row")).toHaveCount(1);
  await page
    .getByRole("textbox", { name: "Runs, Commits, Branches suchen…" })
    .fill("does-not-exist");
  await expect(page.getByText("Keine Runs für diese Filter.")).toBeVisible();
  await expect(
    page
      .getByText("Keine Runs für diese Filter.")
      .locator("..")
      .getByRole("button", { name: "Filter zurücksetzen" }),
  ).toBeVisible();
  await page.locator(".ci-list-caption").getByRole("button").click();
  await page.getByRole("button", { name: "Darstellung" }).click();
  await page.getByLabel("Kompakte Zeilen").check();
  await page.getByLabel("Metadaten anzeigen").uncheck();
  await page.reload();
  await expect(page.locator(".ci-run-table")).toHaveAttribute(
    "data-compact",
    "true",
  );
  await expect(page.locator(".ci-run-table")).toHaveAttribute(
    "data-metadata",
    "false",
  );
  await page.locator(".ci-run-main").first().focus();
  await page.keyboard.press("Enter");
  await expect(page.locator(".ci-detail")).toBeVisible();
  await expect(page.locator(".react-flow")).toBeVisible();
  await page.getByRole("button", { name: "Details schließen" }).click();
  await page.getByRole("tab", { name: "HEAD-Checks" }).click();
  await expect(page.getByText("Typecheck & lint")).toBeVisible();
  await page.getByText("Build desktop app").click();
  await expect(
    page.getByText("Build failed: missing release artifact."),
  ).toBeVisible();
});

test("CI layout fits narrow and dark workspaces", async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 850 });
  await page.goto("/?scene=ci&lang=de");
  await ready(page);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.evaluate(() => document.documentElement.classList.add("dark"));
  await page.screenshot({ path: "test-results/ci-narrow.png" });
  await page.locator(".ci-run-main").first().click();
  await expect(page.locator(".ci-detail")).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.screenshot({ path: "test-results/ci-dark-details.png" });
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto("/?scene=ci&lang=de&theme=light");
  await ready(page);
  await page.screenshot({ path: "test-results/ci-desktop.png" });
});

test("the pipeline graph draws one visible path per edge", async ({ page }) => {
  await page.goto("/?scene=ci&lang=en");
  await ready(page);
  await page.evaluate(() => {
    const invoke = window.__L8GIT_TEST_INVOKE__!;
    window.__L8GIT_TEST_INVOKE__ = async (command, args) => {
      const result = await invoke(command, args);
      if (command !== "get_workflow_jobs") return result;
      const [job] = result as { id: number; started_at: string; completed_at: string }[];
      const start = Date.parse(job.started_at);
      const at = (minutes: number) => new Date(start + minutes * 60_000).toISOString();
      return [1, 2, 3, 4].map((id) => ({ ...job, id, name: `Job ${id}`, started_at: at(id < 3 ? 0 : 20), completed_at: at(id < 3 ? 10 : 30) }));
    };
  });
  await page.locator(".ci-run-row").first().click();
  await expect(page.locator(".react-flow__node")).toHaveCount(4);
  await expect(page.locator(".react-flow__edge")).toHaveCount(4);
  await expect(page.locator(".react-flow__edge path")).toHaveCount(4);
  await expect(page.locator(".react-flow__edge path").first()).toHaveClass(/react-flow__edge-path/);
});
