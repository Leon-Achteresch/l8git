import { describe, expect, it, vi } from 'vitest';

vi.mock('~/lib/connections', () => ({ useHostMeta: vi.fn() }));
vi.mock('./use-agent-connection', () => ({ useAgentBinding: vi.fn() }));
vi.mock('./use-agent-overview', () => ({ useAgentHostSnapshots: vi.fn() }));
vi.mock('./stores', () => ({ AGENT_PROVIDERS: ['codex'], useChatStore: vi.fn() }));

import type { ProviderOverviewInput } from '@desktop/lib/agents/overview';

import { collectApprovals, countRequests, countSnapshotApprovals } from './approvals';

const input = {
  threadsByPath: {},
  conversations: {},
  requestsByThread: {
    a: [
      { threadId: 'a', requestId: 1 },
      { threadId: 'a', requestId: 2 },
    ],
    b: [{ threadId: 'b', requestId: 3 }],
    c: [],
  },
} as unknown as ProviderOverviewInput;

describe('approval counts', () => {
  it('matches the number of listed approvals', () => {
    const listed = collectApprovals('codex', input, { hostId: 'mac', hostName: 'mac' });
    expect(countRequests(input)).toBe(listed.length);
    expect(countRequests(input)).toBe(3);
  });

  it('adds up every provider and skips missing ones', () => {
    expect(countSnapshotApprovals({ codex: input, claude: undefined, cursor: input })).toBe(6);
  });
});
