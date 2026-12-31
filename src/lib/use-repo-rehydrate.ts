import { useEffect, useRef } from "react";
import { useRepoStore } from "@/lib/repo-store";
import { isPreviewRepo } from "@/lib/preview-repo";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { tokenizeAgentCode } from "@/lib/agents/agent-code-highlighter";
import { languageFromPath } from "@/lib/agents/agent-code-types";
import { prepareCommitDetails, readCommitFileDiff } from "@/lib/commit-details";
import { readRepoViewState, rememberedCommitFile, unpackRepoViewState } from "@/lib/repo-view-state";
import { restoreBeforeReveal, scheduleStartupServices } from "@/lib/startup-services";
import { matchesStartupRepo, takeStartupData, type StartupRepo } from "@/lib/startup-data";
import { applyScroll } from "@/lib/startup-view";
import { useWorkspacePrefs } from "@/lib/workspace-prefs";

let preparedPath: string | null = null;
let pollPreparedPath: string | null = null;

async function resumeView(path: string, packed: string) {
  unpackRepoViewState(packed);
  const { workspaceTab, historySelection, startScroll } = readRepoViewState(path);
  const root = document.getElementById("root");
  if (root && startScroll?.length) restoreBeforeReveal(() => applyScroll(root, startScroll));
  const commit = historySelection?.selectedHash;
  const file = commit && rememberedCommitFile(path, commit);
  if (workspaceTab !== "history" || !commit || !file) return;
  await Promise.all([
    import("@/components/repo/commit/commit-inspect-detail"),
    prepareCommitDetails(path, commit, file),
    readCommitFileDiff(path, commit, file),
    tokenizeAgentCode("", languageFromPath(file)),
  ]);
}

/** Start native reads alongside the first React render, not in its passive effects. */
export function prepareStartupRepository() {
  const { activePath, setActive, reload, reloadLocalStatus } = useRepoStore.getState();
  if (!activePath || preparedPath === activePath) return;
  preparedPath = activePath;
  pollPreparedPath = activePath;
  const read = () => {
    setActive(activePath);
    void reloadLocalStatus(activePath);
    void reload(activePath).then(() => {
      if (!useRepoStore.getState().repos[activePath]) scheduleStartupServices();
    });
  };
  const startup = takeStartupData();
  if (startup?.resume) void resumeView(activePath, startup.resume).catch(() => {});
  if (startup?.pending) {
    void invoke<StartupRepo | null>("startup_repository").catch(() => null).then(repo => {
      if (useRepoStore.getState().activePath !== activePath) return;
      if (!adoptStartupRepo(repo, activePath)) read();
    });
  } else if (!adoptStartupRepo(startup?.repo ?? null, activePath)) {
    read();
  }
}

function adoptStartupRepo(repo: StartupRepo | null, path: string): boolean {
  if (!matchesStartupRepo(repo, path, useWorkspacePrefs.getState().hideT3Checkpoints)) return false;
  if (useRepoStore.getState().activePath !== path) return true;
  useRepoStore.getState().adoptOpenedRepo(path, repo.info, repo.status);
  return true;
}

/** True once if `prepareStartupRepository` already kicked off initial reads for `path`. */
export function consumeStartupPollPrepared(path: string): boolean {
  if (pollPreparedPath !== path) return false;
  pollPreparedPath = null;
  return true;
}

export function useRepoRehydrate() {
  const preparedAtMount = useRef(preparedPath);
  useEffect(() => {
    const run = () => {
      const { activePath, setActive, ensureFavicons } = useRepoStore.getState();
      preparedPath = null;
      // setActive also brings back the workspace of the repo; no active repo means an empty workspace is shown.
      // The ref also covers StrictMode's effect probe; a later route mount refreshes normally.
      if (activePath && activePath !== preparedAtMount.current && (isTauri() || !isPreviewRepo(activePath))) setActive(activePath);
      ensureFavicons();
    };
    if (useRepoStore.persist.hasHydrated()) {
      run();
      return;
    }
    return useRepoStore.persist.onFinishHydration(run);
  }, []);
}
