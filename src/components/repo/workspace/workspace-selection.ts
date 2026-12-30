import { useRepoStore, type RepoInfo } from "@/lib/repo-store";
import { readRepoViewState, saveRepoViewState } from "@/lib/repo-view-state";
import { useUiStore, type SidebarTab } from "@/lib/ui-store";
import { useWorkspacePrefs } from "@/lib/workspace-prefs";

export type WorkspaceTab = Extract<SidebarTab, "commit" | "history">;

const STATUS_WAIT_MS = 1500;

export function isWorkspaceTab(tab: SidebarTab): tab is WorkspaceTab {
  return tab === "commit" || tab === "history";
}

export function openingTab(
  repo: Pick<RepoInfo, "commits" | "is_bare"> | undefined,
  changes: number | undefined,
  known: WorkspaceTab | undefined,
): WorkspaceTab | null {
  if (repo?.is_bare) return "history";
  if (known) return known;
  if (!repo || changes === undefined) return null;
  return changes > 0 || repo.commits.length === 0 ? "commit" : "history";
}

export function nextRowIndex(key: string, current: number, count: number, page: number): number | null {
  const target =
    key === "ArrowUp" ? current - 1
    : key === "ArrowDown" ? current + 1
    : key === "PageUp" ? current - page
    : key === "PageDown" ? current + page
    : key === "Home" ? 0
    : key === "End" ? count - 1
    : null;
  return target === null || count === 0 ? null : Math.min(count - 1, Math.max(0, target));
}

function tabFor(path: string) {
  const { repos, status } = useRepoStore.getState();
  return openingTab(repos[path], status[path]?.length, readRepoViewState(path).workspaceTab);
}

export function lastWorkspaceTab(path: string): WorkspaceTab {
  return tabFor(path) ?? "history";
}

function openWorkspace(path: string | null) {
  if (useWorkspacePrefs.getState().shellLayout !== "focus" || !isWorkspaceTab(useUiStore.getState().sidebarTab)) return;
  const tab = path ? tabFor(path) : null;
  if (path && tab) saveRepoViewState(path, { workspaceTab: tab });
  useUiStore.setState(tab ? { sidebarTab: tab, openingPath: null } : { openingPath: path });
  if (tab || !path) return;
  setTimeout(() => {
    const { openingPath, setSidebarTab } = useUiStore.getState();
    if (openingPath === path) setSidebarTab("history");
  }, STATUS_WAIT_MS);
}

useRepoStore.subscribe((state, previous) => {
  if (state.activePath !== previous.activePath) return openWorkspace(state.activePath);
  const waiting = useUiStore.getState().openingPath;
  if (!waiting || (state.status[waiting] === previous.status[waiting] && state.repos[waiting] === previous.repos[waiting])) return;
  if (tabFor(waiting)) openWorkspace(waiting);
});

useUiStore.subscribe((state, previous) => {
  if (state.sidebarTab === previous.sidebarTab && state.openingPath === previous.openingPath) return;
  if (!isWorkspaceTab(state.sidebarTab)) {
    if (state.openingPath) useUiStore.setState({ openingPath: null });
    return;
  }
  const path = useRepoStore.getState().activePath;
  if (path && !state.openingPath && useWorkspacePrefs.getState().shellLayout === "focus") {
    saveRepoViewState(path, { workspaceTab: state.sidebarTab });
  }
});

openWorkspace(useRepoStore.getState().activePath);
