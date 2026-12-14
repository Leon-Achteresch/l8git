import { describe, expect, it } from "vitest";
import { createStore } from "zustand/vanilla";
import { persist, type StateStorage } from "zustand/middleware";

import { changedOnlyJSONStorage } from "@/lib/persist-storage";

function memory() {
  const items = new Map<string, string>();
  const writes: string[] = [];
  const storage: StateStorage = {
    getItem: (name) => items.get(name) ?? null,
    setItem: (name, value) => {
      writes.push(value);
      items.set(name, value);
    },
    removeItem: (name) => {
      items.delete(name);
    },
  };
  return { items, writes, storage };
}

describe("changedOnlyJSONStorage", () => {
  it("writes only when a persisted field changes and again after removal", () => {
    const { items, writes, storage } = memory();
    const persisted = changedOnlyJSONStorage<{ paths: string[]; icons: Record<string, string> }>(() => storage)!;
    const paths = ["/a"];
    const icons = { "/a": "data:" };

    persisted.setItem("k", { state: { paths, icons }, version: 0 });
    persisted.setItem("k", { state: { paths, icons }, version: 0 });
    expect(writes).toHaveLength(1);

    const next = [...paths, "/b"];
    persisted.setItem("k", { state: { paths: next, icons }, version: 0 });
    expect(writes).toHaveLength(2);
    expect(JSON.parse(items.get("k")!).state.paths).toEqual(["/a", "/b"]);

    persisted.removeItem("k");
    persisted.setItem("k", { state: { paths: next, icons }, version: 0 });
    expect(items.has("k")).toBe(true);
  });

  it("retries a write that threw", () => {
    const { writes, storage } = memory();
    let fail = true;
    const flaky: StateStorage = {
      ...storage,
      setItem: (name, value) => {
        if (fail) throw new Error("quota");
        return storage.setItem(name, value);
      },
    };
    const persisted = changedOnlyJSONStorage<{ paths: string[] }>(() => flaky)!;
    const state = { paths: ["/a"] };
    expect(() => persisted.setItem("k", { state, version: 0 })).toThrow("quota");
    fail = false;
    persisted.setItem("k", { state, version: 0 });
    expect(writes).toHaveLength(1);
  });

  it("skips writes for unpersisted changes and for the hydrated state in a persist store", () => {
    const { items, writes, storage } = memory();
    items.set("k", JSON.stringify({ state: { paths: ["/a"] }, version: 0 }));
    const store = createStore<{ paths: string[]; status: number }>()(
      persist(() => ({ paths: [] as string[], status: 0 }), {
        name: "k",
        storage: changedOnlyJSONStorage(() => storage),
        partialize: (state) => ({ paths: state.paths }),
      }),
    );
    expect(store.getState().paths).toEqual(["/a"]);

    store.setState({ status: 1 });
    expect(writes).toHaveLength(0);

    store.setState({ paths: ["/a", "/b"] });
    expect(writes).toHaveLength(1);

    store.persist.clearStorage();
    store.setState({ status: 2 });
    expect(JSON.parse(items.get("k")!).state.paths).toEqual(["/a", "/b"]);
  });
});
