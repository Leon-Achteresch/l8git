import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { installTestPlatform } from "@/lib/agents/__tests__/platform-harness";
import { useAgentChatStore } from "@/lib/agents/chat-store";
import { MAX_CACHED_CONVERSATIONS } from "@/lib/agents/chat/conversation-cache";
import { codexSessionManager } from "@/lib/agents/session-manager";
import type { AgentConversation, AgentPendingRequest } from "@/lib/agents/types";

const PATH = "/repo";

function conversation(threadId: string, overrides: Partial<AgentConversation> = {}): AgentConversation {
  return {
    threadId,
    path: PATH,
    title: threadId,
    model: "m",
    reasoningEffort: null,
    approvalPolicy: "on-request",
    sandboxMode: "workspace-write",
    turns: [],
    activeTurnId: null,
    loading: false,
    error: "Codex wurde beendet",
    ...overrides,
  };
}

beforeEach(() => {
  installTestPlatform();
  vi.spyOn(codexSessionManager, "threadClient").mockResolvedValue({ client: {} as never, runtime: null });
  useAgentChatStore.setState({ conversations: {}, requestsByThread: {}, visibleThreadId: null, activeThreadByPath: {} });
});

afterEach(() => {
  vi.restoreAllMocks();
  useAgentChatStore.setState({ conversations: {}, requestsByThread: {}, visibleThreadId: null, activeThreadByPath: {} });
});

describe("codex conversation cache", () => {
  it("bounds conversations without a session but keeps busy and warm threads", async () => {
    vi.spyOn(codexSessionManager, "sessionIdForThread").mockImplementation((id) => (id === "warm" ? "session" : null));
    useAgentChatStore.setState({
      conversations: {
        warm: conversation("warm"),
        running: conversation("running", { activeTurnId: "turn-1" }),
        pending: conversation("pending"),
        ...Object.fromEntries(Array.from({ length: 5 }, (_, index) => [`dead-${index}`, conversation(`dead-${index}`)])),
      },
      requestsByThread: { pending: [{ requestId: "r1" } as AgentPendingRequest] },
    });
    await useAgentChatStore.getState().openThread(PATH, "opened");
    const ids = Object.keys(useAgentChatStore.getState().conversations);
    expect(ids).toHaveLength(MAX_CACHED_CONVERSATIONS);
    expect(ids).toEqual(expect.arrayContaining(["warm", "running", "pending", "opened"]));
  });

  it("reopens an evicted active thread before sending", async () => {
    useAgentChatStore.setState({ activeThreadByPath: { [PATH]: "gone" } });
    const openThread = vi.spyOn(useAgentChatStore.getState(), "openThread");
    await useAgentChatStore.getState().sendMessage(PATH, "hi").catch(() => {});
    expect(openThread).toHaveBeenCalledWith(PATH, "gone");
    expect(useAgentChatStore.getState().conversations.gone).toBeDefined();
  });
});
