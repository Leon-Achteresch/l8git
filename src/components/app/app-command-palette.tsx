import { parseGithubSubjectUrl } from "@/lib/github-expansion/api";
import { accountKey, useHubStore } from "@/lib/hub/store";
import {
  Fragment,
  lazy,
  memo,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type SyntheticEvent,
} from "react";
import {
  Archive,
  BookOpen,
  ArrowDownToLine,
  ArrowUpToLine,
  ClipboardCopy,
  CloudDownload,
  Code2,
  Compass,
  Columns2,
  Download,
  FileClock,
  FolderGit2,
  FolderOpen,
  FolderPlus,
  GitBranchPlus,
  GitCommitHorizontal,
  GitFork,
  GitMerge,
  GitPullRequest,
  History,
  Keyboard,
  LayoutDashboard,
  ListChecks,
  ListOrdered,
  Minus,
  Plus,
  ScrollText,
  Search,
  Settings,
  Sparkles,
  Terminal,
  Undo2,
  Webhook,
  Wrench,
  Link2,
  ChevronRight,
  Telescope,
} from "lucide-react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { useRouter } from "@tanstack/react-router";
import { invoke } from "@tauri-apps/api/core";
import { toast } from "sonner";

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { isRemoteCanceled, runRemoteOp } from "@/lib/remote-ops";
import { RepoSourceDialogs } from "@/components/repo/tabs/repo-source-dialogs";
import { toastError } from "@/lib/error-toast";
import { useEverTrue } from "@/lib/use-ever-true";
import { useCommitPrefs } from "@/lib/commit-prefs";
import { focusCommitMessage } from "@/lib/commit-focus";
import i18n from "@/lib/i18n";
import { useRepoStore, type Branch, type Commit, type StatusEntry, type TagRef } from "@/lib/repo-store";
import { canStageWholeFile } from "@/lib/commit-actions";
import { useRecentRepos } from "@/lib/recent-repos";
import { useRepoToolsStore } from "@/lib/repo-tools-store";
import { useHistorySelection } from "@/lib/use-history-hotkeys";
import { startOnboardingTour } from "@/lib/onboarding-prefs";
import { useUiStore, type SidebarTab } from "@/lib/ui-store";
import { useTerminalStore } from "@/lib/terminal-store";
import { usePickRepo } from "@/lib/use-pick-repo";
import { useWorkspacePrefs } from "@/lib/workspace-prefs";
import { openCommitInRepo } from "@/lib/cross-repo-commit-search";
import { CrossRepoCommitGroups } from "@/components/app/cross-repo-commit-groups";
import { getWorkflowGuides, normalizeHelpSearch } from "@/lib/workflow-help";
import { useHotkeyBindings } from "@/lib/hotkey-prefs";
import { fuzzyMatch } from "@/lib/command-palette/fuzzy";
import { CONFIRM_NO, inlineArgMatches, type InlineArgMatch, type PaletteFlow, type PaletteStep } from "@/lib/command-palette/flow";
import { recencyBonus, usePaletteHistory } from "@/lib/command-palette/history";
import { createPaletteSelection } from "@/lib/command-palette/selection";
import { useStableList } from "@/lib/command-palette/stable-list";
import { CrossRepoSearch, NO_CROSS_REPO_RESULTS } from "@/components/app/palette/cross-repo-search";
import { buildGitFlows, type GitFlowContext, type GitFlowEntry, type PaletteGroupId } from "@/components/app/palette/git-flows";
import { PaletteActionRow, PaletteBranchGroup, PaletteCommitGroup, PaletteTagGroup, type ActionItem } from "@/components/app/palette/palette-result-rows";
import { PaletteEmpty, PaletteGroup, PaletteInput, PaletteItem, PaletteList, PaletteRoot, PaletteSeparator } from "@/components/app/palette/palette-list";
import { useAfterFirstPaint, useRowLimit } from "@/components/app/palette/use-row-limit";
import { Highlight, PaletteRowMeta, PaletteStepView } from "@/components/app/palette/palette-step-view";

// The palette's dialogs are the app's single largest eager import — the
// interactive rebase editor alone drags all of dnd-kit into the startup chunk.
// None of them can be on screen before the user picks a command, so each one
// loads the first time it is opened.
const MergeDialog = lazy(() =>
  import("@/components/repo/branch/merge-dialog").then((m) => ({ default: m.MergeDialog })),
);
const NewBranchDialog = lazy(() =>
  import("@/components/repo/branch/new-branch-dialog").then((m) => ({ default: m.NewBranchDialog })),
);
const CommitTagDialog = lazy(() =>
  import("@/components/repo/commit/commit-tag-dialog").then((m) => ({ default: m.CommitTagDialog })),
);
const RebaseDialog = lazy(() =>
  import("@/components/repo/rebase/rebase-dialog").then((m) => ({ default: m.RebaseDialog })),
);
const ResetDialog = lazy(() =>
  import("@/components/repo/reset/reset-dialog").then((m) => ({ default: m.ResetDialog })),
);
const StashCreateDialog = lazy(() =>
  import("@/components/repo/stash/stash-create-dialog").then((m) => ({ default: m.StashCreateDialog })),
);
const UndoConfirmDialog = lazy(() =>
  import("@/components/repo/undo/undo-confirm-dialog").then((m) => ({ default: m.UndoConfirmDialog })),
);
const RebaseInteractiveEditor = lazy(() =>
  import("@/components/repo/rebase/rebase-interactive-editor").then((m) => ({
    default: m.RebaseInteractiveEditor,
  })),
);
const CrossRepoGroups = memo(CrossRepoCommitGroups);
const CommitCompareDialog = lazy(() => import("@/components/repo/compare/commit-compare-dialog").then(module => ({ default: module.CommitCompareDialog })));

const IS_MAC =
  typeof navigator !== "undefined" &&
  /Mac|iPhone|iPad|iPod/i.test(navigator.platform);

const MOD_KEY = IS_MAC ? "⌘" : "Ctrl";

const PREVIEW_ACTIONS_PER_GROUP = 4;
const RECENT_LIMIT = 5;

export type PaletteMode = "search" | "commands";
export type PaletteRequest = { mode: PaletteMode; flowId: string | null; nonce: number };

type SetOpen = (open: boolean | ((previous: boolean) => boolean)) => void;
type PaletteStart = { request: PaletteRequest; resumed: { id: string; args: string[] } | null };
type PendingTool = { label: string; run: string };
type PaletteDialogActions = GitFlowContext["dialogs"] & {
  resume: GitFlowContext["resume"];
  compare: () => void;
  undo: () => void;
  rebaseEditor: () => void;
  clone: () => void;
  init: () => void;
  tool: (tool: PendingTool) => void;
};

type FlowState = {
  id: string;
  args: string[];
  labels: string[];
  queries: string[];
  base: number;
  direct: boolean;
};

function reportRemoteError(error: unknown) {
  if (isRemoteCanceled(error)) {
    toast.info(i18n.t("remoteProgress.canceledToast"));
    return;
  }
  toastError(String(error));
}

function inlineValue(match: InlineArgMatch): string {
  return `inline:${match.flow.id}:${match.option.id}`;
}

function repoLabel(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

type ActionGroupId = PaletteGroupId;

type RankedAction = { item: ActionItem; score: number; positions: number[] };

async function applyBulkStaging(path: string, action: "stage" | "unstage") {
  const entries = await invoke<StatusEntry[]>("repo_status", { path });
  const store = useRepoStore.getState();
  if (store.activePath !== path) return;
  const paths: string[] = [];
  for (const entry of entries) {
    const matches = action === "stage" ? entry.unstaged || entry.untracked : entry.staged;
    if (matches && canStageWholeFile(entry)) paths.push(entry.path);
  }
  if (!paths.length) {
    await store.reloadStatus(path);
    return;
  }
  if (action === "stage") await store.stageFiles(path, paths);
  else await store.unstageFiles(path, paths);
}

// Lazy per-snapshot lowercase caches so typing in the palette never re-lowercases
// 10,000 commits / 1,600 branches / 400 tags on every keystroke.
const branchLowerCache = new WeakMap<readonly Branch[], (string | undefined)[]>();
const tagLowerCache = new WeakMap<readonly TagRef[], (string | undefined)[]>();
const commitLowerCache = new WeakMap<
  readonly Commit[],
  { subject: (string | undefined)[]; author: (string | undefined)[] }
>();

function lowerBranchName(branches: readonly Branch[], i: number): string {
  let arr = branchLowerCache.get(branches);
  if (!arr) {
    arr = new Array(branches.length);
    branchLowerCache.set(branches, arr);
  }
  let v = arr[i];
  if (v === undefined) {
    v = branches[i].name.toLowerCase();
    arr[i] = v;
  }
  return v;
}

function lowerTagName(tags: readonly TagRef[], i: number): string {
  let arr = tagLowerCache.get(tags);
  if (!arr) {
    arr = new Array(tags.length);
    tagLowerCache.set(tags, arr);
  }
  let v = arr[i];
  if (v === undefined) {
    v = tags[i].name.toLowerCase();
    arr[i] = v;
  }
  return v;
}

function getCommitLower(commits: readonly Commit[]) {
  let entry = commitLowerCache.get(commits);
  if (!entry) {
    entry = { subject: new Array(commits.length), author: new Array(commits.length) };
    commitLowerCache.set(commits, entry);
  }
  return entry;
}

const EMPTY_BRANCHES_LIST: Branch[] = [];
const EMPTY_TAGS_LIST: TagRef[] = [];
const EMPTY_COMMITS_LIST: Commit[] = [];
const EMPTY_ACTIONS: ActionItem[] = [];
const EMPTY_FLOW_ENTRIES: GitFlowEntry[] = [];
const EMPTY_RANKED: RankedAction[] = [];
const EMPTY_INLINE: InlineArgMatch[] = [];

function PaletteBody({ setOpen, start, dialogs, escapeRef }: {
  setOpen: SetOpen;
  start: PaletteStart;
  dialogs: PaletteDialogActions;
  escapeRef: { current: ((event: globalThis.KeyboardEvent) => void) | null };
}) {
  const { t, i18n: translation } = useTranslation();
  const router = useRouter();
  const [query, setQuery] = useState("");
  const hubAccounts = useHubStore((s) => s.accounts);
  // 21: a pasted GitHub issue/PR URL for a connected account opens internally.
  const githubLink = useMemo(() => {
    const url = query.trim();
    return /^https:/i.test(url) ? parseGithubSubjectUrl(url, hubAccounts) : null;
  }, [query, hubAccounts]);
  const pickRepo = usePickRepo();
  const { activePath, repo } = useRepoStore(
    useShallow((s) => ({
      activePath: s.activePath,
      repo: s.activePath ? s.repos[s.activePath] : null,
    })),
  );
  const openPaths = useRepoStore((s) => s.paths);
  const recentPaths = useRecentRepos((s) => s.paths);
  const addRepo = useRepoStore((s) => s.addRepo);
  const setActiveRepo = useRepoStore((s) => s.setActive);
  const checkoutBranch = useRepoStore((s) => s.checkoutBranch);
  const stashes = useRepoStore((s) =>
    activePath ? s.stashes[activePath] : undefined,
  );
  const reloadStashes = useRepoStore((s) => s.reloadStashes);
  const statusEntries = useRepoStore((s) =>
    activePath ? s.status[activePath] : undefined,
  );
  const mergeState = useRepoStore((s) => (activePath ? s.mergeState[activePath] : undefined));
  const rebaseState = useRepoStore((s) => (activePath ? s.rebaseState[activePath] : undefined));
  const cherryPickState = useRepoStore((s) => (activePath ? s.cherryPickState[activePath] : undefined));
  const bindings = useHotkeyBindings();
  const recentCommands = usePaletteHistory((s) => s.recent);
  const recordCommand = usePaletteHistory((s) => s.record);
  const [flowState, setFlowState] = useState<FlowState | null>(null);
  const [selection] = useState(createPaletteSelection);
  const [remotes, setRemotes] = useState<string[]>([]);
  const { mode } = start.request;
  const [ready, showRows] = useAfterFirstPaint(!!start.resumed || !!start.request.flowId);
  const commandsOnly = !flowState && (mode === "commands" || query.startsWith(">"));
  const searchQuery = !flowState && query.startsWith(">") ? query.slice(1) : query;
  const focusCommitFromBranchTip = useUiStore(
    (s) => s.focusCommitFromBranchTip,
  );
  const requestCommitHistoryFocus = useUiStore(
    (s) => s.requestCommitHistoryFocus,
  );
  const requestPrCreate = useUiStore((s) => s.requestPrCreate);
  const setRepoSidebarTab = useUiStore((s) => s.setSidebarTab);
  const setSidebarTab = useCallback((tab: SidebarTab) => {
    setRepoSidebarTab(tab);
    void router.navigate({ to: "/" });
  }, [router, setRepoSidebarTab]);
  const openReflogView = useUiStore((s) => s.openReflogView);
  const openTimeTravel = useUiStore((s) => s.openTimeTravel);
  const openCommandLog = useUiStore((s) => s.openCommandLog);
  const openBlameEditor = useUiStore((s) => s.openBlameEditor);
  const toggleTerminal = useTerminalStore((s) => s.toggleVisible);
  const openTerminalTab = useTerminalStore((s) => s.openTab);
  const ideLaunchCommand = useWorkspacePrefs((s) => s.ideLaunchCommand);
  const repoTerminalKind = useWorkspacePrefs((s) => s.repoTerminalKind);
  const historySelection = useHistorySelection();
  const tools = useRepoToolsStore((s) =>
    activePath ? s.toolsByPath[activePath] : undefined,
  );
  const loadTools = useRepoToolsStore((s) => s.loadTools);
  const totalCommits = repo?.commits.length ?? 0;

  // Refresh the repo's tool manifest whenever the palette opens.
  useEffect(() => {
    if (activePath) {
      void loadTools(activePath);
      void reloadStashes(activePath);
      const store = useRepoStore.getState();
      void Promise.allSettled([store.reloadMergeState(activePath), store.reloadRebaseState(activePath), store.reloadCherryPickState(activePath)]);
      let stale = false;
      setRemotes((prev) => (prev.length === 0 ? prev : []));
      void invoke<{ name: string }[]>("list_git_remotes", { path: activePath })
        .then((rows) => {
          if (stale) return;
          const next = rows.map((row) => row.name);
          setRemotes((prev) => (prev.length === next.length && prev.every((v, i) => v === next[i]) ? prev : next));
        })
        .catch(() => { if (!stale) setRemotes((prev) => (prev.length === 0 ? prev : [])); });
      return () => { stale = true; };
    }
  }, [start, activePath, loadTools, reloadStashes]);

  const branches = useMemo(() => repo?.branches ?? EMPTY_BRANCHES_LIST, [repo]);
  const tags = useMemo(() => repo?.tags ?? EMPTY_TAGS_LIST, [repo]);

  const filteredBranches = useStableList(useMemo(() => {
    if (!ready || commandsOnly || flowState) return EMPTY_BRANCHES_LIST;
    const q = query.trim().toLowerCase();
    if (!q) return branches.slice(0, 8);
    const out: Branch[] = [];
    for (let i = 0; i < branches.length; i++) {
      if (lowerBranchName(branches, i).includes(q)) {
        out.push(branches[i]);
        if (out.length === 8) break;
      }
    }
    return out;
  }, [ready, commandsOnly, flowState, branches, query]));

  const filteredTags = useStableList(useMemo(() => {
    if (!ready || commandsOnly || flowState) return EMPTY_TAGS_LIST;
    const q = query.trim().toLowerCase();
    if (!q) return tags.slice(0, 5);
    const out: TagRef[] = [];
    for (let i = 0; i < tags.length; i++) {
      if (lowerTagName(tags, i).includes(q)) {
        out.push(tags[i]);
        if (out.length === 5) break;
      }
    }
    return out;
  }, [ready, commandsOnly, flowState, tags, query]));

  const filteredCommits = useStableList(useMemo(() => {
    if (!ready || commandsOnly || flowState || !repo) return EMPTY_COMMITS_LIST;
    const commits = repo.commits;
    const q = query.trim().toLowerCase();
    if (!q) return commits.slice(0, 10);
    const cache = getCommitLower(commits);
    const out: Commit[] = [];
    for (let i = 0; i < commits.length; i++) {
      const c = commits[i];
      let subj = cache.subject[i];
      if (subj === undefined) {
        subj = c.subject.toLowerCase();
        cache.subject[i] = subj;
      }
      if (subj.includes(q) || c.short_hash.startsWith(q) || c.hash.startsWith(q)) {
        out.push(c);
        if (out.length === 15) break;
        continue;
      }
      let auth = cache.author[i];
      if (auth === undefined) {
        auth = c.author.toLowerCase();
        cache.author[i] = auth;
      }
      if (auth.includes(q)) {
        out.push(c);
        if (out.length === 15) break;
      }
    }
    return out;
  }, [ready, commandsOnly, flowState, repo, query]));

  const otherRepoPaths = useMemo(() => openPaths.filter((p) => p !== activePath), [openPaths, activePath]);
  const [otherRepoCommits, setOtherRepoCommits] = useState(NO_CROSS_REPO_RESULTS);

  const selectedCommit = useMemo(() => {
    if (!activePath || !historySelection) return null;
    if (historySelection.path !== activePath) return null;
    return historySelection;
  }, [activePath, historySelection]);

  const headCommit = useMemo(() => {
    if (!repo) return null;
    const tip = repo.branches.find(branch => branch.is_current)?.tip;
    return repo.commits.find(commit => commit.hash === tip) ?? (repo.commits.length > 0 ? { hash: "HEAD", short_hash: "HEAD" } : null);
  }, [repo]);
  const currentBranch = repo?.branch ?? "";
  const { stagedCount, unstagedCount } = useMemo(() => {
    let stagedCount = 0;
    let unstagedCount = 0;
    for (const entry of statusEntries ?? []) {
      if (!canStageWholeFile(entry)) continue;
      if (entry.staged) stagedCount++;
      if (entry.unstaged || entry.untracked) unstagedCount++;
    }
    return { stagedCount, unstagedCount };
  }, [statusEntries]);
  const stashCount = stashes?.length ?? 0;

  const allActions = useMemo((): ActionItem[] => {
    if (!ready) return EMPTY_ACTIONS;
    const tabActions: {
      id: SidebarTab;
      group: ActionGroupId;
      label: string;
      icon: React.ReactNode;
      keywords: string;
    }[] = [
      { id: "commit", group: "git", label: t("appSearch.actionTabCommit"), icon: <GitCommitHorizontal className="size-3.5" />, keywords: "commit stage panel arbeitskopie" },
      { id: "history", group: "views", label: t("appSearch.actionTabHistory"), icon: <History className="size-3.5" />, keywords: "history log verlauf historie" },
      { id: "pr", group: "prci", label: t("appSearch.actionTabPr"), icon: <GitPullRequest className="size-3.5" />, keywords: "pr pull request merge request liste list" },
      { id: "ci", group: "prci", label: t("appSearch.actionTabCi"), icon: <ListChecks className="size-3.5" />, keywords: "ci pipeline build checks workflow actions" },
      { id: "stash", group: "views", label: t("appSearch.actionTabStash"), icon: <Archive className="size-3.5" />, keywords: "stash stapel" },
      { id: "worktrees", group: "views", label: t("appSearch.actionTabWorktrees"), icon: <GitFork className="size-3.5" />, keywords: "worktree arbeitsbaum" },
      { id: "hooks", group: "views", label: t("appSearch.actionTabHooks"), icon: <Webhook className="size-3.5" />, keywords: "hooks git haken" },
      { id: "submodules", group: "views", label: t("appSearch.actionTabSubmodules"), icon: <FolderGit2 className="size-3.5" />, keywords: "submodule untermodul" },
      { id: "tools", group: "views", label: t("appSearch.actionTabTools"), icon: <Wrench className="size-3.5" />, keywords: "tools werkzeuge skripte scripts" },
    ];

    const repoActions: ActionItem[] = activePath
      ? [
          {
            id: "action:compare",
            group: "views",
            label: t("compare.title"),
            icon: <Columns2 className="size-3.5" />,
            keywords: "compare branches commits tags diff range merge base vergleichen branch vergleich",
            onSelect: () => { setOpen(false); dialogs.compare(); },
          },
          {
            id: "action:push",
            hint: "git push",
            group: "git",
            label: t("appSearch.actionPush"),
            icon: <ArrowUpToLine className="size-3.5" />,
            keywords: "push upload hochladen senden",
            onSelect: () => {
              setOpen(false);
              void runRemoteOp("push", activePath, (opId) =>
                invoke<string>("git_push", { path: activePath, setUpstream: false, forceMode: null, tagsMode: null, atomic: false, noVerify: false, dryRun: false, opId }),
              )
                .then(() => toast.success(t("toolbar.actionSuccess")))
                .catch((e) => reportRemoteError(e));
            },
          },
          {
            id: "action:pull",
            hint: "git pull",
            group: "git",
            label: t("appSearch.actionPull"),
            icon: <ArrowDownToLine className="size-3.5" />,
            keywords: "pull download sync holen aktualisieren",
            onSelect: () => {
              setOpen(false);
              void runRemoteOp("pull", activePath, (opId) =>
                invoke<string>("git_pull", { path: activePath, strategy: "merge", opId }),
              )
                .then(() => toast.success(t("toolbar.actionSuccess")))
                .catch((e) => reportRemoteError(e));
            },
          },
          {
            id: "action:fetch",
            hint: "git fetch --prune",
            group: "git",
            label: t("appSearch.actionFetch"),
            icon: <CloudDownload className="size-3.5" />,
            keywords: "fetch remote abrufen",
            onSelect: () => {
              setOpen(false);
              void runRemoteOp("fetch", activePath, (opId) =>
                invoke<string>("git_fetch", { path: activePath, pruneBranches: true, pruneTags: false, opId }),
              )
                .then(() => toast.success(t("toolbar.actionSuccess")))
                .catch((e) => reportRemoteError(e));
            },
          },
          {
            id: "action:focus-commit-panel",
            group: "git",
            label: t("appSearch.actionFocusCommitPanel"),
            icon: <GitCommitHorizontal className="size-3.5" />,
            keywords: "commit message nachricht schreiben focus fokus eingabe compose",
            onSelect: () => {
              setOpen(false);
              setSidebarTab("commit");
              // After the dialog has returned focus; the panel itself may still be rendering.
              window.setTimeout(focusCommitMessage, 60);
            },
          },
          {
            id: "action:stage-all",
            hint: "git add -A",
            disabled: statusEntries !== undefined && unstagedCount === 0,
            group: "git",
            label: t("appSearch.actionStageAll"),
            icon: <Plus className="size-3.5" />,
            keywords: "stage all alles stagen index hinzufuegen hinzufügen add",
            onSelect: () => {
              setOpen(false);
              void applyBulkStaging(activePath, "stage").catch(e => toastError(String(e)));
            },
          },
          {
            id: "action:unstage-all",
            hint: "git reset",
            disabled: statusEntries !== undefined && stagedCount === 0,
            group: "git",
            label: t("appSearch.actionUnstageAll"),
            icon: <Minus className="size-3.5" />,
            keywords: "unstage all alles unstagen index entfernen reset",
            onSelect: () => {
              setOpen(false);
              void applyBulkStaging(activePath, "unstage").catch(e => toastError(String(e)));
            },
          },
          ...(stashCount > 0
            ? [
                {
                  id: "action:stash-pop",
                  hint: "git stash pop",
                  group: "git" as const,
                  label: t("appSearch.actionStashPop"),
                  icon: <Archive className="size-3.5" />,
                  keywords: "stash pop apply zurueckholen zurückholen wiederherstellen",
                  onSelect: () => {
                    setOpen(false);
                    void useRepoStore
                      .getState()
                      .stashPop(activePath, 0)
                      .then((out) =>
                        toast.success(out.trim() || t("toolbar.actionSuccess")),
                      )
                      .catch((e) => toastError(String(e)));
                  },
                },
              ]
            : []),
          {
            id: "action:rebase-interactive",
            hint: "git rebase -i",
            group: "git",
            label: t("appSearch.actionRebaseInteractive"),
            icon: <ListOrdered className="size-3.5" />,
            keywords: "rebase interactive interaktiv todo squash fixup reword drop",
            onSelect: () => {
              setOpen(false);
              dialogs.rebaseEditor();
            },
          },
          ...(selectedCommit
            ? [
                {
                  id: "action:cherry-pick",
                  hint: "git cherry-pick",
                  group: "git" as const,
                  label: t("appSearch.actionCherryPick", {
                    hash: selectedCommit.shortHash,
                  }),
                  icon: <GitBranchPlus className="size-3.5" />,
                  keywords: "cherry pick uebernehmen übernehmen commit",
                  onSelect: () => {
                    setOpen(false);
                    void useRepoStore
                      .getState()
                      .cherryPick(activePath, [selectedCommit.hash])
                      .then((out) =>
                        toast.success(out.trim() || t("toolbar.actionSuccess")),
                      )
                      .catch((e) => toastError(String(e)));
                  },
                },
                {
                  id: "action:checkout-commit",
                  hint: "git checkout --detach",
                  group: "git" as const,
                  label: t("appSearch.actionCheckoutCommit", {
                    hash: selectedCommit.shortHash,
                  }),
                  icon: <GitCommitHorizontal className="size-3.5" />,
                  keywords: "checkout detached commit auschecken",
                  onSelect: () => {
                    setOpen(false);
                    void checkoutBranch(activePath, selectedCommit.hash)
                      .then(() => toast.success(t("toolbar.actionSuccess")))
                      .catch((e) => toastError(String(e)));
                  },
                },
                {
                  id: "action:copy-hash",
                  group: "git" as const,
                  label: t("appSearch.actionCopyHash", {
                    hash: selectedCommit.shortHash,
                  }),
                  icon: <ClipboardCopy className="size-3.5" />,
                  keywords: "copy hash kopieren sha commit id",
                  onSelect: () => {
                    setOpen(false);
                    void navigator.clipboard
                      ?.writeText(selectedCommit.hash)
                      .then(() => toast.success(t("toolbar.actionSuccess")))
                      .catch(() => {});
                  },
                },
              ]
            : []),
          {
            id: "action:undo-last",
            group: "git",
            label: t("appSearch.actionUndoLast"),
            icon: <Undo2 className="size-3.5" />,
            keywords: "undo rueckgaengig rückgängig revert last operation reflog",
            onSelect: () => {
              setOpen(false);
              dialogs.undo();
            },
          },
          {
            id: "action:reflog",
            hint: "git reflog",
            group: "views",
            label: t("appSearch.actionReflog"),
            icon: <FileClock className="size-3.5" />,
            keywords: "reflog history undo reset verlauf",
            onSelect: () => {
              setOpen(false);
              openReflogView(activePath);
            },
          },
          {
            id: "action:time-travel",
            group: "views",
            label: t("timeTravel.openTitle"),
            icon: <Telescope className="size-3.5" />,
            keywords: "time travel zeitreise history timeline hotspots authors autoren video",
            onSelect: () => {
              setOpen(false);
              openTimeTravel(activePath);
            },
          },
          {
            id: "action:command-log",
            group: "views",
            label: t("appSearch.actionCommandLog"),
            icon: <ScrollText className="size-3.5" />,
            keywords: "log kommando command transparenz transparency git",
            onSelect: () => {
              setOpen(false);
              openCommandLog();
            },
          },
          {
            id: "action:blame",
            hint: "git blame",
            group: "views",
            label: t("appSearch.actionBlame"),
            icon: <Search className="size-3.5" />,
            keywords: "blame annotate schuld zeilen autor line author",
            onSelect: () => {
              setOpen(false);
              openBlameEditor(activePath);
              void router.navigate({ to: "/" });
            },
          },
          ...tabActions.map((ta) => ({
            id: `action:tab:${ta.id}`,
            group: ta.group,
            label: ta.label,
            icon: ta.icon,
            keywords: ta.keywords,
            onSelect: () => {
              setOpen(false);
              setSidebarTab(ta.id);
            },
          })),
          {
            id: "action:pr-create",
            group: "prci",
            label: t("appSearch.actionPrCreate"),
            icon: <GitPullRequest className="size-3.5" />,
            keywords: "pr pull request create erstellen neu merge request",
            onSelect: () => {
              setOpen(false);
              requestPrCreate(activePath, currentBranch);
            },
          },
          {
            id: "action:terminal",
            hotkey: "terminalToggle",
            group: "views",
            label: t("appSearch.actionToggleTerminal"),
            icon: <Code2 className="size-3.5" />,
            keywords: "terminal console konsole shell",
            onSelect: () => {
              setOpen(false);
              toggleTerminal(activePath);
            },
          },
          {
            id: "action:diff-layout",
            group: "views",
            label: t("appSearch.actionToggleDiffLayout"),
            icon: <Columns2 className="size-3.5" />,
            keywords: "diff inline side by side nebeneinander split unified layout",
            onSelect: () => {
              setOpen(false);
              useCommitPrefs.getState().toggleDiffLayoutMode();
            },
          },
          {
            id: "action:merge-editor-mode",
            group: "views",
            label: t("appSearch.actionToggleMergeEditor"),
            icon: <GitMerge className="size-3.5" />,
            keywords: "merge conflict editor 2way 3way wege konflikt",
            onSelect: () => {
              setOpen(false);
              useCommitPrefs.getState().toggleMergeEditorMode();
            },
          },
          {
            id: "action:reveal",
            group: "repo",
            label: t("appSearch.actionRevealFolder"),
            icon: <FolderOpen className="size-3.5" />,
            keywords: "folder reveal open finder explorer ordner dateien",
            onSelect: () => {
              setOpen(false);
              void invoke("reveal_repo_folder", { path: activePath }).catch((e) => toastError(String(e)));
            },
          },
          {
            id: "action:open-ide",
            group: "repo",
            label: t("appSearch.actionOpenIde"),
            icon: <Code2 className="size-3.5" />,
            keywords: "ide editor vscode oeffnen öffnen code",
            onSelect: () => {
              setOpen(false);
              const ide = ideLaunchCommand.trim();
              if (!ide) {
                toastError(t("toolbar.noIdeCommand"));
                return;
              }
              void invoke("open_repo_in_ide", { path: activePath, ideLaunch: ide }).catch((e) =>
                toastError(String(e)),
              );
            },
          },
          {
            id: "action:open-terminal-external",
            group: "repo",
            label: t("appSearch.actionOpenExternalTerminal"),
            icon: <Terminal className="size-3.5" />,
            keywords: "terminal external extern shell konsole oeffnen öffnen",
            onSelect: () => {
              setOpen(false);
              void invoke("open_repo_terminal", {
                path: activePath,
                useGitBash: repoTerminalKind === "git_bash",
              }).catch((e) => toastError(String(e)));
            },
          },
          // Repo-declared tool actions (.l8git/tools.json)
          ...(tools ?? [])
            .filter((tool) => tool.available)
            .flatMap((tool) =>
              tool.actions.map((action) => ({
                id: `tool:${tool.name}:${action.label}`,
                group: "repo" as const,
                label: action.label,
                icon: <Wrench className="size-3.5" />,
                keywords: `tool ${tool.name} ${action.label} ${action.run}`,
                onSelect: () => {
                  setOpen(false);
                  if (!activePath) return;
                  if (action.confirm) {
                    dialogs.tool({ label: action.label, run: action.run });
                  } else {
                    openTerminalTab(activePath, action.label, action.run);
                  }
                },
              })),
            ),
        ]
      : [];

    const globalActions: ActionItem[] = [
      {
        id: "action:help",
        hotkey: "helpCenter",
        group: "views",
        label: t("helpCenter.title"),
        icon: <BookOpen className="size-3.5" />,
        keywords: "help guide workflow tutorial troubleshoot hilfe anleitung arbeitsablauf",
        onSelect: () => { setOpen(false); void router.navigate({ to: "/info" }); },
      },
      {
        id: "action:open-repo",
        hotkey: "openRepo",
        group: "repos",
        label: t("appSearch.actionOpenRepo"),
        icon: <FolderGit2 className="size-3.5" />,
        keywords: "open repository folder hinzufuegen hinzufügen oeffnen öffnen add",
        onSelect: () => {
          setOpen(false);
          void pickRepo();
        },
      },
      {
        id: "action:clone-repo",
        hint: "git clone",
        group: "repos",
        label: t("appSearch.actionCloneRepo"),
        icon: <Download className="size-3.5" />,
        keywords: "clone klonen git url remote herunterladen",
        onSelect: () => {
          setOpen(false);
          dialogs.clone();
        },
      },
      {
        id: "action:init-repo",
        hint: "git init",
        group: "repos",
        label: t("appSearch.actionInitRepo"),
        icon: <FolderPlus className="size-3.5" />,
        keywords: "init initialisieren neues repository anlegen create new",
        onSelect: () => {
          setOpen(false);
          dialogs.init();
        },
      },
      ...[...openPaths, ...recentPaths.filter((p) => !openPaths.includes(p))]
        .filter((p) => p !== activePath)
        .map((p) => ({
          id: `action:switch-repo:${p}`,
          group: "repos" as const,
          label: t("appSearch.actionSwitchRepo", { name: repoLabel(p) }),
          icon: <FolderGit2 className="size-3.5" />,
          keywords: `repo switch wechseln open ${repoLabel(p).toLowerCase()} ${p.toLowerCase()}`,
          onSelect: () => {
            setOpen(false);
            if (openPaths.includes(p)) setActiveRepo(p);
            else void addRepo(p);
          },
        })),
      {
        id: "action:dashboard",
        group: "views",
        label: t("appSearch.actionDashboard"),
        icon: <LayoutDashboard className="size-3.5" />,
        keywords: "dashboard uebersicht übersicht start home",
        onSelect: () => {
          setOpen(false);
          void router.navigate({ to: "/dashboard" });
        },
      },
      {
        id: "action:changelog",
        group: "views",
        label: t("appSearch.actionChangelog"),
        icon: <Sparkles className="size-3.5" />,
        keywords: "changelog release notes neuerungen versionen",
        onSelect: () => {
          setOpen(false);
          void router.navigate({ to: "/changelog" });
        },
      },
      {
        id: "action:shortcuts",
        hotkey: "showShortcuts",
        group: "views",
        label: t("appSearch.actionShortcuts"),
        icon: <Keyboard className="size-3.5" />,
        keywords: "shortcuts hotkeys tastenkuerzel tastenkürzel keyboard tasten",
        onSelect: () => {
          setOpen(false);
          void router.navigate({ to: "/settings", hash: "hotkeys" });
        },
      },
      {
        id: "action:settings",
        hotkey: "settings",
        group: "views",
        label: t("appSearch.actionSettings"),
        icon: <Settings className="size-3.5" />,
        keywords: "settings preferences config einstellungen optionen",
        onSelect: () => {
          setOpen(false);
          void router.navigate({ to: "/settings" });
        },
      },
      {
        id: "action:onboarding-tour",
        group: "views",
        label: t("appSearch.actionRestartTour"),
        icon: <Compass className="size-3.5" />,
        keywords: "tour onboarding einfuehrung einführung guide hilfe help",
        onSelect: () => {
          setOpen(false);
          startOnboardingTour();
        },
      },
    ];

    const guideActions: ActionItem[] = getWorkflowGuides(translation.language, t('workflowGuides', { returnObjects: true })).map(guide => ({
      id: `help:${guide.id}`,
      group: "help",
      label: guide.title,
      icon: <BookOpen className="size-3.5" />,
      keywords: `${guide.keywords} ${guide.summary}`,
      onSelect: () => { setOpen(false); void router.navigate({ to: "/info", hash: guide.id }); },
    }));
    return [...repoActions, ...globalActions, ...guideActions];
  }, [
    activePath,
    addRepo,
    checkoutBranch,
    currentBranch,
    dialogs,
    ready,
    ideLaunchCommand,
    openBlameEditor,
    openCommandLog,
    openPaths,
    recentPaths,
    openReflogView,
    openTimeTravel,
    openTerminalTab,
    pickRepo,
    repoTerminalKind,
    requestPrCreate,
    router,
    selectedCommit,
    setActiveRepo,
    setSidebarTab,
    stashCount,
    statusEntries,
    stagedCount,
    unstagedCount,
    t,
    toggleTerminal,
    tools,
    translation.language,
  ]);

  const flowEntries = useMemo((): GitFlowEntry[] => {
    if (!ready) return EMPTY_FLOW_ENTRIES;
    return buildGitFlows({
    t,
    activePath,
    branches,
    tags,
    commits: repo?.commits ?? [],
    stashes: stashes ?? [],
    remotes,
    currentBranch,
    headHash: headCommit && headCommit.hash !== "HEAD" ? headCommit.hash : null,
    selectedCommit: selectedCommit ? { hash: selectedCommit.hash, shortHash: selectedCommit.shortHash } : null,
    stagedCount,
    statusKnown: statusEntries !== undefined,
    mergeState,
    rebaseState,
    cherryPickState,
    repoPaths: [...openPaths, ...recentPaths.filter((p) => !openPaths.includes(p))].filter((p) => p !== activePath),
    repoLabel,
    switchRepo: (p) => {
      if (useRepoStore.getState().paths.includes(p)) setActiveRepo(p);
      else void addRepo(p);
    },
    focusRef: (tip) => {
      if (!activePath) return;
      focusCommitFromBranchTip(activePath, tip);
      void router.navigate({ to: "/" });
    },
    focusCommit: (hash) => {
      if (!activePath) return;
      requestCommitHistoryFocus(activePath, hash);
      setRepoSidebarTab("history");
      void router.navigate({ to: "/" });
    },
    openTerminal: (label, command) => {
      if (activePath) openTerminalTab(activePath, label, command);
    },
    resume: dialogs.resume,
    dialogs,
  });
  }, [
    ready, t, activePath, branches, tags, repo, stashes, remotes, currentBranch, headCommit, selectedCommit, stagedCount,
    statusEntries, mergeState, rebaseState, cherryPickState, openPaths, recentPaths, setActiveRepo, addRepo,
    focusCommitFromBranchTip, requestCommitHistoryFocus, setRepoSidebarTab, router, openTerminalTab, dialogs,
  ]);
  const flowById = useMemo(() => new Map(flowEntries.map((entry) => [entry.flow.id, entry.flow])), [flowEntries]);
  const entryById = useMemo(() => new Map(flowEntries.map((entry) => [entry.flow.id, entry])), [flowEntries]);
  const activeFlow = flowState ? flowById.get(flowState.id) ?? null : null;
  const stepArgs = flowState?.args;
  const activeStep = useMemo((): PaletteStep | null => activeFlow && stepArgs ? activeFlow.step(stepArgs) : null, [activeFlow, stepArgs]);
  const stepToken = flowState ? `${flowState.id}/${flowState.args.length}` : "";

  const runFlow = useCallback((flow: PaletteFlow, args: string[], alt: boolean) => {
    setOpen(false);
    void Promise.resolve(flow.run(args, alt)).catch((e) => toastError(String(e)));
  }, [setOpen]);

  const advanceFlow = useCallback((flow: PaletteFlow, next: Omit<FlowState, "id">) => {
    const step = flow.step(next.args);
    if (!step) {
      runFlow(flow, next.args, false);
      return;
    }
    const nextQuery = step.kind === "input" && typeof step.initial === "string" ? step.initial : "";
    setFlowState({ id: flow.id, ...next });
    setQuery(nextQuery);
    if (step.kind === "input" && typeof step.initial === "function") {
      void step.initial().then((value) => setQuery((current) => current || value)).catch(() => {});
    }
  }, [runFlow]);

  const queryRef = useRef(query);
  queryRef.current = query;
  const startFlow = useCallback((id: string, args: string[] = [], labels: string[] = args, direct = false) => {
    const flow = flowById.get(id);
    if (!flow) return;
    recordCommand(id);
    advanceFlow(flow, { args, labels, queries: [direct ? "" : queryRef.current, ...args.map(() => "")], base: 0, direct });
  }, [advanceFlow, flowById, recordCommand]);

  const stageInline = useCallback((match: InlineArgMatch) => {
    if (match.flow.step([])?.kind !== "pick") return;
    recordCommand(match.flow.id);
    setFlowState({ id: match.flow.id, args: [], labels: [], queries: [queryRef.current], base: 0, direct: false });
    setQuery(match.option.label);
    selection.prefer(`opt:${match.flow.id}/0:${match.option.id}`);
  }, [recordCommand, selection]);

  const goBackRef = useRef<() => void>(() => {});
  const pickInFlow = useCallback((id: string, label: string) => {
    if (!activeFlow || !flowState) return;
    if (id === CONFIRM_NO) {
      goBackRef.current();
      return;
    }
    advanceFlow(activeFlow, {
      ...flowState,
      args: [...flowState.args, id],
      labels: [...flowState.labels, label],
      queries: [...flowState.queries, query],
    });
  }, [activeFlow, advanceFlow, flowState, query]);

  const goBack = useCallback(() => {
    if (!flowState) return;
    if (flowState.args.length <= flowState.base) {
      if (flowState.direct) {
        setOpen(false);
        return;
      }
      setQuery(flowState.queries[0] ?? "");
      setFlowState(null);
      return;
    }
    const args = flowState.args.slice(0, -1);
    const restored = flowState.queries[flowState.queries.length - 1] ?? "";
    setFlowState({
      ...flowState,
      args,
      labels: flowState.labels.slice(0, -1),
      queries: flowState.queries.slice(0, -1),
    });
    setQuery(restored);
  }, [flowState, setOpen]);
  goBackRef.current = goBack;

  const allCommands = useMemo((): ActionItem[] => [
    ...allActions,
    ...flowEntries.filter((entry) => !entry.hidden).map((entry): ActionItem => ({
      id: entry.flow.id,
      group: entry.group,
      label: entry.flow.title,
      icon: entry.icon,
      keywords: entry.keywords,
      hint: entry.hint,
      hotkey: entry.hotkey,
      disabled: entry.disabled,
      flowId: entry.flow.id,
      alias: entry.flow.alias,
      onSelect: () => startFlow(entry.flow.id),
    })),
  ], [allActions, flowEntries, startFlow]);

  // Normalized once per action list, not on every keystroke.
  const actionHaystacks = useMemo(
    () => allCommands.map((a) => normalizeHelpSearch(`${a.label} ${a.keywords ?? ""}`)),
    [allCommands],
  );
  const rankedActions = useMemo((): RankedAction[] => {
    if (flowState) return EMPTY_RANKED;
    const q = normalizeHelpSearch(searchQuery);
    const pool = allCommands
      .map((item, index) => ({ item, index }))
      .filter(({ item }) => !commandsOnly || (!item.id.startsWith("help:") && !item.id.startsWith("action:switch-repo:")));
    if (!q) return pool.map(({ item }) => ({ item, score: 0, positions: [] }));
    const tokens = q.split(/\s+/);
    const ranked: RankedAction[] = [];
    for (const { item, index } of pool) {
      const own = fuzzyMatch(searchQuery.trim(), item.label);
      const alias = item.alias ? fuzzyMatch(searchQuery.trim(), item.alias) : null;
      const label = alias && (!own || alias.score > own.score) ? { score: alias.score, positions: own?.positions ?? [] } : own;
      const keywordHit = tokens.every((token) => actionHaystacks[index].includes(token));
      const strongLabel = label && label.score >= q.replace(/\s+/g, "").length * 3;
      if (!keywordHit && !(commandsOnly ? label : strongLabel)) continue;
      ranked.push({
        item,
        score: (label?.score ?? -10) + recencyBonus(recentCommands, item.id),
        positions: label?.positions ?? [],
      });
    }
    return ranked.sort((a, b) => b.score - a.score);
  }, [flowState, allCommands, actionHaystacks, commandsOnly, recentCommands, searchQuery]);
  const filteredActions = useMemo(() => rankedActions.map((r) => r.item), [rankedActions]);
  const positionsById = useMemo(() => new Map(rankedActions.map((r) => [r.item.id, r.positions])), [rankedActions]);

  const recentActions = useMemo((): ActionItem[] => {
    if (!commandsOnly || searchQuery.trim()) return [];
    const byId = new Map(filteredActions.map((item) => [item.id, item]));
    return recentCommands.map((id) => byId.get(id)).filter((item): item is ActionItem => !!item && !item.disabled).slice(0, RECENT_LIMIT);
  }, [commandsOnly, filteredActions, recentCommands, searchQuery]);

  const inlineMatches = useMemo((): InlineArgMatch[] => {
    if (flowState) return EMPTY_INLINE;
    const usable = flowEntries.filter((entry) => !entry.hidden && !entry.disabled).map((entry) => entry.flow);
    return inlineArgMatches(searchQuery, usable);
  }, [flowEntries, flowState, searchQuery]);

  const actionGroups = useMemo(() => {
    const order: ActionGroupId[] = ["repos", "git", "views", "repo", "prci", "help"];
    const headings: Record<ActionGroupId, string> = {
      repos: t("appSearch.groupRepos"),
      git: t("appSearch.groupGit"),
      views: t("appSearch.groupViews"),
      repo: t("appSearch.groupRepo"),
      prci: t("appSearch.groupPrCi"),
      help: t("helpCenter.paletteGroup"),
    };
    const previewOnly = searchQuery.trim().length === 0;
    if (commandsOnly) {
      const recentIds = new Set(recentActions.map((item) => item.id));
      return [{ id: "commands", heading: t("palette.groupCommands"), items: filteredActions.filter((item) => !recentIds.has(item.id)) }]
        .filter((g) => g.items.length > 0);
    }
    return order
      .map((id) => {
        const items = filteredActions.filter((a) => a.group === id);
        return {
          id,
          heading: headings[id],
          items: previewOnly && id !== "repos" ? items.slice(0, PREVIEW_ACTIONS_PER_GROUP) : items,
        };
      })
      .filter((g) => g.items.length > 0);
  }, [commandsOnly, filteredActions, recentActions, searchQuery, t]);

  // ─── primary action ───────────────────────────────────────────────────────

  const onFocusBranch = useCallback(
    (branchName: string) => {
      if (!activePath) return;
      const branch = branches.find((b) => b.name === branchName);
      if (!branch) return;
      focusCommitFromBranchTip(activePath, branch.tip);
      void router.navigate({ to: "/" });
      setOpen(false);
    },
    [activePath, branches, focusCommitFromBranchTip, router],
  );

  const onFocusTag = useCallback(
    (tagName: string) => {
      if (!activePath) return;
      const tag = tags.find((x) => x.name === tagName);
      if (!tag) return;
      focusCommitFromBranchTip(activePath, tag.commit);
      void router.navigate({ to: "/" });
      setOpen(false);
    },
    [activePath, tags, focusCommitFromBranchTip, router],
  );

  const onFocusCommit = useCallback(
    (hash: string) => {
      if (!activePath) return;
      requestCommitHistoryFocus(activePath, hash);
      setRepoSidebarTab("history");
      void router.navigate({ to: "/" });
      setOpen(false);
    },
    [activePath, requestCommitHistoryFocus, setRepoSidebarTab, router],
  );

  const onOpenOtherRepoCommit = useCallback(
    (path: string, hash: string) => {
      setOpen(false);
      void router.navigate({ to: "/" });
      void openCommitInRepo(path, hash).then((ok) => {
        if (!ok) toast.error(t("appSearch.commitNotFound"));
      });
    },
    [router, t],
  );

  // ─── secondary action (⌘↵) ───────────────────────────────────────────────

  const performCheckout = useCallback(
    (branchName: string) => {
      if (!activePath) return;
      const branch = branches.find((b) => b.name === branchName);
      if (!branch || branch.is_current) return;
      setOpen(false);
      void (async () => {
        try {
          if (branch.is_remote) {
            const local =
              branch.name.slice(branch.name.indexOf("/") + 1) || "branch";
            await checkoutBranch(activePath, local, { fromRemote: branch.name });
          } else {
            await checkoutBranch(activePath, branch.name);
          }
        } catch (e) {
          toastError(String(e));
        }
      })();
    },
    [activePath, branches, checkoutBranch],
  );

  const altTarget = useCallback((value: string): { flow: PaletteFlow; args: string[]; start?: boolean } | null => {
    if (activeFlow && flowState) {
      if (activeStep?.kind === "input") return { flow: activeFlow, args: [...flowState.args, query] };
      const prefix = `opt:${stepToken}:`;
      if (activeStep?.kind === "pick" && value.startsWith(prefix)) return { flow: activeFlow, args: [...flowState.args, value.slice(prefix.length)] };
      return null;
    }
    if (value.startsWith("inline:")) {
      const match = inlineMatches.find((entry) => inlineValue(entry) === value);
      return match ? { flow: match.flow, args: [match.option.id] } : null;
    }
    const flow = flowById.get(value.replace(/^recent:/, ""));
    if (!flow) return null;
    return flow.step([])?.kind === "pick" ? { flow, args: [], start: true } : { flow, args: [] };
  }, [activeFlow, activeStep, flowById, flowState, inlineMatches, query, stepToken]);

  const keyDownRef = useRef<(e: KeyboardEvent<HTMLDivElement>) => void>(() => {});
  const handleCommandKeyDown = useCallback(
    (e: KeyboardEvent<HTMLDivElement>) => {
      if (!ready && (e.key === "Enter" || e.key === "Home" || e.key === "End" || e.key.startsWith("Arrow") || (e.ctrlKey && "npjk".includes(e.key)))) {
        showRows();
        keyDownRef.current(e);
        return;
      }
      if (e.key === "Backspace" && flowState && query === "" && !e.nativeEvent.isComposing) {
        e.preventDefault();
        goBack();
        return;
      }
      const isModifier = IS_MAC ? e.metaKey : e.ctrlKey;
      if (!isModifier || e.key !== "Enter") return;
      e.preventDefault();
      if (!flowState && selection.get().startsWith("branch:")) {
        performCheckout(selection.get().slice("branch:".length));
        return;
      }
      const target = altTarget(selection.get());
      if (target?.start) {
        startFlow(target.flow.id);
        return;
      }
      if (target?.flow.altLabel) {
        recordCommand(target.flow.id);
        runFlow(target.flow, target.args, true);
      }
    },
    [altTarget, flowState, goBack, performCheckout, query, ready, recordCommand, runFlow, selection, showRows, startFlow],
  );
  keyDownRef.current = handleCommandKeyDown;

  const startFlowRef = useRef(startFlow);
  startFlowRef.current = startFlow;
  useLayoutEffect(() => {
    const { request, resumed } = start;
    setQuery("");
    if (resumed) {
      const { id, args } = resumed;
      setFlowState({ id, args, labels: args, queries: ["", ...args.map(() => "")], base: args.length, direct: true });
      return;
    }
    setFlowState(null);
    if (request.flowId) startFlowRef.current(request.flowId, [], [], true);
  }, [start]);

  escapeRef.current = (event) => {
    if (!flowState) return;
    event.preventDefault();
    goBack();
  };

  const runAction = useCallback((item: ActionItem) => {
    if (!item.flowId) recordCommand(item.id);
    item.onSelect();
  }, [recordCommand]);
  const renderAction = (item: ActionItem, value = item.id) => (
    <PaletteActionRow
      key={value}
      item={item}
      value={value}
      positions={value === item.id ? positionsById.get(item.id) : undefined}
      binding={item.hotkey ? bindings[item.hotkey] : undefined}
      onRun={runAction}
    />
  );

  const queryTrimmed = query.trim();
  const inputLabel = activeStep?.title ?? (commandsOnly ? t("palette.commandsTitle") : t("appSearch.dialogTitle"));
  const searchMode = !flowState && !commandsOnly;
  const findTrackedFiles = searchMode && !!activePath && !repo?.is_bare && !!queryTrimmed && !githubLink;
  const showRefs = searchMode;
  const hasResults = findTrackedFiles ||
    inlineMatches.length > 0 ||
    filteredActions.length > 0 ||
    (showRefs && (filteredBranches.length > 0 ||
      filteredTags.length > 0 ||
      filteredCommits.length > 0 ||
      otherRepoCommits.groups.length > 0));

  const leadingRows = inlineMatches.length + recentActions.length + (githubLink ? 1 : 0);
  const actionRows = actionGroups.reduce((sum, group) => sum + group.items.length, 0);
  const totalRows = activeStep
    ? activeStep.kind === "pick" ? activeStep.options.length : 0
    : leadingRows + actionRows + filteredBranches.length + filteredTags.length + filteredCommits.length;
  const results = `${start.request.nonce}\n${stepToken}\n${commandsOnly}\n${query}`;
  const { limit, reveal } = useRowLimit(results, totalRows);
  let rowsLeft = limit - leadingRows;
  const take = <T,>(rows: T[]): T[] => {
    const shown = rows.length > rowsLeft ? rows.slice(0, Math.max(0, rowsLeft)) : rows;
    rowsLeft -= rows.length;
    return shown;
  };
  const shownGroups = actionGroups
    .map((group) => ({ ...group, items: take(group.items) }))
    .filter((group) => group.items.length > 0);
  const shownBranches = useStableList(take(filteredBranches));
  const shownTags = useStableList(take(filteredTags));
  const shownCommits = useStableList(take(filteredCommits));

  const showDeepSearchHint =
    searchMode && queryTrimmed.length > 0 && filteredCommits.length === 0 && totalCommits > 0;
  const breadcrumb = activeFlow && flowState && activeStep
    ? [activeFlow.title, ...flowState.labels.filter((label) => label !== CONFIRM_NO), activeStep.title]
    : null;

  return (
    <>
      <CrossRepoSearch
        paths={otherRepoPaths}
        query={flowState || commandsOnly ? "" : query}
        enabled
        onResults={setOtherRepoCommits}
      />
      <DialogHeader className="sr-only">
        <DialogTitle>{commandsOnly || flowState ? t("palette.commandsTitle") : t("appSearch.dialogTitle")}</DialogTitle>
        <DialogDescription>{commandsOnly || flowState ? t("palette.commandsDescription") : t("appSearch.dialogDescription")}</DialogDescription>
      </DialogHeader>
        <PaletteRoot selection={selection} results={results} reveal={reveal} onKeyDown={handleCommandKeyDown}>
          {breadcrumb && (
            <nav aria-label={t("palette.breadcrumb")} className="flex min-w-0 items-center gap-1 px-3 pt-2 text-[0.6875rem] text-muted-foreground">
              {breadcrumb.map((part, index) => (
                <Fragment key={breadcrumb.slice(0, index + 1).join("\u203a")}>
                  {index > 0 && <ChevronRight className="size-3 shrink-0 opacity-60" />}
                  <span className={index === breadcrumb.length - 1 ? "truncate font-medium text-foreground" : "max-w-48 truncate"}>{part}</span>
                </Fragment>
              ))}
            </nav>
          )}
          <PaletteInput
            aria-label={inputLabel}
            placeholder={activeStep
              ? activeStep.kind === "confirm" ? t("palette.placeholderOption") : activeStep.placeholder
              : commandsOnly ? t("palette.commandsPlaceholder") : t("appSearch.inputPlaceholder")}
            value={query}
            onValueChange={setQuery}
          />
          <PaletteList label={inputLabel}>
            {activeStep ? (
              <PaletteStepView step={activeStep} query={query} token={stepToken} limit={limit} onPick={pickInFlow} />
            ) : (
            <>
            {ready && !hasResults && !githubLink && (!searchMode || otherRepoCommits.pending === 0) && (
              <PaletteEmpty>{t("appSearch.empty")}</PaletteEmpty>
            )}

            {inlineMatches.length > 0 && (
              <PaletteGroup heading={commandsOnly ? t("palette.groupTopHits") : t("palette.groupCommands")}>
                {inlineMatches.map((match) => {
                  const entry = entryById.get(match.flow.id);
                  const hint = entry?.hint && match.option.id === match.option.label ? `${entry.hint} ${match.option.id}` : entry?.hint;
                  return (
                    <PaletteItem key={inlineValue(match)} value={inlineValue(match)} onSelect={() => commandsOnly ? startFlow(match.flow.id, [match.option.id], [match.option.label]) : stageInline(match)}>
                      {entry?.icon}
                      <span className="flex min-w-0 flex-1 items-center gap-1 text-xs">
                        <span className="shrink-0 text-muted-foreground">{match.flow.title}</span>
                        <ChevronRight className="size-3 shrink-0 opacity-60" />
                        <span className="truncate font-mono"><Highlight text={match.option.label} positions={match.argPositions} /></span>
                      </span>
                      <PaletteRowMeta hint={hint} detail={match.option.detail} />
                    </PaletteItem>
                  );
                })}
              </PaletteGroup>
            )}

            {recentActions.length > 0 && (
              <PaletteGroup heading={t("palette.groupRecent")}>
                {recentActions.map((item) => renderAction(item, `recent:${item.id}`))}
              </PaletteGroup>
            )}

            {githubLink && searchMode && (
              <PaletteGroup heading="GitHub">
                <PaletteItem
                  value={`github-link ${query}`}
                  onSelect={() => {
                    setOpen(false);
                    const l = githubLink;
                    void useHubStore.getState().activate(accountKey(l.account), false).then(() =>
                      router.navigate({ to: "/hub", search: l.kind === "pull" ? { view: "pr", repo: l.repo, pr: l.number } : { view: "repo", repo: l.repo, issue: l.number } }),
                    );
                  }}
                >
                  <Link2 className="size-3.5" />
                  <span className="min-w-0 flex-1 truncate text-xs">
                    {t(l10nKeyForLink(githubLink.kind), { repo: githubLink.repo, number: githubLink.number })}
                  </span>
                </PaletteItem>
              </PaletteGroup>
            )}

            {shownGroups.map((group, idx) => (
              <Fragment key={group.id}>
                {idx > 0 && !query && <PaletteSeparator />}
                <PaletteGroup heading={group.heading}>
                  {group.items.map((a) => renderAction(a))}
                </PaletteGroup>
              </Fragment>
            ))}

            {showRefs && (
            <>
            {!query && actionGroups.length > 0 && (shownBranches.length > 0 || shownTags.length > 0 || shownCommits.length > 0) && <PaletteSeparator />}

            {shownBranches.length > 0 && (
              <PaletteBranchGroup branches={shownBranches} modKey={MOD_KEY} onSelect={onFocusBranch} />
            )}

            {!query && shownBranches.length > 0 && shownTags.length > 0 && <PaletteSeparator />}

            {shownTags.length > 0 && (
              <PaletteTagGroup tags={shownTags} onSelect={onFocusTag} />
            )}

            {!query && (shownBranches.length > 0 || shownTags.length > 0) && shownCommits.length > 0 && <PaletteSeparator />}

            {shownCommits.length > 0 && (
              <PaletteCommitGroup commits={shownCommits} onSelect={onFocusCommit} />
            )}

            {rowsLeft > 0 && <CrossRepoGroups groups={otherRepoCommits.groups} onSelect={onOpenOtherRepoCommit} />}
            {rowsLeft > 0 && findTrackedFiles && activePath && <PaletteGroup heading={t("blamePage.explorerLabel")}>
              <PaletteItem value="action:find-tracked-files" onSelect={() => {
                setOpen(false);
                openBlameEditor(activePath, undefined, queryTrimmed);
                void router.navigate({ to: "/" });
              }}>
                <Search className="size-3.5" />
                <span className="min-w-0 flex-1 truncate text-xs">{t("appSearch.findTrackedFiles", { query: queryTrimmed })}</span>
              </PaletteItem>
            </PaletteGroup>}
            </>
            )}
            </>
            )}
          </PaletteList>

          {/* Footer */}
          <div className="flex flex-wrap items-center gap-3 border-t border-border/40 px-3 py-1.5 text-[0.625rem] text-muted-foreground/60">
            {activeStep ? (
              <>
                <span><kbd className="font-keycap">↵</kbd> {activeStep.kind === "confirm" ? t("palette.footerChoose") : activeStep.kind === "input" ? t("palette.footerSubmit") : t("palette.footerSelect")}</span>
                <span><kbd className="font-sans">⌫</kbd> / <kbd className="font-sans">Esc</kbd> {t("palette.footerBack")}</span>
                {activeFlow?.altLabel && activeStep.kind !== "confirm" && (
                  <span><kbd className="font-keycap">{MOD_KEY}↵</kbd> {activeFlow.altLabel}</span>
                )}
              </>
            ) : commandsOnly ? (
              <>
                <span><kbd className="font-keycap">↵</kbd> {t("palette.footerRun")}</span>
                <span><kbd className="font-keycap">{MOD_KEY}↵</kbd> {t("palette.altMoreOptions")}</span>
                <span className="ml-auto">{t("palette.footerFuzzy")}</span>
              </>
            ) : (
              <>
            <span>
              <kbd className="font-keycap">↵</kbd> {t("appSearch.footerJumpHistory")}
            </span>
            <span>
              <kbd className="font-keycap">{MOD_KEY}↵</kbd> {t("appSearch.footerCheckout")}
            </span>
            {!query && (
              <span>
                <kbd className="font-sans">&gt;</kbd> {t("palette.footerCommandsOnly")}
              </span>
            )}
            {stagedCount + unstagedCount > 0 && (
              <span className="text-muted-foreground/50">
                {t("appSearch.footerChanges", {
                  staged: stagedCount,
                  unstaged: unstagedCount,
                })}
              </span>
            )}
            {otherRepoCommits.pending > 0 && (
              <span role="status" className="text-muted-foreground/50">
                {t("appSearch.searchingOtherRepos")}
              </span>
            )}
            {otherRepoCommits.failed.length > 0 && (
              <span className="text-muted-foreground/50" title={otherRepoCommits.failed.map((f) => `${f.path}: ${f.error}`).join("\n")}>
                {t("appSearch.otherReposFailed", { repos: otherRepoCommits.failed.map((f) => repoLabel(f.path)).join(", ") })}
              </span>
            )}
            {showDeepSearchHint && (
              <span className="ml-auto text-muted-foreground/50">
                {t("appSearch.deepSearchHint")}
              </span>
            )}
              </>
            )}
          </div>
        </PaletteRoot>
    </>
  );
}

export function AppCommandPalette({ open, setOpen, request }: {
  open: boolean;
  setOpen: SetOpen;
  request: PaletteRequest;
}) {
  const { t } = useTranslation();
  const activePath = useRepoStore((s) => s.activePath);
  const escapeRef = useRef<((event: globalThis.KeyboardEvent) => void) | null>(null);
  const openRef = useRef(open);
  openRef.current = open;
  const setOpenTracked = useCallback<SetOpen>((next) => {
    const resolved = typeof next === "function" ? next(openRef.current) : next;
    openRef.current = resolved;
    setOpen(resolved);
  }, [setOpen]);
  const ignoreKeyWhenClosed = useCallback((event: KeyboardEvent) => {
    if (openRef.current) return;
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    if (event.key === "Meta" || event.key === "Control" || event.key === "Alt" || event.key === "Shift") return;
    event.preventDefault();
    event.stopPropagation();
  }, []);
  const ignoreClickWhenClosed = useCallback((event: SyntheticEvent) => {
    if (openRef.current) return;
    event.preventDefault();
    event.stopPropagation();
  }, []);
  const [start, setStart] = useState<PaletteStart>({ request, resumed: null });
  if (start.request !== request) setStart({ request, resumed: null });
  const [pendingTool, setPendingTool] = useState<PendingTool | null>(null);
  const [rebaseOpen, setRebaseOpen] = useState(false);
  const [rebaseUpstream, setRebaseUpstream] = useState<string | undefined>();
  const [compareOpen, setCompareOpen] = useState(false);
  const [undoOpen, setUndoOpen] = useState(false);
  const [rebaseEditorOpen, setRebaseEditorOpen] = useState(false);
  const [newBranchOpen, setNewBranchOpen] = useState(false);
  const [stashCreateOpen, setStashCreateOpen] = useState(false);
  const [cloneOpen, setCloneOpen] = useState(false);
  const [initOpen, setInitOpen] = useState(false);
  const [mergeSource, setMergeSource] = useState<string | null>(null);
  const [tagTarget, setTagTarget] = useState<{ hash: string; shortHash: string } | null>(null);
  const [resetTarget, setResetTarget] = useState<string | null>(null);

  // A dialog that has been opened once stays mounted; before that it is absent
  // from the tree and its chunk is never fetched.
  const compareUsed = useEverTrue(compareOpen);
  const rebaseUsed = useEverTrue(rebaseOpen);
  const undoUsed = useEverTrue(undoOpen);
  const newBranchUsed = useEverTrue(newBranchOpen);
  const stashCreateUsed = useEverTrue(stashCreateOpen);
  const branches = useRepoStore((s) => newBranchUsed && s.activePath ? s.repos[s.activePath]?.branches : undefined) ?? EMPTY_BRANCHES_LIST;

  const dialogs = useMemo((): PaletteDialogActions => ({
    merge: setMergeSource,
    rebase: (upstream) => {
      setRebaseUpstream(upstream);
      setRebaseOpen(true);
    },
    reset: setResetTarget,
    newBranch: () => setNewBranchOpen(true),
    tag: (hash, shortHash) => setTagTarget({ hash, shortHash }),
    stash: () => setStashCreateOpen(true),
    compare: () => setCompareOpen(true),
    undo: () => setUndoOpen(true),
    rebaseEditor: () => setRebaseEditorOpen(true),
    clone: () => setCloneOpen(true),
    init: () => setInitOpen(true),
    tool: setPendingTool,
    resume: (id, args) => {
      setStart(({ request }) => ({ request, resumed: { id, args } }));
      setOpenTracked(true);
    },
  }), [setOpenTracked]);

  return (
    <>
      <Dialog shielded open={open} onOpenChange={setOpenTracked}>
        <DialogContent
          className="flex max-h-[80vh] flex-col overflow-hidden rounded-xl! p-0 sm:max-w-3xl"
          showCloseButton={false}
          onEscapeKeyDown={(event) => escapeRef.current?.(event)}
          onKeyDownCapture={ignoreKeyWhenClosed}
          onClickCapture={ignoreClickWhenClosed}
        >
          <PaletteBody setOpen={setOpenTracked} start={start} dialogs={dialogs} escapeRef={escapeRef} />
        </DialogContent>
      </Dialog>

      {/* Each dialog enters the tree on its first open and stays, so closing
          still plays its exit animation. `fallback={null}` matches what a
          closed dialog renders anyway. */}
      <Suspense fallback={null}>
        {activePath ? (
          <>
            {compareUsed && <CommitCompareDialog open={compareOpen} onClose={() => setCompareOpen(false)} path={activePath} />}
            {rebaseUsed ? (
              <RebaseDialog
                open={rebaseOpen}
                onClose={() => setRebaseOpen(false)}
                path={activePath}
                upstream={rebaseUpstream}
              />
            ) : null}
            {undoUsed ? (
              <UndoConfirmDialog
                open={undoOpen}
                path={activePath}
                onClose={() => setUndoOpen(false)}
              />
            ) : null}
            {newBranchUsed ? (
              <NewBranchDialog
                open={newBranchOpen}
                onClose={() => setNewBranchOpen(false)}
                path={activePath}
                branches={branches}
              />
            ) : null}
            {stashCreateUsed ? (
              <StashCreateDialog
                open={stashCreateOpen}
                onClose={() => setStashCreateOpen(false)}
                path={activePath}
              />
            ) : null}
            {mergeSource ? (
              <MergeDialog
                open
                onClose={() => setMergeSource(null)}
                path={activePath}
                sourceBranch={mergeSource}
              />
            ) : null}
            {tagTarget ? (
              <CommitTagDialog
                open
                onClose={() => setTagTarget(null)}
                path={activePath}
                commitHash={tagTarget.hash}
                shortHash={tagTarget.shortHash}
              />
            ) : null}
            {resetTarget ? (
              <ResetDialog
                open
                onClose={() => setResetTarget(null)}
                path={activePath}
                commitHash={resetTarget}
              />
            ) : null}
            {rebaseEditorOpen ? (
              <RebaseInteractiveEditor
                open
                onClose={() => setRebaseEditorOpen(false)}
                path={activePath}
              />
            ) : null}
          </>
        ) : null}

      </Suspense>

      <RepoSourceDialogs
        cloneOpen={cloneOpen}
        initOpen={initOpen}
        onCloseClone={() => setCloneOpen(false)}
        onCloseInit={() => setInitOpen(false)}
      />

      {/* Confirm gate for destructive tool actions launched from the palette */}
      <AlertDialog
        open={!!pendingTool}
        onOpenChange={(next) => {
          if (!next) setPendingTool(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {t("tools.confirmTitle", { label: pendingTool?.label ?? "" })}
            </AlertDialogTitle>
            <AlertDialogDescription className="font-mono text-xs">
              {t("tools.confirmDesc", { run: pendingTool?.run ?? "" })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (activePath && pendingTool) {
                  useTerminalStore.getState().openTab(activePath, pendingTool.label, pendingTool.run);
                }
                setPendingTool(null);
              }}
            >
              {t("tools.run")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

const l10nKeyForLink = (kind: "issue" | "pull") => (kind === "pull" ? "ghx.openPullInternal" : "ghx.openIssueInternal");
