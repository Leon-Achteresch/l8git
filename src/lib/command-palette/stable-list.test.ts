import { describe, expect, it } from "vitest";
import { sameItems } from "./stable-list";

describe("sameItems", () => {
  const a = { id: "a" };
  const b = { id: "b" };

  it("matches lists holding the same entries in the same order", () => {
    expect(sameItems([a, b], [a, b])).toBe(true);
    expect(sameItems([], [])).toBe(true);
    expect(sameItems(undefined, undefined)).toBe(true);
  });

  it("rejects changed order, length and equal-looking copies", () => {
    expect(sameItems([a, b], [b, a])).toBe(false);
    expect(sameItems([a, b], [a])).toBe(false);
    expect(sameItems([a], [{ id: "a" }])).toBe(false);
    expect(sameItems([a], undefined)).toBe(false);
  });
});
