import { afterEach, beforeEach, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@/lib/platform/ipc", () => ({ invoke }));
import { loadRepoFiles, searchRepoFiles } from "./repo-files";

beforeEach(() => {
  vi.useFakeTimers();
  invoke.mockReset();
  invoke.mockResolvedValue(["src/App.tsx", "src/lib/Repo-Files.ts", "README.md"]);
});
afterEach(() => {
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
});

it("shares one listing between callers and releases it after the cache window", async () => {
  const [first, second] = await Promise.all([loadRepoFiles("/repo"), loadRepoFiles("/repo")]);
  expect(first).toBe(second);
  expect(await loadRepoFiles("/repo")).toBe(first);
  expect(invoke).toHaveBeenCalledTimes(1);

  await vi.advanceTimersByTimeAsync(30_000);
  await loadRepoFiles("/repo");
  expect(invoke).toHaveBeenCalledTimes(2);
});

it("matches every term case-insensitively against the path", async () => {
  expect(await searchRepoFiles("/search", "SRC files")).toEqual([
    { root: "/search", path: "src/lib/Repo-Files.ts", fileName: "Repo-Files.ts", score: 200 },
  ]);
});

it("retries after a failed listing", async () => {
  invoke.mockRejectedValueOnce(new Error("offline"));
  await expect(loadRepoFiles("/fail")).rejects.toThrow("offline");
  expect(await loadRepoFiles("/fail")).toHaveLength(3);
});

it("refetches an expired listing even when its cleanup timer has not fired yet", async () => {
  await loadRepoFiles("/late");
  vi.setSystemTime(Date.now() + 31_000);
  await loadRepoFiles("/late");
  expect(invoke).toHaveBeenCalledTimes(2);
});
