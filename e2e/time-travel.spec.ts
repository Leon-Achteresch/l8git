import { expect, test, type Page } from "@playwright/test";

const hash = (letter: string) => letter.repeat(40);

async function openTimeTravel(page: Page, options: { query?: string; reply?: "history" | "pending" | "empty" | "large"; from?: string } = {}) {
  await page.goto(`/?scene=recovery${options.query ?? ""}`);
  await page.getByTestId("files").waitFor();
  await page.evaluate(
    ({ hashes, reply }) => {
      const original = window.__L8GIT_TEST_INVOKE__!;
      let rejectPending: (reason: string) => void = () => {};
      const paths = ["README.md", "src/main.ts", "src/app/view.ts", "docs/old.md", ...Array.from({ length: 60 }, (_, i) => `src/lib/module-${i}.ts`)];
      const history = {
        paths,
        files: paths.map((_, i) => i).filter((i) => i !== 3),
        authors: ["Ada Lovelace", "Bo Diddley"],
        truncated: false,
        commits: [
          { hash: hashes[0], ts: 1_700_000_000, author: 0, subject: "First steps", changes: [1, 13] },
          { hash: hashes[1], ts: 1_710_000_000, author: 1, subject: "Add the app", changes: [0, 5, 9, ...Array.from({ length: 60 }, (_, i) => (i + 4) * 4 + 1)] },
          { hash: hashes[2], ts: 1_720_000_000, author: 0, subject: "Drop old docs", changes: [0, 14] },
        ],
      };
      window.__L8GIT_TEST_INVOKE__ = (command, args) => {
        if (command === "repo_time_travel") {
          window.__L8GIT_TEST_CALLS__?.push({ command, args });
          if (reply === "empty") return Promise.resolve({ paths: [], files: [], authors: [], commits: [], truncated: false });
          if (reply === "large") return Promise.reject("__TIME_TRAVEL_TOO_LARGE__");
          if (reply === "pending") return new Promise((_, reject) => { rejectPending = reject; });
          return Promise.resolve(history);
        }
        if (command === "repo_time_travel_cancel") {
          window.__L8GIT_TEST_CALLS__?.push({ command, args });
          rejectPending("__TIME_TRAVEL_CANCELED__");
          return Promise.resolve(true);
        }
        return original(command, args);
      };
    },
    { hashes: [hash("c"), hash("a"), hash("b")], reply: options.reply ?? "history" },
  );
  if (options.from) {
    await page.getByRole("link", { name: options.from, exact: true }).click();
    await expect(page.getByTestId("files")).toHaveCount(0);
  }
  await page.keyboard.press("ControlOrMeta+Shift+P");
  await page.locator("[cmdk-input]").fill(options.query?.includes("lang=de") ? "Repo-Zeitreise öffnen" : "Open repo time travel");
  await expect(page.locator('[cmdk-item][data-selected="true"]')).toContainText(/time travel|Zeitreise/);
  await page.keyboard.press("Enter");
  await page.locator("[data-time-travel]").waitFor();
}

test("slider, steps and playback show the commit at every position", async ({ page }) => {
  await openTimeTravel(page);
  await expect(page.locator("[inert] #main-content")).toHaveCount(1);
  await expect(page.getByTestId("travel-hash")).toHaveText("bbbbbbb");
  await expect(page.getByTestId("travel-author")).toHaveText("Ada Lovelace");
  await expect(page.getByTestId("travel-files")).toContainText("docs/old.md");
  const slider = page.getByRole("slider", { name: "Position in history" });
  await expect(slider).toHaveAttribute("aria-valuetext", /Commit 3 of 3/);

  await page.keyboard.press("ArrowLeft");
  await expect(page.getByTestId("travel-hash")).toHaveText("aaaaaaa");
  await expect(page.getByTestId("travel-author")).toHaveText("Bo Diddley");
  await slider.focus();
  await page.keyboard.press("ArrowLeft");
  await expect(slider).toHaveAttribute("aria-valuetext", /Commit 1 of 3/);
  await expect(page.getByRole("img", { name: /File tree with 2 files/ })).toBeVisible();

  await page.getByRole("button", { name: "Play", exact: true }).click();
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
  await expect(page.getByTestId("travel-hash")).toHaveText("bbbbbbb");
  await expect(page.getByRole("button", { name: "Play", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "Play backward", exact: true }).click();
  await expect(page.getByTestId("travel-hash")).toHaveText("ccccccc");
  await expect(page.getByRole("button", { name: "Play backward", exact: true })).toBeVisible();

  await page.getByRole("radio", { name: "300", exact: true }).click();
  await expect(page.getByRole("radio", { name: "300", exact: true })).toBeChecked();
});

test("a commit opens in the existing commit view and leads to the history", async ({ page }) => {
  await openTimeTravel(page, { from: "Settings" });
  await page.getByRole("button", { name: /Open commit/ }).click();
  const dialog = page.getByRole("dialog", { name: "Commit details" });
  await expect(dialog).toContainText(hash("b"));
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.locator("[data-time-travel]")).toBeVisible();
  await page.getByRole("button", { name: /Open commit/ }).click();
  await dialog.getByRole("button", { name: "Show in history" }).click();
  await expect(page.locator("[data-time-travel]")).toHaveCount(0);
  await expect(page.locator(`[data-commit-hash="${hash("b")}"]`).first()).toBeVisible();
});

test("the ride is saved as a playable local video and can be canceled", async ({ page }) => {
  await openTimeTravel(page);
  await page.getByRole("button", { name: "Save video" }).click();
  const recording = page.getByRole("dialog", { name: "Recording video" });
  await recording.getByRole("button", { name: "Cancel" }).click();
  await expect(recording).toHaveCount(0);

  const download = page.waitForEvent("download", { timeout: 25_000 });
  await page.getByRole("button", { name: "Save video" }).click();
  const file = await download;
  expect(file.suggestedFilename()).toMatch(/-time-travel\.(mp4|webm)$/);
  const { readFile } = await import("node:fs/promises");
  const base64 = (await readFile(await file.path())).toString("base64");
  const type = file.suggestedFilename().endsWith("mp4") ? "video/mp4" : "video/webm";
  const size = await page.evaluate(async (url) => {
    const video = document.createElement("video");
    video.src = URL.createObjectURL(await (await fetch(url)).blob());
    await new Promise((resolve, reject) => {
      video.onloadeddata = resolve;
      video.onerror = reject;
    });
    return [video.videoWidth, video.videoHeight];
  }, `data:${type};base64,${base64}`);
  expect(size).toEqual([1280, 720]);
});

test("a web view without a recorder says so", async ({ page }) => {
  await page.addInitScript(() => Reflect.deleteProperty(window, "MediaRecorder"));
  await openTimeTravel(page);
  await expect(page.getByText("This system's web view cannot record video.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Save video" })).toBeDisabled();
});

test("loading can be canceled, and empty or oversized repositories are explained", async ({ page }) => {
  await openTimeTravel(page, { reply: "pending" });
  await page.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "Loading was canceled." })).toBeVisible();
  const calls = await page.evaluate(() => window.__L8GIT_TEST_CALLS__ ?? []);
  const started = calls.filter((call) => call.command === "repo_time_travel").at(-1);
  expect(calls.filter((call) => call.command === "repo_time_travel_cancel").at(-1)?.args).toEqual({ opId: started?.args?.opId });
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-time-travel]")).toHaveCount(0);

  await openTimeTravel(page, { reply: "empty" });
  await expect(page.getByText("This repository has no commits yet.")).toBeVisible();
  await openTimeTravel(page, { reply: "large" });
  await expect(page.getByRole("alert").filter({ hasText: "more than 400,000 files" })).toBeVisible();
});

test("the controls stay usable in a narrow window and in other languages", async ({ page }) => {
  await page.setViewportSize({ width: 480, height: 720 });
  await openTimeTravel(page, { query: "&lang=de&theme=light" });
  await expect(page.getByRole("heading", { name: "Repo-Zeitreise" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Video speichern" })).toBeInViewport();
  const overflow = await page.locator("[data-time-travel]").evaluate((element) => element.scrollWidth - element.clientWidth);
  expect(overflow).toBeLessThanOrEqual(0);
});
