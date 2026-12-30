import { useAppMenuDialogs } from "@/lib/app-menu-dialogs";
import { useCommitPrefs } from "@/lib/commit-prefs";
import { useHotkeyPrefs, type HotkeyActionId } from "@/lib/hotkey-prefs";
import i18n from "@/lib/i18n";
import { useRecentRepos } from "@/lib/recent-repos";
import { useRepoActions } from "@/lib/repo-actions";
import { useRepoStore } from "@/lib/repo-store";
import { router } from "@/lib/router";
import { useSidebarPrefs } from "@/lib/sidebar-prefs";
import { useTerminalStore } from "@/lib/terminal-store";
import { useUiStore, type SidebarTab } from "@/lib/ui-store";
import { useWorkspacePrefs, type PullStrategy, type PushForceMode, type PushTagsMode } from "@/lib/workspace-prefs";

export type AppMenuPlatform = "mac" | "windows" | "linux";

export type AppMenuOperation = "merge" | "rebase" | "cherryPick";

export type AppMenuState = {
  platform: AppMenuPlatform;
  path: string | null;
  bare: boolean;
  unborn: boolean;
  branch: string | null;
  busy: boolean;
  staged: boolean;
  unstaged: boolean;
  stashes: number;
  operations: { kind: AppMenuOperation; conflicts: boolean }[];
  recentRepos: string[];
  otherRepos: boolean;
  route: string;
  tab: SidebarTab;
  tabHotkeys: Partial<Record<SidebarTab, HotkeyActionId>>;
  terminal: boolean;
  sideBySide: boolean;
  uiScale: number;
  activity: boolean;
  fetchPruneBranches: boolean;
  fetchPruneTags: boolean;
  pullStrategy: PullStrategy;
  pushForceMode: PushForceMode;
  pushTagsMode: PushTagsMode;
  pushAtomic: boolean;
  pushNoVerify: boolean;
  pushDryRun: boolean;
};

const TAB_SLOTS = 8;

function currentPlatform(): AppMenuPlatform {
  const name = typeof navigator === "undefined" ? "" : navigator.platform;
  return /mac/i.test(name) ? "mac" : /win/i.test(name) ? "windows" : "linux";
}

function tabHotkeys(): AppMenuState["tabHotkeys"] {
  const { tabOrder, hiddenTabs } = useSidebarPrefs.getState();
  const visible = tabOrder.filter((tab) => !hiddenTabs.includes(tab)).slice(0, TAB_SLOTS);
  return Object.fromEntries(visible.map((tab, i) => [tab, `sidebarSlot${i + 1}`]));
}

export function readAppMenuState(): AppMenuState {
  const repos = useRepoStore.getState();
  const prefs = useWorkspacePrefs.getState();
  const path = repos.activePath;
  const repo = path ? repos.repos[path] : undefined;
  const status = path ? repos.status[path] : undefined;
  const recentRepos = useRecentRepos.getState().paths.filter((p) => p !== path);
  const operations = path
    ? ([
        ["merge", repos.mergeState[path]],
        ["rebase", repos.rebaseState[path]],
        ["cherryPick", repos.cherryPickState[path]],
      ] as const).flatMap(([kind, state]) =>
        state?.in_progress ? [{ kind, conflicts: state.conflicted_paths.length > 0 }] : [])
    : [];
  return {
    platform: currentPlatform(),
    path,
    bare: repo?.is_bare === true,
    unborn: repo?.is_unborn === true,
    branch: repo?.branch && repo.branch !== "HEAD" ? repo.branch : null,
    busy: !!path && useRepoActions.getState().busy[path] !== undefined,
    staged: !status || status.some((entry) => entry.staged),
    unstaged: !status || status.some((entry) => entry.unstaged || entry.untracked),
    stashes: path ? (repos.stashes[path]?.length ?? 0) : 0,
    operations,
    recentRepos,
    otherRepos: recentRepos.length > 0 || repos.paths.some((p) => p !== path),
    route: router.state.location.pathname,
    tab: useUiStore.getState().sidebarTab,
    tabHotkeys: tabHotkeys(),
    terminal: !!path && !!useTerminalStore.getState().visibleByPath[path],
    sideBySide: useCommitPrefs.getState().diffLayoutMode === "sideBySide",
    uiScale: prefs.uiScale,
    activity: useAppMenuDialogs.getState().mounted,
    fetchPruneBranches: prefs.fetchPruneBranches,
    fetchPruneTags: prefs.fetchPruneTags,
    pullStrategy: prefs.pullStrategy,
    pushForceMode: prefs.pushForceMode,
    pushTagsMode: prefs.pushTagsMode,
    pushAtomic: prefs.pushAtomic,
    pushNoVerify: prefs.pushNoVerify,
    pushDryRun: prefs.pushDryRun,
  };
}

export function watchAppMenuState(onChange: () => void) {
  const stores = [
    useAppMenuDialogs,
    useCommitPrefs,
    useHotkeyPrefs,
    useRecentRepos,
    useRepoActions,
    useRepoStore,
    useSidebarPrefs,
    useTerminalStore,
    useUiStore,
    useWorkspacePrefs,
  ];
  for (const store of stores) store.subscribe(onChange);
  router.subscribe("onResolved", onChange);
  i18n.on("languageChanged", onChange);
}
