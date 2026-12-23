import { QueryClient } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';

import { loadTagged, type HostInvoke, type Tagged } from './query';

vi.mock('./connections', () => ({}));

type Row = { id: number };

const queryKey = ['host', '/work/demo', 'ci', 'runs'];

function poll(reply: unknown, previous?: Tagged<Row[]>) {
  const client = new QueryClient();
  if (previous) {
    client.setQueryData(queryKey, previous);
  }
  const invoke = vi.fn(async () => reply);
  const loaded = loadTagged<Row[]>(invoke as HostInvoke, { client, queryKey }, 'list_workflow_runs', {
    path: '/work/demo',
  });
  return { invoke, loaded };
}

const args = (known: string) => ['list_workflow_runs', { path: '/work/demo', view: 'compact', known }];

describe('loadTagged', () => {
  it('asks with the known tag and keeps the loaded rows when nothing changed', async () => {
    const first = poll({ tag: 't1', data: [{ id: 1 }] });
    expect(await first.loaded).toEqual({ tag: 't1', data: [{ id: 1 }] });
    expect(first.invoke.mock.calls).toEqual([args('')]);

    const previous = await first.loaded;
    const same = poll({ tag: 't1' }, previous);
    expect(await same.loaded).toBe(previous);
    expect(same.invoke.mock.calls).toEqual([args('t1')]);
  });

  it('takes changed and emptied rows', async () => {
    const previous = { tag: 't1', data: [{ id: 1 }] };
    expect(await poll({ tag: 't2', data: [{ id: 2 }] }, previous).loaded).toEqual({
      tag: 't2',
      data: [{ id: 2 }],
    });
    expect(await poll({ tag: 't3', data: [] }, previous).loaded).toEqual({ tag: 't3', data: [] });
  });

  it('takes unchanged rows from the loaded list', async () => {
    const previous = { tag: 't1', data: [{ id: 1 }, { id: 2 }, { id: 3 }] };
    const loaded = await poll({ tag: 't2', data: [{ id: 4 }, 0, 2] }, previous).loaded;
    expect(loaded).toEqual({ tag: 't2', data: [{ id: 4 }, { id: 1 }, { id: 3 }] });
    expect(loaded.data[2]).toBe(previous.data[2]);
  });

  it('takes a text reply that changed, emptied or came from an older host', async () => {
    const client = new QueryClient();
    const text = async (reply: unknown) => {
      const invoke = (async () => reply) as HostInvoke;
      const loaded = await loadTagged<string>(invoke, { client, queryKey }, 'repo_staged_diff', {});
      client.setQueryData(queryKey, loaded);
      return loaded;
    };
    expect(await text({ tag: 't1', data: '+a' })).toEqual({ tag: 't1', data: '+a' });
    expect(await text({ tag: 't1' })).toEqual({ tag: 't1', data: '+a' });
    expect(await text({ tag: 't2', data: '' })).toEqual({ tag: 't2', data: '' });
    expect(await text('+old')).toEqual({ data: '+old' });
    expect(await text('')).toEqual({ data: '' });
  });

  it('reads the plain rows of an older host on every poll', async () => {
    const older = await poll([{ id: 1 }], { tag: 't1', data: [{ id: 9 }] }).loaded;
    expect(older).toEqual({ data: [{ id: 1 }] });
    const next = poll([{ id: 1 }], older);
    await next.loaded;
    expect(next.invoke.mock.calls).toEqual([args('')]);
  });
});
