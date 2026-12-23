import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import * as React from 'react';

import { getClient, requireClient } from '~/lib/connections';
import {
  hostQueryKey,
  loadTagged,
  taggedData,
  useHostInvoke,
  type HostInvoke,
} from '~/lib/query';
import { useRepoRegistry } from '~/lib/repo/registry';
import {
  expandStatus,
  type CompactStatus,
  type FileDiffResponse,
  type GitRemoteRow,
  type HeadCommit,
  type RepoFullStatus,
  type RepoHead,
  type RepoOverview,
  type StatusEntry,
} from '~/lib/repo/types';

const HOST_REPOS_COMMAND = 'host_repos';
const STATUS_STALE_MS = 5_000;

export function repoPathsKey(hostId: string) {
  return hostQueryKey(hostId, null, 'repo-paths');
}

export function repoOverviewsKey(hostId: string, paths: readonly string[]) {
  return hostQueryKey(hostId, null, 'repo-overviews', paths.join('\0'));
}

export function repoStatusKey(hostId: string, repoPath: string) {
  return hostQueryKey(hostId, repoPath, 'status');
}

export function changeCountKey(hostId: string, repoPath: string) {
  return hostQueryKey(hostId, repoPath, 'status', 'count');
}

export function repoSummaryKey(hostId: string, repoPath: string) {
  return hostQueryKey(hostId, repoPath, 'summary');
}

export function fileDiffKey(hostId: string, repoPath: string, file: string, untracked: boolean) {
  return hostQueryKey(hostId, repoPath, 'file-diff', file, untracked);
}

export function stagedDiffKey(hostId: string, repoPath: string) {
  return hostQueryKey(hostId, repoPath, 'staged-diff');
}

export function remotesKey(hostId: string, repoPath: string) {
  return hostQueryKey(hostId, repoPath, 'remotes');
}

export function headCommitKey(hostId: string, repoPath: string) {
  return hostQueryKey(hostId, repoPath, 'head-commit');
}

export function useHeadCommit(
  hostId: string,
  repoPath: string,
  enabled: boolean
): UseQueryResult<HeadCommit | null> {
  const invoke = useHostInvoke(hostId);

  return useQuery({
    queryKey: headCommitKey(hostId, repoPath),
    enabled: enabled && Boolean(hostId && repoPath),
    staleTime: 15_000,
    queryFn: async () => {
      const rows = await invoke<HeadCommit[]>('repo_log_page', {
        path: repoPath,
        skip: 0,
        limit: 1,
        hideT3Checkpoints: false,
      });
      return rows[0] ?? null;
    },
  });
}

export function useHostRepoPathsQuery(
  hostId: string,
  enabled: boolean,
  fallback: readonly string[]
): UseQueryResult<string[]> {
  const invoke = useHostInvoke(hostId);
  const mergePaths = useRepoRegistry((state) => state.mergePaths);
  const fallbackKey = fallback.join('\0');

  return useQuery({
    queryKey: [...repoPathsKey(hostId), fallbackKey],
    enabled,
    retry: false,
    staleTime: 30_000,
    queryFn: async () => {
      const discovered = await invoke<string[]>(HOST_REPOS_COMMAND).catch(() => null);
      if (Array.isArray(discovered) && discovered.length > 0) {
        mergePaths(hostId, discovered);
        return [...new Set([...discovered, ...fallback])].sort();
      }
      return [...fallback];
    },
  });
}

export function useRepoOverviews(
  hostId: string,
  paths: readonly string[],
  enabled: boolean
): UseQueryResult<RepoOverview[]> {
  const invoke = useHostInvoke(hostId);
  const pathList = React.useMemo(() => [...paths], [paths]);

  return useQuery({
    queryKey: repoOverviewsKey(hostId, paths),
    enabled: enabled && pathList.length > 0,
    staleTime: 20_000,
    queryFn: () => invoke<RepoOverview[]>('repos_overview', { paths: pathList }),
  });
}

export function useRepoSummary(
  hostId: string,
  repoPath: string,
  enabled: boolean
): UseQueryResult<RepoHead | null> {
  const invoke = useHostInvoke(hostId);

  return useQuery({
    queryKey: repoSummaryKey(hostId, repoPath),
    enabled: enabled && Boolean(hostId && repoPath),
    staleTime: 20_000,
    queryFn: async () => {
      const rows = await invoke<RepoHead[]>('repos_overview', { paths: [repoPath], view: 'head' });
      return rows[0] ?? null;
    },
  });
}

function repoStatusQuery(invoke: HostInvoke, hostId: string, repoPath: string) {
  return {
    queryKey: repoStatusKey(hostId, repoPath),
    staleTime: STATUS_STALE_MS,
    queryFn: () =>
      invoke<RepoFullStatus | CompactStatus>('repo_full_status', {
        path: repoPath,
        view: 'compact',
      }).then(expandStatus),
  };
}

export function useRepoStatus(
  hostId: string,
  repoPath: string,
  enabled: boolean
): UseQueryResult<RepoFullStatus> {
  const invoke = useHostInvoke(hostId);

  return useQuery({
    ...repoStatusQuery(invoke, hostId, repoPath),
    enabled: enabled && Boolean(hostId && repoPath),
  });
}

export function changeCountQuery(queryClient: QueryClient, hostId: string, repoPath: string) {
  const statusKey = repoStatusKey(hostId, repoPath);
  return {
    queryKey: changeCountKey(hostId, repoPath),
    staleTime: STATUS_STALE_MS,
    queryFn: async ({ signal }: { signal: AbortSignal }) => {
      const cached = queryClient.getQueryState<RepoFullStatus>(statusKey);
      if (
        cached?.data &&
        !cached.isInvalidated &&
        Date.now() - cached.dataUpdatedAt < STATUS_STALE_MS
      ) {
        return cached.data.entries.length;
      }
      const reply = await requireClient(hostId).request<number | RepoFullStatus>(
        'repo_full_status',
        { path: repoPath, view: 'count' }
      );
      if (typeof reply === 'number') {
        return reply;
      }
      if (!signal.aborted) {
        queryClient.setQueryData(statusKey, reply);
      }
      return reply.entries.length;
    },
  };
}

const entryCount = (status: RepoFullStatus) => status.entries.length;

export function useChangeCount(
  hostId: string,
  repoPath: string,
  enabled: boolean,
  statusOpen: boolean
): number {
  const invoke = useHostInvoke(hostId);
  const queryClient = useQueryClient();
  const ready = enabled && Boolean(hostId && repoPath);
  const status = useQuery({
    ...repoStatusQuery(invoke, hostId, repoPath),
    enabled: ready && statusOpen,
    select: entryCount,
  });
  React.useEffect(() => {
    if (!statusOpen) return;
    return () => {
      void queryClient.cancelQueries({ queryKey: repoStatusKey(hostId, repoPath), exact: true });
    };
  }, [hostId, queryClient, repoPath, statusOpen]);
  const count = useQuery({
    ...changeCountQuery(queryClient, hostId, repoPath),
    enabled: ready && !statusOpen,
  });
  return (count.dataUpdatedAt > status.dataUpdatedAt ? count.data : status.data) ?? 0;
}

export function useFileDiff(
  hostId: string,
  repoPath: string,
  file: string,
  untracked: boolean,
  enabled: boolean
): UseQueryResult<FileDiffResponse> {
  const invoke = useHostInvoke(hostId);

  return useQuery({
    queryKey: fileDiffKey(hostId, repoPath, file, untracked),
    enabled: enabled && Boolean(hostId && repoPath && file),
    staleTime: 5_000,
    queryFn: (context) =>
      loadTagged<FileDiffResponse>(invoke, context, 'repo_file_diff', {
        path: repoPath,
        file,
        untracked,
      }),
    select: taggedData,
  });
}

export function useStagedDiff(
  hostId: string,
  repoPath: string,
  enabled: boolean
): UseQueryResult<string> {
  const invoke = useHostInvoke(hostId);

  return useQuery({
    queryKey: stagedDiffKey(hostId, repoPath),
    enabled: enabled && Boolean(hostId && repoPath),
    staleTime: 5_000,
    queryFn: (context) =>
      loadTagged<string>(invoke, context, 'repo_staged_diff', { path: repoPath }),
    select: taggedData,
  });
}

export function useRepoRemotes(
  hostId: string,
  repoPath: string,
  enabled: boolean
): UseQueryResult<GitRemoteRow[]> {
  const invoke = useHostInvoke(hostId);

  return useQuery({
    queryKey: remotesKey(hostId, repoPath),
    enabled: enabled && Boolean(hostId && repoPath),
    staleTime: 5 * 60_000,
    queryFn: () => invoke<GitRemoteRow[]>('list_git_remotes', { path: repoPath }),
  });
}

function patchEntries(
  queryClient: QueryClient,
  hostId: string,
  repoPath: string,
  map: (entries: StatusEntry[]) => StatusEntry[]
): RepoFullStatus | undefined {
  const key = repoStatusKey(hostId, repoPath);
  const previous = queryClient.getQueryData<RepoFullStatus>(key);
  if (!previous) {
    return undefined;
  }
  queryClient.setQueryData<RepoFullStatus>(key, {
    ...previous,
    entries: map(previous.entries),
  });
  return previous;
}

function stageEntry(entry: StatusEntry): StatusEntry {
  return {
    ...entry,
    staged: true,
    unstaged: false,
    untracked: false,
    index_status: entry.untracked ? 'A' : entry.worktree_status.trim() || entry.index_status || 'M',
    worktree_status: ' ',
    additions_staged: entry.additions_staged + entry.additions_unstaged,
    deletions_staged: entry.deletions_staged + entry.deletions_unstaged,
    additions_unstaged: 0,
    deletions_unstaged: 0,
  };
}

function unstageEntry(entry: StatusEntry): StatusEntry {
  const wasAdded = entry.index_status.trim() === 'A';
  return {
    ...entry,
    staged: false,
    unstaged: !wasAdded,
    untracked: wasAdded,
    worktree_status: wasAdded ? '?' : entry.index_status.trim() || 'M',
    index_status: wasAdded ? '?' : ' ',
    additions_unstaged: entry.additions_unstaged + entry.additions_staged,
    deletions_unstaged: entry.deletions_unstaged + entry.deletions_staged,
    additions_staged: 0,
    deletions_staged: 0,
  };
}

export type RepoMutationContext = { previous?: RepoFullStatus };

export function useStageFiles(hostId: string, repoPath: string) {
  const invoke = useHostInvoke(hostId);
  const queryClient = useQueryClient();

  return useMutation<void, Error, string[], RepoMutationContext>({
    mutationFn: (files) => invoke<void>('stage_files', { path: repoPath, files }),
    onMutate: (files) => {
      const set = new Set(files);
      const previous = patchEntries(queryClient, hostId, repoPath, (entries) =>
        entries.map((entry) => (set.has(entry.path) ? stageEntry(entry) : entry))
      );
      return { previous };
    },
    onError: (_error, _files, context) => {
      if (context?.previous) {
        queryClient.setQueryData(repoStatusKey(hostId, repoPath), context.previous);
      }
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: repoStatusKey(hostId, repoPath) });
      void queryClient.invalidateQueries({ queryKey: stagedDiffKey(hostId, repoPath) });
    },
  });
}

export function useUnstageFiles(hostId: string, repoPath: string) {
  const invoke = useHostInvoke(hostId);
  const queryClient = useQueryClient();

  return useMutation<void, Error, string[], RepoMutationContext>({
    mutationFn: (files) => invoke<void>('unstage_files', { path: repoPath, files }),
    onMutate: (files) => {
      const set = new Set(files);
      const previous = patchEntries(queryClient, hostId, repoPath, (entries) =>
        entries.map((entry) => (set.has(entry.path) ? unstageEntry(entry) : entry))
      );
      return { previous };
    },
    onError: (_error, _files, context) => {
      if (context?.previous) {
        queryClient.setQueryData(repoStatusKey(hostId, repoPath), context.previous);
      }
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: repoStatusKey(hostId, repoPath) });
      void queryClient.invalidateQueries({ queryKey: stagedDiffKey(hostId, repoPath) });
    },
  });
}

export type DiscardInput = {
  files: string[];
  worktreeOnly: boolean;
};

export function useDiscardFiles(hostId: string, repoPath: string) {
  const invoke = useHostInvoke(hostId);
  const queryClient = useQueryClient();

  return useMutation<void, Error, DiscardInput, RepoMutationContext>({
    mutationFn: ({ files, worktreeOnly }) => {
      const entries =
        queryClient.getQueryData<RepoFullStatus>(repoStatusKey(hostId, repoPath))?.entries ?? [];
      const byPath = new Map(entries.map((entry) => [entry.path, entry.untracked]));
      const untracked = files.map((file) => byPath.get(file) ?? false);
      const command = worktreeOnly ? 'git_discard_worktree_changes' : 'git_discard_files';
      return invoke<void>(command, { path: repoPath, files, untracked });
    },
    onMutate: ({ files, worktreeOnly }) => {
      const set = new Set(files);
      const previous = patchEntries(queryClient, hostId, repoPath, (entries) =>
        entries.flatMap((entry) => {
          if (!set.has(entry.path)) {
            return [entry];
          }
          if (worktreeOnly && entry.staged && !entry.untracked) {
            return [
              {
                ...entry,
                unstaged: false,
                worktree_status: ' ',
                additions_unstaged: 0,
                deletions_unstaged: 0,
              },
            ];
          }
          return [];
        })
      );
      return { previous };
    },
    onError: (_error, _input, context) => {
      if (context?.previous) {
        queryClient.setQueryData(repoStatusKey(hostId, repoPath), context.previous);
      }
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: repoStatusKey(hostId, repoPath) });
      void queryClient.invalidateQueries({ queryKey: stagedDiffKey(hostId, repoPath) });
    },
  });
}

export type CommitInput = {
  message: string;
  amend: boolean;
};

export function useCommitChanges(hostId: string, repoPath: string) {
  const invoke = useHostInvoke(hostId);
  const queryClient = useQueryClient();

  return useMutation<void, Error, CommitInput, RepoMutationContext>({
    mutationFn: ({ message, amend }) =>
      amend
        ? invoke<void>('commit_amend', { path: repoPath, message })
        : invoke<void>('commit_changes', { path: repoPath, message, sign: null }),
    onMutate: ({ amend }) => {
      if (amend) {
        return {};
      }
      const previous = patchEntries(queryClient, hostId, repoPath, (entries) =>
        entries.filter((entry) => !entry.staged || entry.unstaged || entry.untracked)
      );
      return { previous };
    },
    onError: (_error, _input, context) => {
      if (context?.previous) {
        queryClient.setQueryData(repoStatusKey(hostId, repoPath), context.previous);
      }
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: [hostId, repoPath] });
    },
  });
}

export function useRepoWatcher(hostId: string, repoPath: string, enabled: boolean): void {
  React.useEffect(() => {
    if (!enabled || !hostId || !repoPath) {
      return;
    }
    const client = getClient(hostId);
    if (!client) {
      return;
    }
    void client.request('watch_repo', { path: repoPath }).catch(() => undefined);
    return () => {
      void getClient(hostId)
        ?.request('unwatch_repo', { path: repoPath })
        .catch(() => undefined);
    };
  }, [enabled, hostId, repoPath]);
}
