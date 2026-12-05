import { invoke } from "@/lib/platform/ipc";
import type { AgentFileMatch } from "@/lib/agents/types";

export type RepoFile = { path: string; lowerPath: string; fileName: string };

const CACHE_MS = 30_000;
const MAX_CACHED_REPOS = 3;
const cache = new Map<string, { expiresAt: number; data: RepoFile[] }>();
const pending = new Map<string, Promise<RepoFile[]>>();

export async function loadRepoFiles(path: string): Promise<RepoFile[]> {
  const cached = cache.get(path);
  if (cached && cached.expiresAt > Date.now()) return cached.data;
  const inflight = pending.get(path);
  if (inflight) return inflight;
  const promise = invoke<string[]>("repo_list_files", { path })
    .then((files) => {
      const data = files.map((file) => ({
        path: file,
        lowerPath: file.toLocaleLowerCase(),
        fileName: file.split(/[\\/]/u).pop() ?? file,
      }));
      cache.delete(path);
      if (cache.size >= MAX_CACHED_REPOS) cache.delete(cache.keys().next().value ?? "");
      const entry = { expiresAt: Date.now() + CACHE_MS, data };
      cache.set(path, entry);
      setTimeout(() => {
        if (cache.get(path) === entry) cache.delete(path);
      }, CACHE_MS);
      return data;
    })
    .finally(() => pending.delete(path));
  pending.set(path, promise);
  return promise;
}

export async function searchRepoFiles(path: string, query: string): Promise<AgentFileMatch[]> {
  const files = await loadRepoFiles(path);
  const terms = query.toLocaleLowerCase().split(/\s+/u).filter(Boolean);
  return files
    .filter((file) => terms.every((term) => file.lowerPath.includes(term)))
    .slice(0, 200)
    .map((file, index) => ({ root: path, path: file.path, fileName: file.fileName, score: 200 - index }));
}
