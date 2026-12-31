import { beforeEach, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => {
  (globalThis as { window?: unknown }).window = globalThis;
  return vi.fn();
});
vi.mock("@tauri-apps/api/core", () => ({ invoke, isTauri: () => true }));

import { useRepoStore } from "./repo-store";
import * as viewState from "./repo-view-state";
import type { StartupRepo } from "./startup-data";
import { useWorkspacePrefs } from "./workspace-prefs";

const ENTRY = { path: "a.txt", index_status: " ", worktree_status: "M", staged: false, unstaged: true, untracked: false };
const REPO: StartupRepo = {
  path: "/r",
  hideT3Checkpoints: false,
  info: { path: "/r", branch: "main", branches: [], commits: [], tags: [] },
  status: { entries: [ENTRY], upstream_sync: { ahead: 2, behind: 1 }, has_upstream: true } as never,
};

const { forgetRepoViewState, packRepoViewState, readRepoViewState, saveRepoViewState } = viewState;
const commands = () => invoke.mock.calls.map(([command]) => command);

async function prepare(startup: { repo: StartupRepo | null; pending: boolean; resume?: string }) {
  window.__L8GIT_STARTUP__ = { resume: null, ...startup, view: null };
  vi.resetModules();
  vi.doMock("@/lib/repo-store", () => ({ useRepoStore }));
  vi.doMock("@/lib/repo-view-state", () => viewState);
  vi.doMock("@/lib/workspace-prefs", () => ({ useWorkspacePrefs }));
  const { prepareStartupRepository } = await import("./use-repo-rehydrate");
  prepareStartupRepository();
  await vi.advanceTimersByTimeAsync(500);
}

beforeEach(() => {
  vi.useFakeTimers();
  invoke.mockReset();
  invoke.mockImplementation(async (command: string) => {
    if (command === "open_repo") return { ...REPO.info, branch: "from-disk" };
    if (command === "startup_repository") return REPO;
    return command === "read_repo_favicon" ? null : [];
  });
  useWorkspacePrefs.setState({ hideT3Checkpoints: false });
  useRepoStore.setState({ activePath: "/r", paths: ["/r"], repos: {}, status: {}, upstreamSync: {}, hasUpstream: {}, loading: {} });
});

it("shows the repository delivered with the window without asking the backend again", async () => {
  await prepare({ repo: REPO, pending: false });
  const state = useRepoStore.getState();
  expect(state.repos["/r"].branch).toBe("main");
  expect(state.status["/r"]).toEqual([ENTRY]);
  expect(state.upstreamSync["/r"]).toEqual({ ahead: 2, behind: 1 });
  expect(state.hasUpstream["/r"]).toBe(true);
  expect(commands()).not.toContain("open_repo");
  expect(commands()).not.toContain("repo_full_status");
  expect(window.__L8GIT_STARTUP__).toBeUndefined();
});

it("waits for a read that was still running when the window opened", async () => {
  await prepare({ repo: null, pending: true });
  expect(useRepoStore.getState().repos["/r"].branch).toBe("main");
  expect(commands()).toContain("startup_repository");
  expect(commands()).not.toContain("open_repo");
});

it.each([
  ["another repository", { ...REPO, path: "/other" }],
  ["another checkpoint setting", { ...REPO, hideT3Checkpoints: true }],
  ["a failed read", null],
])("reads the repository itself after %s", async (_, repo) => {
  await prepare({ repo, pending: false });
  expect(useRepoStore.getState().repos["/r"].branch).toBe("from-disk");
  expect(commands().filter(command => command === "open_repo")).toHaveLength(1);
});

it("keeps the repository the user switched to while the read was running", async () => {
  invoke.mockImplementation(async (command: string) => {
    if (command !== "startup_repository") return command === "open_repo" ? { ...REPO.info, path: "/other" } : [];
    useRepoStore.setState({ activePath: "/other" });
    return REPO;
  });
  await prepare({ repo: null, pending: true });
  expect(useRepoStore.getState().activePath).toBe("/other");
  expect(useRepoStore.getState().repos["/r"]).toBeUndefined();
});

it("returns to the selection and scroll position shown by the saved picture", async () => {
  const view = { historySelection: { selectedHash: "b", selectedHashes: new Set(["b", "c"]), anchorHash: "b", cursorHash: "c" }, historyScroll: { context: "all", offset: 640 } };
  saveRepoViewState("/r", view);
  const resume = packRepoViewState("/r")!;
  forgetRepoViewState("/r");
  await prepare({ repo: REPO, pending: false, resume });
  expect(readRepoViewState("/r")).toEqual(view);
});

it("reads the commit and file of the saved picture while the page is still loading", async () => {
  vi.stubGlobal("document", { getElementById: () => null });
  const commit = "c".repeat(40);
  const files = ["a.ts", "b.ts"].map(path => ({ path, additions: 1, deletions: 0, binary: false }));
  saveRepoViewState("/r", {
    workspaceTab: "history",
    historySelection: { selectedHash: commit, selectedHashes: new Set([commit]), anchorHash: commit, cursorHash: commit },
    commitFile: { commit, file: "b.ts" },
  });
  const resume = packRepoViewState("/r")!;
  forgetRepoViewState("/r");
  invoke.mockImplementation(async (command: string) =>
    command === "repo_commit_inspect" ? { header: "", files } : command === "repo_commit_file_diff" ? { diff: "x", is_binary: false } : [],
  );
  await prepare({ repo: REPO, pending: false, resume });
  expect(invoke.mock.calls.filter(([command]) => command === "repo_commit_file_diff")).toEqual([
    ["repo_commit_file_diff", { path: "/r", commit, file: "b.ts" }],
  ]);
  forgetRepoViewState("/r");
  vi.unstubAllGlobals();
});

it("starts normally when the saved view is damaged", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  await prepare({ repo: REPO, pending: false, resume: "{broken" });
  expect(useRepoStore.getState().repos["/r"].branch).toBe("main");
  expect(warn).toHaveBeenCalledWith("[l8git] Could not restore the last view", expect.any(Error));
  warn.mockRestore();
});

it("reads the status when only the history arrived with the window", async () => {
  await prepare({ repo: { ...REPO, status: null }, pending: false });
  expect(useRepoStore.getState().repos["/r"].branch).toBe("main");
  expect(commands()).toContain("repo_status");
});

it("reads from disk again when the page was reloaded", async () => {
  vi.spyOn(performance, "getEntriesByType").mockReturnValue([{ type: "reload" }] as never);
  await prepare({ repo: REPO, pending: false });
  expect(useRepoStore.getState().repos["/r"].branch).toBe("from-disk");
  vi.restoreAllMocks();
});

it("ignores a late reply when another repository was opened meanwhile", async () => {
  let finish!: (repo: StartupRepo) => void;
  invoke.mockImplementation(async (command: string) =>
    command === "startup_repository" ? new Promise<StartupRepo>((resolve) => { finish = resolve; }) : [],
  );
  await prepare({ repo: null, pending: true });
  useRepoStore.setState({ activePath: "/other" });
  finish(REPO);
  await vi.advanceTimersByTimeAsync(500);
  expect(useRepoStore.getState().repos).toEqual({});
  expect(commands()).not.toContain("open_repo");
});

it("starts the background work even when the repository cannot be opened", async () => {
  const scheduleStartupServices = vi.fn();
  vi.doMock("@/lib/startup-services", () => ({ scheduleStartupServices }));
  invoke.mockImplementation(async (command: string) => {
    if (command === "open_repo") throw new Error("gone");
    return command === "read_repo_favicon" ? null : [];
  });
  await prepare({ repo: null, pending: false });
  expect(scheduleStartupServices).toHaveBeenCalledOnce();
  vi.doUnmock("@/lib/startup-services");
});
