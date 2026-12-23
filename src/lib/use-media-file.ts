import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";

import {
  closeMediaFile,
  isMissingPathError,
  openMediaFile,
  parseFileTooLarge,
  type LfsPointerInfo,
  type MediaFile,
  type MediaFileBytes,
} from "./media";

export type MediaTreeish = string | null;

export type MediaFileState =
  | { status: "idle" }
  | { status: "loading" }
  | { status: "ready"; file: MediaFile; treeish: MediaTreeish }
  | { status: "tooLarge"; size: number }
  | { status: "missing" }
  | { status: "error"; message: string };

const IDLE: MediaFileState = { status: "idle" };

function normalizeCandidates(
  candidates: MediaTreeish | readonly MediaTreeish[],
): MediaTreeish[] {
  if (Array.isArray(candidates)) return [...candidates];
  return [candidates as MediaTreeish];
}

export function useMediaFile(
  repoPath: string | null | undefined,
  filePath: string | null | undefined,
  candidates: MediaTreeish | readonly MediaTreeish[],
  enabled = true,
): MediaFileState {
  const [state, setState] = useState<MediaFileState>(IDLE);
  const candidateKey = JSON.stringify(normalizeCandidates(candidates));

  useEffect(() => {
    if (!enabled || !repoPath || !filePath) {
      setState(IDLE);
      return;
    }
    const list = JSON.parse(candidateKey) as MediaTreeish[];
    if (list.length === 0) {
      setState({ status: "missing" });
      return;
    }
    let cancelled = false;
    let opened: MediaFile | null = null;
    setState({ status: "loading" });
    void (async () => {
      let lastError: unknown = null;
      for (const treeish of list) {
        if (cancelled) return;
        try {
          const payload = await invoke<ArrayBuffer | MediaFileBytes>("repo_file_bytes_at", {
            path: repoPath,
            treeish,
            filePath,
          });
          if (cancelled) return;
          opened = openMediaFile(payload);
          setState({ status: "ready", file: opened, treeish });
          return;
        } catch (e) {
          const tooLarge = parseFileTooLarge(e);
          if (tooLarge != null) {
            if (!cancelled) setState({ status: "tooLarge", size: tooLarge });
            return;
          }
          lastError = e;
        }
      }
      if (cancelled) return;
      if (isMissingPathError(lastError)) {
        setState({ status: "missing" });
        return;
      }
      setState({ status: "error", message: String(lastError ?? "") });
    })();
    return () => {
      cancelled = true;
      if (opened) closeMediaFile(opened);
    };
  }, [repoPath, filePath, candidateKey, enabled]);

  return state;
}

export type LfsPointerState = {
  loading: boolean;
  pointer: LfsPointerInfo | null;
};

const NO_POINTER: LfsPointerState = { loading: false, pointer: null };
const CHECKING_POINTER: LfsPointerState = { loading: true, pointer: null };

export function useLfsPointer(
  repoPath: string | null | undefined,
  filePath: string | null | undefined,
  treeish: MediaTreeish,
  enabled = true,
): LfsPointerState {
  const key = enabled && repoPath && filePath ? JSON.stringify([repoPath, filePath, treeish]) : null;
  const [result, setResult] = useState<{ key: string; pointer: LfsPointerInfo | null } | null>(null);

  useEffect(() => {
    if (!key) {
      setResult(null);
      return;
    }
    let cancelled = false;
    invoke<LfsPointerInfo>("lfs_pointer_info", { path: repoPath, filePath, treeish })
      .then((pointer) => {
        if (!cancelled) setResult({ key, pointer });
      })
      .catch(() => {
        if (!cancelled) setResult({ key, pointer: null });
      });
    return () => {
      cancelled = true;
    };
  }, [key, repoPath, filePath, treeish]);

  if (!key) return NO_POINTER;
  return result?.key === key ? { loading: false, pointer: result.pointer } : CHECKING_POINTER;
}
