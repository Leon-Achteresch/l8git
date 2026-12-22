import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const memory = vi.hoisted(() => new Map<string, string>());
vi.mock("@/lib/platform/kv", () => ({
  platformStorage: {
    getItem: (key: string) => memory.get(key) ?? null,
    setItem: (key: string, value: string) => memory.set(key, value),
    removeItem: (key: string) => memory.delete(key),
  },
}));
import { notifyAppSuspend } from "@/lib/platform/lifecycle";
import { DRAFT_SAVE_DELAY_MS, flushCommitDrafts, readableCommitDraftJson, sanitizeCommitDrafts, useCommitMessagePrefs } from "./commit-message-prefs";

beforeEach(() => {
  memory.clear();
  useCommitMessagePrefs.setState({ drafts: {}, guidanceExpanded: false });
});

describe("repository commit drafts", () => {
  it("isolates drafts across repositories and seeds each only once", () => {
    const store = useCommitMessagePrefs.getState();
    store.seedDraft("/one", "feat: ");
    store.setMessage("/one", "feat: add login");
    store.seedDraft("/two", "fix: ");
    store.seedDraft("/one", "new template");
    expect(useCommitMessagePrefs.getState().drafts).toEqual({
      "/one": { message: "feat: add login" }, "/two": { message: "fix: " },
    });
  });

  it("supports sequential subject/body edits without stale-state loss", () => {
    const store = useCommitMessagePrefs.getState();
    store.setMessage("/one", "Title");
    store.setMessage("/one", (message) => `${message}\n\nWhy`);
    store.setMessage("/one", (message) => message.replace("Title", "Better title"));
    expect(useCommitMessagePrefs.getState().drafts["/one"].message).toBe("Better title\n\nWhy");
  });

  it("restores the existing draft when amendment is canceled", () => {
    const store = useCommitMessagePrefs.getState();
    store.setMessage("/one", "My next commit");
    store.beginAmend("/one", "abc123", "Previous commit");
    store.setMessage("/one", "Edited previous commit");
    store.cancelAmend("/one");
    expect(useCommitMessagePrefs.getState().drafts["/one"]).toEqual({ message: "My next commit" });
  });

  it("keeps the original draft across repeated amend entry and completion", () => {
    const store = useCommitMessagePrefs.getState();
    store.setMessage("/one", "A separate draft");
    store.beginAmend("/one", "abc123", "Prior commit");
    store.beginAmend("/one", "def456", "Another prior commit");
    store.completeCommit("/one", "Default template");
    expect(useCommitMessagePrefs.getState().drafts["/one"]).toEqual({ message: "A separate draft" });
  });

  it("resets a normal commit draft to the latest template after success", () => {
    const store = useCommitMessagePrefs.getState();
    store.setMessage("/one", "Done");
    store.completeCommit("/one", "Current template");
    expect(useCommitMessagePrefs.getState().drafts["/one"]).toEqual({ message: "Current template" });
  });

  it("persists message and amend target across hydration", async () => {
    const store = useCommitMessagePrefs.getState();
    store.setMessage("/one", "Next draft");
    store.beginAmend("/one", "abc123", "Prior commit");
    const saved = memory.get("l8git-commit-message-prefs")!;
    useCommitMessagePrefs.setState({ drafts: {} });
    memory.set("l8git-commit-message-prefs", saved);
    await useCommitMessagePrefs.persist.rehydrate();
    expect(useCommitMessagePrefs.getState().drafts["/one"]).toEqual({
      message: "Prior commit", amend: { hash: "abc123", commitMessage: "Prior commit", originalMessage: "Next draft" },
    });
  });

  it("recovers the manual amend message after a process exits while AI is streaming", async () => {
    const store = useCommitMessagePrefs.getState();
    store.setMessage("/one", "Separate next commit");
    store.beginAmend("/one", "abc123", "Original commit");
    store.setMessage("/one", "Manual amend message");
    store.beginAiDraft("/one");
    store.setMessage("/one", "Partially streamed AI");
    const saved = memory.get("l8git-commit-message-prefs")!;
    useCommitMessagePrefs.setState({ drafts: {} });
    memory.set("l8git-commit-message-prefs", saved);
    await useCommitMessagePrefs.persist.rehydrate();
    expect(useCommitMessagePrefs.getState().drafts["/one"]).toEqual({
      message: "Manual amend message", amend: { hash: "abc123", commitMessage: "Original commit", originalMessage: "Separate next commit" },
    });
  });

  it("keeps a successful AI result and clears its backup atomically", () => {
    const store = useCommitMessagePrefs.getState();
    store.setMessage("/one", "Manual message");
    store.beginAiDraft("/one");
    store.setMessage("/one", "Partial output");
    store.beginAiDraft("/one");
    expect(useCommitMessagePrefs.getState().drafts["/one"].aiBackup).toBe("Manual message");
    store.completeAiDraft("/one", "Complete output");
    expect(useCommitMessagePrefs.getState().drafts["/one"]).toEqual({ message: "Complete output" });
  });

  it("restores an empty original message on cancellation without touching other repositories", () => {
    const store = useCommitMessagePrefs.getState();
    store.setMessage("/two", "Other draft");
    store.beginAiDraft("/one");
    store.setMessage("/one", "Partial output");
    store.cancelAiDraft("/one");
    expect(useCommitMessagePrefs.getState().drafts).toEqual({ "/one": { message: "" }, "/two": { message: "Other draft" } });
  });

  it("recovers valid drafts while ignoring malformed stored fields", () => {
    expect(sanitizeCommitDrafts({
      "/good": { message: "Kept", amend: { hash: "not a hash", commitMessage: "Old", originalMessage: "Next" } },
      "/recover": { message: "Partial", aiBackup: "", extra: "ignored" },
      "/bad": { message: 42 },
      "/null": null,
    })).toEqual({ "/good": { message: "Kept" }, "/recover": { message: "" } });
    expect(sanitizeCommitDrafts([])).toEqual({});
  });

  it("finishes hydration and keeps the composer editable when persisted JSON is unreadable", async () => {
    memory.set("l8git-commit-message-prefs", '{"state":{"drafts":');
    await useCommitMessagePrefs.persist.rehydrate();
    expect(useCommitMessagePrefs.persist.hasHydrated()).toBe(true);
    expect(useCommitMessagePrefs.getState().drafts).toEqual({});
    useCommitMessagePrefs.getState().setMessage("/one", "New usable draft");
    expect(useCommitMessagePrefs.getState().drafts["/one"].message).toBe("New usable draft");
    expect(readableCommitDraftJson("broken")).toBeNull();
    expect(readableCommitDraftJson(null)).toBeNull();
    expect(readableCommitDraftJson('{"state":{}}')).toBe('{"state":{}}');
  });
});

describe("debounced draft writes", () => {
  const KEY = "l8git-commit-message-prefs";
  const saved = (path: string) => JSON.parse(memory.get(KEY) ?? "{}").state?.drafts?.[path]?.message;
  const type = (path: string, text: string) => {
    for (let end = 1; end <= text.length; end += 1) {
      useCommitMessagePrefs.getState().setMessage(path, text.slice(0, end));
    }
  };

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    flushCommitDrafts();
    vi.useRealTimers();
  });

  it("writes once after typing pauses", () => {
    const write = vi.spyOn(memory, "set");
    type("/one", "feat: add login");
    expect(write).not.toHaveBeenCalled();
    vi.advanceTimersByTime(DRAFT_SAVE_DELAY_MS);
    expect(write).toHaveBeenCalledTimes(1);
    expect(saved("/one")).toBe("feat: add login");
    write.mockRestore();
  });

  it("saves at least every second while typing never pauses", () => {
    for (let index = 0; index < 12; index += 1) {
      useCommitMessagePrefs.getState().setMessage("/one", `draft ${index}`);
      vi.advanceTimersByTime(DRAFT_SAVE_DELAY_MS / 2);
    }
    expect(saved("/one")).toMatch(/^draft \d+$/);
  });

  it("flushes pending text on blur, commit and repository switch", () => {
    type("/one", "unsaved");
    flushCommitDrafts();
    expect(saved("/one")).toBe("unsaved");
    vi.advanceTimersByTime(DRAFT_SAVE_DELAY_MS);
    expect(saved("/one")).toBe("unsaved");
  });

  it("flushes pending text when the app is hidden or closed", () => {
    type("/one", "unsaved");
    notifyAppSuspend();
    expect(saved("/one")).toBe("unsaved");
  });

  it("writes amend, seed and completed commits immediately together with pending text", () => {
    const store = useCommitMessagePrefs.getState();
    type("/one", "typed");
    store.seedDraft("/two", "template");
    expect(saved("/one")).toBe("typed");
    expect(saved("/two")).toBe("template");
    type("/one", "typed more");
    store.completeCommit("/one", "");
    expect(saved("/one")).toBe("");
    vi.advanceTimersByTime(DRAFT_SAVE_DELAY_MS * 2);
    expect(saved("/one")).toBe("");
  });

  it("does not lose pending text on rehydration", async () => {
    type("/one", "unsaved");
    await useCommitMessagePrefs.persist.rehydrate();
    expect(useCommitMessagePrefs.getState().drafts["/one"].message).toBe("unsaved");
  });
});
