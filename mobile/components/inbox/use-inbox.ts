import { useQueries, useQueryClient } from '@tanstack/react-query';
import * as React from 'react';

import { getClient, useOnlineHostIds } from '~/lib/connections';
import {
  useViewerIdentityHydration,
  viewerLoginForHost,
} from '~/lib/inbox-identity';
import {
  buildInboxSections,
  emptyInboxSections,
  inboxBadgeCount,
  normalizeHost,
  type InboxProviderCapabilities,
  type InboxPullRequest,
  type InboxRepoError,
  type InboxRepoInput,
  type InboxSections,
  type InboxWorkflowRun,
} from '~/lib/inbox';
import { hostQueryKey } from '~/lib/query';
import { usePendingApprovalCount, usePendingApprovals } from '~/lib/agents/approvals';
import type { NativeAgentProvider } from '~/lib/agents/stores';
import { useRepoRegistry, useRepoRegistryHydration } from '~/lib/repo/registry';

export const INBOX_DOMAIN = 'inbox';
export const INBOX_STALE_MS = 60_000;
export const INBOX_REFETCH_MS = 120_000;

export type InboxAgentItem = {
  key: string;
  hostId: string;
  path: string;
  repoName: string;
  title: string;
  provider: NativeAgentProvider;
  threadId: string;
  branch: string | null;
  pendingRequests: number;
  updatedAt: string;
};

type InboxRepoBase = Omit<InboxRepoInput, 'viewerLogin'>;

type RepoInboxPayload = {
  input: InboxRepoBase | null;
  providerHost: string | null;
  error: InboxRepoError | null;
};

async function loadRepoInbox(
  hostId: string,
  path: string,
  repoName: string
): Promise<RepoInboxPayload> {
  const client = getClient(hostId);
  if (!client) {
    throw new Error('host is offline');
  }

  let caps: InboxProviderCapabilities;
  try {
    caps = await client.request<InboxProviderCapabilities>('pr_provider_capabilities', { path });
  } catch {
    return { input: null, providerHost: null, error: null };
  }

  const providerHost = normalizeHost(caps.host) || null;

  const [prsResult, defaultBranchResult, runsResult] = await Promise.all([
    client.request<InboxPullRequest[]>('pr_list', { path }).then(
      (value) => ({ ok: true as const, value }),
      (cause) => ({ ok: false as const, cause })
    ),
    client.request<string | null>('pr_default_branch', { path }).catch(() => null),
    caps.can_workflows
      ? client.request<InboxWorkflowRun[]>('list_workflow_runs', { path }).catch(() => [])
      : Promise.resolve<InboxWorkflowRun[]>([]),
  ]);

  let prs: InboxPullRequest[] = [];
  let error: InboxRepoError | null = null;
  if (prsResult.ok) {
    prs = prsResult.value;
  } else {
    error = {
      hostId,
      path,
      repoName,
      message:
        prsResult.cause instanceof Error ? prsResult.cause.message : String(prsResult.cause),
    };
  }

  const defaultBranch = defaultBranchResult;
  const runs = runsResult;

  if (error && prs.length === 0 && runs.length === 0) {
    return { input: null, providerHost, error };
  }

  return {
    input: { hostId, path, repoName, prs, runs, defaultBranch },
    providerHost,
    error,
  };
}

export type InboxState = {
  sections: InboxSections;
  agents: InboxAgentItem[];
  errors: InboxRepoError[];
  loading: boolean;
  fetching: boolean;
  failed: boolean;
  repoCount: number;
  hostCount: number;
  badgeCount: number;
  totalCount: number;
  providerHosts: string[];
  unidentifiedHosts: string[];
};

export function usePendingAgentApprovals(): InboxAgentItem[] {
  const approvals = usePendingApprovals();
  return React.useMemo(
    () =>
      approvals.map((approval) => ({
        key: approval.key,
        hostId: approval.hostId,
        path: approval.path,
        repoName: approval.repoName,
        title: approval.threadTitle,
        provider: approval.provider,
        threadId: approval.threadId,
        branch: null,
        pendingRequests: 1,
        updatedAt: '',
      })),
    [approvals]
  );
}

export type InboxRepoTarget = {
  hostId: string;
  path: string;
  name: string;
};

export function repoNameFromPath(path: string): string {
  return path.split(/[\\/]/u).filter(Boolean).pop() ?? path;
}

export function useInboxRepos(): InboxRepoTarget[] {
  useRepoRegistryHydration();
  const hostIds = useOnlineHostIds();
  const pathsByHost = useRepoRegistry((state) => state.pathsByHost);

  return React.useMemo(
    () =>
      hostIds.flatMap((hostId) =>
        (pathsByHost[hostId] ?? []).map((path) => ({
          hostId,
          path,
          name: repoNameFromPath(path),
        }))
      ),
    [hostIds, pathsByHost]
  );
}

const inboxQuery = (repo: InboxRepoTarget) => ({
  queryKey: hostQueryKey(repo.hostId, repo.path, INBOX_DOMAIN),
  queryFn: () => loadRepoInbox(repo.hostId, repo.path, repo.name),
  staleTime: INBOX_STALE_MS,
  refetchInterval: INBOX_REFETCH_MS,
  retry: 1,
});

export function useInbox(): InboxState & { refresh: () => Promise<void> } {
  const logins = useViewerIdentityHydration();
  const repos = useInboxRepos();
  const agents = usePendingAgentApprovals();
  const queryClient = useQueryClient();

  const queried = useQueries({
    queries: repos.map(inboxQuery),
    combine: (results) => {
      const inputs: InboxRepoInput[] = [];
      const errors: InboxRepoError[] = [];
      const providerHosts = new Set<string>();
      const unidentifiedHosts = new Set<string>();
      let failed = false;

      results.forEach((result, index) => {
        const providerHost = result.data?.providerHost ?? null;
        if (providerHost) {
          providerHosts.add(providerHost);
        }
        if (result.data?.input) {
          const viewerLogin = viewerLoginForHost(logins, providerHost);
          if (!viewerLogin && providerHost) {
            unidentifiedHosts.add(providerHost);
          }
          inputs.push({ ...result.data.input, viewerLogin });
        }
        if (result.data?.error) {
          errors.push(result.data.error);
        }
        if (result.error) {
          failed = true;
          const repo = repos[index];
          errors.push({
            hostId: repo.hostId,
            path: repo.path,
            repoName: repo.name,
            message: result.error instanceof Error ? result.error.message : String(result.error),
          });
        }
      });

      const sections = inputs.length > 0 ? buildInboxSections(inputs) : emptyInboxSections();

      return {
        sections,
        errors,
        loading: results.some((result) => result.isPending),
        fetching: results.some((result) => result.isFetching),
        failed,
        repoCount: repos.length,
        hostCount: new Set(repos.map((repo) => repo.hostId)).size,
        providerHosts: [...providerHosts].sort(),
        unidentifiedHosts: [...unidentifiedHosts].sort(),
      };
    },
  });

  const badgeCount = inboxBadgeCount(queried.sections, agents.length);
  const state: InboxState = {
    ...queried,
    agents,
    badgeCount,
    totalCount: queried.sections.myPrs.length + badgeCount,
  };

  const refresh = React.useCallback(async () => {
    await queryClient.refetchQueries({
      predicate: (query) => query.queryKey[2] === INBOX_DOMAIN,
    });
  }, [queryClient]);

  return { ...state, refresh };
}

export function useInboxBadgeCount(): number {
  const logins = useViewerIdentityHydration();
  const repos = useInboxRepos();
  const approvals = usePendingApprovalCount();

  const inboxCount = useQueries({
    queries: repos.map(inboxQuery),
    combine: (results) => {
      const inputs = results.flatMap(({ data }) =>
        data?.input
          ? [{ ...data.input, viewerLogin: viewerLoginForHost(logins, data.providerHost) }]
          : []
      );
      return inboxBadgeCount(buildInboxSections(inputs), 0);
    },
  });

  return inboxCount + approvals;
}
