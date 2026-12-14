import { describe, expect, it } from "vitest";

import { inlineArgMatches, rankOptions, type PaletteFlow, type PaletteOption } from "./flow";

const branches: PaletteOption[] = ["main", "max-assignment", "feature/login", "feature/logout", "release/1.2"].map(name => ({ id: name, label: name }));

const flow = (id: string, title: string, options: PaletteOption[], extra: Partial<PaletteFlow> = {}): PaletteFlow => ({
  id,
  title,
  inlineArgs: true,
  step: args => (args.length === 0 ? { kind: "pick", title, placeholder: "", options } : null),
  run: () => {},
  ...extra,
});

describe("rankOptions", () => {
  it("keeps the given order for an empty query", () => {
    expect(rankOptions("", branches).map(r => r.option.id)).toEqual(branches.map(b => b.id));
  });

  it("ranks by fuzzy score and falls back to keywords below label hits", () => {
    const options: PaletteOption[] = [
      { id: "a", label: "stash@{0}", keywords: "WIP on login form" },
      { id: "b", label: "login" },
    ];
    expect(rankOptions("login", options).map(r => r.option.id)).toEqual(["b", "a"]);
    expect(rankOptions("ma", branches)[0].option.id).toBe("main");
    expect(rankOptions("zzz", branches)).toEqual([]);
  });
});

describe("inlineArgMatches", () => {
  const flows = [
    flow("merge", "Merge Branch…", branches, { keywords: "merge zusammenführen" }),
    flow("checkout", "Checkout…", branches),
    flow("tags", "Delete Tag…", [{ id: "v1", label: "v1.0.0" }], { inlineArgs: false }),
  ];

  it("needs a command and an argument", () => {
    expect(inlineArgMatches("merge", flows)).toEqual([]);
    expect(inlineArgMatches("   ", flows)).toEqual([]);
  });

  it("resolves 'merge feat' to Merge Branch with the matching branches", () => {
    const hits = inlineArgMatches("merge feat", flows);
    expect(hits[0].flow.id).toBe("merge");
    expect(hits.map(h => h.option.id)).toEqual(expect.arrayContaining(["feature/login", "feature/logout"]));
    expect(hits.every(h => h.flow.id === "merge")).toBe(true);
  });

  it("accepts abbreviations and keyword synonyms", () => {
    expect(inlineArgMatches("co rel", flows)[0]).toMatchObject({ option: { id: "release/1.2" }, flow: { id: "checkout" } });
    expect(inlineArgMatches("zusammenführen main", flows)[0]).toMatchObject({ option: { id: "main" }, flow: { id: "merge" } });
  });

  it("does not read the words of a command name as an argument", () => {
    const stashFlows = [flow("drop", "Drop Stash…", [{ id: "0", label: "stash@{0}: WIP" }])];
    expect(inlineArgMatches("drop stash", stashFlows)).toEqual([]);
    expect(inlineArgMatches("drop wip", stashFlows)[0].option.id).toBe("0");
    expect(inlineArgMatches("merge branch", flows).filter(hit => hit.flow.id === "merge")).toEqual([]);
  });

  it("matches the English alias in localized UIs", () => {
    const german = [flow("merge", "Branch mergen…", branches, { alias: "Merge Branch" })];
    expect(inlineArgMatches("mb login", german)[0].option.id).toBe("feature/login");
  });

  it("supports multi-word arguments and skips flows without inline arguments", () => {
    expect(inlineArgMatches("merge feature login", flows)[0].option.id).toBe("feature/login");
    expect(inlineArgMatches("delete tag v1", flows)).toEqual([]);
  });

  it("returns argument highlight positions and respects the limit", () => {
    const hit = inlineArgMatches("checkout main", flows)[0];
    expect(hit.option.id).toBe("main");
    expect(hit.argPositions).toEqual([0, 1, 2, 3]);
    expect(inlineArgMatches("merge e", flows, 2)).toHaveLength(2);
  });
});
