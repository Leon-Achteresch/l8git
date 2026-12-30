import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/window", () => ({ getCurrentWindow: () => ({ setTitle: vi.fn() }) }));
vi.mock("@/lib/repo-store", () => ({
  repoLabel: (path: string) => path.split("/").pop(),
  useRepoStore: { getState: () => ({ activePath: null }), subscribe: vi.fn() },
}));

import { keepPageUnselected, keepSystemMenuForText, windowTitle } from "./window-behavior";

class FakeElement {
  constructor(private editable: boolean) {}
  closest() {
    return this.editable ? this : null;
  }
}

const event = (editable: boolean, extra: object = {}) => {
  const preventDefault = vi.fn();
  return { target: new FakeElement(editable), defaultPrevented: false, preventDefault, ...extra };
};

const rightClick = (editable: boolean, selected: boolean) => {
  vi.stubGlobal("window", { getSelection: () => ({ isCollapsed: !selected, containsNode: () => selected }) });
  const click = event(editable);
  keepSystemMenuForText(click as unknown as MouseEvent);
  return click.preventDefault.mock.calls.length > 0;
};

const press = (editable: boolean, extra: object) => {
  const key = event(editable, { key: "a", metaKey: true, ctrlKey: false, altKey: false, shiftKey: false, ...extra });
  keepPageUnselected(key as unknown as KeyboardEvent);
  return key.preventDefault.mock.calls.length > 0;
};

describe("window behavior", () => {
  beforeEach(() => vi.stubGlobal("Element", FakeElement));
  afterEach(() => vi.unstubAllGlobals());

  it("shows the system menu only for text", () => {
    expect(rightClick(false, false)).toBe(true);
    expect(rightClick(false, true)).toBe(false);
    expect(rightClick(true, false)).toBe(false);
  });

  it("does not select the whole page", () => {
    expect(press(false, {})).toBe(true);
    expect(press(false, { metaKey: false, ctrlKey: true })).toBe(true);
    expect(press(true, {})).toBe(false);
    expect(press(false, { shiftKey: true })).toBe(false);
    expect(press(false, { key: "c" })).toBe(false);
  });

  it("names the window after the repository", () => {
    expect(windowTitle("/work/shop")).toBe("shop – l8git");
    expect(windowTitle(null)).toBe("l8git");
  });
});
