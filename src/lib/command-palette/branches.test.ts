import { describe, expect, it } from "vitest";

import { checkoutCandidates, localNameForRemote, orderBranchesForPick } from "./branches";

const b = (name: string, extra: { current?: boolean; remote?: boolean } = {}) => ({
  name,
  is_current: !!extra.current,
  is_remote: !!extra.remote,
});

describe("palette branch ordering", () => {
  const branches = [
    b("feature/x"),
    b("origin/HEAD", { remote: true }),
    b("origin/main", { remote: true }),
    b("develop"),
    b("main", { current: true }),
    b("origin/feature/y", { remote: true }),
    b("master"),
  ];

  it("puts local branches first, default branches on top, and drops origin/HEAD", () => {
    expect(orderBranchesForPick(branches).map(x => x.name)).toEqual([
      "main", "master", "develop", "feature/x", "origin/main", "origin/feature/y",
    ]);
  });

  it("does not treat a local branch with a slash as a default branch", () => {
    expect(orderBranchesForPick([b("release/main"), b("feature/a"), b("trunk")]).map(x => x.name)).toEqual([
      "trunk", "release/main", "feature/a",
    ]);
  });

  it("offers only branches that are not checked out and hides remotes that already have a local branch", () => {
    expect(checkoutCandidates(branches).map(x => x.name)).toEqual(["master", "develop", "feature/x", "origin/feature/y"]);
  });

  it("derives the local name of a remote branch", () => {
    expect(localNameForRemote("origin/feature/y")).toBe("feature/y");
    expect(localNameForRemote("main")).toBe("main");
  });
});
