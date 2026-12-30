import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { openUrl } from "@tauri-apps/plugin-opener";

import type { AppMenuOperation, AppMenuState } from "@/lib/app-menu-state";
import { canStageWholeFile } from "@/lib/commit-actions";
import { focusCommitMessage } from "@/lib/commit-focus";
import { toastError } from "@/lib/error-toast";
import { toastGitDone } from "@/lib/git-toast";
import i18n from "@/lib/i18n";
import { useCommitPrefs } from "@/lib/commit-prefs";
import { commitFullMessage } from "@/lib/reflog-store";
import { useRepoActions, type RepoDialogKind } from "@/lib/repo-actions";
import { useRepoStore, type StatusEntry } from "@/lib/repo-store";
import { router } from "@/lib/router";
import { useTerminalStore } from "@/lib/terminal-store";
import { useUiStore, type SidebarTab } from "@/lib/ui-store";
import { useWorkspacePrefs } from "@/lib/workspace-prefs";

export { openRepoInIde, openRepoInTerminal, revealRepoFolder, runRemoteAction } from "@/lib/repo-actions";

const ISSUES_URL = "https://github.com/Leon-Achteresch/l8git/issues";
type WorkspacePrefs = ReturnType<typeof useWorkspacePrefs.getState>;
type WorkspacePref = Extract<keyof WorkspacePrefs, keyof AppMenuState>;

const ZOOM_STEPS = [0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.35, 1.5];
const FOCUS_ATTEMPTS = 40;
const FOCUS_RETRY_MS = 25;

const fail = (error: unknown) => toastError(String(error));

function succeed(result?: unknown) {
  const message = typeof result === "string" ? result : (result as { message?: string } | undefined)?.message;
  toastGitDone(i18n.t("toolbar.actionSuccess"), message);
}

export function goTo(to: "/" | "/dashboard" | "/hub" | "/info" | "/changelog" | "/settings", hash?: string) {
  void router.navigate({ to, hash });
}

export function startFlow(flowId: string) {
  useRepoActions.getState().openPalette("commands", flowId);
}

export function openDialog(kind: RepoDialogKind) {
  useRepoActions.getState().openDialog(kind);
}

export function setPref<K extends WorkspacePref>(pref: K, value: AppMenuState[K]) {
  useWorkspacePrefs.setState({ [pref]: value });
}

export function showTab(tab: SidebarTab) {
  useUiStore.getState().setSidebarTab(tab);
  goTo("/");
}

export async function openRepository() {
  const selected = await open({ directory: true, multiple: false }).catch(fail);
  if (typeof selected === "string") await openRecentRepository(selected);
}

export async function openRecentRepository(path: string) {
  const { paths, setActive, addRepo } = useRepoStore.getState();
  if (paths.includes(path)) setActive(path);
  else await addRepo(path);
  goTo("/");
}

export function closeRepository(path: string) {
  useRepoStore.getState().removeRepo(path);
}

function focusHistorySearch(attempts = FOCUS_ATTEMPTS) {
  const label = CSS.escape(i18n.t("toolbar.commitSearchAria"));
  const input = document.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`);
  if (input) {
    input.focus();
    input.select();
  } else if (attempts > 0) {
    setTimeout(() => focusHistorySearch(attempts - 1), FOCUS_RETRY_MS);
  } else {
    startFlow("cmd:goto-commit");
  }
}

export function findInHistory(path: string) {
  if (useWorkspacePrefs.getState().shellLayout === "focus") {
    const { sidebarTab, requestHistoryFind } = useUiStore.getState();
    showTab(sidebarTab === "commit" ? "commit" : "history");
    requestHistoryFind(path);
    return;
  }
  showTab("history");
  focusHistorySearch();
}

export function writeCommitMessage() {
  showTab("commit");
  setTimeout(focusCommitMessage, 60);
}

export function toggleSidebar() {
  const { sidebarCollapsed, setSidebarCollapsed } = useUiStore.getState();
  setSidebarCollapsed(!sidebarCollapsed);
}

export function openInbox() {
  useUiStore.getState().openInbox();
}

export function openCommandLog() {
  useUiStore.getState().openCommandLog();
}

export function openTimeTravel(path: string) {
  useUiStore.getState().openTimeTravel(path);
}

export function openReflog(path: string) {
  useUiStore.getState().openReflogView(path);
}

export function toggleSideBySide() {
  useCommitPrefs.getState().toggleDiffLayoutMode();
}

export function refreshRepository(path: string) {
  return useRepoStore.getState().refreshOpenRepo(path);
}

export function toggleTerminal(path: string) {
  const terminal = useTerminalStore.getState();
  const shown = terminal.isVisible(path) && router.state.location.pathname === "/";
  terminal.setVisible(path, !shown);
  goTo("/");
}

export function zoom(direction: 1 | -1) {
  const { uiScale, setUiScale } = useWorkspacePrefs.getState();
  const next = direction > 0
    ? ZOOM_STEPS.find((step) => step > uiScale + 0.001)
    : ZOOM_STEPS.filter((step) => step < uiScale - 0.001).pop();
  if (next) setUiScale(next);
}

export async function stageAll(path: string, stage: boolean) {
  try {
    const entries = await invoke<StatusEntry[]>("repo_status", { path });
    const store = useRepoStore.getState();
    if (store.activePath !== path) return;
    const files = entries
      .filter((entry) => (stage ? entry.unstaged || entry.untracked : entry.staged) && canStageWholeFile(entry))
      .map((entry) => entry.path);
    if (files.length === 0) await store.reloadStatus(path);
    else if (stage) await store.stageFiles(path, files);
    else await store.unstageFiles(path, files);
  } catch (error) {
    fail(error);
  }
}

export async function amendLastCommit(path: string) {
  try {
    const { repos, amendCommit } = useRepoStore.getState();
    const head = repos[path]?.branches.find((branch) => branch.is_current)?.tip;
    if (!head) return;
    await amendCommit(path, await commitFullMessage(path, head), head);
    succeed();
  } catch (error) {
    fail(error);
  }
}

export async function continueOperation(path: string, kind: AppMenuOperation) {
  const { mergeCommit, rebaseContinue, cherryPickContinue } = useRepoStore.getState();
  const run = { merge: mergeCommit, rebase: rebaseContinue, cherryPick: cherryPickContinue }[kind];
  await run(path).then(succeed, fail);
}

export async function skipCommit(path: string, kind: Exclude<AppMenuOperation, "merge">) {
  const { rebaseSkip, cherryPickSkip } = useRepoStore.getState();
  await (kind === "rebase" ? rebaseSkip : cherryPickSkip)(path).then(succeed, fail);
}

export function showBlame(path: string) {
  goTo("/");
  useUiStore.getState().openBlameEditor(path);
}

export function createPullRequest(path: string, branch: string) {
  useUiStore.getState().requestPrCreate(path, branch);
  goTo("/");
}

export function reportProblem() {
  void openUrl(ISSUES_URL).catch(fail);
}
