import { invoke } from '@tauri-apps/api/core';
import { toastGitDone } from '@/lib/git-toast';
import { toast } from 'sonner';
import { create } from 'zustand';

import { toastError, toastGitError } from '@/lib/error-toast';
import i18n from '@/lib/i18n';
import { isRemoteCanceled, runRemoteOp } from '@/lib/remote-ops';
import { useRepoStore } from '@/lib/repo-store';
import { useWorkspacePrefs } from '@/lib/workspace-prefs';

export type RemoteAction = 'fetch' | 'pull' | 'push';

export type RepoDialogKind =
  | 'pushUpstream'
  | 'createRemote'
  | 'editRemote'
  | 'undo'
  | 'compare'
  | 'rebaseInteractive'
  | 'stash'
  | 'clone'
  | 'init'
  | 'workspace'
  | 'activity';

export type RepoDialogRequest = { kind: RepoDialogKind; path: string | null };

export type PaletteOpenRequest = { mode: 'search' | 'commands'; flowId: string | null };

export type GitRemote = { name: string; url: string };

type RepoActionsState = {
  busy: Record<string, RemoteAction | undefined>;
  pushRemote: Record<string, string | undefined>;
  setPushRemote: (path: string, remote: string) => void;
  dialog: RepoDialogRequest | null;
  openDialog: (kind: RepoDialogKind, path?: string | null) => void;
  closeDialog: () => void;
  paletteRequest: PaletteOpenRequest | 'close' | null;
  openPalette: (mode?: PaletteOpenRequest['mode'], flowId?: string | null) => void;
  closePalette: () => void;
  clearPaletteRequest: () => void;
};

export const useRepoActions = create<RepoActionsState>()(set => ({
  busy: {},
  pushRemote: {},
  setPushRemote: (path, remote) =>
    set(s => ({ pushRemote: { ...s.pushRemote, [path]: remote } })),
  dialog: null,
  openDialog: (kind, path = useRepoStore.getState().activePath) => set({ dialog: { kind, path } }),
  closeDialog: () => set({ dialog: null }),
  paletteRequest: null,
  openPalette: (mode = 'search', flowId = null) => set({ paletteRequest: { mode, flowId } }),
  closePalette: () => set({ paletteRequest: 'close' }),
  clearPaletteRequest: () => set({ paletteRequest: null }),
}));

function setBusy(path: string, op: RemoteAction | undefined) {
  useRepoActions.setState(s => ({ busy: { ...s.busy, [path]: op } }));
}

async function refresh(path: string) {
  const { reload, reloadStatus } = useRepoStore.getState();
  await Promise.all([reload(path, true), reloadStatus(path)]);
}

export async function defaultPushRemote(path: string, remotes: readonly GitRemote[]): Promise<string | null> {
  const preferred = await invoke<string>('branch_push_remote', { path }).catch(() => 'origin');
  return remotes.some(r => r.name === preferred) ? preferred : (remotes[0]?.name ?? null);
}

type PushPlan = { remote: string | null; withOptions: boolean };

const PLAIN_PUSH: PushPlan = { remote: null, withOptions: false };

function invokeRemote(op: RemoteAction, path: string, push: PushPlan, opId: string) {
  const prefs = useWorkspacePrefs.getState();
  if (op === 'fetch') {
    return invoke<string>('git_fetch', {
      path,
      pruneBranches: prefs.fetchPruneBranches,
      pruneTags: prefs.fetchPruneTags,
      opId,
    });
  }
  if (op === 'pull') {
    return invoke<string>('git_pull', { path, strategy: prefs.pullStrategy, opId });
  }
  return invoke<string>('git_push', {
    path,
    setUpstream: false,
    remote: push.remote,
    forceMode: push.withOptions && prefs.pushForceMode !== 'none' ? prefs.pushForceMode : null,
    tagsMode: push.withOptions && prefs.pushTagsMode !== 'none' ? prefs.pushTagsMode : null,
    atomic: push.withOptions && prefs.pushAtomic,
    noVerify: push.withOptions && prefs.pushNoVerify,
    dryRun: push.withOptions && prefs.pushDryRun,
    opId,
  });
}

async function stashAndPull(path: string) {
  try {
    await invoke<string>('git_stash_push', { path, message: null, includeUntracked: false });
    await runRemoteOp('pull', path, opId => invokeRemote('pull', path, PLAIN_PUSH, opId));
    await refresh(path);
    toast.success(i18n.t('toolbar.actionSuccess'));
  } catch (error) {
    toastError(String(error));
  }
}

async function execute(op: RemoteAction, path: string, push: PushPlan) {
  setBusy(path, op);
  try {
    const out = await runRemoteOp(op, path, opId => invokeRemote(op, path, push, opId));
    await refresh(path);
    toastGitDone(i18n.t('remoteProgress.doneToast', { action: i18n.t(`remoteProgress.op_${op}`) }), out);
  } catch (error) {
    if (isRemoteCanceled(error)) {
      toast.info(i18n.t('remoteProgress.canceledToast'));
      await refresh(path);
      return;
    }
    toastGitError(String(error), {
      repoPath: path,
      onPull: () => void runRemoteAction(path, 'pull'),
      onStashAndPull: () => void stashAndPull(path),
    });
  } finally {
    setBusy(path, undefined);
  }
}

export async function runRemoteAction(
  path: string,
  op: RemoteAction,
  { withPushOptions = false }: { withPushOptions?: boolean } = {},
): Promise<void> {
  if (useRepoActions.getState().busy[path]) return;
  if (op !== 'push') return execute(op, path, PLAIN_PUSH);

  let remote: string | null = null;
  try {
    const remotes = await invoke<GitRemote[]>('list_git_remotes', { path });
    if (remotes.length === 0) {
      useRepoActions.getState().openDialog('createRemote', path);
      return;
    }
    if (remotes.length > 1) {
      const chosen = useRepoActions.getState().pushRemote[path];
      remote = chosen && remotes.some(r => r.name === chosen) ? chosen : await defaultPushRemote(path, remotes);
    }
  } catch {
    remote = useRepoActions.getState().pushRemote[path] ?? null;
  }
  if (useRepoStore.getState().hasUpstream[path] === false) {
    useRepoActions.getState().openDialog('pushUpstream', path);
    return;
  }
  return execute('push', path, { remote, withOptions: withPushOptions });
}

export async function pushWhenIdle(path: string): Promise<void> {
  if (useRepoActions.getState().busy[path]) {
    await new Promise<void>((resolve) => {
      const stop = useRepoActions.subscribe((state) => {
        if (state.busy[path]) return;
        stop();
        resolve();
      });
    });
  }
  return runRemoteAction(path, 'push');
}

export async function revealRepoFolder(path: string) {
  try {
    await invoke('reveal_repo_folder', { path });
  } catch (error) {
    toastError(String(error));
  }
}

export async function openRepoInTerminal(path: string) {
  try {
    await invoke('open_repo_terminal', {
      path,
      useGitBash: useWorkspacePrefs.getState().repoTerminalKind === 'git_bash',
    });
  } catch (error) {
    toastError(String(error));
  }
}

export async function openRepoInIde(path: string) {
  const ideLaunch = useWorkspacePrefs.getState().ideLaunchCommand.trim();
  if (!ideLaunch) {
    toastError(i18n.t('toolbar.noIdeCommand'));
    return;
  }
  try {
    await invoke('open_repo_in_ide', { path, ideLaunch });
  } catch (error) {
    toastError(String(error));
  }
}
