import type { RepoInfo, StatusEntry, UpstreamSyncCounts } from "@/lib/repo-store";

export type RepoFullStatus = {
  entries: StatusEntry[];
  upstream_sync: UpstreamSyncCounts;
  has_upstream: boolean;
};

export type StartupRepo = {
  path: string;
  hideT3Checkpoints: boolean;
  info: RepoInfo;
  status: RepoFullStatus | null;
};

type StartupData = { repo: StartupRepo | null; pending: boolean; view: string | null; resume: string | null };

declare global {
  interface Window {
    __L8GIT_STARTUP__?: StartupData;
    __L8GIT_LIVE_VIEW__?: () => string;
    __L8GIT_PRESS__?: MouseEvent | null;
  }
}

export function takeStartupData(): StartupData | null {
  const data = window.__L8GIT_STARTUP__ ?? null;
  delete window.__L8GIT_STARTUP__;
  const [navigation] = performance.getEntriesByType("navigation") as PerformanceNavigationTiming[];
  return navigation?.type === "reload" ? null : data;
}

export function matchesStartupRepo(
  repo: StartupRepo | null,
  path: string,
  hideT3Checkpoints: boolean,
): repo is StartupRepo {
  return repo !== null && repo.path === path && repo.hideT3Checkpoints === hideT3Checkpoints;
}
