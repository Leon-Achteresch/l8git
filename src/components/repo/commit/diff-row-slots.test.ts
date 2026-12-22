import { describe, expect, it } from "vitest";
import { nextDiffRowSlots } from "./diff-row-slots";

const start = nextDiffRowSlots(new Map(), [0, 1, 2, 3], true);

describe("nextDiffRowSlots", () => {
  it("hands the slots of rows that left to rows that entered", () => {
    const next = nextDiffRowSlots(start, [2, 3, 4, 5], true);
    expect([...next]).toEqual([[2, 2], [3, 3], [4, 0], [5, 1]]);
  });

  it("never reuses a slot while text is selected", () => {
    const next = nextDiffRowSlots(start, [2, 3, 4, 5], false);
    expect([...next]).toEqual([[2, 2], [3, 3], [4, 4], [5, 5]]);
  });

  it("starts from slot zero without previous rows", () => {
    expect([...nextDiffRowSlots(new Map(), [7, 8], false)]).toEqual([[7, 0], [8, 1]]);
  });
});
