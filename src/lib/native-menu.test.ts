import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { MenuEntry } from "@/lib/app-menu";
import { nativeAccelerator, nativeItems, nativeLabel, popupNativeMenu } from "@/lib/native-menu";
import { withNativeMenuLock } from "@/lib/native-menu-mode";

type NativeItem = { text: string; action: () => void };

const api = vi.hoisted(() => ({
  items: [] as NativeItem[],
  closed: 0,
  finish: (() => {}) as (error?: Error) => void,
}));
vi.mock("@tauri-apps/api/menu", () => ({
  Menu: {
    new: async ({ items }: { items: NativeItem[] }) => {
      api.items = items;
      return {
        popup: () => new Promise<void>((resolve, reject) => {
          api.finish = (error) => (error ? reject(error) : resolve());
        }),
        close: async () => {
          api.closed += 1;
        },
      };
    },
  },
}));

const run = vi.fn();
const ENTRIES: MenuEntry[] = [
  { kind: "item", id: "a", label: "A", enabled: true, run: () => run("a") },
  { kind: "item", id: "b", label: "B", enabled: true, run: () => run("b") },
];
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("window", { addEventListener: vi.fn(), removeEventListener: vi.fn() });
  api.closed = 0;
  run.mockClear();
});
afterEach(async () => {
  await vi.runAllTimersAsync();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("native menu payloads", () => {
  it.each([
    ["Mod+Alt+Shift+ArrowDown", "Alt+Shift+Cmd+ArrowDown"],
    ["Mod+,", "Cmd+,"],
    ["Mod++", "Cmd+="],
    ["Mod+0", "Cmd+0"],
    ["Control+Tab", "Ctrl+Tab"],
    ["F5", "F5"],
    ["Enter", undefined],
    ["Shift+A", undefined],
    [undefined, undefined],
  ])("turns %s into %s", (chord, accelerator) => {
    expect(nativeAccelerator(chord)).toBe(accelerator);
  });

  it("keeps ampersands and shortens very long names in the middle", () => {
    expect(nativeLabel("Fetch & merge")).toBe("Fetch && merge");
    const short = nativeLabel(`feature/${"x".repeat(90)}/end`);
    expect(short).toHaveLength(72);
    expect(short).toMatch(/^feature\/x+…x+\/end$/);
  });

  it("omits the check mark for plain items and keeps it for unchecked ones", () => {
    const [plain, unchecked] = nativeItems(
      [ENTRIES[0], { ...ENTRIES[1], checked: false } as MenuEntry],
      { onPick: () => {} },
    );
    expect(plain).not.toHaveProperty("checked");
    expect(unchecked).toHaveProperty("checked", false);
  });
});

describe("popupNativeMenu", () => {
  it("returns a pick that arrives before or shortly after the menu closed", async () => {
    const before = popupNativeMenu(ENTRIES, { x: 1, y: 2 });
    await settle();
    api.items[0].action();
    api.finish();
    await settle();
    expect(await before).toBe(ENTRIES[0]);

    const after = popupNativeMenu(ENTRIES, { x: 1, y: 2 });
    await settle();
    api.finish();
    await vi.advanceTimersByTimeAsync(40);
    api.items[1].action();
    await settle();
    expect(await after).toBe(ENTRIES[1]);
    expect(run).not.toHaveBeenCalled();
  });

  it("reports a dismissed menu and still runs a very late pick", async () => {
    const dismissed = popupNativeMenu(ENTRIES, { x: 1, y: 2 });
    await settle();
    api.finish();
    await vi.advanceTimersByTimeAsync(200);
    expect(await dismissed).toBeUndefined();
    api.items[1].action();
    expect(run).toHaveBeenCalledExactlyOnceWith("b");
  });

  it("holds back other menu calls while the menu is open and frees it afterwards", async () => {
    const popup = popupNativeMenu(ENTRIES, { x: 1, y: 2 });
    const other = vi.fn(async () => {});
    void withNativeMenuLock(other);
    await vi.advanceTimersByTimeAsync(5000);
    expect(other).not.toHaveBeenCalled();
    api.finish();
    await settle();
    expect(other).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(500);
    await popup;
    expect(api.closed).toBe(0);
    await vi.advanceTimersByTimeAsync(600);
    expect(api.closed).toBe(1);
  });

  it("rejects when the menu cannot open and does not block the next one", async () => {
    const failed = expect(popupNativeMenu(ENTRIES, { x: 1, y: 2 })).rejects.toThrow("denied");
    await settle();
    api.finish(new Error("denied"));
    await failed;
    await vi.advanceTimersByTimeAsync(1100);
    expect(api.closed).toBe(1);
    const next = popupNativeMenu(ENTRIES, { x: 1, y: 2 });
    await settle();
    api.items[0].action();
    api.finish();
    await settle();
    expect(await next).toBe(ENTRIES[0]);
  });
});
