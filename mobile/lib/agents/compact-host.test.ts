import { beforeEach, describe, expect, it, vi } from 'vitest';

type Reply = unknown;

type CompactHost = typeof import('./compact-host');

let agentHostRequest: CompactHost['agentHostRequest'];
let clearKeptReplies: CompactHost['clearKeptReplies'];
let forgetAskedRows: CompactHost['forgetAskedRows'];
let withKeptRows: CompactHost['withKeptRows'];

beforeEach(async () => {
  vi.resetModules();
  ({ agentHostRequest, clearKeptReplies, forgetAskedRows, withKeptRows } = await import('./compact-host'));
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
    const replies = Array.from({ length: 67 }, (_, index) => ({ tag: `t${index}`, data: [{ index }] }));
    const { client, request } = host('a', replies);
    for (let path = 1; path <= 65; path += 1) {
      await agentHostRequest(client, 'claude_list_sessions', { paths: [`${path}`] });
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

  describe('codex replies', () => {
    const { client, request } = host('a', []);
    const other = host('b', []);
    const ask = (id: number, method: string, params: object, sessionId = 's', to = client) =>
      agentHostRequest(to, 'agent_transport_send', { id: 1, sessionId, message: { id, method, params } });
    const known = () => request.mock.calls.at(-1)![1].known;
    const event = (payload: unknown, sessionId = 's') => ({ sessionId, sequence: 1, stream: 'json', payload });
    const receive = (payload: unknown, sessionId = 's') => withKeptRows(event(payload, sessionId)).payload;

    it('fills known threads of a list in and asks per page', async () => {
      await ask(1, 'thread/list', { cwd: '/p', cursor: null });
      expect(known()).toBe('');
      const data = [{ id: 'x' }, { id: 'y' }];
      expect(receive({ id: 1, tag: 't1', result: { data, nextCursor: 'c' } })).toMatchObject({
        result: { data, nextCursor: 'c' },
      });
      await ask(2, 'thread/list', { cwd: '/p', cursor: 'c' });
      expect(known()).toBe('');
      await ask(3, 'thread/list', { cwd: '/p', cursor: null });
      expect(known()).toBe('t1');
      await ask(4, 'thread/list', { cwd: '/p', cursor: null });
      const newer = receive({ id: 3, tag: 't2', result: { data: [{ id: 'z' }, 1] } }) as { result: { data: unknown[] } };
      expect(newer.result.data).toEqual([{ id: 'z' }, { id: 'y' }]);
      expect(newer.result.data[1]).toBe(data[1]);
      expect(receive({ id: 4, tag: 't1', result: { data: [0, 1] } })).toMatchObject({ result: { data } });
    });

    it('fills known items of a resumed thread in', async () => {
      const turns = (...items: unknown[]) => ({
        thread: { id: 't', turns: items.map((rows, index) => ({ id: `${index}`, items: rows })) },
        model: 'm',
      });
      await ask(1, 'thread/resume', { threadId: 't' });
      receive({ id: 1, tag: 't1', result: turns([{ id: 'a' }, { id: 'b' }], null, [{ id: 'c' }]) });
      await ask(2, 'thread/resume', { threadId: 't' }, 'later');
      expect(known()).toBe('t1');
      expect(receive({ id: 2, tag: 't2', result: turns([0, { id: 'B' }], null, [2, { id: 'd' }]) }, 'later')).toMatchObject({
        result: turns([{ id: 'a' }, { id: 'B' }], null, [{ id: 'c' }, { id: 'd' }]),
      });
      await ask(3, 'thread/resume', { threadId: 'other' });
      expect(known()).toBe('');
      await ask(4, 'thread/resume', { threadId: 't' }, 's', other.client);
      expect(other.request.mock.calls.at(-1)![1].known).toBe('');
      clearKeptReplies('a');
      await ask(5, 'thread/resume', { threadId: 't' });
      expect(known()).toBe('');
    });

    it('leaves every other frame, error and older host alone', async () => {
      await ask(1, 'thread/start', {});
      expect(request.mock.calls.at(-1)![1]).not.toHaveProperty('known');
      await ask(2, 'thread/list', { cwd: '/old' });
      for (const payload of [
        { id: 2, method: 'item/tool/call', params: {} },
        { method: 'turn/started', params: {} },
        { id: 1, result: { thread: { id: 't', turns: [] } } },
        'a diagnostic line',
        0,
        null,
      ]) {
        const frame = event(payload);
        expect(withKeptRows(frame)).toBe(frame);
      }
      expect(withKeptRows(null)).toBe(null);
      const foreign = event({ id: 2, tag: 'x', result: { data: [0] } }, 'another session');
      expect(withKeptRows(foreign)).toBe(foreign);
      const old = event({ id: 2, result: { data: [{ id: 'x' }] } });
      expect(withKeptRows(old)).toBe(old);
      await ask(3, 'thread/list', { cwd: '/old' });
      expect(known()).toBe('');
      const failed = event({ id: 3, error: { message: 'no' } });
      expect(withKeptRows(failed)).toBe(failed);
    });

    it('forgets open questions with their session', async () => {
      await ask(1, 'thread/list', { cwd: '/p' });
      await agentHostRequest(client, 'agent_transport_close', { id: 1, sessionId: 's' });
      const late = event({ id: 1, tag: 'x', result: { data: [] } });
      expect(withKeptRows(late)).toBe(late);
      await ask(2, 'thread/list', { cwd: '/p' });
      forgetAskedRows();
      const lost = event({ id: 2, tag: 'x', result: { data: [] } });
      expect(withKeptRows(lost)).toBe(lost);
    });
  });
});
