import { describe, expect, it } from "vitest";

import { fuzzyMatch } from "./fuzzy";

const rank = (query: string, labels: string[]) =>
  labels
    .flatMap(label => {
      const match = fuzzyMatch(query, label);
      return match ? [{ label, score: match.score }] : [];
    })
    .sort((a, b) => b.score - a.score)
    .map(entry => entry.label);

describe("fuzzyMatch", () => {
  it("matches subsequences case-insensitively and reports positions", () => {
    expect(fuzzyMatch("mrg", "Merge Branch…")?.positions).toEqual([0, 2, 3]);
    expect(fuzzyMatch("MB", "merge branch")?.positions).toEqual([0, 6]);
    expect(fuzzyMatch("xyz", "Merge Branch…")).toBeNull();
    expect(fuzzyMatch("merge branch extra", "Merge Branch…")).toBeNull();
  });

  it("ignores spaces in the query and accents in both strings", () => {
    expect(fuzzyMatch("merge feat", "Merge feature/login into main")).not.toBeNull();
    expect(fuzzyMatch("zuruck", "Zurücksetzen")?.positions).toEqual([0, 1, 2, 3, 4, 5]);
    expect(fuzzyMatch("é", "Cafe")).not.toBeNull();
  });

  it("returns an empty match for an empty query", () => {
    expect(fuzzyMatch("  ", "Fetch")).toEqual({ score: 0, positions: [] });
  });

  it("prefers word starts and consecutive runs like Sublime Merge", () => {
    expect(rank("cb", ["Rebase onto branch…", "Checkout Branch…", "Cherry Pick Commit…"])[0]).toBe("Checkout Branch…");
    expect(rank("merge", ["Abort Merge", "Merge Branch…", "Toggle merge editor"])[0]).toBe("Merge Branch…");
    expect(rank("push", ["Force Push…", "Push", "Push to Remote…"])[0]).toBe("Push");
    expect(rank("del br", ["Delete Branch…", "Delete Tag…", "Drop Stash…"])[0]).toBe("Delete Branch…");
    expect(rank("st", ["Stash Changes…", "Reset to Commit…", "Settings"])[0]).toBe("Stash Changes…");
    expect(rank("mas", ["max-assignment", "master", "feature/mass-update"])[0]).toBe("master");
    expect(rank("main", ["feature/main-menu", "main", "domain"])[0]).toBe("main");
  });

  it("finds the best alignment instead of the first greedy one", () => {
    expect(fuzzyMatch("ab", "xa-xb ab")?.positions).toEqual([6, 7]);
    expect(fuzzyMatch("fb", "feature/foo-bar")?.positions).toEqual([0, 12]);
  });

  it("treats camelCase and separators as word boundaries", () => {
    expect(fuzzyMatch("fl", "feature/login")?.positions).toEqual([0, 8]);
    expect(fuzzyMatch("gp", "gitPush")?.positions).toEqual([0, 3]);
  });

  it("stays fast on long branch lists", () => {
    const labels = Array.from({ length: 5000 }, (_, i) => `feature/team-${i}/very-long-branch-name-${i}`);
    const start = performance.now();
    for (const label of labels) fuzzyMatch("ftvlb42", label);
    expect(performance.now() - start).toBeLessThan(500);
  });
});
