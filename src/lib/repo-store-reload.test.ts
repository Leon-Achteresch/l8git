import { beforeEach, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => {
  (globalThis as { window?: unknown }).window = globalThis;
  return vi.fn();
});
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import { invalidateGithubTarget } from "./github-ui/target";
import { useRepoStore } from "./repo-store";

const FULL = { entries: [], upstream_sync: { ahead: 0, behind: 0 }, has_upstream: false };

beforeEach(() => {
  vi.useFakeTimers();
  invoke.mockReset();
  useRepoStore.setState({ status: { "/r": [] } });
});

it("lets a full status reload scheduled after a worktree reload answer both", async () => {
  invoke.mockImplementation(async (cmd: string) => (cmd === "repo_full_status" ? FULL : []));
  const local = useRepoStore.getState().reloadLocalStatus("/r");
  const full = useRepoStore.getState().reloadStatus("/r");
  await vi.advanceTimersByTimeAsync(200);
  await Promise.all([local, full]);
  expect(invoke.mock.calls.map(([cmd]) => cmd)).toEqual(["repo_full_status"]);
});

it("still reads the worktree when the full status read started before the change", async () => {
  let finish: (value: typeof FULL) => void = () => {};
  invoke.mockImplementation((cmd: string) =>
    cmd === "repo_full_status" ? new Promise((resolve) => { finish = resolve; }) : Promise.resolve([]),
  );
  const full = useRepoStore.getState().reloadStatus("/r");
  await vi.advanceTimersByTimeAsync(200);
  const local = useRepoStore.getState().reloadLocalStatus("/r");
  await vi.advanceTimersByTimeAsync(200);
  finish(FULL);
  await Promise.all([local, full]);
  expect(invoke.mock.calls.map(([cmd]) => cmd)).toEqual(["repo_full_status", "repo_status"]);
});

it("keeps the repository object and known avatars but re-reads remotes when a reload returns the same data", async () => {
  const commit = { hash: "a1", short_hash: "a1", subject: "init", author: "dev", email: "d@x", date: "2026-01-01", body: "", parents: [], tags: [] };
  const opened = { path: "/r", branch: "main", commits: [commit], branches: [], tags: [] };
  invoke.mockImplementation(async (cmd: string) => {
    if (cmd === "open_repo") return structuredClone(opened);
    if (cmd === "resolve_repo_commit_avatars") return [{ hash: "a1", author_avatar: "https://avatar" }];
    return [];
  });
  useRepoStore.setState({
    repos: { "/r": { ...opened, commits: [{ ...commit, author_avatar: "https://avatar" }] } },
    favicons: { "/r": null },
    stashes: { "/r": [] },
  });
  invalidateGithubTarget("/r");
  await vi.advanceTimersByTimeAsync(0);
  const before = useRepoStore.getState().repos;
  const reload = useRepoStore.getState().reload("/r");
  await vi.advanceTimersByTimeAsync(400);
  await reload;
  await vi.advanceTimersByTimeAsync(400);
  expect(useRepoStore.getState().repos).toBe(before);
  expect(invoke.mock.calls.filter(([cmd]) => cmd === "list_git_remotes")).toHaveLength(2);
});
