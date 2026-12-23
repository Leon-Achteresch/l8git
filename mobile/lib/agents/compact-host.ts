import type { ProtocolClient } from '../protocol/client';

type HostClient = Pick<ProtocolClient, 'hostId' | 'request'>;
type Args = Record<string, unknown>;

interface Transcript {
  summary: unknown;
  entries: unknown[];
}

interface TranscriptTail extends Transcript {
  tag: string;
  tail: boolean;
}

interface TaggedRows {
  tag: string;
  data?: unknown[];
}

interface KeptRows {
  hostId: string | null;
  tag: string;
  rows: unknown[];
}

interface RpcMessage {
  id?: unknown;
  method?: unknown;
  params?: Args;
}

interface RpcReply extends RpcMessage {
  tag?: unknown;
  result?: { data?: unknown; thread?: { turns: { items: unknown }[] } };
}

interface AskedRows {
  rows: unknown[];
  keep: (tag: string, rows: unknown[]) => void;
}

const MAX_LISTS = 64;

const lists = new Map<string, KeptRows>();
let threadItems: (KeptRows & { key: string }) | null = null;
const asked = new Map<unknown, Map<unknown, AskedRows>>();
let transcript: { hostId: string | null; key: string; tag: string; entries: unknown[] } | null = null;

export function clearKeptReplies(hostId: string): void {
  for (const [key, value] of lists) {
    if (value.hostId === hostId) lists.delete(key);
  }
  if (transcript?.hostId === hostId) {
    transcript = null;
  }
  if (threadItems?.hostId === hostId) {
    threadItems = null;
  }
}

export function forgetAskedRows(): void {
  asked.clear();
}

function keepList(key: string, kept: KeptRows): void {
  lists.delete(key);
  lists.set(key, kept);
  if (lists.size > MAX_LISTS) {
    const oldest = lists.keys().next().value;
    if (oldest !== undefined) lists.delete(oldest);
  }
}

const fillRows = (rows: unknown[], previous: unknown[]) =>
  rows.map((row) => (typeof row === 'number' ? previous[row] : row));

async function listSessions(client: HostClient, cmd: string, args: Args): Promise<unknown[]> {
  const key = JSON.stringify([client.hostId, cmd, args]);
  const known = lists.get(key);
  const reply = await client.request<unknown[] | TaggedRows>(cmd, {
    ...args,
    view: 'compact',
    known: known?.tag ?? '',
  });
  if (Array.isArray(reply)) {
    return reply;
  }
  const previous = known?.rows ?? [];
  const rows = reply.data ? fillRows(reply.data, previous) : previous;
  keepList(key, { hostId: client.hostId, tag: reply.tag, rows });
  return rows;
}

async function readTranscript(client: HostClient, cmd: string, args: Args): Promise<Transcript> {
  const key = JSON.stringify([client.hostId, args]);
  const known = transcript?.key === key ? transcript : null;
  const reply = await client.request<Transcript | TranscriptTail>(cmd, {
    ...args,
    view: 'compact',
    known: known?.tag ?? '',
  });
  if (!('tag' in reply)) {
    return reply;
  }
  const entries = reply.tail && known ? [...known.entries, ...reply.entries] : reply.entries;
  transcript = { hostId: client.hostId, key, tag: reply.tag, entries };
  return { summary: reply.summary, entries };
}

function sendToAgent(client: HostClient, cmd: string, args: Args): Promise<unknown> {
  const { sessionId } = args;
  const { id, method, params } = (args.message ?? {}) as RpcMessage;
  const isThread = method === 'thread/resume';
  if (id === undefined || (!isThread && method !== 'thread/list')) {
    return client.request(cmd, args);
  }
  const { hostId } = client;
  const key = JSON.stringify([hostId, method, params]);
  const kept = isThread ? (threadItems?.key === key ? threadItems : null) : lists.get(key);
  const requests = asked.get(sessionId) ?? new Map<unknown, AskedRows>();
  asked.set(sessionId, requests);
  requests.set(id, {
    rows: kept?.rows ?? [],
    keep: (tag, rows) => {
      if (isThread) threadItems = { hostId, tag, rows, key };
      else keepList(key, { hostId, tag, rows });
    },
  });
  return client.request(cmd, { ...args, known: kept?.tag ?? '' });
}

export function withKeptRows<T>(event: T): T {
  if (asked.size === 0) {
    return event;
  }
  const { sessionId, payload } = (event ?? {}) as { sessionId?: unknown; payload?: RpcReply | null };
  const requests = asked.get(sessionId);
  if (!payload || payload.method !== undefined || !requests) {
    return event;
  }
  const request = requests.get(payload.id);
  requests.delete(payload.id);
  const { result, tag } = payload;
  if (!request || !result || typeof tag !== 'string') {
    return event;
  }
  const kept: unknown[] = [];
  const fill = (items: unknown) => {
    if (!Array.isArray(items)) return items;
    const rows = fillRows(items, request.rows);
    for (const row of rows) kept.push(row);
    return rows;
  };
  const { data, thread } = result;
  const filled = thread
    ? { thread: { ...thread, turns: thread.turns.map((turn) => ({ ...turn, items: fill(turn.items) })) } }
    : { data: fill(data) };
  request.keep(tag, kept);
  return { ...event, payload: { ...payload, result: { ...result, ...filled } } };
}

export function agentHostRequest(client: HostClient, cmd: string, args: Args): Promise<unknown> {
  switch (cmd) {
    case 'agent_transport_open':
      return client.request(cmd, { ...args, view: 'compact' });
    case 'agent_transport_send':
      return sendToAgent(client, cmd, args);
    case 'agent_transport_close':
      asked.delete(args.sessionId);
      return client.request(cmd, args);
    case 'claude_read_session':
      return readTranscript(client, cmd, args);
    case 'claude_list_sessions':
    case 'cursor_list_sessions':
      return listSessions(client, cmd, args);
    default:
      return client.request(cmd, args);
  }
}
