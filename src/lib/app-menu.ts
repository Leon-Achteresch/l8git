import { normalizeHotkey } from "@tanstack/hotkeys";

import * as actions from "@/lib/app-menu-actions";
import { readAppMenuState, type AppMenuOperation, type AppMenuState } from "@/lib/app-menu-state";
import { resolveHotkeyBindings, useHotkeyPrefs, type HotkeyActionId, type HotkeyBindings } from "@/lib/hotkey-prefs";
import i18n from "@/lib/i18n";
import { useRepoActions } from "@/lib/repo-actions";
import { repoLabel } from "@/lib/repo-store";
import type { SidebarTab } from "@/lib/ui-store";

export type NativeMenuRole =
  | "About"
  | "Services"
  | "Hide"
  | "HideOthers"
  | "ShowAll"
  | "Quit"
  | "Undo"
  | "Redo"
  | "Cut"
  | "Copy"
  | "Paste"
  | "SelectAll"
  | "CloseWindow"
  | "Minimize"
  | "Maximize"
  | "Fullscreen"
  | "BringAllToFront";

export type MenuEntry =
  | { kind: "separator" }
  | { kind: "label"; label: string }
  | { kind: "native"; role: NativeMenuRole; label: string }
  | { kind: "submenu"; id: string; label: string; enabled: boolean; items: MenuEntry[] }
  | {
      kind: "item";
      id: string;
      label: string;
      chord?: string;
      enabled: boolean;
      checked?: boolean;
      run: () => unknown;
    };

export type AppMenuSurface = "bar" | "button";

type FromState<T> = T | ((state: AppMenuState) => T);

type Visibility = (state: AppMenuState, surface: AppMenuSurface) => boolean;

export type AppMenuCommand = {
  id: string;
  label: FromState<string>;
  text?: string;
  hotkey?: FromState<HotkeyActionId | undefined>;
  accelerator?: string;
  alternates?: readonly string[];
  visible?: Visibility;
  enabled?: (state: AppMenuState) => boolean;
  checked?: (state: AppMenuState) => boolean;
  run: (state: AppMenuState & { path: string }) => unknown;
};

export type AppMenuGroup = {
  id: string;
  label: string;
  visible?: Visibility;
  enabled?: (state: AppMenuState) => boolean;
  items: FromState<readonly AppMenuNode[]>;
};

export type AppMenuNode = "separator" | { role: NativeMenuRole; label: string } | AppMenuGroup | AppMenuCommand;

type Translate = (key: string) => string;

const hasRepo = (s: AppMenuState) => s.path !== null;
const hasWorktree = (s: AppMenuState) => hasRepo(s) && !s.bare;
const hasCommits = (s: AppMenuState) => hasRepo(s) && !s.unborn;
const hasWorktreeCommits = (s: AppMenuState) => hasWorktree(s) && !s.unborn;
const isIdle = (s: AppMenuState) => hasRepo(s) && !s.busy;
const canPull = (s: AppMenuState) => isIdle(s) && !s.bare && s.operations.length === 0;
const canCombine = (s: AppMenuState) => hasWorktreeCommits(s) && s.operations.every(({ kind }) => kind === "rebase");
const canRebase = (s: AppMenuState) => hasWorktreeCommits(s) && s.operations.length === 0;
const inBar: Visibility = (_, surface) => surface === "bar";
const inButton: Visibility = (_, surface) => surface === "button";

const tab = (id: SidebarTab, label: string): AppMenuCommand => ({
  id: `view.${id}`,
  label,
  hotkey: (s) => s.tabHotkeys[id],
  enabled: hasRepo,
  checked: (s) => hasRepo(s) && s.route === "/" && s.tab === id,
  run: () => actions.showTab(id),
});

const page = (to: "/dashboard" | "/hub", label: string): AppMenuCommand => ({
  id: `view${to.replace("/", ".")}`,
  label,
  checked: (s) => s.route.startsWith(to),
  run: () => actions.goTo(to),
});

const flow = (
  id: string,
  flowId: string,
  label: string,
  enabled: (state: AppMenuState) => boolean,
  hotkey?: HotkeyActionId,
): AppMenuCommand => ({ id, label, enabled, hotkey, run: () => actions.startFlow(flowId) });

const dialog = (
  id: string,
  kind: Parameters<typeof actions.openDialog>[0],
  label: string,
  enabled?: (state: AppMenuState) => boolean,
): AppMenuCommand => ({ id, label, enabled, run: () => actions.openDialog(kind) });

type TogglePref = "fetchPruneBranches" | "fetchPruneTags" | "pushAtomic" | "pushNoVerify" | "pushDryRun";
type ChoicePref = "pullStrategy" | "pushForceMode" | "pushTagsMode";

const toggle = (pref: TogglePref, label: string): AppMenuCommand => ({
  id: `option.${pref}`,
  label,
  checked: (s) => s[pref],
  run: (s) => actions.setPref(pref, !s[pref]),
});

const choice = <P extends ChoicePref>(pref: P, value: AppMenuState[P], label: string): AppMenuCommand => ({
  id: `option.${pref}.${value}`,
  label,
  checked: (s) => s[pref] === value,
  run: () => actions.setPref(pref, value),
});

const OPERATION_FLOWS: Record<AppMenuOperation, string> = {
  merge: "merge",
  rebase: "rebase",
  cherryPick: "cherry-pick",
};

const operationItems = ({ operations }: AppMenuState): AppMenuNode[] =>
  operations.flatMap(({ kind }): AppMenuNode[] => [
    {
      id: `repository.${kind}Continue`,
      label: `palette.${kind}Continue`,
      enabled: (s) => s.operations.some((operation) => operation.kind === kind && !operation.conflicts),
      run: ({ path }) => actions.continueOperation(path, kind),
    },
    ...(kind === "merge"
      ? []
      : [{
          id: `repository.${kind}Skip`,
          label: `palette.${kind}Skip`,
          run: ({ path }: { path: string }) => actions.skipCommit(path, kind),
        }]),
    flow(`repository.${kind}Abort`, `cmd:${OPERATION_FLOWS[kind]}-abort`, `palette.${kind}Abort`, hasRepo),
    "separator",
  ]);

export const APP_MENU: readonly AppMenuGroup[] = [
  {
    id: "app",
    label: "appMenu.app",
    visible: inBar,
    items: [
      { role: "About", label: "about.title" },
      "separator",
      {
        id: "app.settings",
        label: "appMenu.settings",
        hotkey: "settings",
        run: () => actions.goTo("/settings"),
      },
      "separator",
      { role: "Services", label: "appMenu.services" },
      "separator",
      { role: "Hide", label: "appMenu.hide" },
      { role: "HideOthers", label: "appMenu.hideOthers" },
      { role: "ShowAll", label: "appMenu.showAll" },
      "separator",
      { role: "Quit", label: "appMenu.quit" },
    ],
  },
  {
    id: "file",
    label: "appMenu.file",
    items: [
      { id: "file.open", label: "appSearch.actionOpenRepo", hotkey: "openRepo", run: () => actions.openRepository() },
      dialog("file.clone", "clone", "appMenu.cloneRepo"),
      dialog("file.init", "init", "appMenu.newRepo"),
      dialog("file.workspace", "workspace", "repoWorkspaceSwitch.add"),
      "separator",
      flow("file.switch", "cmd:switch-repo", "palette.switchRepo", (s) => s.otherRepos, "paletteSwitchRepo"),
      {
        id: "file.recent",
        label: "appMenu.openRecent",
        enabled: (s) => s.recentRepos.length > 0,
        items: (s) =>
          s.recentRepos.map((path) => ({
            id: `file.recent:${path}`,
            label: "appMenu.openRecent",
            text: repoLabel(path),
            run: () => actions.openRecentRepository(path),
          })),
      },
      "separator",
      {
        id: "file.close",
        label: "appMenu.closeRepo",
        enabled: hasRepo,
        run: ({ path }) => actions.closeRepository(path),
      },
      { role: "CloseWindow", label: "appMenu.closeWindow" },
      "separator",
      {
        id: "file.settings",
        label: "appMenu.settings",
        hotkey: "settings",
        visible: inButton,
        run: () => actions.goTo("/settings"),
      },
    ],
  },
  {
    id: "edit",
    label: "appMenu.edit",
    items: [
      { role: "Undo", label: "appMenu.undo" },
      { role: "Redo", label: "appMenu.redo" },
      "separator",
      { role: "Cut", label: "appMenu.cut" },
      { role: "Copy", label: "appMenu.copy" },
      { role: "Paste", label: "appMenu.paste" },
      { role: "SelectAll", label: "appMenu.selectAll" },
      "separator",
      dialog("edit.undoGit", "undo", "appMenu.undoGit", hasWorktreeCommits),
      "separator",
      {
        id: "edit.find",
        label: "appMenu.findInHistory",
        hotkey: "commitFilter",
        enabled: (s) => hasCommits(s) && s.route === "/",
        run: ({ path }) => actions.findInHistory(path),
      },
    ],
  },
  {
    id: "view",
    label: "appMenu.view",
    items: [
      tab("commit", "commitPanel.changes"),
      tab("history", "appSearch.groupCommits"),
      tab("pr", "appMenu.pullRequests"),
      tab("ci", "sidebar.tabCi"),
      tab("stash", "stash.listTitle"),
      tab("worktrees", "sidebar.tabWorktrees"),
      tab("submodules", "sidebar.tabSubmodules"),
      tab("hooks", "sidebar.tabHooks"),
      tab("tools", "sidebar.tabTools"),
      "separator",
      page("/dashboard", "header.dashboard"),
      page("/hub", "header.hub"),
      { id: "view.inbox", label: "header.inbox", run: () => actions.openInbox() },
      dialog("view.activity", "activity", "agentWorkspace.activity"),
      "separator",
      { id: "view.commandLog", label: "appMenu.commandLog", run: () => actions.openCommandLog() },
      {
        id: "view.timeTravel",
        label: "appMenu.timeTravel",
        enabled: hasCommits,
        run: ({ path }) => actions.openTimeTravel(path),
      },
      {
        id: "view.reflog",
        label: "reflog.title",
        enabled: hasCommits,
        run: ({ path }) => actions.openReflog(path),
      },
      "separator",
      {
        id: "view.sidebar",
        label: "settings.navSidebar",
        hotkey: "sidebarToggle",
        enabled: (s) => hasRepo(s) && s.sidebar !== null,
        checked: (s) => s.sidebar === true,
        run: () => actions.toggleSidebar(),
      },
      {
        id: "view.terminal",
        label: "toolbar.terminalLabel",
        hotkey: "terminalToggle",
        enabled: hasRepo,
        checked: (s) => s.terminal,
        run: ({ path }) => actions.toggleTerminal(path),
      },
      {
        id: "view.sideBySide",
        label: "appMenu.sideBySide",
        checked: (s) => s.sideBySide,
        run: () => actions.toggleSideBySide(),
      },
      "separator",
      {
        id: "view.zoomIn",
        label: "appMenu.zoomIn",
        accelerator: "Mod++",
        alternates: ["Mod+=", "Mod+Shift+="],
        enabled: (s) => s.uiScale < 1.5,
        run: () => actions.zoom(1),
      },
      {
        id: "view.zoomOut",
        label: "appMenu.zoomOut",
        accelerator: "Mod+-",
        enabled: (s) => s.uiScale > 0.7,
        run: () => actions.zoom(-1),
      },
      {
        id: "view.actualSize",
        label: "appMenu.actualSize",
        enabled: (s) => s.uiScale !== 1,
        run: () => actions.setPref("uiScale", 1),
      },
    ],
  },
  {
    id: "repository",
    label: "appMenu.repository",
    items: (state) => [
      ...operationItems(state),
      {
        id: "repository.fetch",
        label: "appSearch.actionFetch",
        hotkey: "remoteFetch",
        enabled: isIdle,
        run: ({ path }) => actions.runRemoteAction(path, "fetch"),
      },
      {
        id: "repository.pull",
        label: "appSearch.actionPull",
        hotkey: "remotePull",
        enabled: canPull,
        run: ({ path }) => actions.runRemoteAction(path, "pull"),
      },
      {
        id: "repository.push",
        label: (s) => PUSH_LABELS[s.pushForceMode],
        hotkey: "remotePush",
        enabled: (s) => isIdle(s) && !s.unborn,
        run: ({ path }) => actions.runRemoteAction(path, "push", { withPushOptions: true }),
      },
      {
        id: "repository.fetchOptions",
        label: "appMenu.fetchOptions",
        items: [
          toggle("fetchPruneBranches", "toolbar.fetchPruneBranches"),
          toggle("fetchPruneTags", "toolbar.fetchPruneTags"),
          "separator",
          flow("repository.fetchWith", "cmd:fetch-options", "palette.fetchOptions", isIdle),
        ],
      },
      {
        id: "repository.pullOptions",
        label: "appMenu.pullOptions",
        items: [
          choice("pullStrategy", "merge", "toolbar.pullStrategyMerge"),
          choice("pullStrategy", "rebase", "toolbar.pullStrategyRebase"),
          choice("pullStrategy", "ff-only", "toolbar.pullStrategyFfOnly"),
          choice("pullStrategy", "autostash", "toolbar.pullStrategyAutostash"),
          "separator",
          flow("repository.pullWith", "cmd:pull-options", "palette.pullOptions", canPull),
        ],
      },
      {
        id: "repository.pushOptions",
        label: "appMenu.pushOptions",
        items: [
          choice("pushForceMode", "none", "toolbar.noForcePush"),
          choice("pushForceMode", "lease", "toolbar.forceLeaseOption"),
          choice("pushForceMode", "force", "toolbar.forceHardOption"),
          "separator",
          choice("pushTagsMode", "none", "toolbar.noTagsPush"),
          choice("pushTagsMode", "follow", "toolbar.pushTagsReachable"),
          choice("pushTagsMode", "all", "toolbar.pushTagsAllOption"),
          "separator",
          toggle("pushAtomic", "toolbar.atomicOption"),
          toggle("pushNoVerify", "toolbar.skipPrePushHooks"),
          toggle("pushDryRun", "toolbar.dryRunOption"),
          "separator",
          flow("repository.pushWith", "cmd:push-options", "palette.pushOptions", (s) => isIdle(s) && !s.unborn),
        ],
      },
      "separator",
      {
        id: "repository.stageAll",
        label: "appMenu.stageAll",
        enabled: (s) => hasWorktree(s) && s.unstaged,
        run: ({ path }) => actions.stageAll(path, true),
      },
      {
        id: "repository.unstageAll",
        label: "appMenu.unstageAll",
        enabled: (s) => hasWorktree(s) && s.staged,
        run: ({ path }) => actions.stageAll(path, false),
      },
      {
        ...dialog("repository.stash", "stash", "palette.stash", (s) => hasWorktreeCommits(s) && (s.staged || s.unstaged)),
        hotkey: "stashChanges",
      },
      flow("repository.popStash", "cmd:pop-stash", "palette.popStash", (s) => hasWorktree(s) && s.stashes > 0),
      "separator",
      dialog("repository.editRemotes", "editRemote", "appMenu.editRemotes", hasRepo),
      {
        id: "repository.reveal",
        label: (s) => REVEAL_LABELS[s.platform],
        enabled: hasRepo,
        run: ({ path }) => actions.revealRepoFolder(path),
      },
      {
        id: "repository.terminal",
        label: "appMenu.openInTerminal",
        enabled: hasRepo,
        run: ({ path }) => actions.openRepoInTerminal(path),
      },
      {
        id: "repository.editor",
        label: "appMenu.openInEditor",
        enabled: hasRepo,
        run: ({ path }) => actions.openRepoInIde(path),
      },
      flow("repository.runGit", "cmd:run-git", "palette.runGit", hasRepo),
      "separator",
      {
        id: "repository.refresh",
        label: "common.refresh",
        hotkey: "reloadActive",
        enabled: hasRepo,
        run: ({ path }) => actions.refreshRepository(path),
      },
    ],
  },
  {
    id: "branch",
    label: "appMenu.branch",
    items: [
      flow("branch.switch", "cmd:checkout", "appMenu.switchBranch", hasWorktreeCommits, "paletteCheckout"),
      flow("branch.new", "cmd:create-branch", "appMenu.newBranch", hasWorktreeCommits, "paletteCreateBranch"),
      flow("branch.rename", "cmd:rename-branch", "appMenu.renameBranch", hasCommits),
      "separator",
      flow("branch.merge", "cmd:merge-branch", "appMenu.mergeBranch", canCombine),
      flow("branch.rebase", "cmd:rebase-branch", "appMenu.rebaseBranch", canRebase),
      dialog("branch.rebaseInteractive", "rebaseInteractive", "appMenu.interactiveRebase", canRebase),
      dialog("branch.compare", "compare", "appMenu.compare", hasCommits),
      "separator",
      flow("branch.delete", "cmd:delete-branch", "appMenu.deleteBranch", hasCommits),
      "separator",
      {
        id: "branch.createPullRequest",
        label: "appMenu.createPullRequest",
        enabled: (s) => hasCommits(s) && s.branch !== null,
        run: ({ path, branch }) => branch && actions.createPullRequest(path, branch),
      },
    ],
  },
  {
    id: "commit",
    label: "appMenu.commit",
    items: [
      {
        id: "commit.message",
        label: "appMenu.writeMessage",
        hotkey: "focusCommitMessage",
        enabled: hasWorktree,
        run: () => actions.writeCommitMessage(),
      },
      {
        id: "commit.amend",
        label: "palette.amend",
        enabled: (s) => canCombine(s) && s.branch !== null && s.staged,
        run: ({ path }) => actions.amendLastCommit(path),
      },
      "separator",
      flow("commit.revert", "cmd:revert", "palette.revert", canCombine),
      flow("commit.cherryPick", "cmd:cherry-pick", "palette.cherryPick", canCombine),
      flow("commit.reset", "cmd:reset", "palette.reset", hasWorktreeCommits),
      flow("commit.tag", "cmd:create-tag", "palette.createTag", hasCommits),
      "separator",
      {
        id: "commit.blame",
        label: "toolbar.blameLabel",
        enabled: hasWorktreeCommits,
        run: ({ path }) => actions.showBlame(path),
      },
    ],
  },
  {
    id: "window",
    label: "appMenu.window",
    visible: inBar,
    items: [
      { role: "Minimize", label: "appMenu.minimize" },
      { role: "Maximize", label: "appMenu.zoomWindow" },
      { role: "Fullscreen", label: "appMenu.fullscreen" },
      "separator",
      { role: "BringAllToFront", label: "appMenu.bringAllToFront" },
    ],
  },
  {
    id: "help",
    label: "appMenu.help",
    items: [
      { id: "help.center", label: "appMenu.helpCenter", hotkey: "helpCenter", run: () => actions.goTo("/info") },
      {
        id: "help.shortcuts",
        label: "hotkeysOverlay.title",
        hotkey: "showShortcuts",
        run: () => actions.goTo("/settings", "hotkeys"),
      },
      { id: "help.whatsNew", label: "appMenu.whatsNew", run: () => actions.goTo("/changelog") },
      "separator",
      { id: "help.report", label: "appMenu.reportProblem", run: () => actions.reportProblem() },
    ],
  },
];

const PUSH_LABELS = {
  none: "appSearch.actionPush",
  lease: "palette.pushLease",
  force: "palette.pushForce",
} as const;

const REVEAL_LABELS = {
  mac: "appMenu.revealInFinder",
  windows: "appMenu.revealInExplorer",
  linux: "appMenu.revealInFileManager",
} as const;

function fromState<T>(value: FromState<T>, state: AppMenuState): T {
  return typeof value === "function" ? (value as (state: AppMenuState) => T)(state) : value;
}

export function menuItems(group: AppMenuGroup, state: AppMenuState): readonly AppMenuNode[] {
  return fromState(group.items, state);
}

export function runAppMenuCommand(command: AppMenuCommand): boolean {
  const state = readAppMenuState();
  if (command.enabled && !command.enabled(state)) return false;
  useRepoActions.getState().closePalette();
  void command.run(state as AppMenuState & { path: string });
  return true;
}

function chordOf(command: AppMenuCommand, state: AppMenuState, bindings: HotkeyBindings, bound: Set<string>) {
  const hotkey = fromState(command.hotkey, state);
  if (hotkey) return bindings[hotkey];
  return command.accelerator && !bound.has(normalizeHotkey(command.accelerator)) ? command.accelerator : undefined;
}

function tidySeparators(entries: MenuEntry[]): MenuEntry[] {
  const kept = entries.filter((entry, i) => entry.kind !== "separator" || (i > 0 && entries[i - 1].kind !== "separator"));
  if (kept[kept.length - 1]?.kind === "separator") kept.pop();
  return kept;
}

export function resolveAppMenu(
  state: AppMenuState,
  surface: AppMenuSurface,
  t: Translate,
  bindings: HotkeyBindings,
): Extract<MenuEntry, { kind: "submenu" }>[] {
  const bound = new Set(Object.values(bindings).map((chord) => normalizeHotkey(chord)));
  const resolveGroup = (group: AppMenuGroup): Extract<MenuEntry, { kind: "submenu" }> => ({
    kind: "submenu",
    id: group.id,
    label: t(group.label),
    enabled: group.enabled?.(state) ?? true,
    items: tidySeparators(menuItems(group, state).flatMap(resolveNode)),
  });
  const resolveNode = (node: AppMenuNode): MenuEntry[] => {
    if (node === "separator") return [{ kind: "separator" }];
    if ("role" in node) return surface === "bar" ? [{ kind: "native", role: node.role, label: t(node.label) }] : [];
    if (node.visible && !node.visible(state, surface)) return [];
    if ("items" in node) return [resolveGroup(node)];
    return [{
      kind: "item",
      id: node.id,
      label: node.text ?? t(fromState(node.label, state)),
      chord: chordOf(node, state, bindings, bound),
      enabled: node.enabled?.(state) ?? true,
      checked: node.checked?.(state),
      run: () => runAppMenuCommand(node),
    }];
  };
  return APP_MENU.filter((group) => group.visible?.(state, surface) ?? true).map(resolveGroup);
}

export function readAppMenu(surface: AppMenuSurface) {
  const bindings = resolveHotkeyBindings(useHotkeyPrefs.getState().overrides);
  return resolveAppMenu(readAppMenuState(), surface, (key) => i18n.t(key), bindings);
}
