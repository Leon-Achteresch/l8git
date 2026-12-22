import { flushKvWrites, hydrateKv, kvGet, kvRelease, kvRemove, kvSet, kvSetOrThrow } from "@/lib/platform/kv";
import {
  CURSOR_TRANSCRIPT_INDEX_KEY as INDEX_KEY,
  CURSOR_TRANSCRIPTS_KEY as LEGACY_KEY,
  cursorTranscriptKey,
} from "@/lib/agents/storage-keys";
import type { AgentTurn } from "@/lib/agents/types";

export const MAX_TRANSCRIPTS = 12;

function parse<T>(raw: string | null, fallback: T): T {
  try {
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function readIndex(): string[] {
  const value = parse<unknown>(kvGet(INDEX_KEY), []);
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
}

let order = migrateLegacyTranscripts(readIndex());

function setOrder(next: string[]): void {
  for (const threadId of next.slice(0, -MAX_TRANSCRIPTS)) kvRemove(cursorTranscriptKey(threadId));
  order = next.slice(-MAX_TRANSCRIPTS);
  kvSet(INDEX_KEY, JSON.stringify(order));
}

function migrateLegacyTranscripts(index: string[]): string[] {
  const raw = kvGet(LEGACY_KEY);
  if (raw === null) return index;
  const legacy = parse<Record<string, AgentTurn[]> | null>(raw, null) ?? {};
  const missing = Object.entries(legacy).filter(([threadId]) => !index.includes(threadId));
  const next = [...missing.map(([threadId]) => threadId), ...index].slice(-MAX_TRANSCRIPTS);
  const pending = missing.filter(([threadId]) => next.includes(threadId));
  const keys = pending.map(([threadId]) => cursorTranscriptKey(threadId));
  try {
    for (const [threadId, turns] of pending) {
      kvSetOrThrow(cursorTranscriptKey(threadId), JSON.stringify(turns));
    }
    kvSetOrThrow(INDEX_KEY, JSON.stringify(next));
    void flushKvWrites([...keys, INDEX_KEY])
      .then(() => {
        kvRemove(LEGACY_KEY);
        for (const key of keys) kvRelease(key);
      })
      .catch(() => {});
    return next;
  } catch {
    for (const key of keys) kvRemove(key);
    kvRemove(LEGACY_KEY);
    kvSet(INDEX_KEY, JSON.stringify(next));
    for (const [threadId, turns] of pending.reverse()) {
      kvSet(cursorTranscriptKey(threadId), JSON.stringify(turns));
    }
    return next;
  }
}

export function hasTranscript(threadId: string): boolean {
  return order.includes(threadId);
}

export async function loadTranscript(threadId: string): Promise<AgentTurn[]> {
  if (!hasTranscript(threadId)) return [];
  const key = cursorTranscriptKey(threadId);
  await hydrateKv([key]);
  const turns = parse<unknown>(kvGet(key), []);
  kvRelease(key);
  return Array.isArray(turns) ? (turns as AgentTurn[]) : [];
}

export function rememberTranscript(threadId: string, turns: AgentTurn[]): void {
  const key = cursorTranscriptKey(threadId);
  const value = JSON.stringify(turns);
  setOrder([...order.filter((id) => id !== threadId), threadId]);
  try {
    kvSetOrThrow(key, value);
  } catch {
    const kept = order.slice(-Math.ceil(order.length / 2));
    for (const id of order) if (!kept.includes(id)) kvRemove(cursorTranscriptKey(id));
    setOrder(kept);
    kvSet(key, value);
  }
  void flushKvWrites([key]).then(() => kvRelease(key), () => {});
}

export function forgetTranscript(threadId: string): void {
  kvRemove(cursorTranscriptKey(threadId));
  setOrder(order.filter((id) => id !== threadId));
}
