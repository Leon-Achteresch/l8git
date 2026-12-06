import { afterEach, describe, expect, it, vi } from "vitest";

const created: { cwd: string; close: ReturnType<typeof vi.fn>; loadSession: ReturnType<typeof vi.fn> }[] = [];

vi.mock("@/lib/agents/providers/opencode/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/agents/providers/opencode/client")>();
  class FakeOpenCodeClient {
    close = vi.fn().mockResolvedValue(undefined);
    constructor(_id: string, readonly cwd: string) {
      created.push(this);
    }
    connect = vi.fn().mockResolvedValue(undefined);
    listSessions = vi.fn().mockResolvedValue([]);
    loadSession = vi.fn().mockResolvedValue({});
  }
  return { ...actual, OpenCodeClient: FakeOpenCodeClient };
});

const { openCodeChatStore } = await import("@/lib/agents/providers/opencode/chat-store");

afterEach(() => {
  vi.useRealTimers();
  created.length = 0;
});

describe("OpenCode list-only clients", () => {
  it("closes a process started only to list sessions a minute after its last use", async () => {
    vi.useFakeTimers();
    await openCodeChatStore.getState().loadThreads(["/list-only"]);
    expect(created).toHaveLength(1);
    vi.advanceTimersByTime(59_000);
    expect(created[0].close).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    expect(created[0].close).toHaveBeenCalledTimes(1);

    await openCodeChatStore.getState().loadThreads(["/list-only"]);
    expect(created).toHaveLength(2);
    vi.advanceTimersByTime(59_000);
    await openCodeChatStore.getState().loadThreads(["/list-only"]);
    vi.advanceTimersByTime(59_000);
    expect(created[1].close).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    expect(created[1].close).toHaveBeenCalledTimes(1);
  });

  it("keeps the process of a repository with an open conversation", async () => {
    vi.useFakeTimers();
    await openCodeChatStore.getState().openThread("/in-use", "session-1");
    expect(created[0].loadSession).toHaveBeenCalledWith("session-1");
    vi.advanceTimersByTime(120_000);
    expect(created[0].close).not.toHaveBeenCalled();
  });
});
