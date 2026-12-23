import { QueryClient, useQueryClient, type QueryFunctionContext } from '@tanstack/react-query';
import * as React from 'react';

import { getClient, subscribeHostEvent, useConnections } from './connections';
import type { RequestOptions } from './protocol/client';

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 15_000,
        gcTime: 5 * 60_000,
        retry: 1,
        refetchOnWindowFocus: false,
        refetchOnReconnect: true,
        networkMode: 'always',
      },
      mutations: {
        retry: 0,
        networkMode: 'always',
      },
    },
  });
}

export type HostQueryKey = readonly unknown[];

export function hostQueryKey(
  hostId: string,
  repoPath: string | null,
  domain: string,
  ...rest: unknown[]
): HostQueryKey {
  return [hostId, repoPath, domain, ...rest] as const;
}

export function hostScopeKey(hostId: string, repoPath?: string | null): HostQueryKey {
  return repoPath ? ([hostId, repoPath] as const) : ([hostId] as const);
}

export type HostInvoke = <T>(
  cmd: string,
  args?: Record<string, unknown>,
  options?: RequestOptions
) => Promise<T>;

export type Tagged<T> = { tag?: string; data: T };

export const taggedData = <T>(loaded: Tagged<T>): T => loaded.data;

function fillKnownRows<T>(data: T, previous: T): T {
  if (!Array.isArray(data) || !Array.isArray(previous)) {
    return data;
  }
  return data.map((row) => (typeof row === 'number' ? previous[row] : row)) as T;
}

export async function loadTagged<T extends object | string>(
  invoke: HostInvoke,
  { client, queryKey }: Pick<QueryFunctionContext, 'client' | 'queryKey'>,
  cmd: string,
  args: Record<string, unknown>
): Promise<Tagged<T>> {
  const previous = client.getQueryData<Tagged<T>>(queryKey);
  const reply = await invoke<unknown>(cmd, {
    ...args,
    view: 'compact',
    known: previous?.tag ?? '',
  });
  if (!reply || typeof reply !== 'object' || !('tag' in reply)) {
    return { data: reply as T };
  }
  const { tag, data } = reply as Tagged<T>;
  if (!previous) {
    return { tag, data };
  }
  return data === undefined ? previous : { tag, data: fillKnownRows(data, previous.data) };
}

export function useHostInvoke(hostId: string | null | undefined): HostInvoke {
  return React.useCallback<HostInvoke>(
    (cmd, args = {}, options) => {
      if (!hostId) {
        return Promise.reject(new Error('no host selected'));
      }
      const client = getClient(hostId);
      if (!client) {
        return Promise.reject(new Error(`host ${hostId} is not connected`));
      }
      return client.request(cmd, args, options);
    },
    [hostId]
  );
}

export function useActiveHostInvoke(): HostInvoke {
  const activeHostId = useConnections((state) => state.activeHostId);
  return useHostInvoke(activeHostId);
}

export function repoPathOf(payload: unknown): string | null {
  if (typeof payload === 'string') {
    return payload;
  }
  if (payload && typeof payload === 'object') {
    const value = (payload as { repoPath?: unknown }).repoPath;
    if (typeof value === 'string') {
      return value;
    }
  }
  return null;
}

const WORKTREE_DOMAINS = [
  'status',
  'file-diff',
  'staged-diff',
  'agent-review',
] as const;

const GIT_DOMAINS = [
  ...WORKTREE_DOMAINS,
  'summary',
  'overview',
  'history',
  'branches',
  'stash',
  'head-commit',
  'remotes',
] as const;

export const REPO_EVENT_BATCH_MS = 50;

export function wireHostInvalidation(queryClient: QueryClient, hostId: string): () => void {
  const pending = new Map<string | null, Set<unknown>>();
  let timer: ReturnType<typeof setTimeout> | null = null;

  const flush = () => {
    timer = null;
    for (const [repoPath, domains] of pending) {
      void queryClient.invalidateQueries({
        queryKey: hostScopeKey(hostId, repoPath),
        predicate: (query) => domains.has(query.queryKey[2]),
      });
    }
    pending.clear();
  };

  const schedule = (payload: unknown, domains: readonly string[]) => {
    const repoPath = repoPathOf(payload);
    pending.set(repoPath, new Set([...(pending.get(repoPath) ?? []), ...domains]));
    timer ??= setTimeout(flush, REPO_EVENT_BATCH_MS);
  };

  const offs = [
    subscribeHostEvent(hostId, 'repo-changed', (payload) => schedule(payload, WORKTREE_DOMAINS)),
    subscribeHostEvent(hostId, 'repo-git-changed', (payload) => schedule(payload, GIT_DOMAINS)),
    subscribeHostEvent(hostId, 'git-progress-done', (payload) => {
      void queryClient.invalidateQueries({ queryKey: hostScopeKey(hostId, repoPathOf(payload)) });
    }),
  ];
  return () => {
    if (timer) {
      clearTimeout(timer);
    }
    for (const off of offs) {
      off();
    }
  };
}

export function useHostInvalidationBridge(): void {
  const queryClient = useQueryClient();
  const hostIds = useConnections((state) => state.hosts.map((host) => host.hostId).join('\0'));

  React.useEffect(() => {
    const ids = hostIds.length > 0 ? hostIds.split('\0') : [];
    const offs = ids.map((hostId) => wireHostInvalidation(queryClient, hostId));
    return () => {
      for (const off of offs) {
        off();
      }
    };
  }, [hostIds, queryClient]);
}
