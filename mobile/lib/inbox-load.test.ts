import { describe, expect, it } from 'vitest';

import {
  inboxSectionsForRepo,
  loadRepoInbox,
  type InboxPullRequest,
  type InboxWorkflowRun,
  type RepoInbox,
} from './inbox';

const REPO = { hostId: 'a', path: '/work/demo', name: 'demo' };

const PR: InboxPullRequest = {
  number: 7,
  title: 'Slim inbox',
  state: 'open',
  is_draft: false,
  author: 'mara',
  source_branch: 'slim',
  target_branch: 'main',
  html_url: 'https://github.com/o/demo/pull/7',
  updated_at: '2026-01-02T00:00:00Z',
  reviewers: [{ login: 'me' }],
};

const RUN: InboxWorkflowRun = {
  id: 1,
  name: 'CI',
  conclusion: 'failure',
  workflow_id: 3,
  head_branch: 'main',
  run_number: 12,
  event: 'push',
  updated_at: '2026-01-02T00:00:00Z',
  html_url: 'https://github.com/o/demo/actions/runs/1',
};

type Reply = unknown | Error;

function host(replies: Record<string, Reply>) {
  const calls: [string, Record<string, unknown>][] = [];
  const request = async <T>(cmd: string, args: Record<string, unknown>): Promise<T> => {
    calls.push([cmd, args]);
    const reply = replies[cmd];
    if (reply instanceof Error) {
      throw reply;
    }
    return reply as T;
  };
  return { request, calls };
}

const OLD_CAPS = { provider: 'github', label: 'GitHub', host: 'www.GitHub.com', can_workflows: true };
const NEW_CAPS = { host: 'www.GitHub.com', inbox: true };
const TOGETHER = { prs: [PR], runs: [RUN], default_branch: 'main', tag: 't1' };
const SEPARATE = {
  pr_provider_capabilities: OLD_CAPS,
  pr_list: [
    { ...PR, author_avatar: 'x', labels: ['a'], provider: 'github', created_at: '2026-01-01T00:00:00Z' },
    { ...PR, number: 6, state: 'merged' },
  ],
  pr_default_branch: 'main',
  list_workflow_runs: [{ ...RUN, status: 'completed', head_sha: 'abc' }],
};

const sectionsOf = (loaded: RepoInbox) => inboxSectionsForRepo(loaded.input!, 'me');

describe('loadRepoInbox', () => {
  it('shows the same rows from a current and from an older host', async () => {
    const current = host({ pr_provider_capabilities: NEW_CAPS, pr_list: TOGETHER });
    const older = host(SEPARATE);
    const a = await loadRepoInbox(current.request, REPO, undefined);
    const b = await loadRepoInbox(older.request, REPO, undefined);

    expect(sectionsOf(a)).toEqual(sectionsOf(b));
    expect(sectionsOf(a).reviewRequested).toHaveLength(1);
    expect(sectionsOf(a).redRuns).toHaveLength(1);
    expect([a.providerHost, a.error]).toEqual([b.providerHost, b.error]);
    expect(current.calls.map(([cmd]) => cmd)).toEqual(['pr_provider_capabilities', 'pr_list']);
    expect(older.calls.slice(1)).toEqual([
      ['pr_list', { path: REPO.path }],
      ['pr_default_branch', { path: REPO.path }],
      ['list_workflow_runs', { path: REPO.path }],
    ]);
  });

  it('keeps the loaded rows when the host reports no change', async () => {
    const first = await loadRepoInbox(
      host({ pr_provider_capabilities: NEW_CAPS, pr_list: TOGETHER }).request,
      REPO,
      undefined
    );
    const next = host({ pr_provider_capabilities: NEW_CAPS, pr_list: { tag: 't1' } });
    const second = await loadRepoInbox(next.request, REPO, first);
    expect(next.calls[1][1]).toEqual({ path: REPO.path, view: 'inbox', known: 't1' });
    expect(second).toEqual(first);
    expect(second.input).toBe(first.input);
  });

  it('starts over after a reply without a tag', async () => {
    const older = await loadRepoInbox(host(SEPARATE).request, REPO, undefined);
    const current = host({ pr_provider_capabilities: NEW_CAPS, pr_list: TOGETHER });
    const loaded = await loadRepoInbox(current.request, REPO, older);
    expect(current.calls[1][1].known).toBeUndefined();
    expect(loaded.tag).toBe('t1');
  });

  it('reports a failed pull request list and keeps failing workflows', async () => {
    const error = { hostId: 'a', path: REPO.path, repoName: 'demo', message: 'GitHub 500: down' };
    const failed = new Error(error.message);
    const cases: Record<string, Reply>[] = [
      { pr_provider_capabilities: NEW_CAPS, pr_list: { ...TOGETHER, prs: [], error: error.message } },
      { ...SEPARATE, pr_list: failed },
    ];
    for (const replies of cases) {
      const loaded = await loadRepoInbox(host(replies).request, REPO, undefined);
      expect(loaded.error).toEqual(error);
      expect(sectionsOf(loaded).redRuns).toHaveLength(1);
    }
    const nothing: Record<string, Reply>[] = [
      { pr_provider_capabilities: NEW_CAPS, pr_list: failed },
      { ...SEPARATE, pr_list: failed, list_workflow_runs: failed },
    ];
    for (const replies of nothing) {
      const loaded = await loadRepoInbox(host(replies).request, REPO, undefined);
      expect([loaded.input, loaded.error]).toEqual([null, error]);
    }
  });

  it('stays silent for repos without a provider', async () => {
    const loaded = await loadRepoInbox(
      host({ pr_provider_capabilities: new Error('no origin') }).request,
      REPO,
      undefined
    );
    expect(loaded).toEqual({ input: null, providerHost: null, error: null });
  });
});
