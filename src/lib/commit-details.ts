import { invoke } from "@tauri-apps/api/core";

import type { FileDiffPayload } from "@/components/repo/commit/commit-inspect-diff";
import { useRepoStore } from "@/lib/repo-store";

export type CommitChangedFile = {
  untracked?: boolean;
  previous_path?: string | null;
  path: string;
  additions: number;
  deletions: number;
  binary: boolean;
};

export type CommitDetails = {
  header: string;
  files: CommitChangedFile[];
  file_stats_unavailable?: boolean;
};

type Entry = { reply: Promise<unknown>; value?: unknown; size: number };

const FULL_HASH = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/i;
const MAX_ENTRIES = 80;
const MAX_CHARS = 4_000_000;
const KEPT = 2;
const entries = new Map<string, Entry>();

function trim() {
  let total = 0;
  for (const { size } of entries.values()) total += size;
  for (const [key, { size }] of entries) {
    if (entries.size <= KEPT || (total <= MAX_CHARS && entries.size <= MAX_ENTRIES)) return;
    entries.delete(key);
    total -= size;
  }
}

const keyOf = (command: string, args: { path: string }) =>
  JSON.stringify([command, args, useRepoStore.getState().repos[args.path]?.is_shallow === true]);

function read<T>(command: string, args: { path: string; commit: string }, sizeOf: (value: T) => number | null, fresh = false): Promise<T> {
  const key = keyOf(command, args);
  const known = fresh ? undefined : entries.get(key);
  if (known) {
    entries.delete(key);
    entries.set(key, known);
    return known.reply as Promise<T>;
  }
  const reply = invoke<T>(command, args);
  if (!FULL_HASH.test(args.commit)) return reply;
  const entry: Entry = { reply, size: 0 };
  entries.delete(key);
  entries.set(key, entry);
  const forget = () => {
    if (entries.get(key) === entry) entries.delete(key);
  };
  reply.then((value) => {
    const size = sizeOf(value);
    if (size === null) return forget();
    entry.value = value;
    entry.size = size;
    trim();
  }, forget);
  return reply;
}

function known<T>(command: string, args: { path: string; commit: string }) {
  return entries.get(keyOf(command, args))?.value as T | undefined;
}

const fileArgs = (path: string, commit: string, file: string, previousFile?: string | null) => ({
  path,
  commit,
  file,
  ...(previousFile ? { previousFile } : {}),
});

export function readCommitDetails(path: string, commit: string, fresh?: boolean) {
  return read<CommitDetails>(
    "repo_commit_inspect",
    { path, commit },
    ({ header, files, file_stats_unavailable }) => (file_stats_unavailable ? null : header.length + files.length * 120),
    fresh,
  );
}

export function knownCommitDetails(path: string, commit: string) {
  return known<CommitDetails>("repo_commit_inspect", { path, commit });
}

export function readCommitFileDiff(path: string, commit: string, file: string, previousFile?: string | null, fresh?: boolean) {
  return read<FileDiffPayload>("repo_commit_file_diff", fileArgs(path, commit, file, previousFile), ({ diff }) => diff?.length ?? 0, fresh);
}

export function knownCommitFileDiff(path: string, commit: string, file: string, previousFile?: string | null) {
  return known<FileDiffPayload>("repo_commit_file_diff", fileArgs(path, commit, file, previousFile));
}

export function firstShownFile(files: CommitChangedFile[], ...wanted: (string | null | undefined)[]) {
  for (const path of wanted) {
    const file = path && files.find((entry) => entry.path === path);
    if (file) return file;
  }
  return files[0];
}

export async function prepareCommitDetails(path: string, commit: string, wantedFile?: string) {
  const { files } = await readCommitDetails(path, commit);
  const file = firstShownFile(files, wantedFile);
  if (file) await readCommitFileDiff(path, commit, file.path, file.previous_path);
}
