import { sameStatusEntries } from "./status-entries";
import { revokeDesktopWorkspaceFetch } from "@/lib/workspace-fetch-desktop";
import type { CommitIdentity } from "@/lib/github-expansion/identity";
import { useRecentRepos } from "./recent-repos";
import { forgetRepoViewState } from "./repo-view-state";
import { readPullRequests } from './provider-reads';
import { invoke } from '@tauri-apps/api/core';
import { create } from 'zustand';
import { persist } from 'zustand/middleware';

import { toastError } from '@/lib/error-toast';
import { indexWrite } from '@/lib/index-writes';
import { changedOnlyJSONStorage } from '@/lib/persist-storage';
import i18n from '@/lib/i18n';
import { runRemoteOp } from '@/lib/remote-ops';
import { useTerminalStore } from '@/lib/terminal-store';
import type { RepoFullStatus } from '@/lib/startup-data';
import { useWorkspacePrefs } from '@/lib/workspace-prefs';
import { useWorkspaceStore, workspaceRepo } from '@/lib/workspace-store';

// Coalesce concurrent reload() calls per path so that back-to-back operations
// (e.g. commit + reloadStatus + reloadStashes running in parallel) share the
// same in-flight request instead of triggering N identical 200-commit
// round-trips. A small trailing debounce swallows rapid follow-ups.
const reloadInFlight = new Map<string, Promise<void>>();
const worktreeRequests = new Map<string, symbol>();
const statusInFlight = new Map<string, Promise<void>>();
type PendingTimer = { handle: number; resolve: () => void };
const statusPending = new Map<string, PendingTimer>();
const statusAgain = new Map<string, Promise<void>>();
const localStatusInFlight = new Map<string, Promise<void>>();
const localStatusPending = new Map<string, PendingTimer>();
const stashesInFlight = new Map<string, Promise<void>>();
const stashesPending = new Map<string, PendingTimer>();
const rebaseInFlight = new Map<string, Promise<RebaseStatus>>();
const rebaseGeneration = new Map<string, number>();
const loadMoreInFlight = new Map<string, boolean>();
const loadMoreSearchInFlight = new Map<string, boolean>();
const RELOAD_COALESCE_MS = 150;
export const COMMIT_SEARCH_MIN_CHARS = 2;
export const COMMIT_SEARCH_DEBOUNCE_MS = 300;

function sameStringArray(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function sameCommit(a: Commit, b: Commit): boolean {
  if (a === b) return true;
  return (
    a.hash === b.hash &&
    a.short_hash === b.short_hash &&
    a.author === b.author &&
    a.email === b.email &&
    a.date === b.date &&
    a.subject === b.subject &&
    a.body === b.body &&
    a.author_avatar === b.author_avatar &&
    a.path === b.path &&
    a.previous_path === b.previous_path &&
    sameStringArray(a.parents, b.parents) &&
    sameStringArray(a.tags, b.tags)
  );
}

function sameBranches(a: readonly Branch[], b: readonly Branch[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (
      x.name !== y.name ||
      x.is_current !== y.is_current ||
      x.is_remote !== y.is_remote ||
      x.tip !== y.tip ||
      x.behind !== y.behind ||
      x.upstream_status !== y.upstream_status
    ) {
      return false;
    }
  }
  return true;
}

function sameTags(a: readonly TagRef[], b: readonly TagRef[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (
      x.name !== y.name ||
      x.commit !== y.commit ||
      x.kind !== y.kind ||
      x.message !== y.message ||
      x.tagger !== y.tagger
    ) {
      return false;
    }
  }
  return true;
}

function sameRepoInfo(a: RepoInfo | undefined, b: RepoInfo | undefined): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (
    a.path !== b.path ||
    a.branch !== b.branch ||
    a.is_bare !== b.is_bare ||
    a.is_shallow !== b.is_shallow ||
    a.is_unborn !== b.is_unborn ||
    a.commits.length !== b.commits.length
  ) {
    return false;
  }
  if (!sameBranches(a.branches, b.branches) || !sameTags(a.tags, b.tags)) {
    return false;
  }
  for (let i = 0; i < a.commits.length; i++) {
    if (!sameCommit(a.commits[i], b.commits[i])) return false;
  }
  return true;
}

function sameUpstreamSync(
  a: UpstreamSyncCounts | undefined,
  b: UpstreamSyncCounts | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.ahead === b.ahead && a.behind === b.behind;
}

function sameRebaseStatus(
  a: RebaseStatus | undefined,
  b: RebaseStatus | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  if (
    a.in_progress !== b.in_progress ||
    a.kind !== b.kind ||
    a.step !== b.step ||
    a.total !== b.total ||
    a.head_name !== b.head_name ||
    a.onto !== b.onto ||
    a.onto_short !== b.onto_short ||
    a.current_action !== b.current_action ||
    !sameStringArray(a.conflicted_paths, b.conflicted_paths) ||
    a.todo.length !== b.todo.length
  ) {
    return false;
  }
  if (a.stopped !== b.stopped) {
    if (
      !a.stopped ||
      !b.stopped ||
      a.stopped.hash !== b.stopped.hash ||
      a.stopped.short_hash !== b.stopped.short_hash ||
      a.stopped.subject !== b.stopped.subject
    ) {
      return false;
    }
  }
  for (let i = 0; i < a.todo.length; i++) {
    const x = a.todo[i];
    const y = b.todo[i];
    if (
      x.action !== y.action ||
      x.hash !== y.hash ||
      x.short_hash !== y.short_hash ||
      x.subject !== y.subject
    ) {
      return false;
    }
  }
  return true;
}

function sameStashes(
  a: readonly StashEntry[] | undefined,
  b: readonly StashEntry[] | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (
      x.index !== y.index ||
      x.refname !== y.refname ||
      x.branch !== y.branch ||
      x.subject !== y.subject ||
      x.date !== y.date ||
      x.hash !== y.hash ||
      x.message !== y.message
    ) {
      return false;
    }
  }
  return true;
}

const INITIAL_COMMIT_CAP = 80;

function trimRepoCommits(
  repos: Record<string, RepoInfo>,
  path: string,
): Record<string, RepoInfo> {
  const repo = repos[path];
  if (!repo || repo.commits.length <= INITIAL_COMMIT_CAP) return repos;
  return {
    ...repos,
    [path]: { ...repo, commits: repo.commits.slice(0, INITIAL_COMMIT_CAP) },
  };
}

export type Commit = {
  hash: string;
  short_hash: string;
  author: string;
  email: string;
  date: string;
  subject: string;
  body: string;
  parents: string[];
  tags: string[];
  author_avatar?: string | null;
  /** Single-file history only: the file's path at this commit (it may have been renamed since). */
  path?: string;
  /** Single-file history only: set on the commit that renamed the file from this path. */
  previous_path?: string;
};

export type CommitSearchHit = {
  commit: Commit;
  matched_paths: string[];
};

export type CommitSearchSlice = {
  query: string;
  hits: CommitSearchHit[];
  loading: boolean;
  exhausted: boolean;
  epoch: number;
};

export type Branch = {
  name: string;
  is_current: boolean;
  is_remote: boolean;
  tip: string;
  behind?: number;
  upstream_status?: 'gone' | 'unconfigured' | 'resolved' | 'unknown';
};

export type TagKind = 'lightweight' | 'annotated' | 'signed';

export type TagRef = {
  name: string;
  commit: string;
  kind: TagKind;
  message: string | null;
  tagger: string | null;
};

export type TagCreateOptions = {
  annotated?: boolean;
  message?: string | null;
  sign?: boolean;
};

export type RepoInfo = {
  path: string;
  is_bare?: boolean;
  is_shallow?: boolean;
  is_unborn?: boolean;
  branch: string;
  commits: Commit[];
  branches: Branch[];
  tags: TagRef[];
};

export type StatusEntry = {
  path: string;
  previous_path?: string;
  index_status: string;
  worktree_status: string;
  staged: boolean;
  unstaged: boolean;
  untracked: boolean;
  additions_staged: number;
  deletions_staged: number;
  additions_unstaged: number;
  deletions_unstaged: number;
  binary: boolean;
  embedded_repo: boolean;
};

export type UpstreamSyncCounts = {
  ahead: number;
  behind: number;
};

export type MergeStrategy = 'ff' | 'ff-only' | 'no-ff' | 'squash';

export type CherryPickState = {
  in_progress: boolean;
  head: string | null;
  conflicted_paths: string[];
};

export type MergeState = {
  in_progress: boolean;
  merge_head: string | null;
  conflicted_paths: string[];
};

export type RebaseStopped = {
  hash: string;
  short_hash: string;
  subject: string;
};

export type RebaseTodoLine = {
  action: string;
  hash: string;
  short_hash: string;
  subject: string;
};

export type RebaseKind = 'none' | 'interactive' | 'normal';

export type RebaseStatus = {
  in_progress: boolean;
  kind: RebaseKind;
  step: number;
  total: number;
  head_name: string | null;
  onto: string | null;
  onto_short: string | null;
  current_action: string | null;
  stopped: RebaseStopped | null;
  conflicted_paths: string[];
  todo: RebaseTodoLine[];
};

export type RebaseResultStatus = 'completed' | 'conflict' | 'stopped' | 'aborted';

export type RebaseResult = {
  status: RebaseResultStatus;
  message: string;
  state: RebaseStatus;
};

export type RebaseCommit = {
  hash: string;
  short_hash: string;
  subject: string;
  message?: string;
  author: string;
  email: string;
  date: string;
};

export type RebaseTodoAction =
  | 'pick'
  | 'reword'
  | 'squash'
  | 'fixup'
  | 'drop'
  | 'edit';

export type RebaseTodoItem = {
  action: RebaseTodoAction;
  hash: string;
  newMessage?: string | null;
};

export type FixupResult = {
  status: 'committed' | 'completed' | 'conflict' | 'stopped';
  message: string;
  commit: string;
  short_hash: string;
  rebased: boolean;
  state: RebaseStatus;
};

export const EMPTY_REBASE_STATUS: RebaseStatus = {
  in_progress: false,
  kind: 'none',
  step: 0,
  total: 0,
  head_name: null,
  onto: null,
  onto_short: null,
  current_action: null,
  stopped: null,
  conflicted_paths: [],
  todo: [],
};

export type ConflictVersions = {
  base: string;
  ours: string;
  theirs: string;
  current: string;
};

export type StashEntry = {
  index: number;
  refname: string;
  branch: string;
  subject: string;
  date: string;
  hash: string;
  message: string;
};

export type PrReviewer = {
  login: string;
  avatar: string | null;
};

export type PullRequest = {
  number: number;
  title: string;
  state: string;
  is_draft: boolean;
  author: string;
  author_avatar: string | null;
  source_branch: string;
  target_branch: string;
  html_url: string;
  created_at: string;
  updated_at: string;
  labels: string[];
  reviewers: PrReviewer[];
  provider: string;
  node_id?: string | null;
};

export type SubmoduleStatus =
  | 'initialized'
  | 'modified'
  | 'uninitialized'
  | 'conflict';

export type SubmoduleEntry = {
  name: string;
  path: string;
  url: string;
  commit: string;
  status: SubmoduleStatus;
  description: string | null;
  branch: string | null;
  remote_commit: string | null;
  behind_count: number | null;
  local_changes: number | null;
  is_detached: boolean;
  gitmodules_raw: string;
};

export type SubmoduleCommit = {
  hash: string;
  short_hash: string;
  message: string;
  author: string;
  date: string;
  is_pinned: boolean;
};

export type WorktreeEntry = {
  path: string;
  head: string;
  head_oid?: string;
  branch: string | null;
  is_main: boolean;
  is_bare?: boolean;
  is_locked: boolean;
  lock_reason: string | null;
  is_prunable: boolean;
  prunable_reason: string | null;
};

export type GitHookEntry = {
  name: string;
  exists: boolean;
  is_enabled: boolean;
  content_size: number;
};

export type HookRunResult = {
  exit_code: number;
  output: string;
};

export type BisectStatus = {
  active: boolean;
  done: boolean;
  current_hash: string | null;
  current_subject: string | null;
  steps_remaining: number | null;
  log: string;
  result_hash: string | null;
  result_subject: string | null;
  marked_bad: string[];
  marked_good: string[];
};

type RepoState = {
  paths: string[];
  activePath: string | null;
  repos: Record<string, RepoInfo>;
  favicons: Record<string, string | null>;
  customFavicons: Record<string, string>;
  loading: Record<string, boolean>;
  status: Record<string, StatusEntry[]>;
  upstreamSync: Record<string, UpstreamSyncCounts>;
  hasUpstream: Record<string, boolean>;
  stashes: Record<string, StashEntry[]>;
  stashesLoading: Record<string, boolean>;
  prs: Record<string, PullRequest[]>;
  prsLoading: Record<string, boolean>;
  cherryPickState: Record<string, CherryPickState>;
  mergeState: Record<string, MergeState>;
  rebaseState: Record<string, RebaseStatus>;
  submodules: Record<string, SubmoduleEntry[]>;
  submodulesLoading: Record<string, boolean>;
  worktrees: Record<string, WorktreeEntry[]>;
  worktreesLoading: Record<string, boolean>;
  worktreeChecks: Record<string, { checkedAt?: number; failed: boolean }>;
  gitHooks: Record<string, GitHookEntry[]>;
  gitHooksLoading: Record<string, boolean>;
  reloadGitHooks: (path: string) => Promise<void>;
  bisect: Record<string, BisectStatus>;
  reloadBisect: (path: string) => Promise<void>;
  gitReset: (path: string, target: string, mode: 'soft' | 'mixed' | 'hard', expectedHead?: string) => Promise<string>;
  bisectStart: (path: string, bad: string, good: string) => Promise<void>;
  bisectMark: (path: string, verdict: 'good' | 'bad' | 'skip') => Promise<void>;
  bisectReset: (path: string) => Promise<void>;
  saveGitHook: (path: string, hookName: string, content: string) => Promise<void>;
  deleteGitHook: (path: string, hookName: string) => Promise<void>;
  toggleGitHook: (path: string, hookName: string, enabled: boolean) => Promise<void>;
  getGitHookContent: (path: string, hookName: string) => Promise<string>;
  runGitHook: (path: string, hookName: string) => Promise<HookRunResult>;
  loadPRs: (path: string, force?: boolean) => Promise<void>;
  addRepo: (path: string, submodule?: { submodulePath: string; signal: AbortSignal }) => Promise<string | null>;
  removeRepo: (path: string) => void;
  reorderRepos: (fromIndex: number, toIndex: number) => void;
  setActive: (path: string | null) => void;
  adoptOpenedRepo: (path: string, opened: RepoInfo, full: RepoFullStatus | null) => void;
  ensureFavicons: () => void;
  setCustomFavicon: (path: string, dataUrl: string) => void;
  clearCustomFavicon: (path: string) => void;
  reload: (path: string, afterChange?: boolean) => Promise<void>;
  refreshOpenRepo: (path: string) => Promise<void>;
  reloadAll: () => Promise<void>;
  deleteBranch: (path: string, name: string, force?: boolean) => Promise<void>;
  deleteRemoteBranch: (path: string, remoteRef: string) => Promise<string>;
  deleteTag: (path: string, name: string) => Promise<void>;
  deleteRemoteTag: (
    path: string,
    name: string,
    remote: string
  ) => Promise<string>;
  reloadStatus: (path: string) => Promise<void>;
  reloadLocalStatus: (path: string) => Promise<void>;
  stageFiles: (path: string, files: string[]) => Promise<void>;
  unstageFiles: (path: string, files: string[]) => Promise<void>;
  commitChanges: (path: string, message: string, expectedIdentity?: CommitIdentity) => Promise<void>;
  amendCommit: (path: string, message: string, expectedHead?: string) => Promise<void>;
  cloneRepo: (url: string, dest: string) => Promise<string>;
  initRepo: (path: string) => Promise<string | null>;
  checkoutBranch: (
    path: string,
    refName: string,
    opts?: {
      create?: boolean;
      fromRemote?: string;
      base?: string | null;
    }
  ) => Promise<void>;
  createBranch: (
    path: string,
    name: string,
    base?: string,
    checkout?: boolean
  ) => Promise<void>;
  mergeBranch: (
    path: string,
    branch: string,
    opts?: { strategy?: MergeStrategy; message?: string }
  ) => Promise<string>;
  revertCommit: (
    path: string,
    commit: string,
    isMerge: boolean
  ) => Promise<string>;
  cherryPick: (
    path: string,
    commits: string[],
    opts?: { mainline?: number }
  ) => Promise<string>;
  cherryPickContinue: (path: string) => Promise<string>;
  cherryPickSkip: (path: string) => Promise<string>;
  cherryPickAbort: (path: string) => Promise<string>;
  reloadCherryPickState: (path: string) => Promise<CherryPickState>;
  reloadMergeState: (path: string) => Promise<MergeState>;
  reloadRebaseState: (path: string, force?: boolean) => Promise<RebaseStatus>;
  rebaseStart: (
    path: string,
    upstream: string,
    opts?: { onto?: string | null; autostash?: boolean }
  ) => Promise<RebaseResult>;
  rebaseContinue: (path: string) => Promise<RebaseResult>;
  rebaseSkip: (path: string) => Promise<RebaseResult>;
  rebaseAbort: (path: string) => Promise<RebaseResult>;
  rebaseTodoPreview: (path: string, base: string) => Promise<RebaseCommit[]>;
  rebaseInteractive: (
    path: string,
    base: string,
    todo: RebaseTodoItem[],
    autostash?: boolean
  ) => Promise<RebaseResult>;
  commitFixup: (
    path: string,
    targetHash: string,
    autosquash?: boolean
  ) => Promise<FixupResult>;
  mergeAbort: (path: string) => Promise<string>;
  mergeCommit: (path: string) => Promise<string>;
  mergeGetConflictVersions: (path: string, file: string) => Promise<ConflictVersions>;
  mergeSaveResolved: (path: string, file: string, content: string) => Promise<void>;
  tagCommit: (
    path: string,
    name: string,
    commit: string,
    options?: TagCreateOptions
  ) => Promise<void>;
  discardFiles: (path: string, files: string[]) => Promise<void>;
  discardWorktreeChanges: (path: string, files: string[]) => Promise<void>;
  restoreFilesAtCommit: (
    path: string,
    commit: string,
    files: string[]
  ) => Promise<void>;
  reloadStashes: (path: string) => Promise<void>;
  loadMoreCommits: (path: string, count?: number) => Promise<number>;
  commitSearchByPath: Record<string, CommitSearchSlice>;
  clearCommitSearch: (path: string) => void;
  searchCommits: (path: string, query: string) => Promise<void>;
  loadMoreSearchCommits: (path: string, count?: number) => Promise<number>;
  stashPush: (
    path: string,
    message: string | undefined,
    opts?: { includeUntracked?: boolean; keepIndex?: boolean }
  ) => Promise<string>;
  stashPop: (path: string, index: number, expectedHash?: string) => Promise<string>;
  stashApply: (path: string, index: number, expectedHash?: string) => Promise<string>;
  stashDrop: (path: string, index: number, expectedHash?: string) => Promise<void>;
  stashBranch: (path: string, index: number, name: string, expectedHash?: string) => Promise<string>;
  reloadSubmodules: (path: string, quiet?: boolean) => Promise<void>;
  submoduleInit: (path: string, submodulePath?: string) => Promise<string>;
  submoduleUpdate: (
    path: string,
    submodulePath?: string,
    init?: boolean,
    recursive?: boolean
  ) => Promise<string>;
  submoduleSync: (path: string, submodulePath?: string) => Promise<string>;
  submoduleAdd: (
    path: string,
    url: string,
    subpath: string,
    name?: string,
    branch?: string
  ) => Promise<string>;
  submoduleDeinit: (
    path: string,
    submodulePath: string,
    force?: boolean
  ) => Promise<string>;
  getSubmoduleCommits: (
    path: string,
    submodulePath: string,
    pinnedCommit: string
  ) => Promise<SubmoduleCommit[]>;
  reloadWorktrees: (path: string, signal?: AbortSignal) => Promise<void>;
  worktreeAdd: (
    path: string,
    worktreePath: string,
    opts?: { branch?: string; newBranch?: string }
  ) => Promise<string>;
  worktreeRemove: (
    path: string,
    worktreePath: string,
    force?: boolean
  ) => Promise<void>;
  worktreeLock: (
    path: string,
    worktreePath: string,
    reason?: string
  ) => Promise<void>;
  worktreeUnlock: (path: string, worktreePath: string) => Promise<void>;
  worktreePrune: (path: string) => Promise<string>;
  worktreeMove: (
    path: string,
    worktreePath: string,
    newPath: string
  ) => Promise<void>;
};

/** Activates the workspace that holds `path`, so a repo is never shown without its tab. */
function enterRepoWorkspace(path: string, leaving: string | null) {
  const ws = useWorkspaceStore.getState();
  const active = ws.workspaces.find(w => w.id === ws.activeWorkspaceId);
  const owner = ws.workspaces.find(w => w.repoPaths.includes(path));
  if (!owner || active?.repoPaths.includes(path)) return;
  if (leaving) ws.rememberRepo(leaving);
  ws.setActiveWorkspace(owner.id);
}

async function loadFavicon(path: string): Promise<string | null> {
  try {
    const icon = await invoke<string | null>('read_repo_favicon', { path });
    return icon ?? null;
  } catch {
    return null;
  }
}

type CommitAvatarEntry = { hash: string; author_avatar: string | null };

const commitAvatarGeneration = new Map<string, number>();

function nextCommitAvatarGeneration(repoPath: string): number {
  const n = (commitAvatarGeneration.get(repoPath) ?? 0) + 1;
  commitAvatarGeneration.set(repoPath, n);
  return n;
}

async function mergeRemoteCommitAvatars(
  path: string,
  commits: Commit[]
): Promise<Commit[]> {
  if (commits.length === 0) return commits;
  const hashes = commits.map(c => c.hash);
  try {
    const entries = await invoke<CommitAvatarEntry[]>(
      'resolve_repo_commit_avatars',
      { path, hashes }
    );
    const map = new Map(
      entries.map(e => [e.hash, e.author_avatar ?? null] as const)
    );
    return commits.map(c => ({
      ...c,
      author_avatar: map.get(c.hash) ?? c.author_avatar ?? null,
    }));
  } catch {
    return commits;
  }
}

async function refreshAfterRebase(
  get: () => RepoState,
  path: string
): Promise<void> {
  const s = get();
  await Promise.all([
    s.reload(path, true),
    s.reloadStatus(path),
    s.reloadRebaseState(path, true),
    s.reloadStashes(path),
  ]);
}

export const useRepoStore = create<RepoState>()(
  persist(
    (set, get) => ({
      paths: [],
      activePath: null,
      repos: {},
      favicons: {},
      customFavicons: {},
      loading: {},
      status: {},
      upstreamSync: {},
      hasUpstream: {},
      stashes: {},
      stashesLoading: {},
      prs: {},
      prsLoading: {},
      cherryPickState: {},
      mergeState: {},
      rebaseState: {},
      submodules: {},
      submodulesLoading: {},
      worktrees: {},
      worktreesLoading: {},
      worktreeChecks: {},
      gitHooks: {},
      gitHooksLoading: {},
      bisect: {},
      commitSearchByPath: {},

      clearCommitSearch(path) {
        set(s => {
          const { [path]: _removed, ...rest } = s.commitSearchByPath;
          return { commitSearchByPath: rest };
        });
      },

      async searchCommits(path, query) {
        const q = query.trim();
        if (q.length < COMMIT_SEARCH_MIN_CHARS) {
          get().clearCommitSearch(path);
          return;
        }
        let epochForRequest = 0;
        set(s => {
          const prev = s.commitSearchByPath[path];
          epochForRequest = (prev?.epoch ?? 0) + 1;
          return {
            commitSearchByPath: {
              ...s.commitSearchByPath,
              [path]: {
                query: q,
                hits: [],
                loading: true,
                exhausted: false,
                epoch: epochForRequest,
              },
            },
          };
        });
        try {
          const hits = await invoke<CommitSearchHit[]>('repo_search_commits', {
            path,
            query: q,
            skip: 0,
            limit: 80,
            hideT3Checkpoints: useWorkspacePrefs.getState().hideT3Checkpoints,
            searchPaths: null,
            scanLimit: null,
          });
          set(s => {
            const cur = s.commitSearchByPath[path];
            if (!cur || cur.epoch !== epochForRequest) return s;
            return {
              commitSearchByPath: {
                ...s.commitSearchByPath,
                [path]: {
                  ...cur,
                  hits,
                  loading: false,
                  exhausted: hits.length < 80,
                },
              },
            };
          });
          if (get().commitSearchByPath[path]?.epoch === epochForRequest) {
            scheduleRemoteCommitAvatars(
              path,
              hits.map(h => h.commit)
            );
          }
        } catch (e) {
          const msg = String(e);
          toastError(msg);
          set(s => {
            const cur = s.commitSearchByPath[path];
            if (!cur || cur.epoch !== epochForRequest) return s;
            return {
              commitSearchByPath: {
                ...s.commitSearchByPath,
                [path]: {
                  ...cur,
                  hits: [],
                  loading: false,
                  exhausted: true,
                },
              },
            };
          });
        }
      },

      async loadMoreSearchCommits(path, count = 80) {
        const slice = get().commitSearchByPath[path];
        const q = slice?.query?.trim() ?? '';
        if (!q || slice.loading || slice.exhausted) return 0;
        if (loadMoreSearchInFlight.get(path)) return 0;
        loadMoreSearchInFlight.set(path, true);
        const skip = slice.hits.length;
        const startEpoch = slice.epoch;
        set(s => {
          const cur = s.commitSearchByPath[path];
          if (!cur) return s;
          return {
            commitSearchByPath: {
              ...s.commitSearchByPath,
              [path]: { ...cur, loading: true },
            },
          };
        });
        try {
          const more = await invoke<CommitSearchHit[]>('repo_search_commits', {
            path,
            query: q,
            skip,
            limit: count,
            hideT3Checkpoints: useWorkspacePrefs.getState().hideT3Checkpoints,
            searchPaths: null,
            scanLimit: null,
          });
          if (more.length === 0) {
            set(s => {
              const cur = s.commitSearchByPath[path];
              if (!cur || cur.epoch !== startEpoch) return s;
              return {
                commitSearchByPath: {
                  ...s.commitSearchByPath,
                  [path]: { ...cur, loading: false, exhausted: true },
                },
              };
            });
            return 0;
          }
          let applied = false;
          set(s => {
            const cur = s.commitSearchByPath[path];
            if (!cur || cur.epoch !== startEpoch) return s;
            applied = true;
            const known = new Set(cur.hits.map(h => h.commit.hash));
            const appended = more.filter(h => !known.has(h.commit.hash));
            const hits = [...cur.hits, ...appended];
            return {
              commitSearchByPath: {
                ...s.commitSearchByPath,
                [path]: {
                  ...cur,
                  hits,
                  loading: false,
                  exhausted: more.length < count,
                },
              },
            };
          });
          if (applied && get().commitSearchByPath[path]?.epoch === startEpoch) {
            scheduleRemoteCommitAvatars(
              path,
              more.map(h => h.commit)
            );
          }
          return applied ? more.length : 0;
        } catch (e) {
          toastError(String(e));
          set(s => {
            const cur = s.commitSearchByPath[path];
            if (!cur || cur.epoch !== startEpoch) return s;
            return {
              commitSearchByPath: {
                ...s.commitSearchByPath,
                [path]: { ...cur, loading: false, exhausted: true },
              },
            };
          });
          return 0;
        } finally {
          loadMoreSearchInFlight.delete(path);
          set(s => {
            const cur = s.commitSearchByPath[path];
            if (!cur || cur.epoch !== startEpoch || !cur.loading) return s;
            return {
              commitSearchByPath: {
                ...s.commitSearchByPath,
                [path]: { ...cur, loading: false },
              },
            };
          });
        }
      },

      async loadPRs(path, force = false) {
        set(s => ({ prsLoading: { ...s.prsLoading, [path]: true } }));
        try {
          const list = await readPullRequests(path, force);
          if (!(path in get().prsLoading)) return;
          void import('@/lib/notifications').then((m) => m.trackPullRequests(path, list)).catch(() => {});
          set(s => ({
            prs: { ...s.prs, [path]: list },
            prsLoading: { ...s.prsLoading, [path]: false },
          }));
        } catch (e) {
          if (!(path in get().prsLoading)) return;
          const msg = String(e);
          toastError(msg);
          set(s => ({ prsLoading: { ...s.prsLoading, [path]: false } }));
        }
      },

      async addRepo(path, submodule) {
        if (submodule && (submodule.signal.aborted || get().activePath !== path)) return null;
        if (!submodule) set(s => ({ loading: { ...s.loading, [path]: true } }));
        try {
          const opened = await invoke<RepoInfo>(submodule ? 'open_submodule_repo' : 'open_repo', {
            path,
            hideT3Checkpoints: useWorkspacePrefs.getState().hideT3Checkpoints,
            ...(submodule && { submodulePath: submodule.submodulePath }),
          });
          if (submodule && (submodule.signal.aborted || get().activePath !== path)) return null;
          useRecentRepos.getState().remember(opened.path);
          enterRepoWorkspace(opened.path, get().activePath);
          useWorkspaceStore.getState().addRepoToActiveWorkspace(opened.path);
          set(s => {
            const paths = s.paths.includes(opened.path)
              ? s.paths
              : [...s.paths, opened.path];
            const { [path]: __, ...restLoad } = s.loading;
            return {
              paths,
              activePath: opened.path,
              repos: { ...s.repos, [opened.path]: opened },
              loading: submodule ? s.loading : restLoad,
            };
          });
          scheduleRemoteCommitAvatars(opened.path, opened.commits);
          void loadFavicon(opened.path).then(icon => {
            set(s => (opened.path in s.repos ? { favicons: { ...s.favicons, [opened.path]: icon } } : s));
          });
          await get().reloadStashes(opened.path);
          return opened.path;
        } catch (e) {
          if (submodule) throw e;
          const msg = String(e);
          toastError(msg);
          set(s => ({
            loading: { ...s.loading, [path]: false },
          }));
          return null;
        }
      },

      removeRepo(path) {
        reloadInFlight.delete(path);
        worktreeRequests.delete(path);
        statusInFlight.delete(path);
        statusAgain.delete(path);
        const sp = statusPending.get(path);
        if (sp !== undefined) {
          window.clearTimeout(sp.handle);
          statusPending.delete(path);
          sp.resolve();
        }
        localStatusInFlight.delete(path);
        const lsp = localStatusPending.get(path);
        if (lsp !== undefined) {
          window.clearTimeout(lsp.handle);
          localStatusPending.delete(path);
          lsp.resolve();
        }
        stashesInFlight.delete(path);
        const stp = stashesPending.get(path);
        if (stp !== undefined) {
          window.clearTimeout(stp.handle);
          stashesPending.delete(path);
          stp.resolve();
        }
        rebaseInFlight.delete(path);
        rebaseGeneration.set(path, (rebaseGeneration.get(path) ?? 0) + 1);
        loadMoreInFlight.delete(path);
        loadMoreSearchInFlight.delete(path);
        forgetRepoViewState(path);
        const wasActive = get().activePath === path;
        nextCommitAvatarGeneration(path);
        try {
          useTerminalStore.getState().closeAllForPath(path);
        } catch {
          /* terminal store not yet initialized */
        }
        set(s => {
          const paths = s.paths.filter(p => p !== path);
          const { [path]: _r, ...repos } = s.repos;
          const { [path]: _l, ...loading } = s.loading;
          const { [path]: _f, ...favicons } = s.favicons;
          const { [path]: _cf, ...customFavicons } = s.customFavicons;
          const { [path]: _s, ...status } = s.status;
          const { [path]: _us, ...upstreamSync } = s.upstreamSync;
          const { [path]: _hu, ...hasUpstream } = s.hasUpstream;
          const { [path]: _st, ...stashes } = s.stashes;
          const { [path]: _stl, ...stashesLoading } = s.stashesLoading;
          const { [path]: _pr, ...prs } = s.prs;
          const { [path]: _prl, ...prsLoading } = s.prsLoading;
          const { [path]: _cp, ...cherryPickState } = s.cherryPickState;
          const { [path]: _ms, ...mergeState } = s.mergeState;
          const { [path]: _rs, ...rebaseState } = s.rebaseState;
          const { [path]: _sm, ...submodules } = s.submodules;
          const { [path]: _sml, ...submodulesLoading } = s.submodulesLoading;
          const { [path]: _wt, ...worktrees } = s.worktrees;
          const { [path]: _wtl, ...worktreesLoading } = s.worktreesLoading;
          const { [path]: _wtc, ...worktreeChecks } = s.worktreeChecks;
          const { [path]: _gh, ...gitHooks } = s.gitHooks;
          const { [path]: _ghl, ...gitHooksLoading } = s.gitHooksLoading;
          const { [path]: _bi, ...bisect } = s.bisect;
          const { [path]: _cs, ...commitSearchByPath } = s.commitSearchByPath;
          const activePath = s.activePath === path ? null : s.activePath;
          return {
            paths,
            repos,
            favicons,
            customFavicons,
            loading,
            status,
            upstreamSync,
            hasUpstream,
            activePath,
            stashes,
            stashesLoading,
            prs,
            prsLoading,
            cherryPickState,
            mergeState,
            rebaseState,
            submodules,
            submodulesLoading,
            worktrees,
            worktreesLoading,
            worktreeChecks,
            gitHooks,
            gitHooksLoading,
            bisect,
            commitSearchByPath,
          };
        });
        // Stay inside the active workspace instead of jumping to a repo of another one.
        if (wasActive) {
          get().setActive(workspaceRepo(useWorkspaceStore.getState().activeWorkspaceId, get().paths));
        }
      },

      reorderRepos(fromIndex, toIndex) {
        set(s => {
          if (
            fromIndex === toIndex ||
            fromIndex < 0 ||
            toIndex < 0 ||
            fromIndex >= s.paths.length ||
            toIndex >= s.paths.length
          ) {
            return s;
          }
          const paths = s.paths.slice();
          const [moved] = paths.splice(fromIndex, 1);
          paths.splice(toIndex, 0, moved);
          return { paths };
        });
      },

      setActive(path) {
        const was = get().activePath;
        if (path) enterRepoWorkspace(path, was);
        if (was !== path) {
          set(s => {
            let repos = s.repos;
            let commitSearchByPath = s.commitSearchByPath;
            if (was) {
              repos = trimRepoCommits(repos, was);
              const { [was]: _search, ...rest } = s.commitSearchByPath;
              commitSearchByPath = rest;
            }
            return {
              activePath: path,
              loading: path ? { ...s.loading, [path]: true } : s.loading,
              repos,
              commitSearchByPath,
            };
          });
        }
        if (path) void get().reload(path);
      },

      adoptOpenedRepo(path, opened, full) {
        enterRepoWorkspace(path, get().activePath);
        set(s => {
          const { [path]: _, ...loading } = s.loading;
          return {
            repos: { ...s.repos, [path]: opened },
            loading,
            ...(full && {
              status: { ...s.status, [path]: full.entries },
              upstreamSync: { ...s.upstreamSync, [path]: full.upstream_sync },
              hasUpstream: { ...s.hasUpstream, [path]: full.has_upstream },
            }),
          };
        });
        if (!full) void get().reloadLocalStatus(path);
        scheduleRemoteCommitAvatars(opened.path, opened.commits);
        void loadFavicon(path).then(icon => {
          set(s => (path in s.repos ? { favicons: { ...s.favicons, [path]: icon } } : s));
        });
        void get().reloadStashes(path);
      },

      ensureFavicons() {
        for (const p of get().paths) {
          if (p in get().favicons) continue;
          void loadFavicon(p).then(icon => {
            set(s => (!s.paths.includes(p) || p in s.favicons ? s : { favicons: { ...s.favicons, [p]: icon } }));
          });
        }
      },

      setCustomFavicon(path, dataUrl) {
        set(s => ({
          customFavicons: { ...s.customFavicons, [path]: dataUrl },
        }));
      },

      clearCustomFavicon(path) {
        set(s => {
          if (!(path in s.customFavicons)) return s;
          const { [path]: _, ...customFavicons } = s.customFavicons;
          return { customFavicons };
        });
      },

      async reload(path, afterChange = false) {
        const existing = reloadInFlight.get(path);
        if (existing && !afterChange) return existing;

        // A refresh after a change must supersede an open that may have read the refs before it.
        const delay = afterChange || !get().repos[path] ? 0 : RELOAD_COALESCE_MS;
        const promise = new Promise<void>(resolve => {
          window.setTimeout(async () => {
            const current = () => reloadInFlight.get(path) === promise;
            try {
              if (!current()) return;
              set(s => ({ loading: { ...s.loading, [path]: true } }));
              const hideT3Checkpoints = useWorkspacePrefs.getState().hideT3Checkpoints;
              const opened = await invoke<RepoInfo>('open_repo', {
                path,
                hideT3Checkpoints,
              });
              if (!current()) return;
              // If the user paged past the initial 80-commit window and any ref changed
              // (branch/tag/head), re-read the paged tail from git so older commits from
              // newly fetched branches, deleted branches, or new tags stay exact.
              const prevBeforeSet = get().repos[path];
              let commitsWithTail = opened.commits;
              if (
                prevBeforeSet &&
                prevBeforeSet.commits.length > opened.commits.length &&
                opened.commits.length >= INITIAL_COMMIT_CAP
              ) {
                const refsUnchanged =
                  prevBeforeSet.branch === opened.branch &&
                  prevBeforeSet.is_bare === opened.is_bare &&
                  prevBeforeSet.is_shallow === opened.is_shallow &&
                  prevBeforeSet.is_unborn === opened.is_unborn &&
                  sameBranches(prevBeforeSet.branches, opened.branches) &&
                  sameTags(prevBeforeSet.tags, opened.tags);
                let headPrefixMatches = refsUnchanged;
                if (headPrefixMatches) {
                  for (let i = 0; i < opened.commits.length; i++) {
                    const prevCommit = prevBeforeSet.commits[i];
                    const nextCommit = opened.commits[i];
                    const normalized =
                      nextCommit.author_avatar == null && prevCommit.author_avatar != null
                        ? { ...nextCommit, author_avatar: prevCommit.author_avatar }
                        : nextCommit;
                    if (!sameCommit(prevCommit, normalized)) {
                      headPrefixMatches = false;
                      break;
                    }
                  }
                }
                if (headPrefixMatches) {
                  commitsWithTail = prevBeforeSet.commits;
                } else {
                  const targetCount = prevBeforeSet.commits.length;
                  const combined = opened.commits.slice();
                  const seen = new Set(combined.map(c => c.hash));
                  let skip = opened.commits.length;
                  while (combined.length < targetCount) {
                    const limit = Math.min(500, targetCount - combined.length);
                    const page = await invoke<Commit[]>('repo_log_page', {
                      path,
                      skip,
                      limit,
                      hideT3Checkpoints,
                    });
                    if (!current()) return;
                    if (page.length === 0) break;
                    for (const c of page) {
                      if (!seen.has(c.hash)) {
                        seen.add(c.hash);
                        combined.push(c);
                      }
                    }
                    skip += page.length;
                    if (page.length < limit) break;
                  }
                  commitsWithTail = combined;
                }
              }
              set(s => {
                const { [path]: __, ...restLoad } = s.loading;
                const prev = s.repos[path];
                let commits: Commit[];
                if (commitsWithTail === prev?.commits) {
                  commits = prev.commits;
                } else {
                  const known = new Map<string, string | null | undefined>();
                  if (prev) {
                    for (let i = 0; i < prev.commits.length; i++) {
                      const c = prev.commits[i];
                      if (c.author_avatar != null) known.set(c.hash, c.author_avatar);
                    }
                  }
                  commits = commitsWithTail.map(c =>
                    c.author_avatar == null && known.has(c.hash)
                      ? { ...c, author_avatar: known.get(c.hash) }
                      : c
                  );
                }
                const next: RepoInfo = {
                  ...opened,
                  commits,
                };
                return {
                  repos: sameRepoInfo(prev, next) ? s.repos : { ...s.repos, [path]: next },
                  loading: restLoad,
                };
              });
              scheduleRemoteCommitAvatars(opened.path, opened.commits);
              if (!(path in get().favicons)) {
                void loadFavicon(path).then(icon => {
                  set(s => (path in s.repos ? { favicons: { ...s.favicons, [path]: icon } } : s));
                });
              }
              await get().reloadStashes(path);
            } catch (e) {
              if (!current()) return;
              toastError(String(e));
              set(s => ({
                loading: { ...s.loading, [path]: false },
              }));
            } finally {
              if (current()) reloadInFlight.delete(path);
              resolve();
            }
          }, delay);
        });
        reloadInFlight.set(path, promise);
        return promise;
      },

      async refreshOpenRepo(path) {
        await Promise.all([
          get().reload(path),
          get().reloadStatus(path),
          get().reloadRebaseState(path, true),
        ]);
      },

      async reloadAll() {
        const { paths, reload } = get();
        await Promise.all(paths.map(p => reload(p)));
      },

      async deleteBranch(path, name, force = false) {
        await invoke('delete_branch', { path, name, force });
        await get().reload(path, true);
      },

      async deleteRemoteBranch(path, remoteRef) {
        const out = await invoke<string>('delete_remote_branch', {
          path,
          remoteRef,
        });
        await get().reload(path, true);
        return out.trim();
      },

      async deleteTag(path, name) {
        await invoke('delete_tag', { path, name });
        await get().reload(path, true);
      },

      async deleteRemoteTag(path, name, remote) {
        const out = await invoke<string>('delete_remote_tag', {
          path,
          name,
          remote,
        });
        await get().reload(path, true);
        return out.trim();
      },

      async reloadStatus(path) {
        const existing = statusInFlight.get(path);
        if (existing) {
          if (statusPending.has(path)) return existing;
          const queued = statusAgain.get(path);
          if (queued) return queued;
          const again = existing.then(() => {
            if (statusAgain.get(path) !== again) return;
            statusAgain.delete(path);
            return get().reloadStatus(path);
          });
          statusAgain.set(path, again);
          return again;
        }

        const pending = statusPending.get(path);
        if (pending !== undefined) {
          window.clearTimeout(pending.handle);
          statusPending.delete(path);
          pending.resolve();
        }

        const delay = path in get().status ? RELOAD_COALESCE_MS : 0;
        const promise = new Promise<void>(resolve => {
          const handle = window.setTimeout(async () => {
            const current = () => statusInFlight.get(path) === promise;
            statusPending.delete(path);
            try {
              const full = await invoke<{
                entries: StatusEntry[];
                upstream_sync: UpstreamSyncCounts;
                has_upstream: boolean;
              }>('repo_full_status', { path });
              if (!current()) return;
              set(s => {
                const statusSame = sameStatusEntries(s.status[path], full.entries);
                const syncSame = sameUpstreamSync(
                  s.upstreamSync[path],
                  full.upstream_sync,
                );
                const upstreamSame =
                  s.hasUpstream[path] === full.has_upstream;
                if (statusSame && syncSame && upstreamSame) return s;
                return {
                  status: statusSame
                    ? s.status
                    : { ...s.status, [path]: full.entries },
                  upstreamSync: syncSame
                    ? s.upstreamSync
                    : { ...s.upstreamSync, [path]: full.upstream_sync },
                  hasUpstream: upstreamSame
                    ? s.hasUpstream
                    : { ...s.hasUpstream, [path]: full.has_upstream },
                };
              });
            } catch (e) {
              if (current()) toastError(String(e));
            } finally {
              if (current()) statusInFlight.delete(path);
              resolve();
            }
          }, delay);
          statusPending.set(path, { handle, resolve });
        });
        statusInFlight.set(path, promise);
        return promise;
      },

      async reloadLocalStatus(path) {
        const existing = localStatusInFlight.get(path);
        if (existing) return existing;

        const pending = localStatusPending.get(path);
        if (pending !== undefined) {
          window.clearTimeout(pending.handle);
          localStatusPending.delete(path);
          pending.resolve();
        }

        const delay = path in get().status ? RELOAD_COALESCE_MS : 0;
        const promise = new Promise<void>(resolve => {
          const handle = window.setTimeout(async () => {
            const current = () => localStatusInFlight.get(path) === promise;
            localStatusPending.delete(path);
            try {
              const full = statusPending.has(path) ? statusInFlight.get(path) : undefined;
              if (full) return await full;
              const entries = await invoke<StatusEntry[]>('repo_status', {
                path,
              });
              if (!current()) return;
              set(s =>
                sameStatusEntries(s.status[path], entries)
                  ? s
                  : { status: { ...s.status, [path]: entries } },
              );
            } catch (e) {
              if (current()) toastError(String(e));
            } finally {
              if (current()) localStatusInFlight.delete(path);
              resolve();
            }
          }, delay);
          localStatusPending.set(path, { handle, resolve });
        });
        localStatusInFlight.set(path, promise);
        return promise;
      },

      async stageFiles(path, files) {
        await indexWrite(path, invoke('stage_files', { path, files }));
        await get().reloadStatus(path);
      },

      async unstageFiles(path, files) {
        await indexWrite(path, invoke('unstage_files', { path, files }));
        await get().reloadStatus(path);
      },

      async commitChanges(path, message, expectedIdentity) {
        if (expectedIdentity) await invoke('commit_changes_with_identity', { path, message, expectedIdentity });
        else await invoke('commit_changes', { path, message });
        await Promise.all([
          get().reload(path, true),
          get().reloadStatus(path),
          get().reloadStashes(path),
        ]);
      },

      async amendCommit(path, message, expectedHead) {
        await invoke('commit_amend', { path, message, expectedHead: expectedHead ?? null });
        await Promise.all([
          get().reload(path, true),
          get().reloadStatus(path),
          get().reloadStashes(path),
        ]);
      },

      async cloneRepo(url, dest) {
        const out = await runRemoteOp('clone', dest, opId =>
          invoke<string>('git_clone', { url, dest, opId })
        );
        const opened = await get().addRepo(dest);
        if (!opened) {
          throw new Error(i18n.t('errors.cloneOpenFailed'));
        }
        return out;
      },

      async initRepo(path) {
        await invoke<string>('git_init_repo', { path });
        return get().addRepo(path);
      },

      async checkoutBranch(path, refName, opts) {
        await invoke('git_checkout', {
          path,
          refName,
          create: opts?.create ?? false,
          fromRemote: opts?.fromRemote ?? null,
          base: opts?.base ?? null,
        });
        await Promise.all([get().reload(path, true), get().reloadStatus(path)]);
      },

      async createBranch(path, name, base, checkout = true) {
        await invoke('git_create_branch', {
          path,
          name,
          base: base ?? null,
          checkout,
        });
        await Promise.all([get().reload(path, true), get().reloadStatus(path)]);
      },

      async mergeBranch(path, branch, opts) {
        try {
          const out = await invoke<string>('git_merge', {
            path,
            branch,
            strategy: opts?.strategy ?? 'ff',
            message: opts?.message ?? null,
          });
          await Promise.all([get().reload(path, true), get().reloadStatus(path), get().reloadMergeState(path)]);
          return out;
        } catch (err) {
          await Promise.all([get().reload(path, true), get().reloadStatus(path), get().reloadMergeState(path)]);
          throw err;
        }
      },

      async revertCommit(path, commit, isMerge) {
        const out = await invoke<string>('git_revert_commit', {
          path,
          commit,
          mergeMainline: isMerge ? 1 : null,
        });
        await Promise.all([get().reload(path, true), get().reloadStatus(path)]);
        return out;
      },

      async cherryPick(path, commits, opts) {
        try {
          const out = await invoke<string>('git_cherry_pick', {
            path,
            commits,
            mainline: opts?.mainline ?? null,
          });
          await Promise.all([
            get().reload(path, true),
            get().reloadStatus(path),
            get().reloadCherryPickState(path),
          ]);
          return out;
        } catch (err) {
          await Promise.all([
            get().reload(path, true),
            get().reloadStatus(path),
            get().reloadCherryPickState(path),
          ]);
          throw err;
        }
      },

      async cherryPickContinue(path) {
        const out = await invoke<string>('git_cherry_pick_continue', { path });
        await Promise.all([
          get().reload(path, true),
          get().reloadStatus(path),
          get().reloadCherryPickState(path),
        ]);
        return out;
      },

      async cherryPickSkip(path) {
        const out = await invoke<string>('git_cherry_pick_skip', { path });
        await Promise.all([
          get().reload(path, true),
          get().reloadStatus(path),
          get().reloadCherryPickState(path),
        ]);
        return out;
      },

      async cherryPickAbort(path) {
        const out = await invoke<string>('git_cherry_pick_abort', { path });
        await Promise.all([
          get().reload(path, true),
          get().reloadStatus(path),
          get().reloadCherryPickState(path),
        ]);
        return out;
      },

      async reloadCherryPickState(path) {
        const apply = (next: CherryPickState): CherryPickState => {
          const cur = get().cherryPickState[path];
          if (
            cur &&
            cur.in_progress === next.in_progress &&
            cur.head === next.head &&
            cur.conflicted_paths.length === next.conflicted_paths.length &&
            cur.conflicted_paths.every((p, i) => p === next.conflicted_paths[i])
          ) {
            return cur;
          }
          if (!get().paths.includes(path)) return next;
          set(s => ({
            cherryPickState: { ...s.cherryPickState, [path]: next },
          }));
          return next;
        };
        try {
          const next = await invoke<CherryPickState>('cherry_pick_state', {
            path,
          });
          return apply(next);
        } catch {
          return apply({
            in_progress: false,
            head: null,
            conflicted_paths: [],
          });
        }
      },

      async reloadMergeState(path) {
        const apply = (next: MergeState): MergeState => {
          const cur = get().mergeState[path];
          if (
            cur &&
            cur.in_progress === next.in_progress &&
            cur.merge_head === next.merge_head &&
            cur.conflicted_paths.length === next.conflicted_paths.length &&
            cur.conflicted_paths.every((p, i) => p === next.conflicted_paths[i])
          ) {
            return cur;
          }
          if (!get().paths.includes(path)) return next;
          set(s => ({
            mergeState: { ...s.mergeState, [path]: next },
          }));
          return next;
        };
        try {
          const next = await invoke<MergeState>('merge_state', { path });
          return apply(next);
        } catch {
          return apply({ in_progress: false, merge_head: null, conflicted_paths: [] });
        }
      },

      async reloadRebaseState(path, force = false) {
        if (!force) {
          const existing = rebaseInFlight.get(path);
          if (existing) return existing;
        }
        const gen = (rebaseGeneration.get(path) ?? 0) + 1;
        rebaseGeneration.set(path, gen);
        const apply = (next: RebaseStatus): RebaseStatus => {
          if (rebaseGeneration.get(path) !== gen) {
            return get().rebaseState[path] ?? next;
          }
          const cur = get().rebaseState[path];
          if (cur && sameRebaseStatus(cur, next)) return cur;
          set(s => ({ rebaseState: { ...s.rebaseState, [path]: next } }));
          return next;
        };
        const promise = (async () => {
          try {
            const next = await invoke<RebaseStatus>('rebase_status', { path });
            return apply(next);
          } catch {
            return apply(EMPTY_REBASE_STATUS);
          } finally {
            if (rebaseGeneration.get(path) === gen) {
              rebaseInFlight.delete(path);
            }
          }
        })();
        rebaseInFlight.set(path, promise);
        return promise;
      },

      async rebaseStart(path, upstream, opts) {
        try {
          const res = await invoke<RebaseResult>('rebase_start', {
            path,
            upstream,
            onto: opts?.onto ?? null,
            autostash: opts?.autostash ?? false,
          });
          await refreshAfterRebase(get, path);
          return res;
        } catch (err) {
          await refreshAfterRebase(get, path);
          throw err;
        }
      },

      async rebaseContinue(path) {
        try {
          const res = await invoke<RebaseResult>('rebase_continue', { path });
          await refreshAfterRebase(get, path);
          return res;
        } catch (err) {
          await refreshAfterRebase(get, path);
          throw err;
        }
      },

      async rebaseSkip(path) {
        try {
          const res = await invoke<RebaseResult>('rebase_skip', { path });
          await refreshAfterRebase(get, path);
          return res;
        } catch (err) {
          await refreshAfterRebase(get, path);
          throw err;
        }
      },

      async rebaseAbort(path) {
        try {
          const res = await invoke<RebaseResult>('rebase_abort', { path });
          await refreshAfterRebase(get, path);
          return res;
        } catch (err) {
          await refreshAfterRebase(get, path);
          throw err;
        }
      },

      async rebaseTodoPreview(path, base) {
        return invoke<RebaseCommit[]>('rebase_todo_preview', { path, base });
      },

      async rebaseInteractive(path, base, todo, autostash = true) {
        try {
          const res = await invoke<RebaseResult>('rebase_interactive', {
            path,
            base,
            todo,
            autostash,
          });
          await refreshAfterRebase(get, path);
          return res;
        } catch (err) {
          await refreshAfterRebase(get, path);
          throw err;
        }
      },

      async commitFixup(path, targetHash, autosquash = false) {
        try {
          const res = await invoke<FixupResult>('commit_fixup', {
            path,
            targetHash,
            autosquash,
          });
          await refreshAfterRebase(get, path);
          return res;
        } catch (err) {
          await refreshAfterRebase(get, path);
          throw err;
        }
      },

      async mergeAbort(path) {
        const out = await invoke<string>('git_merge_abort', { path });
        await Promise.all([
          get().reload(path, true),
          get().reloadStatus(path),
          get().reloadMergeState(path),
        ]);
        return out;
      },

      async mergeCommit(path) {
        const out = await invoke<string>('git_merge_commit', { path });
        await Promise.all([
          get().reload(path, true),
          get().reloadStatus(path),
          get().reloadMergeState(path),
        ]);
        return out;
      },

      async mergeGetConflictVersions(path, file) {
        return invoke<ConflictVersions>('git_get_conflict_versions', { path, file });
      },

      async mergeSaveResolved(path, file, content) {
        await invoke('git_save_resolved_file', { path, file, content });
        await get().reloadStatus(path);
        await Promise.all([
          get().reloadMergeState(path),
          get().reloadRebaseState(path, true),
        ]);
      },

      async tagCommit(path, name, commit, options) {
        await invoke('git_tag_commit', {
          path,
          name,
          commit,
          annotated: options?.annotated ?? false,
          message: options?.message ?? null,
          sign: options?.sign ?? false,
        });
        await get().reload(path, true);
      },

      async discardFiles(path, files) {
        const entries = get().status[path] ?? [];
        const byPath = new Map(entries.map(e => [e.path, e.untracked]));
        const untracked = files.map(f => byPath.get(f) ?? false);
        await invoke('git_discard_files', { path, files, untracked });
        await get().reloadStatus(path);
      },

      async discardWorktreeChanges(path, files) {
        const entries = get().status[path] ?? [];
        const byPath = new Map(entries.map(e => [e.path, e.untracked]));
        const untracked = files.map(f => byPath.get(f) ?? false);
        await invoke('git_discard_worktree_changes', { path, files, untracked });
        await get().reloadStatus(path);
      },

      async restoreFilesAtCommit(path, commit, files) {
        await invoke('git_restore_files_at_commit', { path, commit, files });
        await get().reloadStatus(path);
      },

      async reloadStashes(path) {
        const existing = stashesInFlight.get(path);
        if (existing) return existing;

        const pending = stashesPending.get(path);
        if (pending !== undefined) {
          window.clearTimeout(pending.handle);
          stashesPending.delete(path);
          pending.resolve();
        }

        const delay = path in get().stashes ? RELOAD_COALESCE_MS : 0;
        const promise = new Promise<void>(resolve => {
          const handle = window.setTimeout(async () => {
            const current = () => stashesInFlight.get(path) === promise;
            stashesPending.delete(path);
            set(s => ({
              stashesLoading: { ...s.stashesLoading, [path]: true },
            }));
            try {
              const list = await invoke<StashEntry[]>('list_stashes', {
                path,
              });
              if (!current()) return;
              set(s => ({
                stashes: sameStashes(s.stashes[path], list)
                  ? s.stashes
                  : { ...s.stashes, [path]: list },
                stashesLoading: { ...s.stashesLoading, [path]: false },
              }));
            } catch (e) {
              if (!current()) return;
              const msg = String(e);
              toastError(msg);
              set(s => ({
                stashesLoading: { ...s.stashesLoading, [path]: false },
              }));
            } finally {
              if (current()) stashesInFlight.delete(path);
              resolve();
            }
          }, delay);
          stashesPending.set(path, { handle, resolve });
        });
        stashesInFlight.set(path, promise);
        return promise;
      },

      async stashPush(path, message, opts) {
        const out = await invoke<string>('git_stash_push', {
          path,
          message: message?.trim() ? message.trim() : null,
          includeUntracked: opts?.includeUntracked ?? false,
          keepIndex: opts?.keepIndex ?? false,
        });
        await Promise.all([
          get().reload(path, true),
          get().reloadStatus(path),
          get().reloadStashes(path),
        ]);
        return out.trim();
      },

      async stashPop(path, index, expectedHash) {
        const out = await invoke<string>('git_stash_pop', { path, index, expectedHash: expectedHash ?? get().stashes[path]?.find(e => e.index === index)?.hash ?? '' }).catch(async error => { await get().reloadStashes(path); throw error; });
        await Promise.all([
          get().reload(path, true),
          get().reloadStatus(path),
          get().reloadStashes(path),
        ]);
        return out.trim();
      },

      async stashApply(path, index, expectedHash) {
        const out = await invoke<string>('git_stash_apply', { path, index, expectedHash: expectedHash ?? get().stashes[path]?.find(e => e.index === index)?.hash ?? '' }).catch(async error => { await get().reloadStashes(path); throw error; });
        await Promise.all([
          get().reload(path, true),
          get().reloadStatus(path),
          get().reloadStashes(path),
        ]);
        return out.trim();
      },

      async stashDrop(path, index, expectedHash) {
        await invoke('git_stash_drop', { path, index, expectedHash: expectedHash ?? get().stashes[path]?.find(e => e.index === index)?.hash ?? '' }).catch(async error => { await get().reloadStashes(path); throw error; });
        await Promise.all([
          get().reload(path, true),
          get().reloadStatus(path),
          get().reloadStashes(path),
        ]);
      },

      async stashBranch(path, index, name, expectedHash) {
        const out = await invoke<string>('git_stash_branch', {
          expectedHash: expectedHash ?? get().stashes[path]?.find(e => e.index === index)?.hash ?? '',
          path,
          index,
          name,
        }).catch(async error => { await get().reloadStashes(path); throw error; });
        await Promise.all([
          get().reload(path, true),
          get().reloadStatus(path),
          get().reloadStashes(path),
        ]);
        return out.trim();
      },

      async reloadSubmodules(path, quiet = false) {
        set(s => ({
          submodulesLoading: { ...s.submodulesLoading, [path]: true },
        }));
        try {
          const list = await invoke<SubmoduleEntry[]>('list_submodules', {
            path,
          });
          if (!get().paths.includes(path)) return;
          set(s => ({
            submodules: { ...s.submodules, [path]: list },
            submodulesLoading: { ...s.submodulesLoading, [path]: false },
          }));
        } catch (e) {
          if (!get().paths.includes(path)) return;
          if (!quiet) toastError(String(e));
          set(s => ({
            submodulesLoading: { ...s.submodulesLoading, [path]: false },
          }));
        }
      },

      async submoduleInit(path, submodulePath) {
        const out = await invoke<string>('git_submodule_init', {
          path,
          submodulePath: submodulePath ?? null,
        });
        await get().reloadSubmodules(path);
        return out.trim();
      },

      async submoduleUpdate(
        path,
        submodulePath,
        init = false,
        recursive = false
      ) {
        const out = await invoke<string>('git_submodule_update', {
          path,
          submodulePath: submodulePath ?? null,
          init,
          recursive,
        });
        await get().reloadSubmodules(path);
        return out.trim();
      },

      async submoduleSync(path, submodulePath) {
        const out = await invoke<string>('git_submodule_sync', {
          path,
          submodulePath: submodulePath ?? null,
        });
        await get().reloadSubmodules(path);
        return out.trim();
      },

      async submoduleAdd(path, url, subpath, name, branch) {
        const out = await invoke<string>('git_submodule_add', {
          path,
          url,
          subpath,
          name: name ?? null,
          branch: branch ?? null,
        });
        await get().reloadSubmodules(path);
        return out.trim();
      },

      async submoduleDeinit(path, submodulePath, force = false) {
        const out = await invoke<string>('git_submodule_deinit', {
          path,
          submodulePath,
          force,
        });
        await get().reloadSubmodules(path);
        return out.trim();
      },

      async getSubmoduleCommits(path, submodulePath, pinnedCommit) {
        return await invoke<SubmoduleCommit[]>('get_submodule_commits', {
          path,
          submodulePath,
          pinnedCommit,
        });
      },

      async reloadWorktrees(path, signal) {
        const active = () => !signal || get().activePath === path;
        if (signal?.aborted || !active()) return;
        const request = Symbol();
        worktreeRequests.set(path, request);
        const current = () => worktreeRequests.get(path) === request;
        const abort = () => {
          if (!current()) return;
          worktreeRequests.delete(path);
          set(s => ({ worktreesLoading: { ...s.worktreesLoading, [path]: false } }));
        };
        signal?.addEventListener('abort', abort, { once: true });
        set(s => ({ worktreesLoading: { ...s.worktreesLoading, [path]: true } }));
        try {
          const list = await invoke<WorktreeEntry[]>('list_worktrees', { path });
          if (!current() || !active()) return;
          set(s => ({
            worktrees: { ...s.worktrees, [path]: list },
            worktreeChecks: { ...s.worktreeChecks, [path]: { checkedAt: Date.now(), failed: false } },
          }));
        } catch (e) {
          if (!current() || !active()) return;
          if (!signal) toastError(String(e));
          set(s => ({
            worktreeChecks: { ...s.worktreeChecks, [path]: { checkedAt: s.worktreeChecks[path]?.checkedAt, failed: true } },
          }));
        } finally {
          signal?.removeEventListener('abort', abort);
          if (current()) abort();
        }
      },

      async worktreeAdd(path, worktreePath, opts) {
        const out = await invoke<string>('git_worktree_add', {
          path,
          worktreePath,
          branch: opts?.branch ?? null,
          newBranch: opts?.newBranch ?? null,
        });
        await get().reloadWorktrees(path);
        return out.trim();
      },

      async worktreeRemove(path, worktreePath, force = false) {
        await invoke('git_worktree_remove', { path, worktreePath, force });
        await get().reloadWorktrees(path);
      },

      async worktreeLock(path, worktreePath, reason) {
        await invoke('git_worktree_lock', {
          path,
          worktreePath,
          reason: reason ?? null,
        });
        await get().reloadWorktrees(path);
      },

      async worktreeUnlock(path, worktreePath) {
        await invoke('git_worktree_unlock', { path, worktreePath });
        await get().reloadWorktrees(path);
      },

      async worktreePrune(path) {
        const out = await invoke<string>('git_worktree_prune', { path });
        await get().reloadWorktrees(path);
        return (out as string).trim();
      },

      async worktreeMove(path, worktreePath, newPath) {
        await invoke('git_worktree_move', { path, worktreePath, newPath });
        await get().reloadWorktrees(path);
      },

      async reloadGitHooks(path) {
        set(s => ({ gitHooksLoading: { ...s.gitHooksLoading, [path]: true } }));
        try {
          const list = await invoke<GitHookEntry[]>('list_git_hooks', { path });
          if (!get().paths.includes(path)) return;
          set(s => ({
            gitHooks: { ...s.gitHooks, [path]: list },
            gitHooksLoading: { ...s.gitHooksLoading, [path]: false },
          }));
        } catch (e) {
          if (!get().paths.includes(path)) return;
          toastError(String(e));
          set(s => ({ gitHooksLoading: { ...s.gitHooksLoading, [path]: false } }));
        }
      },

      async saveGitHook(path, hookName, content) {
        await invoke('save_git_hook', { path, hookName, content });
        await get().reloadGitHooks(path);
      },

      async deleteGitHook(path, hookName) {
        await invoke('delete_git_hook', { path, hookName });
        await get().reloadGitHooks(path);
      },

      async toggleGitHook(path, hookName, enabled) {
        await invoke('toggle_git_hook', { path, hookName, enabled });
        await get().reloadGitHooks(path);
      },

      async getGitHookContent(path, hookName) {
        return invoke<string>('get_git_hook_content', { path, hookName });
      },

      async runGitHook(path, hookName) {
        return invoke<HookRunResult>('run_git_hook', { path, hookName });
      },

      async gitReset(path, target, mode, expectedHead) {
        const out = await invoke<string>('git_reset', { path, target, mode, expectedHead: expectedHead ?? null });
        await Promise.all([get().reload(path, true), get().reloadStatus(path)]);
        return out.trim();
      },

      async reloadBisect(path) {
        try {
          const status = await invoke<BisectStatus>('git_bisect_status', { path });
          if (!get().paths.includes(path)) return;
          if (JSON.stringify(get().bisect[path]) === JSON.stringify(status)) return;
          set(s => ({ bisect: { ...s.bisect, [path]: status } }));
        } catch (e) {
          if (!get().paths.includes(path)) return;
          toastError(String(e));
        }
      },

      async bisectStart(path, bad, good) {
        try {
          const status = await invoke<BisectStatus>('git_bisect_start', { path, bad, good });
          set(s => ({ bisect: { ...s.bisect, [path]: status } }));
          await get().reload(path, true);
        } catch (e) {
          toastError(String(e));
          throw e;
        }
      },

      async bisectMark(path, verdict) {
        try {
          const status = await invoke<BisectStatus>('git_bisect_mark', { path, verdict });
          set(s => ({ bisect: { ...s.bisect, [path]: status } }));
          await get().reload(path, true);
        } catch (e) {
          toastError(String(e));
          throw e;
        }
      },

      async bisectReset(path) {
        try {
          await invoke('git_bisect_reset', { path });
          set(s => {
            const { [path]: _removed, ...rest } = s.bisect;
            return { bisect: rest };
          });
          await get().reload(path, true);
        } catch (e) {
          toastError(String(e));
          throw e;
        }
      },

      async loadMoreCommits(path, count = 80) {
        const repo = get().repos[path];
        if (!repo) return 0;
        const skip = repo.commits.length;
        if (loadMoreInFlight.get(path)) return 0;
        loadMoreInFlight.set(path, true);
        try {
          const more = await invoke<Commit[]>('repo_log_page', {
            path,
            skip,
            limit: count,
            hideT3Checkpoints: useWorkspacePrefs.getState().hideT3Checkpoints,
          });
          if (more.length === 0) return 0;
          // Dedup against commits we already have (virtualiser-triggered
          // calls can occasionally race after a reload replaces the list).
          set(s => {
            const existing = s.repos[path];
            if (!existing) return s;
            const known = new Set(existing.commits.map(c => c.hash));
            const appended = more.filter(c => !known.has(c.hash));
            if (appended.length === 0) return s;
            return {
              repos: {
                ...s.repos,
                [path]: {
                  ...existing,
                  commits: [...existing.commits, ...appended],
                },
              },
            };
          });
          scheduleRemoteCommitAvatars(path, more);
          return more.length;
        } catch (e) {
          toastError(String(e));
          return 0;
        } finally {
          loadMoreInFlight.delete(path);
        }
      },
    }),
    {
      name: 'l8git-repo',
      storage: changedOnlyJSONStorage(() => localStorage),
      partialize: state => ({
        paths: state.paths,
        activePath: state.activePath,
        customFavicons: state.customFavicons,
      }),
    }
  )
);

function scheduleRemoteCommitAvatars(repoPath: string, commits: Commit[]) {
  if (commits.length === 0) return;
  const gen = nextCommitAvatarGeneration(repoPath);
  void mergeRemoteCommitAvatars(repoPath, commits).then(merged => {
    useRepoStore.setState(s => {
      if (commitAvatarGeneration.get(repoPath) !== gen) return s;
      const r = s.repos[repoPath];
      if (!r) return s;
      const newAvatars = new Map<string, string | null>(
        merged
          .filter(c => c.author_avatar != null)
          .map(c => [c.hash, c.author_avatar!] as const)
      );
      if (!r.commits.some(c => newAvatars.has(c.hash) && c.author_avatar !== newAvatars.get(c.hash))) return s;
      const updatedCommits = r.commits.map(c =>
        newAvatars.has(c.hash)
          ? { ...c, author_avatar: newAvatars.get(c.hash) }
          : c
      );
      return {
        repos: {
          ...s.repos,
          [repoPath]: { ...r, commits: updatedCommits },
        },
      };
    });
  });
}

export function repoLabel(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] ?? path;
}

export function onRepoClosed(close: (path: string) => void): void {
  useRepoStore.subscribe((next, previous) => {
    if (previous.paths === next.paths) return;
    for (const path of previous.paths) if (!next.paths.includes(path)) close(path);
  });
}

useRepoStore.subscribe((next, previous) => {
  if (previous.paths.length !== next.paths.length ||
      previous.paths.some(path => !next.paths.includes(path))) {
    revokeDesktopWorkspaceFetch();
  }
});
