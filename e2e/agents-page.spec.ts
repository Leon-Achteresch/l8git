import { test, expect, type Page } from "@playwright/test";

type AgentCall = { name: string; args: unknown[] };

async function calls(page: Page): Promise<AgentCall[]> {
  return page.evaluate(() => (window as unknown as { __L8GIT_AGENT_CALLS__?: AgentCall[] }).__L8GIT_AGENT_CALLS__ ?? []);
}

test.beforeEach(async ({ page }) => {
  await page.goto("/?scene=agents");
  await page.locator("[data-agent-chat]").waitFor({ state: "visible" });
});

test("the agents tab renders live store threads, transcript and usage", async ({ page }) => {
  await expect(page.getByRole("button", { name: /Wire the agents tab/ })).toBeVisible();
  await expect(page.getByText("fixture@example.com")).toBeVisible();

  await page.getByRole("button", { name: /Wire the agents tab/ }).click();
  expect((await calls(page)).some(call => call.name === "openThread")).toBe(true);

  await expect(page.getByText("fix the build", { exact: true })).toBeVisible();
  await expect(page.getByText("Build is green again.")).toBeVisible();
  await expect(page.getByText("src/main.ts")).toBeVisible();
  await expect(page.getByText("Thinking", { exact: true })).toBeVisible();
  await expect(page.getByText("15%", { exact: true })).toBeVisible();
  await expect(page.getByText("Resets in 2 hr 30 min")).toBeVisible();
});

test("the composer sends a real message through the store", async ({ page }) => {
  const prompt = page.locator("[data-agent-composer] textarea");
  await prompt.fill("run the tests");
  await prompt.press("Enter");
  const send = (await calls(page)).find(call => call.name === "sendMessage");
  expect(send?.args[1]).toBe("run the tests");
});

test("a pending approval is answered through the store", async ({ page }) => {
  await page.getByRole("button", { name: /Wire the agents tab/ }).click();
  await expect(page.getByText("Run the test suite")).toBeVisible();
  await expect(page.getByText("bun run test")).toBeVisible();
  await page.getByRole("button", { name: "Approve", exact: true }).click();
  const respond = (await calls(page)).find(call => call.name === "respondToRequest");
  expect(respond?.args[1]).toEqual({ decision: "approve" });
});

test("a long thread list stays selectable and searchable to its end", async ({ page }) => {
  await page.addInitScript(() => {
    const now = Date.now();
    (window as unknown as { __L8GIT_TEST_INVOKE__: (cmd: string, args?: { paths?: string[] }) => Promise<unknown> }).__L8GIT_TEST_INVOKE__ =
      async (cmd, args) => {
        if (cmd === "agent_cap_inventory") return { items: [] };
        if (cmd === "detect_clis") return [];
        if (cmd !== "cursor_list_sessions") return null;
        return Array.from({ length: 150 }, (_, i) => ({
          id: `cursor-${i}`, path: args?.paths?.[0], title: `Long list thread ${i}`, preview: "", createdAt: now, updatedAt: Math.floor(now / 1000) - 40 * 86_400 - i * 60,
        }));
      };
  });
  await page.reload();
  const sidebar = page.getByLabel("Agents sidebar");
  const row = (i: number) => sidebar.getByRole("button", { name: new RegExp(`Long list thread ${i}\\b`) });
  await expect(row(0)).toBeVisible();
  await expect(sidebar.getByRole("button", { expanded: true }).last()).toContainText("150");

  await row(149).click();
  await expect(row(149)).toHaveAttribute("aria-current", "true");
  await row(148).click();
  await expect(row(148)).toHaveAttribute("aria-current", "true");
  await expect(row(149)).not.toHaveAttribute("aria-current", "true");

  await sidebar.getByRole("button", { name: "Search threads" }).click();
  await sidebar.getByRole("textbox", { name: "Search threads" }).fill("thread 77");
  await expect(sidebar.getByRole("button", { name: /Long list thread/ })).toHaveCount(1);
  await expect(row(77)).toBeVisible();
});
