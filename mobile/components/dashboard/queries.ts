import {
  useQuery,
  useQueries,
  useQueryClient,
  type QueryClient,
  type UseQueryResult,
} from '@tanstack/react-query';
import * as React from 'react';

import type { ActivityBucketRow } from '~/components/dashboard/aggregate';
import { requireClient, subscribeHostEvent } from '~/lib/connections';
import { hostQueryKey, repoPathOf, useHostInvoke } from '~/lib/query';
import { useRepoRegistry, useRepoRegistryHydration } from '~/lib/repo/registry';

export interface RepoOverview {
  path: string;
  name: string;
  branch: string;
  ahead: number;
  behind: number;
  dirty_count: number;
  last_commit_at: number | null;
  commits_last_30d: number[];
  error: string | null;
}

export interface ContributorStat {
  name: string;
  email: string;
  commits: number;
  insertions: number;
  deletions: number;
}

export interface LanguageStat {
  language: string;
  color: string;
  bytes: number;
  percent: number;
}

export interface BranchActivityEntry {
  name: string;
  is_remote: boolean;
  last_commit_at: string;
}

interface PullRequestSummary {
  state: string;
}

export const OVERVIEW_DOMAIN = 'dashboard-overview';
export const ACTIVITY_DOMAIN = 'dashboard-activity';
export const CONTRIBUTORS_DOMAIN = 'dashboard-contributors';
export const LANGUAGES_DOMAIN = 'dashboard-languages';
export const BRANCHES_DOMAIN = 'dashboard-branches';
export const PRS_DOMAIN = 'dashboard-prs';

const OVERVIEW_STALE_MS = 20_000;

export interface HostRepoPaths {
  hostId: string;
  paths: readonly string[];
}

const NO_PATHS: readonly string[] = [];

export function useHostRepoEntries(hostIds: readonly string[]): HostRepoPaths[] {
  useRepoRegistryHydration();
  const pathsByHost = useRepoRegistry((state) => state.pathsByHost);
  return React.useMemo(
    () => hostIds.map((hostId) => ({ hostId, paths: pathsByHost[hostId] ?? NO_PATHS })),
    [hostIds, pathsByHost]
  );
}

export function useHostOverviews(entries: HostRepoPaths[]): UseQueryResult<RepoOverview[]>[] {
  return useQueries({
    queries: entries.map(({ hostId, paths }) => ({
      queryKey: hostQueryKey(hostId, null, OVERVIEW_DOMAIN, paths.join('\0')),
      enabled: paths.length > 0,
      staleTime: OVERVIEW_STALE_MS,
      queryFn: () => requireClient(hostId).request<RepoOverview[]>('repos_overview', { paths }),
    })),
  });
}

export function useActivityBuckets(
  hostId: string,
  repoPath: string | null,
  sinceDays: number
): UseQueryResult<ActivityBucketRow[]> {
  const invoke = useHostInvoke(hostId);
  return useQuery({
    queryKey: hostQueryKey(hostId, repoPath, ACTIVITY_DOMAIN, sinceDays),
    enabled: Boolean(repoPath),
    staleTime: 60_000,
    queryFn: () =>
      invoke<ActivityBucketRow[]>('repo_activity_buckets', {
        path: repoPath,
        sinceDays,
        bucket: 'day',
      }),
  });
}

export function useContributorStats(
  hostId: string,
  repoPath: string | null,
  sinceDays: number
): UseQueryResult<ContributorStat[]> {
  const invoke = useHostInvoke(hostId);
  return useQuery({
    queryKey: hostQueryKey(hostId, repoPath, CONTRIBUTORS_DOMAIN, sinceDays),
    enabled: Boolean(repoPath),
    staleTime: 60_000,
    queryFn: () =>
      invoke<ContributorStat[]>('repo_contributor_stats', {
        path: repoPath,
        sinceDays,
        limit: 32,
      }),
  });
}

export function useLanguageStats(
  hostId: string,
  repoPath: string | null
): UseQueryResult<LanguageStat[]> {
  const invoke = useHostInvoke(hostId);
  return useQuery({
    queryKey: hostQueryKey(hostId, repoPath, LANGUAGES_DOMAIN),
    enabled: Boolean(repoPath),
    staleTime: 5 * 60_000,
    queryFn: () => invoke<LanguageStat[]>('repo_language_stats', { path: repoPath }),
  });
}

export function useBranchActivity(
  hostId: string,
  repoPath: string | null
): UseQueryResult<BranchActivityEntry[]> {
  const invoke = useHostInvoke(hostId);
  return useQuery({
    queryKey: hostQueryKey(hostId, repoPath, BRANCHES_DOMAIN),
    enabled: Boolean(repoPath),
    staleTime: 60_000,
    queryFn: () =>
      invoke<BranchActivityEntry[]>('repo_branch_activity', { path: repoPath, view: 'local' }),
  });
}

export function openPullRequestCount(reply: number | PullRequestSummary[]): number {
  return typeof reply === 'number'
    ? reply
    : reply.filter((pr) => (pr.state ? pr.state.toLowerCase() === 'open' : true)).length;
}

export function useOpenPullRequestCount(
  hostId: string,
  repoPath: string | null
): UseQueryResult<number> {
  const invoke = useHostInvoke(hostId);
  return useQuery({
    queryKey: hostQueryKey(hostId, repoPath, PRS_DOMAIN),
    enabled: Boolean(repoPath),
    staleTime: 2 * 60_000,
    retry: false,
    queryFn: () =>
      invoke<number | PullRequestSummary[]>('pr_list', { path: repoPath, view: 'count' }).then(
        openPullRequestCount
      ),
  });
}

export function wireOverviewRefresh(queryClient: QueryClient, hostId: string): () => void {
  const scope = hostQueryKey(hostId, null, OVERVIEW_DOMAIN);
  const turns = new Map<string, number>();

  const refresh = async (payload: unknown) => {
    const path = repoPathOf(payload);
    const query = queryClient
      .getQueryCache()
      .findAll({ queryKey: scope, type: 'active' })
      .find(({ state }) =>
        (state.data as RepoOverview[] | undefined)?.some((repo) => repo.path === path)
      );
    if (
      path === null ||
      !query ||
      query.state.fetchStatus !== 'idle' ||
      query.isStaleByTime(OVERVIEW_STALE_MS)
    ) {
      await queryClient.invalidateQueries({ queryKey: scope });
      return;
    }
    const turn = (turns.get(path) ?? 0) + 1;
    turns.set(path, turn);
    const loadedAt = query.state.dataUpdatedAt;
    try {
      const [row] = await requireClient(hostId).request<RepoOverview[]>('repos_overview', {
        paths: [path],
      });
      if (!row) {
        throw new Error(`no overview for ${path}`);
      }
      if (turns.get(path) !== turn || query.state.dataUpdatedAt !== loadedAt) {
        return;
      }
      queryClient.setQueryData<RepoOverview[]>(
        query.queryKey,
        (repos) => repos?.map((repo) => (repo.path === path ? row : repo)),
        { updatedAt: loadedAt }
      );
    } catch {
      await queryClient.invalidateQueries({ queryKey: scope });
    }
  };

  const offs = [
    subscribeHostEvent(hostId, 'repo-changed', (payload) => void refresh(payload)),
    subscribeHostEvent(hostId, 'git-progress-done', (payload) => void refresh(payload)),
  ];
  return () => {
    for (const off of offs) {
      off();
    }
  };
}

export function useOverviewInvalidation(hostIds: string[]): void {
  const queryClient = useQueryClient();
  const joined = hostIds.join(' ');

  React.useEffect(() => {
    const ids = joined.length > 0 ? joined.split(' ') : [];
    const offs = ids.map((hostId) => wireOverviewRefresh(queryClient, hostId));
    return () => {
      for (const off of offs) {
        off();
      }
    };
  }, [joined, queryClient]);
}

export function useDashboardRefresh(): () => Promise<void> {
  const queryClient = useQueryClient();
  return React.useCallback(async () => {
    await queryClient.invalidateQueries({
      predicate: (query) => {
        const domain = query.queryKey[2];
        return typeof domain === 'string' && domain.startsWith('dashboard-');
      },
    });
  }, [queryClient]);
}
