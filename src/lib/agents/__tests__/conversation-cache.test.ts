import { describe, expect, it, vi } from "vitest";

import { createConversationCache, MAX_CACHED_CONVERSATIONS } from "@/lib/agents/chat/conversation-cache";
import type { AgentConversation, AgentPendingRequest } from "@/lib/agents/types";

function conversation(threadId: string, overrides: Partial<AgentConversation> = {}): AgentConversation {
  return {
    threadId,
    path: "/repo",
    title: threadId,
    model: "m",
    reasoningEffort: null,
    approvalPolicy: "on-request",
    sandboxMode: "workspace-write",
    turns: [],
    activeTurnId: null,
    loading: false,
    error: null,
    ...overrides,
  };
}

const idle = { visibleThreadId: null, requestsByThread: {} };

describe("conversation cache", () => {
  it("evicts the least recently used conversation beyond the cap", () => {
    const cache = createConversationCache({ canEvict: () => true });
    let conversations: Record<string, AgentConversation> = {};
    for (let index = 0; index < MAX_CACHED_CONVERSATIONS; index += 1) {
      conversations = cache.put({ ...idle, conversations }, conversation(`t${index}`));
    }
    cache.touch("t0");
    conversations = cache.put({ ...idle, conversations }, conversation("next"));
    expect(Object.keys(conversations)).toHaveLength(MAX_CACHED_CONVERSATIONS);
    expect(conversations.t0).toBeDefined();
    expect(conversations.t1).toBeUndefined();
  });

  it("never evicts visible, running, loading, approval-pending or unrestorable threads", () => {
    const onEvict = vi.fn();
    const cache = createConversationCache({ canEvict: ({ threadId }) => threadId !== "warm", onEvict });
    let conversations: Record<string, AgentConversation> = {
      visible: conversation("visible"),
      running: conversation("running", { activeTurnId: "turn-1" }),
      loading: conversation("loading", { loading: true }),
      pending: conversation("pending"),
      warm: conversation("warm"),
      idle: conversation("idle"),
    };
    const state = {
      visibleThreadId: "visible",
      requestsByThread: { pending: [{ requestId: "r1" } as AgentPendingRequest], idle: [] },
    };
    for (let index = 0; index < 5; index += 1) {
      conversations = cache.put({ ...state, conversations }, conversation(`new-${index}`));
    }
    expect(Object.keys(conversations).sort()).toEqual(
      ["loading", "new-4", "pending", "running", "visible", "warm"],
    );
    expect(onEvict.mock.calls.map(([entry]) => entry.threadId)).toEqual(
      ["idle", "new-0", "new-1", "new-2", "new-3"],
    );
  });

  it("exceeds the cap rather than dropping a protected thread", () => {
    const cache = createConversationCache({ canEvict: () => true });
    const conversations = Object.fromEntries(
      Array.from({ length: MAX_CACHED_CONVERSATIONS + 2 }, (_, index) => [
        `t${index}`,
        conversation(`t${index}`, { activeTurnId: "turn" }),
      ]),
    );
    const next = cache.put({ ...idle, conversations }, conversation("next"));
    expect(Object.keys(next)).toHaveLength(MAX_CACHED_CONVERSATIONS + 3);
  });
});
