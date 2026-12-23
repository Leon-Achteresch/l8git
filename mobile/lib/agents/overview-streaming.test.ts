import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createStore } from 'zustand/vanilla';

import { createOverviewConversationSelector } from '@desktop/lib/agents/overview';
import type { AgentConversation, AgentPendingRequest } from '@desktop/lib/agents/types';

import type { AgentChatState } from './stores';

vi.mock('react-native', () => ({
  AppState: {
    currentState: 'active',
    addEventListener: () => ({ remove: () => undefined }),
  },
}));
vi.mock('~/lib/connections', () => ({ useHostMeta: () => null, useConnections: () => undefined }));
vi.mock('./use-agent-connection', () => ({ useAgentBinding: () => null }));
vi.mock('./stores', () => ({
  AGENT_PROVIDERS: ['codex'],
  tryChatStore: () => store,
  useChatStore: () => undefined,
}));

import { collectApprovals } from './approvals';
import { captureHostSnapshot, subscribeOverviewChanges } from './snapshots';

const PATH = '/repos/app';
const LONG_TEXT = 'secret transcript '.repeat(200);

function conversation(text: string, overrides: Partial<AgentConversation> = {}): AgentConversation {
  return {
    threadId: 't1',
    path: PATH,
    title: 'Fix login',
    model: 'sonnet',
    reasoningEffort: null,
    approvalPolicy: 'on-request',
    sandboxMode: 'workspace-write',
    turns: [{ id: 'turn', status: 'inProgress', items: [{ id: 'i', type: 'agentMessage', text }] }],
    activeTurnId: 'turn',
    loading: false,
    error: null,
    ...overrides,
  };
}

const request = { sessionId: 's', requestId: 'r', threadId: 't1' } as AgentPendingRequest;

const createChatStore = () =>
  createStore<AgentChatState>(
    () =>
      ({
        threadsByPath: { [PATH]: [{ id: 't1', path: PATH, title: 'Fix login' }] },
        conversations: { t1: conversation(LONG_TEXT) },
        requestsByThread: { t1: [request] },
      }) as unknown as AgentChatState
  );

let store: ReturnType<typeof createChatStore>;

beforeEach(() => {
  store = createChatStore();
});

describe('overview state while an agent streams', () => {
  it('stores snapshots without transcripts', () => {
    const snapshot = captureHostSnapshot({ hostId: 'h', hostName: 'h', online: true, knownPaths: [PATH] });
    expect(JSON.stringify(snapshot)).not.toContain('secret transcript');
    expect(snapshot.providers.codex?.conversations.t1).toMatchObject({
      title: 'Fix login',
      activeTurnId: 'turn',
      turns: [{ status: 'inProgress' }],
    });
  });

  it('ignores streamed text but reports metadata, thread and request changes', () => {
    const onChange = vi.fn();
    const stop = subscribeOverviewChanges(store, onChange);
    for (let index = 0; index < 20; index += 1) {
      store.setState({ conversations: { t1: conversation(`${LONG_TEXT}${index}`) } });
    }
    expect(onChange).not.toHaveBeenCalled();

    store.setState({ conversations: { t1: conversation(LONG_TEXT, { activeTurnId: null }) } });
    store.setState({ requestsByThread: {} });
    store.setState({ threadsByPath: {} });
    expect(onChange).toHaveBeenCalledTimes(3);
    stop();
    store.setState({ threadsByPath: { [PATH]: [] } });
    expect(onChange).toHaveBeenCalledTimes(3);
  });

  it('keeps the approval input stable while text streams and still resolves approvals', () => {
    const select = createOverviewConversationSelector();
    const before = select(store.getState());
    store.setState({ conversations: { t1: conversation('more text') } });
    const after = select(store.getState());
    expect(after).toBe(before);

    const { threadsByPath, requestsByThread } = store.getState();
    const approvals = collectApprovals(
      'codex',
      { threadsByPath, conversations: after, requestsByThread },
      { hostId: 'h', hostName: 'Host' }
    );
    expect(approvals).toEqual([
      expect.objectContaining({ threadId: 't1', path: PATH, threadTitle: 'Fix login', repoName: 'app', request }),
    ]);
  });
});
