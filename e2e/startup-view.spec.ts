import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import ts from "typescript";

const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");
const shell = read("../index.html").replace(/<script type="module".*<\/script>/, "");
const { outputText: startupView } = ts.transpileModule(read("../src/lib/startup-view.ts"), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext },
});

test("the last view is visible, scrolled and inert before the app has loaded", async ({ page }) => {
  await page.route("http://startup.test/**", route => route.fulfill({ contentType: "text/html", body: shell }));
  await page.goto("http://startup.test/");
  await expect(page.locator("#startup-view")).toHaveCount(0);

  await page.locator("#root").evaluate(root => {
    root.innerHTML = `
      <div id="list" style="height:50px;overflow:auto"><div style="height:500px">Commit one</div></div>
      <button id="push">Push</button><iframe></iframe>
      <svg><defs><linearGradient id="logo"></linearGradient></defs></svg>`;
    root.querySelector("#list")!.scrollTop = 40;
  });
  const view = await page.evaluate(async source => {
    const { serializeView } = await import(URL.createObjectURL(new Blob([source], { type: "text/javascript" })));
    return serializeView(document.getElementById("root")) as string;
  }, startupView);
  expect(view).not.toContain("<iframe");
  expect(view).not.toContain('id="push"');
  expect(view).toContain('id="logo"');

  await page.addInitScript(view => {
    Object.assign(window, { __L8GIT_STARTUP__: { repo: null, pending: false, view, resume: null } });
  }, view);
  await page.reload();
  const cover = page.locator("#startup-view");
  await expect(cover.getByText("Commit one")).toBeVisible();
  expect(await cover.locator("[data-startup-scroll]").evaluate(node => node.scrollTop)).toBe(40);
  expect(await cover.evaluate(node => [(node as HTMLElement).inert, node.getAttribute("aria-hidden")])).toEqual([true, "true"]);
  await expect(page.locator("#root")).toBeEmpty();
});

test("scroll places survive a restart and a changed view does no harm", async ({ page }) => {
  await page.route("http://startup.test/**", route => route.fulfill({ contentType: "text/html", body: shell }));
  await page.goto("http://startup.test/");
  const result = await page.evaluate(async source => {
    const { applyScroll, readScroll } = await import(URL.createObjectURL(new Blob([source], { type: "text/javascript" })));
    const root = document.getElementById("root")!;
    const box = '<div class="box" style="width:50px;height:50px;overflow:auto"><div style="width:500px;height:500px"></div></div>';
    const fill = (html: string) => { root.innerHTML = html; return [...root.querySelectorAll(".box")]; };
    const boxes = fill(`<p>one</p>${box}<section>${box}</section>`);
    boxes[0].scrollTop = 40;
    boxes[1].scrollTo(30, 20);
    const saved = JSON.parse(JSON.stringify(readScroll(root)));
    const again = fill(`<p>one</p>${box}<section>${box}</section>`);
    applyScroll(root, saved);
    const places = again.map(node => [node.scrollTop, node.scrollLeft]);
    const [other] = fill(box);
    applyScroll(root, saved);
    return { places, other: other.scrollTop };
  }, startupView);
  expect(result).toEqual({ places: [[40, 0], [20, 30]], other: 0 });
});

test("the saved density, text size and motion setting apply before the first paint", async ({ page }) => {
  await page.route("http://startup.test/**", route => route.fulfill({ contentType: "text/html", body: shell }));
  await page.goto("http://startup.test/");
  const read = () => page.evaluate(() => {
    const { dataset, style } = document.documentElement;
    return [dataset.density, style.fontSize, dataset.animations];
  });
  expect(await read()).toEqual([undefined, "", undefined]);
  await page.evaluate(() => {
    localStorage.setItem("l8git-workspace-prefs", JSON.stringify({ state: { uiDensity: "compact", uiScale: 1.1 } }));
    localStorage.setItem("l8git-animation-prefs", JSON.stringify({ state: { animationsEnabled: false } }));
  });
  await page.reload();
  expect(await read()).toEqual(["compact", "110%", "off"]);
});

test("a press on the start picture reaches the row that appears there, but never a button", async ({ page }) => {
  await page.route("http://startup.test/**", route => route.fulfill({ contentType: "text/html", body: shell }));
  await page.addInitScript(() => {
    Object.assign(window, { __L8GIT_STARTUP__: { repo: null, pending: false, view: null, resume: null } });
  });
  const pressEarly = async (y: number) => {
    await page.goto("http://startup.test/");
    await page.mouse.click(40, y);
    return page.evaluate(async source => {
      const { releaseHeldPress } = await import(URL.createObjectURL(new Blob([source], { type: "text/javascript" })));
      const root = document.getElementById("root")!;
      root.style.cssText = "position:fixed;inset:0";
      const seen: string[] = [];
      Object.assign(window, { seen });
      for (const type of ["mousedown", "click"]) root.addEventListener(type, event => seen.push(`${type} ${(event.target as Element).id}`));
      root.innerHTML = '<div aria-busy="true" style="height:100%"></div>';
      const early = releaseHeldPress();
      root.innerHTML = `
        <div id="list" tabindex="0"><div id="row" data-press style="height:50px">Row</div></div>
        <button id="push" style="display:block;height:50px">Push</button>
        <textarea id="message" style="display:block;height:50px"></textarea>`;
      const ready = releaseHeldPress();
      return { early, ready, seen: [...seen], focus: document.activeElement?.id };
    }, startupView);
  };
  expect(await pressEarly(25)).toEqual({ early: false, ready: true, seen: ["mousedown row"], focus: "list" });
  await page.mouse.click(40, 25);
  expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual(["mousedown row", "mousedown row", "click row"]);
  expect(await pressEarly(75)).toEqual({ early: false, ready: true, seen: [], focus: "" });
  expect(await pressEarly(125)).toEqual({ early: false, ready: true, seen: [], focus: "message" });
});
