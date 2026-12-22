import { describe, expect, it, vi } from "vitest";

describe("chat-store-lifecycle", () => {
  it("defers listeners until markAgentStoresLoaded and runs immediately afterward", async () => {
    vi.resetModules();
    const { markAgentStoresLoaded, onAgentStoresLoaded } = await import(
      "@/lib/agents/chat-store-lifecycle"
    );

    const early = vi.fn();
    const canceled = vi.fn();
    onAgentStoresLoaded(early);
    const offCanceled = onAgentStoresLoaded(canceled);
    offCanceled();

    expect(early).not.toHaveBeenCalled();
    expect(canceled).not.toHaveBeenCalled();

    markAgentStoresLoaded();
    markAgentStoresLoaded();
    expect(early).toHaveBeenCalledTimes(1);
    expect(canceled).not.toHaveBeenCalled();

    const late = vi.fn();
    onAgentStoresLoaded(late);
    expect(late).toHaveBeenCalledTimes(1);
  });

  it("signals loaded when the Codex chat-store is imported directly (e.g. from issue or CI actions)", async () => {
    vi.resetModules();
    const { onAgentStoresLoaded } = await import("@/lib/agents/chat-store-lifecycle");
    const listener = vi.fn();
    onAgentStoresLoaded(listener);
    expect(listener).not.toHaveBeenCalled();

    await import("@/lib/agents/chat-store");
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
