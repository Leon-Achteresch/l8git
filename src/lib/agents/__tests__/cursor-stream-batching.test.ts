import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Handlers = { onEvent: (event: Record<string, unknown>) => void; onExit?: (code: number | null) => void };
let handlers: Handlers;

vi.mock("@/lib/agents/providers/cursor/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/agents/providers/cursor/client")>();
  class FakeCursorClient {
    constructor(_id: string, next: Handlers) {
      handlers = next;
    }
    send = vi.fn().mockResolvedValue(undefined);
    interrupt = vi.fn().mockResolvedValue(undefined);
    close = vi.fn().mockResolvedValue(undefined);
  }
  return { ...actual, CursorClient: FakeCursorClient };
});

const { cursorChatStore } = await import("@/lib/agents/providers/cursor/chat-store");

const THREAD = "cursor-batch";
const PATH = "/repo";

const assistant = (text: string) => ({ type: "assistant", message: { content: [{ type: "text", text }] } });
const activeItems = () => cursorChatStore.getState().conversations[THREAD].turns[0].items.slice(1);

beforeEach(async () => {
  vi.useFakeTimers();
  cursorChatStore.setState({
    activeThreadByPath: { [PATH]: THREAD },
    conversations: {
      [THREAD]: {
        threadId: THREAD,
        path: PATH,
        title: "t",
        model: "",
        reasoningEffort: null,
        collaborationMode: "default",
        approvalPolicy: "on-request",
        sandboxMode: "read-only",
        turns: [],
        activeTurnId: null,
        loading: false,
        error: null,
      },
    },
  });
  await cursorChatStore.getState().sendMessage(PATH, "go");
});

afterEach(() => vi.useRealTimers());

describe("cursor stream batching", () => {
  it("writes a burst of deltas in one store update and keeps their order", () => {
    const updates = vi.fn();
    const unsubscribe = cursorChatStore.subscribe(updates);
    handlers.onEvent({ type: "thinking", text: "plan " });
    handlers.onEvent({ type: "thinking", text: "first" });
    for (let index = 0; index < 50; index += 1) handlers.onEvent(assistant(`t${index} `));
    expect(updates).not.toHaveBeenCalled();
    vi.advanceTimersByTime(100);
    unsubscribe();

    expect(updates).toHaveBeenCalledTimes(1);
    expect(activeItems()).toMatchObject([
      { type: "reasoning", content: ["plan first"] },
      { type: "agentMessage", text: Array.from({ length: 50 }, (_, index) => `t${index} `).join("") },
    ]);
  });

  it("writes pending text before a tool call and starts a new message after it", () => {
    handlers.onEvent(assistant("before"));
    handlers.onEvent({
      type: "tool_call",
      subtype: "started",
      call_id: "c1",
      tool_call: { readToolCall: { args: { path: "a.ts" } } },
    });
    handlers.onEvent(assistant("after"));
    vi.advanceTimersByTime(100);

    const items = activeItems();
    expect(items.map((item) => item.text ?? "tool")).toEqual(["before", "tool", "after"]);
  });

  it.each([
    ["a result", () => handlers.onEvent({ type: "result", is_error: false })],
    ["the process exit", () => handlers.onExit?.(0)],
    ["an interrupt", () => cursorChatStore.getState().interrupt(THREAD)],
  ])("keeps the last words when %s ends the turn", async (_name, end) => {
    handlers.onEvent(assistant("last words"));
    await end();

    expect(activeItems()).toMatchObject([{ type: "agentMessage", text: "last words" }]);
    expect(cursorChatStore.getState().conversations[THREAD].activeTurnId).toBeNull();
  });

  it("preserves repeated suffix deltas and still deduplicates the final canonical frame", () => {
    const delta = (text: string, timestamp_ms: number) => ({ ...assistant(text), timestamp_ms });
    handlers.onEvent(delta("ba", 1));
    handlers.onEvent(delta("a", 2));
    handlers.onEvent(delta("a", 3));
    handlers.onEvent(delta(" ", 4));
    handlers.onEvent(delta(" ", 5));
    handlers.onEvent(delta("10", 6));
    handlers.onEvent(delta("0", 7));
    handlers.onEvent(delta("0", 8));
    handlers.onEvent(assistant("baaa  1000"));
    vi.advanceTimersByTime(100);

    expect(activeItems()).toMatchObject([{ type: "agentMessage", text: "baaa  1000" }]);
  });

  it("preserves repeated identical timed deltas and deduplicates pre-tool model_call_id copies", () => {
    const delta = (text: string, timestamp_ms: number) => ({ ...assistant(text), timestamp_ms });
    handlers.onEvent(delta("I will ", 1));
    handlers.onEvent(delta("read the file now.", 2));
    handlers.onEvent({ ...assistant("I will read the file now."), timestamp_ms: 3, model_call_id: "mc-1" });
    handlers.onEvent({
      type: "tool_call",
      subtype: "started",
      call_id: "c2",
      tool_call: { readToolCall: { args: { path: "b.ts" } } },
    });
    handlers.onEvent(delta("ha", 4));
    handlers.onEvent(delta("ha", 5));
    handlers.onEvent(delta("a", 6));
    vi.advanceTimersByTime(100);

    expect(activeItems().map((item) => item.text ?? "tool")).toEqual([
      "I will read the file now.",
      "tool",
      "hahaa",
    ]);
  });
});
