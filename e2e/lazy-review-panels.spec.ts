import { test, expect, type Page } from "@playwright/test";
import { readFileSync } from "node:fs";

const labels = JSON.parse(readFileSync(new URL("../src/locales/en.json", import.meta.url), "utf8"));

test.describe("long pull request conversation", () => {
  async function openConversation(page: Page, count: number) {
    await page.setViewportSize({ width: 1280, height: 1300 });
    await page.goto("/?scene=ghp1-pr&lang=en");
    await expect(page.getByRole("heading", { name: /PR 1 in/ })).toBeVisible({ timeout: 20_000 });
    await page.evaluate((total) => {
      const invoke = window.__L8GIT_TEST_INVOKE__!;
      window.__L8GIT_TEST_INVOKE__ = async (command, args) => {
        const result = await invoke(command, args);
        if (command !== "pr_conversation") return result;
        const posted = (result as { comments: { created_at: string }[] }).comments.map((comment) => ({ ...comment, created_at: "2026-11-02T10:00:00Z" }));
        return {
          reviews: [],
          comments: [
            ...Array.from({ length: total }, (_, i) => ({
              id: `c${i}`, author: "rev", author_avatar: null, body: `Remark number ${i}\n\nMore **text** for it.`, kind: "issue",
              created_at: new Date(Date.UTC(2026, 10, 1, 0, i)).toISOString(),
            })),
            ...posted,
          ],
        };
      };
    }, count);
    await page.getByRole("button", { name: "PR 2", exact: true }).click();
    await expect(page.getByText("Remark number 0", { exact: true })).toBeVisible();
  }

  test("mounts entries while scrolling and keeps their order", async ({ page }) => {
    await openConversation(page, 90);
    const last = page.getByText("Remark number 89", { exact: true });
    await expect(last).toHaveCount(0);
    await page.getByText("Remark number 0", { exact: true }).hover();
    await expect.poll(async () => {
      await page.mouse.wheel(0, 3000);
      return last.isVisible();
    }).toBe(true);
    const numbers = await page.getByText(/^Remark number \d+$/).evaluateAll((nodes) => nodes.map((node) => Number(node.textContent!.split(" ").pop())));
    expect(numbers).toEqual([...numbers].sort((a, b) => a - b));
    expect(new Set(numbers).size).toBe(numbers.length);
  });

  test("typing leaves the entries alone and a sent comment clears the draft and joins the list", async ({ page }) => {
    await openConversation(page, 3);
    const box = page.getByPlaceholder(labels.pr.conversationPlaceholder);
    const send = page.getByRole("button", { name: labels.pr.conversationSubmit, exact: true });
    await expect(send).toBeDisabled();
    await page.evaluate(() => {
      const list = [...document.querySelectorAll("p")].find((node) => node.textContent === "Remark number 0")!.closest(".overflow-hidden, [data-slot=scroll-area]")!;
      new MutationObserver((records) => { document.documentElement.dataset.listMutations = String(records.length); }).observe(list, { subtree: true, childList: true, characterData: true });
    });
    await box.pressSequentially("Looks good to me");
    await expect(box).toHaveValue("Looks good to me");
    expect(await page.evaluate(() => document.documentElement.dataset.listMutations)).toBeUndefined();
    await box.press("Control+Enter");
    await expect(page.getByText("Looks good to me", { exact: true }).and(page.locator("p"))).toBeVisible();
    await expect(box).toHaveValue("");
    const sent = await page.evaluate(() => window.__ghp1.calls.filter((call) => call.cmd === "pr_add_comment"));
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ args: { number: 2, body: "Looks good to me", filePath: null, line: null } });
  });
});

test("a range comment keeps its text while the range grows and starts empty after cancel", async ({ page }) => {
  const title = "Comment on this line (Shift-click to extend a range)";
  const anchor = (line: number) => page.getByRole("button", { name: `${title} (+${line})`, exact: true });
  await page.goto("/?scene=pr-ranges&lang=en&branch=feat");
  await expect(anchor(4)).toBeAttached({ timeout: 20_000 });
  await anchor(2).click({ force: true });
  const box = page.getByTestId("pr-range-composer").getByPlaceholder(labels.prReview.commentPlaceholder);
  await box.pressSequentially("Please rename");
  await anchor(4).click({ force: true, modifiers: ["Shift"] });
  await expect(page.getByTestId("pr-range-composer").getByRole("status")).toContainText("+2");
  await expect(box).toHaveValue("Please rename");
  await box.fill("Please rename this");
  await anchor(5).click({ force: true, modifiers: ["Shift"] });
  await expect(box).toHaveValue("Please rename this");
  await page.getByTestId("pr-range-composer").getByRole("button", { name: labels.prReview.cancel, exact: true }).click();
  await expect(box).toHaveCount(0);
  await anchor(2).click({ force: true });
  await expect(box).toHaveValue("");
});

test("session review mounts hunks while scrolling and acts on the right one", async ({ page }) => {
  await page.addInitScript(() => {
    let original: Window["__L8GIT_TEST_INVOKE__"];
    const hunks = Array.from({ length: 80 }, (_, i) => `@@ -${i * 20 + 1},3 +${i * 20 + 1},3 @@\n keep ${i}\n-old ${i}\n+new ${i}\n tail ${i}`);
    const diff = `diff --git a/example.txt b/example.txt\n--- a/example.txt\n+++ b/example.txt\n${hunks.join("\n")}\n`;
    Object.defineProperty(window, "__L8GIT_TEST_INVOKE__", {
      configurable: true,
      get: () => async (command: string, args?: Record<string, unknown>) => {
        const result = await original!(command, args);
        return command === "agent_review_file_diff" ? { ...(result as object), diff } : result;
      },
      set: (value) => { original = value; },
    });
  });
  await page.goto("/?scene=review&lang=en");
  const dialog = page.getByRole("dialog");
  const hunk = (index: number) => dialog.getByText(`Hunk ${index}`, { exact: true });
  await expect(hunk(1)).toBeVisible({ timeout: 20_000 });
  await expect(hunk(80)).toHaveCount(0);
  await hunk(1).hover();
  await expect.poll(async () => {
    await page.mouse.wheel(0, 2500);
    return hunk(80).isVisible();
  }).toBe(true);
  const card = hunk(80).locator("xpath=ancestor::div[contains(@class,'overflow-hidden')][1]");
  const other = hunk(79).locator("xpath=ancestor::div[contains(@class,'overflow-hidden')][1]");
  const keep = card.getByRole("button", { name: labels.agentReview.accept, exact: true });
  await keep.click();
  await expect(card).toHaveClass(/ring-git-added/);
  await expect(other).not.toHaveClass(/ring-git-added/);
  await expect(other.getByRole("button", { name: labels.agentReview.accept, exact: true })).toBeEnabled();
  page.once("dialog", (prompt) => prompt.accept());
  await other.getByRole("button", { name: labels.agentReview.discard, exact: true }).click();
  await expect.poll(() => page.evaluate(() => (window.__L8GIT_TEST_CALLS__ ?? []).filter((call) => call.command === "agent_review_discard_change").length)).toBe(1);
  const patch = await page.evaluate(() => String(window.__L8GIT_TEST_CALLS__!.find((call) => call.command === "agent_review_discard_change")!.args?.patch));
  expect(patch).toContain("-new 78");
  expect(patch).not.toContain("new 79");
});

test("a hidden terminal tab gets its text back, including non-ASCII characters", async ({ page }) => {
  const line = "Grüße 🎉 日本語 é ok";
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/?scene=git-workflow&lang=en", { waitUntil: "domcontentloaded" });
  const shell = page.getByRole("button", { name: labels.dock.shell, exact: true });
  await expect(shell).toBeVisible({ timeout: 15_000 });
  await page.evaluate(() => {
    const original = window.__L8GIT_TEST_INVOKE__!;
    const ptys: { onmessage: (data: ArrayBuffer) => void }[] = [];
    Object.assign(window, { __ptys: ptys });
    window.__L8GIT_TEST_INVOKE__ = async (command, args) => {
      if (command === "pty_open") return ptys.push(args!.onData as (typeof ptys)[number]);
      if (["pty_resize", "pty_write", "pty_close", "pty_ack"].includes(command)) return null;
      return original(command, args);
    };
  });
  await shell.click();
  const area = page.getByTestId("in-app-terminal-area");
  const opened = (count: number) => page.waitForFunction((n) => (window as unknown as { __ptys: unknown[] }).__ptys.length === n, count);
  await opened(1);
  const emit = (index: number, text: string) => page.evaluate(({ index, text }) => {
    (window as unknown as { __ptys: { onmessage: (data: ArrayBuffer) => void }[] }).__ptys[index].onmessage(new TextEncoder().encode(text).buffer as ArrayBuffer);
  }, { index, text });
  const firstLine = async () => {
    const screen = area.locator(".xterm-screen").first();
    await screen.click({ clickCount: 3, position: { x: 40, y: 8 } });
    return screen.evaluate((node) => {
      const data = new DataTransfer();
      node.closest(".xterm")!.dispatchEvent(new ClipboardEvent("copy", { clipboardData: data, bubbles: true, cancelable: true }));
      return data.getData("text/plain").trim();
    });
  };
  await emit(0, `\x1b[32m${line}\x1b[0m\r\nsecond line\r\n`);
  await expect.poll(firstLine).toBe(line);
  await area.getByRole("button", { name: labels.embeddedTerminal.newTab, exact: true }).click();
  await opened(2);
  await emit(1, "other tab\r\n");
  await expect.poll(firstLine).toBe("other tab");
  await emit(0, "while hidden\r\n");
  await area.getByRole("tab").first().click();
  await expect.poll(firstLine).toBe(line);
});
