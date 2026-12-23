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

const MAX_LISTS = 4;

const lists = new Map<string, { tag: string; rows: unknown[] }>();
let transcript: { key: string; tag: string; entries: unknown[] } | null = null;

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
  const rows = reply.data?.map((row) => (typeof row === 'number' ? previous[row] : row)) ?? previous;
  lists.delete(key);
  lists.set(key, { tag: reply.tag, rows });
  if (lists.size > MAX_LISTS) {
    lists.delete(lists.keys().next().value!);
  }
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
  transcript = { key, tag: reply.tag, entries };
  return { summary: reply.summary, entries };
}

export function agentHostRequest(client: HostClient, cmd: string, args: Args): Promise<unknown> {
  switch (cmd) {
    case 'agent_transport_open':
      return client.request(cmd, { ...args, view: 'compact' });
    case 'claude_read_session':
      return readTranscript(client, cmd, args);
    case 'claude_list_sessions':
    case 'cursor_list_sessions':
      return listSessions(client, cmd, args);
    default:
      return client.request(cmd, args);
  }
}
