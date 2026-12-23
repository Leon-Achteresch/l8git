import { beforeEach, describe, expect, it, vi } from "vitest";

import { MAX_CACHED_CONVERSATIONS } from "@/lib/agents/chat/conversation-cache";
import {
  CURSOR_TRANSCRIPT_INDEX_KEY,
  CURSOR_TRANSCRIPTS_KEY,
  cursorTranscriptKey,
} from "@/lib/agents/storage-keys";
import type { AgentTurn } from "@/lib/agents/types";

const { clients } = vi.hoisted(() => ({
  clients: new Map<string, { onEvent: (event: Record<string, unknown>) => void }>(),
}));

vi.mock("@/lib/agents/providers/cursor/client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/agents/providers/cursor/client")>()),
  CursorClient: class {
    constructor(threadId: string, handlers: { onEvent: (event: Record<string, unknown>) => void }) {
      clients.set(threadId, handlers);
    }
    async send() {}
    async interrupt() {}
    async close() {}
  },
}));

const PATH = "/repo";

function turns(label: string): AgentTurn[] {
  return [{ id: `turn-${label}`, status: "completed", items: [{ id: "i", type: "agentMessage", text: label }] }];
}

let storage: Map<string, string>;
let writes: string[];
let rejectWrites: (key: string) => boolean;

async function boot() {
  const { installTestPlatform } = await import("@/lib/agents/__tests__/platform-harness");
  const harness = installTestPlatform();
  for (const [key, value] of storage) harness.storage.set(key, value);
  storage = harness.storage;
  writes = [];
  harness.ipc.storage.setItem = (key, value) => {
    if (rejectWrites(key)) throw new DOMException("quota exceeded", "QuotaExceededError");
    writes.push(key);
    harness.storage.set(key, value);
  };
  const transcripts = await import("@/lib/agents/providers/cursor/transcripts");
  await Promise.resolve();
  await vi.dynamicImportSettled();
  return transcripts;
}

async function bootStore() {
  await boot();
  return (await import("@/lib/agents/providers/cursor/chat-store")).cursorChatStore;
}

beforeEach(() => {
  vi.resetModules();
  clients.clear();
  storage = new Map();
  rejectWrites = () => false;
});

describe("cursor transcript storage", () => {
  it("migrates the single-blob format to one entry per thread", async () => {
    storage.set(CURSOR_TRANSCRIPTS_KEY, JSON.stringify({ a: turns("a"), b: turns("b") }));
    const transcripts = await boot();
    await vi.waitFor(() => expect(storage.has(CURSOR_TRANSCRIPTS_KEY)).toBe(false));
    expect(JSON.parse(storage.get(CURSOR_TRANSCRIPT_INDEX_KEY) ?? "")).toEqual(["a", "b"]);
    expect(await transcripts.loadTranscript("a")).toEqual(turns("a"));
    expect(await transcripts.loadTranscript("b")).toEqual(turns("b"));
    expect(await transcripts.loadTranscript("missing")).toEqual([]);
  });

  it("keeps newer per-thread data when a legacy blob is still around", async () => {
    storage.set(CURSOR_TRANSCRIPTS_KEY, JSON.stringify({ a: turns("old"), b: turns("b") }));
    storage.set(CURSOR_TRANSCRIPT_INDEX_KEY, JSON.stringify(["a"]));
    storage.set(cursorTranscriptKey("a"), JSON.stringify(turns("new")));
    const transcripts = await boot();
    expect(await transcripts.loadTranscript("a")).toEqual(turns("new"));
    expect(await transcripts.loadTranscript("b")).toEqual(turns("b"));
  });

  it("migrates without losing data when both copies do not fit at once", async () => {
    storage.set(CURSOR_TRANSCRIPTS_KEY, JSON.stringify({ a: turns("a"), b: turns("b") }));
    rejectWrites = (key) => key.startsWith(`${CURSOR_TRANSCRIPT_INDEX_KEY}.`) && storage.has(CURSOR_TRANSCRIPTS_KEY);
    const transcripts = await boot();
    expect(storage.has(CURSOR_TRANSCRIPTS_KEY)).toBe(false);
    expect(JSON.parse(storage.get(cursorTranscriptKey("a")) ?? "")).toEqual(turns("a"));
    expect(await transcripts.loadTranscript("b")).toEqual(turns("b"));
  });

  it("starts empty from a corrupt legacy blob", async () => {
    storage.set(CURSOR_TRANSCRIPTS_KEY, "{broken");
    const transcripts = await boot();
    expect(transcripts.hasTranscript("a")).toBe(false);
  });

  it("only writes the thread that changed", async () => {
    storage.set(CURSOR_TRANSCRIPTS_KEY, JSON.stringify({ a: turns("a"), b: turns("b") }));
    const transcripts = await boot();
    writes = [];
    transcripts.rememberTranscript("a", turns("a2"));
    expect(writes).toEqual([CURSOR_TRANSCRIPT_INDEX_KEY, cursorTranscriptKey("a")]);
    expect(JSON.parse(storage.get(CURSOR_TRANSCRIPT_INDEX_KEY) ?? "")).toEqual(["b", "a"]);
  });

  it("drops the oldest transcripts beyond the cap and leaves no orphans", async () => {
    const transcripts = await boot();
    for (let index = 0; index < transcripts.MAX_TRANSCRIPTS + 2; index += 1) {
      transcripts.rememberTranscript(`t${index}`, turns(`${index}`));
    }
    expect(transcripts.hasTranscript("t1")).toBe(false);
    expect(storage.has(cursorTranscriptKey("t1"))).toBe(false);
    expect(transcripts.hasTranscript("t2")).toBe(true);
    transcripts.forgetTranscript("t2");
    expect(storage.has(cursorTranscriptKey("t2"))).toBe(false);
  });

  it("keeps the newest half when the storage quota is exhausted", async () => {
    const transcripts = await boot();
    for (const id of ["a", "b", "c", "d"]) transcripts.rememberTranscript(id, turns(id));
    rejectWrites = (key) => key === cursorTranscriptKey("d") && storage.has(cursorTranscriptKey("a"));
    transcripts.rememberTranscript("d", turns("d2"));
    expect(["a", "b", "c", "d"].filter(transcripts.hasTranscript)).toEqual(["c", "d"]);
    expect(await transcripts.loadTranscript("d")).toEqual(turns("d2"));
  });
});

describe("cursor conversation cache", () => {
  it("restores turns, usage, goal and title of an evicted conversation", async () => {
    storage.set(
      CURSOR_TRANSCRIPTS_KEY,
      JSON.stringify(Object.fromEntries(Array.from({ length: 8 }, (_, index) => [`t${index}`, turns(`${index}`)]))),
    );
    const store = await bootStore();
    await store.getState().openThread(PATH, "t0");
    await store.getState().setGoal("t0", "ship it");
    store.setState((state) => ({
      conversations: {
        ...state.conversations,
        t0: { ...state.conversations.t0, title: "Kept title", tokenUsage: { totalTokens: 42, modelContextWindow: null } },
      },
    }));
    for (let index = 1; index < 8; index += 1) await store.getState().openThread(PATH, `t${index}`);
    expect(Object.keys(store.getState().conversations)).toHaveLength(MAX_CACHED_CONVERSATIONS);
    expect(store.getState().conversations.t0).toBeUndefined();

    await store.getState().openThread(PATH, "t0");
    expect(store.getState().conversations.t0).toMatchObject({
      title: "Kept title",
      goal: { objective: "ship it" },
      tokenUsage: { totalTokens: 42 },
      turns: turns("0"),
    });
  });

  it("never evicts visible, running or unsaved conversations", async () => {
    storage.set(
      CURSOR_TRANSCRIPTS_KEY,
      JSON.stringify(Object.fromEntries(Array.from({ length: 10 }, (_, index) => [`t${index}`, turns(`${index}`)]))),
    );
    const store = await bootStore();
    await store.getState().openThread(PATH, "t0");
    store.getState().setVisibleThread("t0");
    await store.getState().openThread(PATH, "t1");
    await store.getState().sendMessage(PATH, "go");
    await store.getState().openThread(PATH, "unsaved");
    store.setState((state) => ({
      conversations: { ...state.conversations, unsaved: { ...state.conversations.unsaved, turns: turns("unsaved") } },
    }));
    for (let index = 2; index < 10; index += 1) await store.getState().openThread(PATH, `t${index}`);
    const { conversations } = store.getState();
    expect(Object.keys(conversations)).toHaveLength(MAX_CACHED_CONVERSATIONS);
    expect(conversations.t0.turns).toEqual(turns("0"));
    expect(conversations.t1.activeTurnId).not.toBeNull();
    expect(conversations.unsaved.turns).toEqual(turns("unsaved"));
  });

  it("reloads an evicted conversation before sending and persists only that thread", async () => {
    storage.set(
      CURSOR_TRANSCRIPTS_KEY,
      JSON.stringify(Object.fromEntries(Array.from({ length: 8 }, (_, index) => [`t${index}`, turns(`${index}`)]))),
    );
    const store = await bootStore();
    await store.getState().openThread("/other", "t0");
    for (let index = 1; index < 8; index += 1) await store.getState().openThread(PATH, `t${index}`);
    expect(store.getState().conversations.t0).toBeUndefined();

    await store.getState().sendMessage("/other", "continue");
    expect(store.getState().conversations.t0.turns).toHaveLength(2);
    writes = [];
    clients.get("t0")?.onEvent({ type: "result", is_error: false });
    expect(store.getState().conversations.t0.activeTurnId).toBeNull();
    expect(writes).toEqual([CURSOR_TRANSCRIPT_INDEX_KEY, cursorTranscriptKey("t0")]);
    expect(JSON.parse(storage.get(cursorTranscriptKey("t0")) ?? "")).toHaveLength(2);
  });
});
