import { describe, expect, it } from "vitest";
import { keepSameResults, NO_CROSS_REPO_RESULTS } from "./cross-repo-search";

const searching = (pending: number) => ({ groups: [], pending, failed: [] });

describe("keepSameResults", () => {
  it("keeps the previous object while the same search state repeats", () => {
    const previous = searching(3);
    expect(keepSameResults(previous, searching(3))).toBe(previous);
    expect(keepSameResults(NO_CROSS_REPO_RESULTS, searching(0))).toBe(NO_CROSS_REPO_RESULTS);
  });

  it("takes new progress, hits and failures", () => {
    const previous = searching(3);
    const progress = searching(2);
    const hits = { ...previous, groups: [{ path: "/a", hits: [] }] };
    const failed = { ...previous, failed: [{ path: "/a", error: "x" }] };
    expect(keepSameResults(previous, progress)).toBe(progress);
    expect(keepSameResults(previous, hits)).toBe(hits);
    expect(keepSameResults(previous, failed)).toBe(failed);
    expect(keepSameResults(hits, previous)).toBe(previous);
  });
});
