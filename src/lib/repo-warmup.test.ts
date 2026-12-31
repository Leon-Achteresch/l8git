import { beforeEach, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => {
  (globalThis as { window?: unknown }).window = globalThis;
  return vi.fn();
});
vi.mock("@tauri-apps/api/core", () => ({ invoke, isTauri: () => true }));

import { useRepoStore, type RepoInfo } from "./repo-store";
import { warmRepos } from "./repo-warmup";
import { useWorkspaceStore } from "./workspace-store";

const info = (path: string) => ({ path, branch: "main", branches: [], commits: [], tags: [] }) as unknown as RepoInfo;
const opened = () => invoke.mock.calls.filter(([command]) => command === "open_repo").map(([, args]) => args.path);

beforeEach(() => {
  invoke.mockReset();
  invoke.mockImplementation(async (command: string, { path }: { path: string }) => {
    if (path === "/gone") throw new Error("missing");
    return command === "open_repo" ? info(path) : [];
  });
  useRepoStore.setState({ activePath: "/a", paths: ["/a", "/gone", "/b", "/other"], repos: { "/a": info("/a") }, status: {}, loading: {} });
  useWorkspaceStore.setState({
    activeWorkspaceId: "work",
    workspaces: [
      { id: "work", name: "Work", repoPaths: ["/a", "/gone", "/b", "/closed"] },
      { id: "private", name: "Private", repoPaths: ["/other"] },
    ],
  });
});

it("loads the other repositories of the workspace once and skips broken ones", async () => {
  await warmRepos();
  await warmRepos();
  expect(opened()).toEqual(["/gone", "/b", "/gone"]);
  const { activePath, repos, status, loading } = useRepoStore.getState();
  expect(activePath).toBe("/a");
  expect(Object.keys(repos)).toEqual(["/a", "/b"]);
  expect(status["/b"]).toEqual([]);
  expect(loading).toEqual({});
});

it("keeps newer data when the repository was opened meanwhile", async () => {
  invoke.mockImplementation(async (command: string, { path }: { path: string }) => {
    if (command !== "open_repo") return [];
    useRepoStore.setState((s) => ({ repos: { ...s.repos, [path]: { ...info(path), branch: "fresh" } } }));
    return info(path);
  });
  await warmRepos();
  expect(useRepoStore.getState().repos["/b"].branch).toBe("fresh");
});
