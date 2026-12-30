import { expect, type Locator, type Page } from "@playwright/test";

export async function openAgentsScene(
  page: Page,
  scene: string,
  viewport = { width: 1280, height: 860 },
) {
  await page.setViewportSize(viewport);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(`/?scene=${scene}`, { waitUntil: "domcontentloaded" });
  await page.locator("[data-agent-chat]").waitFor({ state: "visible" });
}

export function prompt(page: Page): Locator {
  return page.getByRole("textbox", { name: /Message Codex/i });
}

export function composer(page: Page): Locator {
  return page.locator("[data-agent-composer]").last();
}

export function effortButton(page: Page): Locator {
  return page.getByRole("button", { name: "Thinking effort" });
}

export function sendButton(page: Page): Locator {
  return page.getByRole("button", { name: "Send prompt" });
}

export function effortHigh(page: Page): Locator {
  return page.getByRole("menuitemradio", { name: "High", exact: true });
}

export function modeButton(page: Page): Locator {
  return page.getByRole("button", { name: "Mode", exact: true });
}

export async function expectNoOverlap(first: Locator, second: Locator) {
  const a = await first.boundingBox();
  const b = await second.boundingBox();
  expect(a).toBeTruthy();
  expect(b).toBeTruthy();
  if (!a || !b) return;
  const overlapX = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const overlapY = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  expect(overlapX <= 0 || overlapY <= 0).toBeTruthy();
}

export async function expectPromptOnTop(page: Page) {
  const box = await prompt(page).boundingBox();
  expect(box).toBeTruthy();
  if (!box) return;
  const hit = await page.evaluate(
    ({ x, y }) => {
      const el = document.elementFromPoint(x, y);
      return Boolean(el?.closest("[data-agent-prompt]"));
    },
    { x: box.x + box.width / 2, y: box.y + box.height / 2 },
  );
  expect(hit).toBe(true);
}

export async function typeInPrompt(page: Page, text: string) {
  await expectPromptOnTop(page);
  await prompt(page).click();
  await expect(prompt(page)).toBeFocused();
  await prompt(page).pressSequentially(text);
}

type Fiber = { alternate: Fiber | null; child: Fiber | null; sibling: Fiber | null; flags: number; type: unknown };

export async function countRenders(page: Page) {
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

export const resetRenders = (page: Page) =>
  page.evaluate(() => { (window as unknown as { __renderWork: { renders: number } }).__renderWork.renders = 0; });
export const renders = (page: Page) =>
  page.evaluate(() => (window as unknown as { __renderWork: { renders: number } }).__renderWork.renders);

export async function openFileFilter(page: Page): Promise<Locator> {
  const files = page.getByTestId("files");
  await files.getByRole("button", { name: "Filter files...", exact: true }).click();
  return files.getByRole("textbox", { name: "Filter files...", exact: true });
}

export async function chooseFileListOption(page: Page, name: string) {
  await page.getByRole("button", { name: "File list options", exact: true }).click();
  await page.getByRole(/^(?:Reload|Discard)/.test(name) ? "menuitem" : "menuitemcheckbox", { name, exact: true }).click();
}

export async function chooseDiffOption(page: Page, name: string, role: "menuitem" | "menuitemradio" | "menuitemcheckbox" = "menuitem") {
  await page.getByRole("button", { name: "Diff display options", exact: true }).click();
  await page.getByRole(role, { name, exact: true }).click();
}

export async function openMessageHelp(page: Page) {
  await page.getByRole("button", { name: "Commit options", exact: true }).press("Enter");
  await page.getByRole("menuitemcheckbox", { name: "Message help", exact: true }).press("Enter");
  await expect(page.getByRole("region", { name: "Message help", exact: true })).toBeFocused();
}

export async function chooseCommitDetailOption(page: Page, name: string, role: "menuitem" | "menuitemcheckbox" = "menuitem") {
  await page.getByRole("button", { name: "Commit actions", exact: true }).click();
  await page.getByRole(role, { name, exact: true }).click();
}
