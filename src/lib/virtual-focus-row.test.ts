import { describe, expect, it } from "vitest";

import { includeRow } from "./virtual-focus-row";

describe("includeRow", () => {
  it("keeps the focused row mounted after it scrolls out of range", () => {
    expect(includeRow([40, 41, 42], 3, 100)).toEqual([3, 40, 41, 42]);
    expect(includeRow([40, 41, 42], 90, 100)).toEqual([40, 41, 42, 90]);
  });

  it("leaves the range alone without a focused row outside of it", () => {
    const rows = [40, 41, 42];
    expect(includeRow(rows, -1, 100)).toBe(rows);
    expect(includeRow(rows, 41, 100)).toBe(rows);
    expect(includeRow(rows, 200, 100)).toBe(rows);
  });
});
