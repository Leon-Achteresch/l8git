import { describe, expect, it, vi } from "vitest";

import { createPaletteSelection, optionId, stepOption, type OptionMove } from "./selection";

const row = (id: string, parentElement: string) => ({ id, parentElement });
const rows = [row("a1", "a"), row("a2", "a"), row("b1", "b"), row("b2", "b"), row("c1", "c")];
const step = (from: string | null, move: OptionMove) =>
  stepOption(rows, rows.findIndex((entry) => entry.id === from), move)?.id;

describe("stepOption", () => {
  it("moves one row and stops at both ends", () => {
    expect(step("a1", "next")).toBe("a2");
    expect(step("a2", "next")).toBe("b1");
    expect(step("b1", "previous")).toBe("a2");
    expect(step("c1", "next")).toBeUndefined();
    expect(step("a1", "previous")).toBeUndefined();
  });

  it("starts at the first row when nothing is selected", () => {
    expect(step(null, "next")).toBe("a1");
    expect(step(null, "previous")).toBeUndefined();
    expect(step(null, "previousGroup")).toBeUndefined();
  });

  it("jumps to the first row of the neighbouring group", () => {
    expect(step("a1", "nextGroup")).toBe("b1");
    expect(step("b2", "nextGroup")).toBe("c1");
    expect(step("c1", "nextGroup")).toBeUndefined();
    expect(step("c1", "previousGroup")).toBe("b1");
    expect(step("b2", "previousGroup")).toBe("a1");
    expect(step("a2", "previousGroup")).toBeUndefined();
  });

  it("jumps to both ends", () => {
    expect(step("b1", "first")).toBe("a1");
    expect(step("b1", "last")).toBe("c1");
    expect(stepOption([], -1, "last")).toBeUndefined();
  });
});

describe("createPaletteSelection", () => {
  it("notifies only on a real change and stops after unsubscribing", () => {
    const selection = createPaletteSelection();
    const listener = vi.fn();
    const unsubscribe = selection.subscribe(listener);
    selection.set("a");
    selection.set("a");
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    selection.set("b");
    expect(listener).toHaveBeenCalledTimes(1);
    expect(selection.get()).toBe("b");
  });

  it("hands out a preferred row once", () => {
    const selection = createPaletteSelection();
    selection.prefer("branch");
    expect(selection.takePreferred()).toBe("branch");
    expect(selection.takePreferred()).toBe("");
  });
});

describe("optionId", () => {
  it("contains no whitespace and stays unique for similar values", () => {
    const ids = ["/tmp/my repo", "/tmp/my_repo", "/tmp/my%32;repo", "/tmp/my\trepo"].map((value) => optionId("list", value));
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of ids) expect(id).not.toMatch(/\s/);
  });
});
