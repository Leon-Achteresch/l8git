import { describe, expect, it } from "vitest";
import { gitSummary } from "./git-toast";

describe("gitSummary", () => {
  it("keeps one line of what git prints", () => {
    const progress = "remote: Enumerating objects: 1453, done.\nremote: Total 1151 (delta 944), reused 314\n";
    expect(gitSummary(`${progress}From github.com:a/b\n * [new branch] one -> origin/one\n   1a..2b  main -> origin/main`))
      .toBe("* [new branch] one -> origin/one (+1)");
    expect(gitSummary("To github.com:a/b\n   1a..2b  main -> main")).toBe("1a..2b  main -> main");
    expect(gitSummary("Updating 1a..2b\nFast-forward\n a.ts | 2 +-\n 1 file changed, 1 insertion(+)\n   1a..2b  main -> origin/main"))
      .toBe("1 file changed, 1 insertion(+)");
    expect(gitSummary("Already up to date.")).toBe("Already up to date.");
    expect(gitSummary("Everything up-to-date")).toBe("Everything up-to-date");
  });

  it("says nothing when git only printed noise", () => {
    expect(gitSummary("")).toBeUndefined();
    expect(gitSummary("On branch main\nChanges not staged for commit:\n\tmodified: a.ts\nDropped refs/stash@{0} (1a2b)")).toBeUndefined();
  });
});
