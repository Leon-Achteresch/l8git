import { afterEach, describe, expect, it, vi } from "vitest";

class FakeWorker {
  static created: FakeWorker[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  onerror: (() => void) | null = null;
  terminated = false;
  requests: Array<{ id: number }> = [];

  constructor() {
    FakeWorker.created.push(this);
  }

  postMessage(request: { id: number }) {
    this.requests.push(request);
  }

  reply(id: number) {
    this.onmessage?.({ data: { id, lines: [] } } as unknown as MessageEvent);
  }

  terminate() {
    this.terminated = true;
  }
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.resetModules();
  FakeWorker.created = [];
});

describe("tokenizeAgentCode worker lifetime", () => {
  it("stops the worker after the idle timeout and starts a new one on demand", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("Worker", FakeWorker);
    const { AGENT_CODE_WORKER_IDLE_MS, tokenizeAgentCode } = await import("@/lib/agents/agent-code-highlighter");

    const first = tokenizeAgentCode("a", "typescript");
    const worker = FakeWorker.created[0];
    worker.reply(worker.requests[0].id);
    await first;
    vi.advanceTimersByTime(Math.floor(AGENT_CODE_WORKER_IDLE_MS / 2));
    const second = tokenizeAgentCode("b", "typescript");
    vi.advanceTimersByTime(AGENT_CODE_WORKER_IDLE_MS);
    expect(worker.terminated).toBe(false);

    worker.reply(worker.requests[1].id);
    await second;
    vi.advanceTimersByTime(AGENT_CODE_WORKER_IDLE_MS - 1);
    expect(worker.terminated).toBe(false);
    vi.advanceTimersByTime(1);
    expect(worker.terminated).toBe(true);

    const third = tokenizeAgentCode("c", "typescript");
    expect(FakeWorker.created).toHaveLength(2);
    const next = FakeWorker.created[1];
    next.reply(next.requests[0].id);
    await expect(third).resolves.toEqual([]);
  });

  it("keeps using workers after a restarted worker fails", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("Worker", FakeWorker);
    const { tokenizeAgentCode } = await import("@/lib/agents/agent-code-highlighter");

    const first = tokenizeAgentCode("a", "typescript");
    const worker = FakeWorker.created[0];
    worker.reply(worker.requests[0].id);
    await first;
    worker.onerror?.();
    expect(worker.terminated).toBe(true);

    void tokenizeAgentCode("b", "typescript");
    expect(FakeWorker.created).toHaveLength(2);
  });

  it("rejects open requests when the worker fails to boot and returns plain tokens afterwards", async () => {
    vi.stubGlobal("Worker", FakeWorker);
    const { tokenizeAgentCode } = await import("@/lib/agents/agent-code-highlighter");

    const first = tokenizeAgentCode("a", "typescript");
    FakeWorker.created[0].onerror?.();
    await expect(first).rejects.toThrow("highlighter worker failed");

    await expect(tokenizeAgentCode("b", "typescript")).resolves.toEqual([[{ content: "b", offset: 0 }]]);
    expect(FakeWorker.created).toHaveLength(1);
  });

  it("returns unstyled lines without worker support", async () => {
    vi.stubGlobal("Worker", undefined);
    const { tokenizeAgentCode } = await import("@/lib/agents/agent-code-highlighter");

    await expect(tokenizeAgentCode("const a = 1;\n\nb", "typescript")).resolves.toEqual([
      [{ content: "const a = 1;", offset: 0 }],
      [],
      [{ content: "b", offset: 0 }],
    ]);
  });
});
