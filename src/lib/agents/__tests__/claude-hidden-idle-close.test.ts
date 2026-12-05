import { afterEach, describe, expect, it, vi } from "vitest";

import { __claudeClientsForTests, claudeChatStore } from "@/lib/agents/providers/claude/chat-store";
import { handleClaudeMessage } from "@/lib/agents/providers/claude/chat/messages";
import type { ClaudeClient } from "@/lib/agents/providers/claude/client";

function fakeClient() {
  return { close: vi.fn().mockResolvedValue(undefined) } as unknown as ClaudeClient & { close: ReturnType<typeof vi.fn> };
}

function activeConversation(threadId: string, items: Record<string, unknown>[] = []) {
  return {
    threadId,
    path: "/repo",
    title: "t",
    model: "",
    reasoningEffort: null,
    collaborationMode: "default",
    approvalPolicy: "on-request",
    sandboxMode: "read-only",
    turns: [{ id: "turn-1", status: "inProgress", items }],
    activeTurnId: "turn-1",
    loading: false,
    error: null,
  } as unknown as ReturnType<typeof claudeChatStore.getState>["conversations"][string];
}

let release: (() => void) | null = null;

function openSurface(threads: Record<string, Record<string, unknown>[]>) {
  vi.useFakeTimers();
  const clients = Object.fromEntries(Object.keys(threads).map((id) => [id, fakeClient()]));
  for (const [id, client] of Object.entries(clients)) __claudeClientsForTests.set(id, client);
  __claudeClientsForTests.set("visible", fakeClient());
  claudeChatStore.setState((state) => ({
    conversations: {
      ...state.conversations,
      ...Object.fromEntries(Object.entries(threads).map(([id, items]) => [id, activeConversation(id, items)])),
    },
  }));
  release = claudeChatStore.getState().retainSurface();
  claudeChatStore.getState().setVisibleThread("visible");
  vi.advanceTimersByTime(60_000);
  return clients;
}

function endTurn(threadId: string) {
  handleClaudeMessage(threadId, "/repo", { type: "result", subtype: "success", session_id: threadId });
}

afterEach(() => {
  release?.();
  release = null;
  vi.runOnlyPendingTimers();
  vi.useRealTimers();
  __claudeClientsForTests.clear();
});

describe("hidden Claude clients", () => {
  it("close a minute after their own turn ends, even when other hidden turns end later", () => {
    const { a, b } = openSurface({ a: [], b: [] });
    expect(a.close).not.toHaveBeenCalled();

    endTurn("a");
    vi.advanceTimersByTime(40_000);
    endTurn("b");
    vi.advanceTimersByTime(19_000);
    expect(a.close).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);

    expect(a.close).toHaveBeenCalledTimes(1);
    expect(b.close).not.toHaveBeenCalled();
    vi.advanceTimersByTime(40_000);
    expect(b.close).toHaveBeenCalledTimes(1);
  });

  it("stay open while background work from the thread may still run", () => {
    const { bg } = openSurface({ bg: [{ id: "cmd", type: "commandExecution", background: true, status: "detached" }] });

    endTurn("bg");
    vi.advanceTimersByTime(120_000);

    expect(bg.close).not.toHaveBeenCalled();
  });
});
