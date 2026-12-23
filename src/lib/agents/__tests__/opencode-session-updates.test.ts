import { afterEach, describe, expect, it, vi } from "vitest";

import type { AgentPendingRequest } from "@/lib/agents/types";

type Handlers = {
  onSessionUpdate: (sessionId: string, update: Record<string, unknown>) => void;
  onPermissionRequest: (requestId: number, request: Record<string, unknown>) => void;
};

const created: { cwd: string; handlers: Handlers; setModel: ReturnType<typeof vi.fn>; respondPermission: ReturnType<typeof vi.fn> }[] = [];

vi.mock("@/lib/agents/providers/opencode/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/agents/providers/opencode/client")>();
  class FakeOpenCodeClient {
    constructor(_id: string, readonly cwd: string, readonly handlers: Handlers) {
      created.push(this);
    }
    connect = vi.fn().mockResolvedValue(undefined);
    close = vi.fn().mockResolvedValue(undefined);
    listSessions = vi.fn().mockResolvedValue(
      Array.from({ length: 20 }, (_, index) => ({ sessionId: `listed-${index}`, cwd: this.cwd, title: `Session ${index}` })),
    );
    loadSession = vi.fn().mockResolvedValue({});
    setModel = vi.fn().mockResolvedValue({});
    setConfigOption = vi.fn().mockResolvedValue({});
    respondPermission = vi.fn().mockResolvedValue(undefined);
  }
  return { ...actual, OpenCodeClient: FakeOpenCodeClient };
});

const { openCodeChatStore } = await import("@/lib/agents/providers/opencode/chat-store");

afterEach(() => {
  vi.useRealTimers();
  created.length = 0;
});

function items(threadId: string) {
  return openCodeChatStore.getState().conversations[threadId].turns.flatMap((turn) => turn.items);
}

describe("OpenCode sessions", () => {
  it("sends a model change only to opened sessions, not to every listed one", async () => {
    await openCodeChatStore.getState().loadThreads(["/models"]);
    await openCodeChatStore.getState().openThread("/models", "listed-3");
    expect(openCodeChatStore.getState().threadsByPath["/models"]).toHaveLength(20);

    openCodeChatStore.getState().setModel("provider/model");

    expect(created[0].setModel.mock.calls.map(([sessionId]) => sessionId)).toEqual(["listed-3"]);
  });

  it("keeps output and changes when a later tool update has no content", async () => {
    vi.useFakeTimers();
    await openCodeChatStore.getState().openThread("/tools", "tools-1");
    const { onSessionUpdate } = created[0].handlers;
    onSessionUpdate("tools-1", {
      sessionUpdate: "tool_call",
      toolCallId: "edit",
      kind: "edit",
      title: "edit a.ts",
      content: [{ type: "diff", path: "a.ts", oldText: "old\n", newText: "new\n" }],
    });
    onSessionUpdate("tools-1", {
      sessionUpdate: "tool_call",
      toolCallId: "run",
      kind: "execute",
      title: "bun test",
      content: [{ type: "content", content: { type: "text", text: "3 passed" } }],
    });
    vi.advanceTimersByTime(200);
    const changes = items("tools-1").find((item) => item.toolUseId === "edit")!.changes;
    onSessionUpdate("tools-1", { sessionUpdate: "tool_call_update", toolCallId: "edit", status: "completed" });
    onSessionUpdate("tools-1", { sessionUpdate: "tool_call_update", toolCallId: "run", status: "completed" });
    vi.advanceTimersByTime(200);

    const edit = items("tools-1").find((item) => item.toolUseId === "edit")!;
    expect(edit).toMatchObject({ type: "fileChange", status: "completed" });
    expect(edit.changes).toBe(changes);
    expect(edit.changes).toHaveLength(1);
    expect(items("tools-1").find((item) => item.toolUseId === "run")).toMatchObject({
      type: "commandExecution",
      status: "completed",
      aggregatedOutput: "3 passed",
    });
  });

  it("answers each permission with its own options when two processes reuse a request id", async () => {
    for (const [index, name] of ["one", "two"].entries()) {
      await openCodeChatStore.getState().openThread(`/${name}`, name);
      created[index].handlers.onPermissionRequest(1, {
        sessionId: name,
        toolCall: { toolCallId: name, kind: "execute", rawInput: { command: "ls" } },
        options: [{ optionId: `allow-${name}`, kind: "allow_once" }],
      });
    }
    const request = (name: string): AgentPendingRequest => openCodeChatStore.getState().requestsByThread[name][0];

    await openCodeChatStore.getState().respondToRequest(request("one"), { decision: "accept" });
    await openCodeChatStore.getState().respondToRequest(request("two"), { decision: "accept" });

    expect(created[0].respondPermission).toHaveBeenCalledWith(1, "allow-one");
    expect(created[1].respondPermission).toHaveBeenCalledWith(1, "allow-two");
  });
});
