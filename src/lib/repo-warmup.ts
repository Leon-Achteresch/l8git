import { invoke } from "@tauri-apps/api/core";

import { useRepoStore, type RepoInfo, type StatusEntry } from "@/lib/repo-store";
import { useWorkspacePrefs } from "@/lib/workspace-prefs";
import { useWorkspaceStore } from "@/lib/workspace-store";

const MAX_REPOS = 20;

const idle = () =>
  new Promise<void>((resolve) => {
    if (typeof requestIdleCallback === "function") requestIdleCallback(() => resolve(), { timeout: 2000 });
    else setTimeout(resolve, 50);
  });

const needsLoading = (path: string) => {
  const { paths, repos, loading } = useRepoStore.getState();
  return paths.includes(path) && !(path in repos) && !loading[path];
};

async function warmRepo(path: string) {
  const { hideT3Checkpoints } = useWorkspacePrefs.getState();
  const [info, entries] = await Promise.all([
    invoke<RepoInfo>("open_repo", { path, hideT3Checkpoints }),
    invoke<StatusEntry[]>("repo_status", { path }),
  ]);
  if (!needsLoading(path)) return;
  useRepoStore.setState((s) => ({
    repos: { ...s.repos, [path]: info },
    status: path in s.status ? s.status : { ...s.status, [path]: entries },
  }));
}

export async function warmRepos() {
  const { workspaces, activeWorkspaceId } = useWorkspaceStore.getState();
  const paths = workspaces.find((workspace) => workspace.id === activeWorkspaceId)?.repoPaths ?? [];
  for (const path of paths.slice(0, MAX_REPOS)) {
    await idle();
    if (needsLoading(path)) await warmRepo(path).catch(() => {});
  }
}

export function armRepoWarmup() {
  let warmed: string | null = null;
  const run = () => {
    const { activeWorkspaceId } = useWorkspaceStore.getState();
    if (activeWorkspaceId === warmed) return;
    warmed = activeWorkspaceId;
    void warmRepos();
  };
  useWorkspaceStore.subscribe(run);
  run();
}
