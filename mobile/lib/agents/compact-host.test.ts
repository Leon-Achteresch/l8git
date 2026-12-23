import { beforeEach, describe, expect, it, vi } from 'vitest';

type Reply = unknown;

let agentHostRequest: typeof import('./compact-host').agentHostRequest;

beforeEach(async () => {
  vi.resetModules();
  ({ agentHostRequest } = await import('./compact-host'));
});

function host(hostId: string, replies: Reply[]) {
  const request = vi.fn(async (_cmd: string, _args: Record<string, unknown>) => replies.shift());
  return { client: { hostId, request } as never, request };
}

describe('agentHostRequest', () => {
  it('asks for compact agent frames and leaves other commands alone', async () => {
    const { client, request } = host('a', [{ id: 1 }, 'ok']);
    await agentHostRequest(client, 'agent_transport_open', { provider: 'claude' });
    await agentHostRequest(client, 'agent_transport_send', { id: 1 });
    expect(request.mock.calls).toEqual([
      ['agent_transport_open', { provider: 'claude', view: 'compact' }],
      ['agent_transport_send', { id: 1 }],
    ]);
  });

  it.each(['claude_list_sessions', 'cursor_list_sessions'])('keeps known rows of %s', async (cmd) => {
    const { client, request } = host('a', [
      { tag: 't1', data: [{ id: 'x' }, { id: 'y' }] },
      { tag: 't1' },
      { tag: 't2', data: [{ id: 'z' }, 1] },
      [{ id: 'old host' }],
    ]);
    const list = (paths = ['/p']) => agentHostRequest(client, cmd, { paths });
    const first = await list();
    expect(first).toEqual([{ id: 'x' }, { id: 'y' }]);
    expect(await list()).toBe(first);
    expect(await list()).toEqual([{ id: 'z' }, { id: 'y' }]);
    expect(await list(['/other'])).toEqual([{ id: 'old host' }]);
    expect(request.mock.calls.map(([, args]) => args.known)).toEqual(['', 't1', 't1', '']);
  });

  it('forgets the oldest lists and never shares them between hosts', async () => {
    const replies = Array.from({ length: 7 }, (_, index) => ({ tag: `t${index}`, data: [index + 0.5] }));
    const { client, request } = host('a', replies);
    for (const path of ['1', '2', '3', '4', '5']) {
      await agentHostRequest(client, 'claude_list_sessions', { paths: [path] });
    }
    await agentHostRequest(client, 'claude_list_sessions', { paths: ['1'] });
    expect(request.mock.calls.at(-1)![1].known).toBe('');
    await agentHostRequest(client, 'claude_list_sessions', { paths: ['5'] });
    expect(request.mock.calls.at(-1)![1].known).toBe('t4');
    const other = host('b', [{ tag: 'x', data: [] }]);
    await agentHostRequest(other.client, 'claude_list_sessions', { paths: ['5'] });
    expect(other.request.mock.calls[0]![1].known).toBe('');
  });

  it('appends the new end of a transcript and replaces a rewritten one', async () => {
    const { client, request } = host('a', [
      { tag: 't1', tail: false, summary: 1, entries: ['a', 'b'] },
      { tag: 't2', tail: true, summary: 2, entries: ['c'] },
      { tag: 't2', tail: true, summary: 2, entries: [] },
      { tag: '', tail: false, summary: 3, entries: ['d'] },
      { tag: 't4', tail: false, summary: 4, entries: ['e'] },
    ]);
    const read = () => agentHostRequest(client, 'claude_read_session', { path: '/p', sessionId: 's' });
    expect(await read()).toEqual({ summary: 1, entries: ['a', 'b'] });
    expect(await read()).toEqual({ summary: 2, entries: ['a', 'b', 'c'] });
    expect(await read()).toEqual({ summary: 2, entries: ['a', 'b', 'c'] });
    expect(await read()).toEqual({ summary: 3, entries: ['d'] });
    expect(await read()).toEqual({ summary: 4, entries: ['e'] });
    expect(request.mock.calls.map(([, args]) => args.known)).toEqual(['', 't1', 't2', 't2', '']);
  });

  it('reads another transcript and an older host in full', async () => {
    const { client, request } = host('a', [
      { tag: 't1', tail: false, summary: 1, entries: ['a'] },
      { summary: 2, entries: ['b'] },
      { summary: 2, entries: ['b'] },
    ]);
    await agentHostRequest(client, 'claude_read_session', { path: '/p', sessionId: 's' });
    for (let round = 0; round < 2; round += 1) {
      const older = await agentHostRequest(client, 'claude_read_session', { path: '/p', sessionId: 'o' });
      expect(older).toEqual({ summary: 2, entries: ['b'] });
    }
    expect(request.mock.calls.map(([, args]) => args.known)).toEqual(['', '', '']);
  });
});
