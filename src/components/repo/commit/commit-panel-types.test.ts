import { describe, expect, it } from "vitest";
import type { StatusEntry } from "@/lib/repo-store";
import { buildChangeSections, followedRowId, rowId } from "./commit-panel-types";

const entry = (path: string, staged: boolean, unstaged: boolean) =>
  ({ path, staged, unstaged, untracked: false, index_status: staged ? "M" : " ", worktree_status: unstaged ? "M" : " " }) as StatusEntry;

const rows = (...entries: StatusEntry[]) => {
  const { stagedRows, unstagedRows } = buildChangeSections(entries);
  return [...stagedRows, ...unstagedRows];
};

describe("followedRowId", () => {
  it("keeps the selected row while it exists", () => {
    const list = rows(entry("a.ts", true, true), entry("b.ts", false, true));
    expect(followedRowId(list, rowId("a.ts", "unstaged"))).toBe(rowId("a.ts", "unstaged"));
  });

  it("follows the file into the other section after staging", () => {
    const list = rows(entry("a.ts", false, true), entry("b.ts", true, false));
    expect(followedRowId(list, rowId("b.ts", "unstaged"))).toBe(rowId("b.ts", "staged"));
  });

  it("falls back to the first row and to nothing in a clean tree", () => {
    const list = rows(entry("a.ts", false, true));
    expect(followedRowId(list, rowId("gone.ts", "staged"))).toBe(rowId("a.ts", "unstaged"));
    expect(followedRowId(list, null)).toBe(rowId("a.ts", "unstaged"));
    expect(followedRowId([], rowId("a.ts", "unstaged"))).toBeNull();
  });
});
