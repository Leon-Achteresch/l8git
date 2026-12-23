import { QueryClient, type FetchQueryOptions } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const request = vi.fn();
const hooks = vi.hoisted(() => ({
  client: undefined as unknown,
  queries: [] as unknown[],
  effects: [] as (() => unknown)[],
}));

vi.mock('react', async (load) => ({
  ...(await load<typeof import('react')>()),
  useCallback: (callback: unknown) => callback,
  useEffect: (effect: () => void) => void hooks.effects.push(effect),
}));
vi.mock('@tanstack/react-query', async (load) => ({
  ...(await load<typeof import('@tanstack/react-query')>()),
  useQueryClient: () => hooks.client,
  useQuery: (options: unknown) => {
    hooks.queries.push(options);
    return { data: undefined, dataUpdatedAt: 0 };
  },
}));

vi.mock('~/lib/connections', () => ({
  getClient: () => ({ request }),
  requireClient: () => ({ request }),
  subscribeHostEvent: () => () => undefined,
  useConnections: () => undefined,
}));
vi.mock('~/lib/repo/registry', () => ({ useRepoRegistry: () => undefined }));

import { changeCountKey, changeCountQuery, repoStatusKey, useChangeCount } from './queries';
import type { RepoFullStatus } from './types';

const HOST = 'host-a';
const REPO = '/repos/app';

function fullStatus(files: number): RepoFullStatus {
  return {
    entries: Array.from({ length: files }, (_, index) => ({
      path: `file-${index}.ts`,
      index_status: ' ',
      worktree_status: 'M',
      staged: false,
      unstaged: true,
      untracked: false,
      additions_staged: 0,
      deletions_staged: 0,
      additions_unstaged: 1,
      deletions_unstaged: 0,
      binary: false,
      embedded_repo: false,
    })),
    upstream_sync: { ahead: 0, behind: 0 },
    has_upstream: true,
  };
}

let client: QueryClient;
const load = () => client.fetchQuery({ ...changeCountQuery(client, HOST, REPO), retry: false });

beforeEach(() => {
  request.mockReset();
  client = new QueryClient();
  hooks.client = client;
});

afterEach(() => client.clear());

describe('changeCountQuery', () => {
  it('asks the host for the number only', async () => {
    request.mockResolvedValue(812);
    expect(await load()).toBe(812);
    expect(request.mock.calls).toEqual([['repo_full_status', { path: REPO, view: 'count' }]]);
    expect(client.getQueryData(repoStatusKey(HOST, REPO))).toBeUndefined();
  });

  it('keeps zero as a real answer', async () => {
    request.mockResolvedValue(0);
    expect(await load()).toBe(0);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it('uses and keeps the full reply of a host that does not know the count', async () => {
    const status = fullStatus(3);
    request.mockResolvedValue(status);
    expect(await load()).toBe(3);
    expect(request).toHaveBeenCalledTimes(1);
    expect(client.getQueryData(repoStatusKey(HOST, REPO))).toEqual(status);
  });

  it('does not let a superseded reply replace a newer file list', async () => {
    const newer = fullStatus(5);
    let answer: (status: RepoFullStatus) => void = () => undefined;
    request.mockReturnValue(new Promise((resolve) => (answer = resolve)));
    const pending = load().catch(() => undefined);
    await client.cancelQueries({ queryKey: changeCountKey(HOST, REPO) });
    client.setQueryData(repoStatusKey(HOST, REPO), newer);
    answer(fullStatus(1));
    await pending;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(client.getQueryData(repoStatusKey(HOST, REPO))).toEqual(newer);
  });

  it('reads a fresh file list instead of asking again', async () => {
    client.setQueryData(repoStatusKey(HOST, REPO), fullStatus(4));
    expect(await load()).toBe(4);
    expect(request).not.toHaveBeenCalled();
  });

  it('asks the host once the file list is outdated', async () => {
    request.mockResolvedValue(9);
    client.setQueryData(repoStatusKey(HOST, REPO), fullStatus(4), { updatedAt: Date.now() - 6_000 });
    expect(await load()).toBe(9);

    client.setQueryData(repoStatusKey(HOST, REPO), fullStatus(4));
    await client.invalidateQueries({ queryKey: repoStatusKey(HOST, REPO) });
    expect(await load()).toBe(9);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('is refreshed together with the file list after a mutation', async () => {
    request.mockResolvedValue(2);
    await load();
    await client.invalidateQueries({ queryKey: repoStatusKey(HOST, REPO) });
    expect(client.getQueryState(changeCountKey(HOST, REPO))?.isInvalidated).toBe(true);
  });

  it('reports host errors', async () => {
    request.mockRejectedValue(new Error('not a git repository'));
    await expect(load()).rejects.toThrow('not a git repository');
  });
});

function ChangesStat(statusOpen: boolean) {
  hooks.queries.length = 0;
  hooks.effects.length = 0;
  useChangeCount(HOST, REPO, true, statusOpen);
  const [status, count] = hooks.queries as FetchQueryOptions[];
  return { status, count, cleanup: hooks.effects[0]() as (() => void) | undefined };
}

describe('useChangeCount', () => {
  it('drops a file list that is still loading when the status tab closes', async () => {
    let answer: (status: RepoFullStatus) => void = () => undefined;
    request.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
    const open = ChangesStat(true);
    const loading = client.fetchQuery(open.status).catch(() => undefined);

    open.cleanup?.();
    request.mockResolvedValue(7);
    expect(await client.fetchQuery(ChangesStat(false).count)).toBe(7);

    answer(fullStatus(3));
    await loading;
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(client.getQueryData(repoStatusKey(HOST, REPO))).toBeUndefined();
    expect(client.getQueryData(changeCountKey(HOST, REPO))).toBe(7);
  });

  it('has nothing to cancel while another tab is open', () => {
    expect(ChangesStat(false).cleanup).toBeUndefined();
  });
});
