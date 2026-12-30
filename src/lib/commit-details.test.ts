import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const hash = (n: number) => n.toString(16).padStart(40, "0");
const details = (path = "a.ts") => ({ header: "commit", files: [{ path, additions: 1, deletions: 0, binary: false }] });

describe("commit details", () => {
  beforeEach(() => {
    vi.resetModules();
    invoke.mockReset();
  });

  it("reads a commit once and hands it out without waiting afterwards", async () => {
    invoke.mockResolvedValue(details());
    const { knownCommitDetails, readCommitDetails } = await import("./commit-details");
    expect(knownCommitDetails("/r", hash(1))).toBeUndefined();
    await Promise.all([readCommitDetails("/r", hash(1)), readCommitDetails("/r", hash(1))]);
    expect(invoke).toHaveBeenCalledOnce();
    expect(knownCommitDetails("/r", hash(1))).toEqual(details());
    expect(knownCommitDetails("/other", hash(1))).toBeUndefined();
    await readCommitDetails("/r", hash(1), true);
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("never keeps names that can move, or failures", async () => {
    const { knownCommitDetails, readCommitDetails } = await import("./commit-details");
    invoke.mockResolvedValue(details());
    await readCommitDetails("/r", "HEAD");
    await readCommitDetails("/r", "HEAD");
    expect(invoke).toHaveBeenCalledTimes(2);
    invoke.mockRejectedValueOnce(new Error("broken"));
    await expect(readCommitDetails("/r", hash(2))).rejects.toThrow("broken");
    await readCommitDetails("/r", hash(2));
    expect(knownCommitDetails("/r", hash(2))).toEqual(details());
  });

  it("reads again when git could not count the lines, or when a shallow clone got its history", async () => {
    const { knownCommitDetails, readCommitDetails } = await import("./commit-details");
    const { useRepoStore } = await import("./repo-store");
    invoke.mockResolvedValue({ ...details(), file_stats_unavailable: true });
    await readCommitDetails("/r", hash(4));
    expect(knownCommitDetails("/r", hash(4))).toBeUndefined();
    const shallow = (is_shallow: boolean) =>
      useRepoStore.setState({ repos: { "/r": { is_shallow } as never } });
    invoke.mockResolvedValue(details());
    shallow(true);
    await readCommitDetails("/r", hash(5));
    expect(knownCommitDetails("/r", hash(5))).toEqual(details());
    shallow(false);
    expect(knownCommitDetails("/r", hash(5))).toBeUndefined();
  });

  it("prepares the file that will be shown first", async () => {
    invoke.mockImplementation(async (command: string) => (command === "repo_commit_inspect" ? { header: "", files: [...details("a.ts").files, ...details("b.ts").files] } : { diff: "x", is_binary: false }));
    const { knownCommitFileDiff, prepareCommitDetails } = await import("./commit-details");
    await prepareCommitDetails("/r", hash(3), "b.ts");
    expect(knownCommitFileDiff("/r", hash(3), "b.ts")).toEqual({ diff: "x", is_binary: false });
    await prepareCommitDetails("/r", hash(3), "gone.ts");
    expect(knownCommitFileDiff("/r", hash(3), "a.ts")).toBeDefined();
  });

  it("drops the oldest diffs when they grow too large", async () => {
    invoke.mockResolvedValue({ diff: "x".repeat(1_500_000), is_binary: false });
    const { knownCommitFileDiff, readCommitFileDiff } = await import("./commit-details");
    for (let i = 0; i < 4; i++) await readCommitFileDiff("/r", hash(i), "a.ts");
    expect(knownCommitFileDiff("/r", hash(0), "a.ts")).toBeUndefined();
    expect(knownCommitFileDiff("/r", hash(3), "a.ts")).toBeDefined();
  });
});
