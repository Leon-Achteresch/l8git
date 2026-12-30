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

it("reads the status once more when a change arrives while an older read is running", async () => {
  const finish: ((value: typeof FULL) => void)[] = [];
  const entry = { path: "a.ts", index_status: "M", worktree_status: " " };
  invoke.mockImplementation(() => new Promise((resolve) => { finish.push(resolve); }));
  const old = useRepoStore.getState().reloadStatus("/r");
  await vi.advanceTimersByTimeAsync(200);
  const changes = [useRepoStore.getState().reloadStatus("/r"), useRepoStore.getState().reloadStatus("/r")];
  finish[0](FULL);
  await old;
  await vi.advanceTimersByTimeAsync(200);
  finish[1]({ ...FULL, entries: [entry] as never[] });
  await Promise.all(changes);
  expect(invoke.mock.calls.map(([cmd]) => cmd)).toEqual(["repo_full_status", "repo_full_status"]);
  expect(useRepoStore.getState().status["/r"]).toEqual([entry]);
});

it("shows the new branch although an older load is still running", async () => {
  const opened = (branch: string) => ({ path: "/r", branch, commits: [], branches: [], tags: [] });
  const loads: ((value: ReturnType<typeof opened>) => void)[] = [];
  invoke.mockImplementation((cmd: string) =>
    cmd === "open_repo" ? new Promise((resolve) => { loads.push(resolve); }) : Promise.resolve(cmd === "repo_full_status" ? FULL : []),
  );
  useRepoStore.setState({ repos: { "/r": opened("main") as never }, favicons: { "/r": null }, stashes: { "/r": [] } });
  const old = useRepoStore.getState().reload("/r");
  await vi.advanceTimersByTimeAsync(200);
  const change = useRepoStore.getState().checkoutBranch("/r", "topic");
  await vi.advanceTimersByTimeAsync(0);
  expect(loads).toHaveLength(2);
  loads[1](opened("topic"));
  loads[0](opened("main"));
  await vi.advanceTimersByTimeAsync(400);
  await Promise.all([old, change]);
  expect(useRepoStore.getState().repos["/r"].branch).toBe("topic");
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

it("preserves paged commits across reloads when the head window overlaps", async () => {
  const mk = (i: number) => ({
    hash: `h${String(i).padStart(4, "0")}`,
    short_hash: `h${i}`,
    subject: `commit ${i}`,
    author: "dev",
    email: "d@x",
    date: "2026-01-01",
    body: "",
    parents: i < 159 ? [`h${String(i + 1).padStart(4, "0")}`] : [],
    tags: [],
  });
  const paged = Array.from({ length: 160 }, (_, i) => mk(i));
  const headWindow = paged.slice(0, 80);
  const repo = { path: "/r", branch: "main", commits: paged, branches: [], tags: [] };
  invoke.mockImplementation(async (cmd: string) => {
    if (cmd === "open_repo") return { path: "/r", branch: "main", commits: structuredClone(headWindow), branches: [], tags: [] };
    return [];
  });
  useRepoStore.setState({
    repos: { "/r": repo },
    favicons: { "/r": null },
    stashes: { "/r": [] },
  });
  const beforeRepos = useRepoStore.getState().repos;
  const p = useRepoStore.getState().reload("/r");
  await vi.advanceTimersByTimeAsync(400);
  await p;
  expect(useRepoStore.getState().repos["/r"].commits).toHaveLength(160);
  expect(useRepoStore.getState().repos).toBe(beforeRepos);
});

it("re-reads the paged tail from git when refs change during a reload", async () => {
  const mk = (i: number, tags: string[] = []) => ({
    hash: `h${String(i).padStart(4, "0")}`,
    short_hash: `h${i}`,
    subject: `commit ${i}`,
    author: "dev",
    email: "d@x",
    date: "2026-01-01",
    body: "",
    parents: i < 159 ? [`h${String(i + 1).padStart(4, "0")}`] : [],
    tags,
  });
  const paged = Array.from({ length: 160 }, (_, i) => mk(i));
  const headWindow = paged.slice(0, 80);
  const updatedTail = paged.slice(80).map((c, idx) => (idx === 40 ? { ...c, tags: ["v1.2.0"] } : c));
  invoke.mockImplementation(async (cmd: string) => {
    if (cmd === "open_repo") {
      return {
        path: "/r",
        branch: "main",
        commits: structuredClone(headWindow),
        branches: [],
        tags: [{ name: "v1.2.0", commit: "h0120", kind: "lightweight", message: null, tagger: null }],
      };
    }
    if (cmd === "repo_log_page") return structuredClone(updatedTail);
    return [];
  });
  useRepoStore.setState({
    repos: { "/r": { path: "/r", branch: "main", commits: paged, branches: [], tags: [] } },
    favicons: { "/r": null },
    stashes: { "/r": [] },
  });
  const p = useRepoStore.getState().reload("/r");
  await vi.advanceTimersByTimeAsync(400);
  await p;
  expect(useRepoStore.getState().repos["/r"].commits).toHaveLength(160);
  expect(useRepoStore.getState().repos["/r"].commits[120].tags).toEqual(["v1.2.0"]);
});

it("removes all per-path slices when a repository is closed", () => {
  invoke.mockImplementation(async () => []);
  useRepoStore.setState({
    paths: ["/r"],
    activePath: "/r",
    repos: { "/r": { path: "/r", branch: "main", commits: [], branches: [], tags: [] } },
    status: { "/r": [] },
    upstreamSync: { "/r": { ahead: 1, behind: 0 } },
    hasUpstream: { "/r": true },
    prs: { "/r": [] },
    prsLoading: { "/r": false },
    worktrees: { "/r": [] },
    gitHooks: { "/r": [] },
    submodules: { "/r": [] },
    rebaseState: { "/r": { in_progress: false, kind: "none", step: 0, total: 0, head_name: null, onto: null, onto_short: null, current_action: null, stopped: null, conflicted_paths: [], todo: [] } },
  });
  useRepoStore.getState().removeRepo("/r");
  const s = useRepoStore.getState();
  expect(s.status["/r"]).toBeUndefined();
  expect(s.upstreamSync["/r"]).toBeUndefined();
  expect(s.prs["/r"]).toBeUndefined();
  expect(s.worktrees["/r"]).toBeUndefined();
  expect(s.gitHooks["/r"]).toBeUndefined();
  expect(s.submodules["/r"]).toBeUndefined();
  expect(s.rebaseState["/r"]).toBeUndefined();
});

it("keeps nothing for a repository that is closed while its reads are running", async () => {
  const answers: (() => void)[] = [];
  invoke.mockImplementation((cmd: string) => {
    const value = cmd === "repo_full_status" ? { ...FULL, entries: [{ path: "a.ts" }] } : cmd === "read_repo_favicon" ? "data:icon" : [{ index: 0 }];
    return new Promise((resolve) => { answers.push(() => resolve(value)); });
  });
  useRepoStore.setState({ paths: ["/r", "/other"], activePath: "/other", status: {}, stashes: {}, stashesLoading: {}, prs: {}, prsLoading: {}, upstreamSync: {}, hasUpstream: {} });
  const { reloadStatus, reloadLocalStatus, reloadStashes, loadPRs, removeRepo } = useRepoStore.getState();
  const reads = [reloadStatus("/r"), reloadStashes("/r"), loadPRs("/r")];
  await vi.advanceTimersByTimeAsync(200);
  reads.push(reloadLocalStatus("/r"));
  await vi.advanceTimersByTimeAsync(200);
  removeRepo("/r");
  for (const answer of answers) answer();
  await vi.advanceTimersByTimeAsync(0);
  await Promise.all(reads);
  const { status, stashes, stashesLoading, prs, prsLoading, upstreamSync, hasUpstream } = useRepoStore.getState();
  expect(answers).toHaveLength(4);
  expect({ status, stashes, stashesLoading, prs, prsLoading, upstreamSync, hasUpstream })
    .toEqual({ status: {}, stashes: {}, stashesLoading: {}, prs: {}, prsLoading: {}, upstreamSync: {}, hasUpstream: {} });
});

it("answers a reopened repository from its new status read only", async () => {
  const answers: ((path: string) => void)[] = [];
  invoke.mockImplementation((cmd: string) => cmd === "repo_full_status"
    ? new Promise((resolve) => { answers.push((path) => resolve({ ...FULL, entries: [{ path }] })); })
    : Promise.resolve([]));
  useRepoStore.setState({ paths: ["/r", "/other"], activePath: "/other", status: {} });
  const old = useRepoStore.getState().reloadStatus("/r");
  await vi.advanceTimersByTimeAsync(200);
  useRepoStore.getState().removeRepo("/r");
  useRepoStore.setState({ paths: ["/other", "/r"] });
  const fresh = useRepoStore.getState().reloadStatus("/r");
  await vi.advanceTimersByTimeAsync(200);
  answers[0]("old.ts");
  await old;
  const later = useRepoStore.getState().reloadStatus("/r");
  await vi.advanceTimersByTimeAsync(200);
  expect(answers).toHaveLength(2);
  expect(useRepoStore.getState().status["/r"]).toBeUndefined();
  answers[1]("new.ts");
  await fresh;
  expect(useRepoStore.getState().status["/r"].map((entry) => entry.path)).toEqual(["new.ts"]);
  await vi.advanceTimersByTimeAsync(200);
  answers[2]("newest.ts");
  await later;
  expect(useRepoStore.getState().status["/r"].map((entry) => entry.path)).toEqual(["newest.ts"]);
});
