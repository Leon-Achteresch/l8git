import { beforeEach, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => {
  (globalThis as { window?: unknown }).window = globalThis;
  return vi.fn();
});
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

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
