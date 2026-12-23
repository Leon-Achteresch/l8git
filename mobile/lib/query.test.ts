import { QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const listeners = new Map<string, Set<(payload: unknown) => void>>();

vi.mock('./connections', () => ({
  getClient: () => null,
  useConnections: () => undefined,
  subscribeHostEvent: (hostId: string, event: string, listener: (payload: unknown) => void) => {
    const key = `${hostId}:${event}`;
    const registered = listeners.get(key) ?? new Set();
    registered.add(listener);
    listeners.set(key, registered);
    return () => registered.delete(listener);
  },
}));

import { hostQueryKey, REPO_EVENT_BATCH_MS, wireHostInvalidation } from './query';

const HOST = 'host-a';
const REPO = '/repos/app';

const KEYS = {
  status: hostQueryKey(HOST, REPO, 'status'),
  changeCount: hostQueryKey(HOST, REPO, 'status', 'count'),
  summary: hostQueryKey(HOST, REPO, 'summary'),
  overview: hostQueryKey(HOST, REPO, 'overview'),
  fileDiff: hostQueryKey(HOST, REPO, 'file-diff', 'a.ts', false),
  stagedDiff: hostQueryKey(HOST, REPO, 'staged-diff'),
  review: hostQueryKey(HOST, REPO, 'agent-review', 'summary', '/base'),
  history: hostQueryKey(HOST, REPO, 'history', 'log'),
  branches: hostQueryKey(HOST, REPO, 'branches', 'upstream'),
  stash: hostQueryKey(HOST, REPO, 'stash', 'list'),
  headCommit: hostQueryKey(HOST, REPO, 'head-commit'),
  remotes: hostQueryKey(HOST, REPO, 'remotes'),
  commit: hostQueryKey(HOST, REPO, 'commit', 'abc', 'inspect'),
  inbox: hostQueryKey(HOST, REPO, 'inbox'),
  pr: hostQueryKey(HOST, REPO, 'pr', 'list'),
  ci: hostQueryKey(HOST, REPO, 'ci', 'runs'),
  otherRepo: hostQueryKey(HOST, '/repos/other', 'status'),
  otherHost: hostQueryKey('host-b', REPO, 'status'),
};

const WORKTREE = ['changeCount', 'fileDiff', 'review', 'stagedDiff', 'status'];
const GIT = [
  ...WORKTREE,
  'branches',
  'headCommit',
  'history',
  'overview',
  'remotes',
  'stash',
  'summary',
].sort();

let client: QueryClient;
let stop: () => void;

function emit(event: string, payload: unknown): void {
  for (const listener of listeners.get(`${HOST}:${event}`) ?? []) {
    listener(payload);
  }
}

function invalidated(): string[] {
  return Object.entries(KEYS)
    .filter(([, key]) => client.getQueryState(key)?.isInvalidated)
    .map(([name]) => name)
    .sort();
}

beforeEach(() => {
  vi.useFakeTimers();
  listeners.clear();
  client = new QueryClient();
  for (const key of Object.values(KEYS)) {
    client.setQueryData(key, 'cached');
  }
  stop = wireHostInvalidation(client, HOST);
});

afterEach(() => {
  stop();
  client.clear();
  vi.useRealTimers();
});

describe('wireHostInvalidation', () => {
  it('refreshes only status and diffs when files change', () => {
    emit('repo-changed', REPO);
    vi.advanceTimersByTime(REPO_EVENT_BATCH_MS);
    expect(invalidated()).toEqual(WORKTREE);
  });

  it('also refreshes overviews, history, branches and stash when git metadata changes', () => {
    emit('repo-git-changed', REPO);
    vi.advanceTimersByTime(REPO_EVENT_BATCH_MS);
    expect(invalidated()).toEqual(GIT);
  });

  it('refreshes the whole repository including inbox, PR and CI after a remote operation', () => {
    emit('git-progress-done', { opId: '1', repoPath: REPO });
    expect(invalidated()).toEqual(
      Object.keys(KEYS)
        .filter((name) => !name.startsWith('other'))
        .sort()
    );
  });

  it('merges the events of one watcher flush into a single refresh', () => {
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    emit('repo-changed', REPO);
    emit('repo-git-changed', REPO);
    vi.advanceTimersByTime(REPO_EVENT_BATCH_MS);
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect(invalidated()).toEqual(GIT);
  });

  it('stops refreshing once disconnected', () => {
    emit('repo-changed', REPO);
    stop();
    vi.advanceTimersByTime(REPO_EVENT_BATCH_MS);
    emit('git-progress-done', { repoPath: REPO });
    expect(invalidated()).toEqual([]);
  });
});
