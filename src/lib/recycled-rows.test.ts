import { describe, expect, it } from "vitest";
import { steadyRange } from "./recycled-rows";

const rows = (startIndex: number, endIndex: number, previous: number, count = 100) =>
  steadyRange({ startIndex, endIndex, overscan: 0, count }, previous);

describe("steadyRange", () => {
  it("adds rows below when fewer rows fit than before", () => {
    expect(rows(10, 13, 6)).toEqual([10, 11, 12, 13, 14, 15]);
  });

  it("adds rows above at the end of the list", () => {
    expect(rows(96, 99, 6)).toEqual([94, 95, 96, 97, 98, 99]);
  });

  it("never leaves the list", () => {
    expect(rows(0, 2, 5, 3)).toEqual([0, 1, 2]);
  });

  it("drops the spare rows when the view shrinks", () => {
    expect(rows(10, 13, 20)).toEqual([10, 11, 12, 13]);
  });

  it("keeps every row of a growing or empty view", () => {
    expect(rows(10, 15, 4)).toEqual([10, 11, 12, 13, 14, 15]);
    expect(rows(0, -1, 2, 0)).toEqual([]);
  });
});
