import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const request = vi.fn();
const listeners = new Map<string, (payload: unknown) => void>();

vi.mock('~/lib/connections', () => ({
  getClient: () => ({ request }),
  requireClient: () => ({ request }),
  subscribeHostEvent: (_host: string, event: string, listener: (payload: unknown) => void) => {
    listeners.set(event, listener);
    return () => listeners.delete(event);
  },
  useConnections: () => undefined,
}));
vi.mock('~/lib/repo/registry', () => ({
  useRepoRegistry: () => undefined,
  useRepoRegistryHydration: () => undefined,
}));

import { hostQueryKey } from '~/lib/query';

import {
  OVERVIEW_DOMAIN,
  openPullRequestCount,
  wireOverviewRefresh,
  type RepoOverview,
} from './queries';

const HOST = 'host-a';
const PATHS = ['/a', '/b', '/c'];
const KEY = hostQueryKey(HOST, null, OVERVIEW_DOMAIN, 'all');

const row = (path: string, dirty = 0) => ({ path, dirty_count: dirty }) as RepoOverview;
const settle = () => vi.advanceTimersByTimeAsync(0);
const rows = () => client.getQueryData<RepoOverview[]>(KEY)?.map((repo) => repo.dirty_count);
const asked = () => request.mock.calls.map(([, args]) => (args as { paths: string[] }).paths);

let client: QueryClient;
let stop: () => void;
let unsubscribe: () => void;

beforeEach(async () => {
  vi.useFakeTimers();
  request.mockReset();
  request.mockImplementation((_cmd: string, { paths }: { paths: string[] }) =>
    Promise.resolve(paths.map((path) => row(path)))
  );
  client = new QueryClient();
  const observer = new QueryObserver(client, {
    queryKey: KEY,
    retry: false,
    queryFn: () => request('repos_overview', { paths: PATHS }) as Promise<RepoOverview[]>,
  });
  unsubscribe = observer.subscribe(() => undefined);
  stop = wireOverviewRefresh(client, HOST);
  await settle();
  request.mockClear();
});

afterEach(() => {
  stop();
  unsubscribe();
  client.clear();
  vi.useRealTimers();
});

describe('wireOverviewRefresh', () => {
  it('loads only the repository that changed', async () => {
    const before = client.getQueryData<RepoOverview[]>(KEY);
    request.mockResolvedValue([row('/b', 4)]);
    listeners.get('repo-changed')?.('/b');
    await settle();
    expect(asked()).toEqual([['/b']]);
    expect(rows()).toEqual([0, 4, 0]);
    expect(client.getQueryData<RepoOverview[]>(KEY)?.[0]).toBe(before?.[0]);
  });

  it('reloads every repository once the list is older than 20 seconds', async () => {
    await vi.advanceTimersByTimeAsync(15_000);
    listeners.get('repo-changed')?.('/b');
    await settle();
    await vi.advanceTimersByTimeAsync(5_000);
    listeners.get('repo-changed')?.('/b');
    await settle();
    expect(asked()).toEqual([['/b'], PATHS]);
  });

  it('reloads the list for unknown repositories and payloads without a path', async () => {
    listeners.get('repo-changed')?.('/elsewhere');
    await settle();
    listeners.get('git-progress-done')?.({ opId: '1' });
    await settle();
    expect(asked()).toEqual([PATHS, PATHS]);
  });

  it('restarts a running full load so it includes the change', async () => {
    void client.invalidateQueries({ queryKey: KEY });
    listeners.get('git-progress-done')?.({ repoPath: '/b' });
    await settle();
    expect(asked()).toEqual([PATHS, PATHS]);
  });

  it('ignores an older reply that arrives after a newer one', async () => {
    const answers: ((repos: RepoOverview[]) => void)[] = [];
    request.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
    listeners.get('repo-changed')?.('/b');
    listeners.get('repo-changed')?.('/b');
    answers[1]([row('/b', 2)]);
    await settle();
    answers[0]([row('/b', 1)]);
    await settle();
    expect(rows()).toEqual([0, 2, 0]);
  });

  it('ignores a single reply that arrives after a newer full load', async () => {
    const answers: ((repos: RepoOverview[]) => void)[] = [];
    request.mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
    listeners.get('repo-changed')?.('/b');
    await vi.advanceTimersByTimeAsync(10);
    listeners.get('repo-changed')?.({});
    answers[1](PATHS.map((path) => row(path, 2)));
    await settle();
    answers[0]([row('/b', 1)]);
    await settle();
    expect(rows()).toEqual([2, 2, 2]);
  });

  it('falls back to the full list when the single load fails or is empty', async () => {
    request.mockRejectedValueOnce(new Error('offline'));
    listeners.get('repo-changed')?.('/b');
    await settle();
    request.mockResolvedValueOnce([]);
    listeners.get('repo-changed')?.('/b');
    await settle();
    expect(asked()).toEqual([['/b'], PATHS, ['/b'], PATHS]);
    expect(rows()).toEqual([0, 0, 0]);
  });
});

it('counts open pull requests from current and older hosts alike', () => {
  const older = ['open', 'OPEN', 'draft', 'merged', 'closed', ''].map((state) => ({ state }));
  expect(openPullRequestCount(older)).toBe(3);
  expect(openPullRequestCount(3)).toBe(3);
  expect(openPullRequestCount(0)).toBe(0);
});
