import { commitIdentityAssignment, matchesCommitProfile, useIdentityProfiles, type CommitIdentity, type IdentityProfile } from "@/lib/github-expansion/identity";
import { useRepoGroupsStore } from "@/lib/repo-groups-store";
import { formatBackendError } from '@/lib/backend-error';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { getCommitMessageTemplate, useCommitPrefs } from "@/lib/commit-prefs";
import { flushCommitDrafts, useCommitMessagePrefs } from "@/lib/commit-message-prefs";
import { commitPreflight, joinCommitMessage, splitCommitMessage } from "@/lib/commit-message";
import { readCommitHead } from "@/lib/commit-message-preflight";
import { createCommitDraftStream, EmptyGeneratedCommitDraft, generateFreshCommitDraft, StagedCommitContextChanged } from "@/lib/commit-ai-draft";
import { useRepoPrefs } from "@/lib/repo-prefs";
import { indexWrite, indexWritesDone, isCommitting, setCommitting, useCommitting } from "@/lib/index-writes";
import { pushWhenIdle } from "@/lib/repo-actions";
import { focusCommitMessage } from "@/lib/commit-focus";
import { toastError, translateKnownError } from "@/lib/error-toast";
import { captureDiscardDiffs, changedDiscardContents, changedDiscardPaths, discardPlanGroups, discardPlanVerified, makeDiscardPlan, refreshDiscardPlan, rowStagingAction, stagingPaths, visibleSelectionRange, type DiscardPlan } from "@/lib/commit-actions";
import { loadSigningInfo, type SigningInfo } from "@/lib/git-signing";
import { useRepoStore, type StatusEntry } from "@/lib/repo-store";
import { useSigningRevision } from "@/lib/signing-store";
import { writeLocalStorageDebounced } from "@/lib/utils";
import { useContainerSize } from "@/hooks/use-container-size";
import { COMMIT_PANEL_LAYOUT_KEYS, DEFAULT_COMMIT_PANEL_LAYOUTS, commitPanelLayoutToPersist, commitPanelOrientation, readCommitPanelLayout, workspaceScale, type CommitPanelOrientation } from "@/lib/responsive-workspace";
import { useWorkspacePrefs } from "@/lib/workspace-prefs";
import type { GroupImperativeHandle } from "react-resizable-panels";
import { parseDiffWithHunks, type ParsedDiff } from "@/lib/unified-diff";
import { useCommitPanelHotkeys } from "@/lib/use-commit-panel-hotkeys";
import { applyReviewedHunks, captureReviewedHunks, type ReviewedHunkAction, type ReviewedHunks } from "@/lib/reviewed-hunks";
import { invoke } from "@tauri-apps/api/core";
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { DiffViewer } from "./commit-panel-diff-viewer";
import { VirtualFileList, type FileListHandle } from "./commit-panel-file-list";
import { MergeStatusBanner } from "@/components/repo/merge/merge-status-banner";
import { RebaseStatusBanner } from "@/components/repo/rebase/rebase-status-banner";
import { CommitPanelConflictPlaceholder } from "@/components/repo/commit/commit-panel-conflict-placeholder";
import { CommitComposer } from "@/components/repo/commit/commit-composer";
import {
  buildChangeSections,
  followedRowId,
  type ChangeRow,
  type FileDiffResponse,
} from "./commit-panel-types";
import { generateAiCommitMessage } from "@/lib/ai-commit";
import { AiError } from "@/lib/ai/core";
import { AiResultActions } from "@/components/ai/ai-result-actions";
import { isAiConfigured } from "@/lib/ai-setup";
import { exportChangesPatch, patchFilesSupported } from "@/lib/patches";
import { toast } from "sonner";
import { useTranslation } from "react-i18next";
import { isPreviewRepo } from "@/lib/preview-repo";
import { useEverTrue } from "@/lib/use-ever-true";
import { readRepoViewState, saveRepoViewState } from "@/lib/repo-view-state";
import { rememberBranchFile, useBranchRestore } from "@/lib/github-ui/branch-context";

const ApplyPatchDialog = lazy(() => import("./apply-patch-dialog").then(m => ({ default: m.ApplyPatchDialog })));
const IgnoreExplanationDialog = lazy(() => import("./ignore-explanation-dialog").then(m => ({ default: m.IgnoreExplanationDialog })));

const StashCreateDialog = lazy(() => import("@/components/repo/stash/stash-create-dialog").then(m => ({ default: m.StashCreateDialog })));

const GitBlameSheet = lazy(() => import("@/components/repo/blame/git-blame-sheet").then(m => ({ default: m.GitBlameSheet })));

const CommitDiscardDialog = lazy(() => import("./commit-discard-dialog").then(m => ({ default: m.CommitDiscardDialog })));

const AiSetupDialog = lazy(() => import("@/components/onboarding/ai-setup-dialog").then(m => ({ default: m.AiSetupDialog })));

const CommitSplitDialog = lazy(() => import("@/components/repo/commit/commit-split-dialog").then(m => ({ default: m.CommitSplitDialog })));

type IdentityConfirmation = { revision: number; identity: CommitIdentity; profile: IdentityProfile };

const EMPTY_STATUS: StatusEntry[] = [];
const EMPTY_LINES: ReadonlySet<string> = new Set();
const HELD_KEY_SETTLE_MS = 120;

export function CommitPanel() {
  const path = useRepoStore((s) => s.activePath);
  return <CommitPanelContent key={path ?? ""} />;
}

function CommitPanelContent() {
  const { t } = useTranslation();
  const activePath = useRepoStore((s) => s.activePath);
  const entries =
    useRepoStore((s) => (activePath ? s.status[activePath] : undefined)) ?? EMPTY_STATUS;
  const reloadStatus = useRepoStore((s) => s.reloadStatus);
  const stageFiles = useRepoStore((s) => s.stageFiles);
  const unstageFiles = useRepoStore((s) => s.unstageFiles);
  const commitChanges = useRepoStore((s) => s.commitChanges);
  const amendCommit = useRepoStore((s) => s.amendCommit);
  const latestCommit = useRepoStore((s) => (activePath ? s.repos[activePath]?.commits[0] : undefined));
  const currentBranch = useRepoStore((s) => activePath ? (s.repos[activePath]?.branch ?? null) : null);
  const aheadCount = useRepoStore((s) => activePath ? (s.upstreamSync[activePath]?.ahead ?? 0) : 0);
  const hasUpstream = useRepoStore((s) => activePath ? (s.hasUpstream[activePath] !== false) : false);
  const gitReset = useRepoStore((s) => s.gitReset);

  const diffViewMode = useCommitPrefs((s) => s.diffViewMode);
  const setDiffViewMode = useCommitPrefs((s) => s.setDiffViewMode);

  const globalAiLanguage = useCommitPrefs((s) => s.aiOutputLanguage);
  const repoAiLanguage = useRepoPrefs((s) => activePath ? s.getAiOutputLanguage(activePath) : undefined);
  const setRepoAiLanguage = useRepoPrefs((s) => s.setAiOutputLanguage);
  const effectiveLanguage = repoAiLanguage ?? globalAiLanguage;

  const amend = useCommitMessagePrefs((s) => activePath ? s.drafts[activePath]?.amend : undefined);
  const [aiPreview, setAiPreview] = useState<{ path: string; message: string } | null>(null);
  const previewMessage = aiPreview?.path === activePath ? aiPreview.message : undefined;
  const amendMode = !!amend;
  const setMessage = useCallback((value: string | ((previous: string) => string)) => {
    if (activePath) useCommitMessagePrefs.getState().setMessage(activePath, value);
  }, [activePath]);
  const [draftsReady, setDraftsReady] = useState(useCommitMessagePrefs.persist.hasHydrated());
  const committing = useCommitting((s) => !!activePath && s[activePath] === true);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);
  const [amendLoading, setAmendLoading] = useState(false);
  const [publishedAmendOpen, setPublishedAmendOpen] = useState(false);
  const [identityConfirmation, setIdentityConfirmation] = useState<IdentityConfirmation | null>(null);
  const identityRevision = useRef(0);
  useEffect(() => {
    if (!activePath) return;
    let assignment = commitIdentityAssignment(activePath);
    const invalidate = () => {
      const current = commitIdentityAssignment(activePath);
      if (useRepoStore.getState().activePath === activePath &&
          current.group === assignment.group && current.profile === assignment.profile) return;
      assignment = current;
      identityRevision.current++;
      setIdentityConfirmation(null);
    };
    const unsubscribe = [
      useRepoGroupsStore.subscribe(invalidate),
      useIdentityProfiles.subscribe(invalidate),
      useRepoStore.subscribe((state, previous) => {
        if (state.activePath !== previous.activePath) invalidate();
      }),
    ];
    return () => {
      for (const stop of unsubscribe) stop();
    };
  }, [activePath]);
  const [commitErrorState, setCommitErrorState] = useState<{ path: string; message: string } | null>(null);
  const commitError = commitErrorState?.path === activePath ? commitErrorState.message : null;
  const setCommitError = useCallback((error: string | null) => {
    setCommitErrorState(error && activePath ? { path: activePath, message: error } : null);
  }, [activePath]);
  const [aiGenerating, setAiGenerating] = useState(false);
  const [aiResultShown, setAiResultShown] = useState(false);
  const aiAbortRef = useRef<AbortController | null>(null);
  const aiStreamRef = useRef<ReturnType<typeof createCommitDraftStream> | null>(null);
  const aiPreviousMessageRef = useRef<{ path: string; message: string; controller: AbortController; resultShown: boolean } | null>(null);
  const [aiSetupOpen, setAiSetupOpen] = useState(false);
  const [stashOpen, setStashOpen] = useState(false);
  const [splitOpen, setSplitOpen] = useState(false);
  const [applyPatchOpen, setApplyPatchOpen] = useState(false);
  const [ignoreExplanationOpen, setIgnoreExplanationOpen] = useState(false);
  const aiReady = useCommitPrefs(() => isAiConfigured());
  const [selectedRowId, setSelectedRowId] = useState<string | null>(() => readRepoViewState(activePath ?? "").selectedFile ?? null);
  useLayoutEffect(() => {
    if (activePath) saveRepoViewState(activePath, { selectedFile: selectedRowId });
  }, [activePath, selectedRowId]);
  const [blameTarget, setBlameTarget] = useState<string | null>(null);
  const [undoDialogOpen, setUndoDialogOpen] = useState(false);
  const [undoTarget, setUndoTarget] = useState<{ hash: string; commitMessage: string; path: string } | null>(null);
  const [signingInfo, setSigningInfo] = useState<SigningInfo | null>(null);
  const signingRevision = useSigningRevision((s) => s.revision);

  const [anchorRowId, setAnchorRowId] = useState<string | null>(() => readRepoViewState(activePath ?? "").selectedFile ?? null);
  const [multiSelectedIds, setMultiSelectedIds] = useState<ReadonlySet<string>>(() => selectedRowId ? new Set([selectedRowId]) : new Set<string>());
  const [discardDialog, setDiscardDialog] = useState<DiscardPlan | null>(null);
  const [discardPending, setDiscardPending] = useState(false);
  const [discardError, setDiscardError] = useState<string | null>(null);
  const discardPendingRef = useRef(false);

  const [diffPayloadState, setDiffPayloadState] = useState<{ key: string; payload: FileDiffResponse } | null>(null);
  const [diffLoadingState, setDiffLoading] = useState(false);
  const [diffFailureKey, setDiffFailureKey] = useState<string | null>(null);
  const diffRequestRef = useRef(0);
  const hunkPendingRef = useRef(false);
  const [hunkPending, setHunkPending] = useState(false);
  const [focusedHunkIdx, setFocusedHunkIdx] = useState(-1);
  const [selectedLines, setSelectedLines] = useState<ReadonlySet<string>>(EMPTY_LINES);
  const [discardLinesDialog, setDiscardLinesDialog] = useState<{ plan: ReviewedHunks; count: number } | null>(null);

  // Closed dialogs mount on first use and then stay: the panel re-renders on every keystroke.
  const stashUsed = useEverTrue(stashOpen);
  const aiSetupUsed = useEverTrue(aiSetupOpen);
  const discardUsed = useEverTrue(discardDialog !== null);

  const handleSubjectChange = useCallback((val: string) => {
    setMessage((previous) => joinCommitMessage(val, splitCommitMessage(previous).body));
  }, [setMessage]);

  const handleBodyChange = useCallback((val: string) => {
    setMessage((previous) => joinCommitMessage(splitCommitMessage(previous).subject, val));
  }, [setMessage]);

  const splitContainerRef = useRef<HTMLDivElement | null>(null);
  const splitSize = useContainerSize(splitContainerRef);
  const uiScale = workspaceScale(useWorkspacePrefs((s) => s.uiScale));
  const groupRef = useRef<GroupImperativeHandle | null>(null);
  const orientationRef = useRef<CommitPanelOrientation>("horizontal");
  const orientation = commitPanelOrientation(splitSize.width, uiScale, orientationRef.current);
  const [layouts] = useState(() => {
    const read = (direction: CommitPanelOrientation) => {
      try { return readCommitPanelLayout(localStorage.getItem(COMMIT_PANEL_LAYOUT_KEYS[direction])) ?? DEFAULT_COMMIT_PANEL_LAYOUTS[direction]; }
      catch { return DEFAULT_COMMIT_PANEL_LAYOUTS[direction]; }
    };
    return { horizontal: read("horizontal"), vertical: read("vertical") };
  });
  // Keep the same panel instances: filters, scroll positions, selected hunks and the editor survive resizing.
  useLayoutEffect(() => {
    orientationRef.current = orientation;
    groupRef.current?.setLayout(layouts[orientation]);
  }, [orientation, layouts, splitSize.width, splitSize.height, uiScale]);

  const seedMessageFromTemplate = useCallback(() => {
    if (!activePath || !useCommitPrefs.persist.hasHydrated() || !useCommitMessagePrefs.persist.hasHydrated()) return;
    const raw = getCommitMessageTemplate();
    useCommitMessagePrefs.getState().seedDraft(activePath, raw);
  }, [activePath]);

  useEffect(() => {
    const run = () => {
      setDraftsReady(useCommitMessagePrefs.persist.hasHydrated());
      seedMessageFromTemplate();
    };
    run();
    const stopTemplates = useCommitPrefs.persist.onFinishHydration(run);
    const stopDrafts = useCommitMessagePrefs.persist.onFinishHydration(run);
    return () => { stopTemplates(); stopDrafts(); };
  }, [activePath, seedMessageFromTemplate]);

  useEffect(() => {
    setAiResultShown(false);
    setAiGenerating(false);
    setAiPreview(null);
    setPublishedAmendOpen(false);
    setUndoDialogOpen(false);
    setUndoTarget(null);
    setDiscardDialog(null);
    setDiscardLinesDialog(null);
    setDiscardError(null);
    setCommitError(null);
    return () => {
      aiAbortRef.current?.abort();
      aiStreamRef.current?.cancel();
      aiStreamRef.current = null;
      const previous = aiPreviousMessageRef.current;
      if (previous) useCommitMessagePrefs.getState().cancelAiDraft(previous.path);
      aiPreviousMessageRef.current = null;
      aiAbortRef.current = null;
    };
  }, [activePath]);

  useEffect(() => {
    if (!activePath) {
      setSigningInfo(null);
      return;
    }
    let alive = true;
    setSigningInfo(null);
    void loadSigningInfo(activePath)
      .then((info) => {
        if (alive) setSigningInfo(info);
      })
      .catch(() => {
        if (alive) setSigningInfo(null);
      });
    return () => {
      alive = false;
    };
  }, [activePath, signingRevision]);

  useEffect(() => {
    let prev = useCommitPrefs.getState().messageTemplate;
    return useCommitPrefs.subscribe((s) => {
      if (s.messageTemplate === prev) return;
      prev = s.messageTemplate;
      const raw = s.messageTemplate;
      if (!raw.trim()) return;
      if (activePath && !useCommitMessagePrefs.getState().drafts[activePath]?.amend) {
        setMessage((m) => (m.trim() === "" ? raw : m));
      }
    });
  }, [activePath, setMessage]);

  const { conflictRows, stagedRows, unstagedRows } = useMemo(() => buildChangeSections(entries), [entries]);
  const changeRows = useMemo(
    () => conflictRows.concat(stagedRows, unstagedRows),
    [conflictRows, stagedRows, unstagedRows],
  );

  useEffect(() => {
    const validIds = new Set(changeRows.map((r) => r.id));
    setSelectedRowId((prev) => followedRowId(changeRows, prev));
    setAnchorRowId((prev) => followedRowId(changeRows, prev));
    setMultiSelectedIds((prev) => {
      const next = new Set([...prev].filter((id) => validIds.has(id)));
      return next.size === prev.size ? prev : next;
    });
  }, [changeRows]);

  // ID 68: apply the incoming branch's remembered file once that branch's own rows exist.
  const branchRestore = useBranchRestore((s) => s.request);
  const branchRestoredRef = useRef(0);
  useEffect(() => {
    const file = branchRestore?.file;
    if (!branchRestore || !file || branchRestoredRef.current === branchRestore.id) return;
    if (branchRestore.path !== activePath || branchRestore.branch !== currentBranch || !changeRows.some((r) => r.id === file)) return;
    branchRestoredRef.current = branchRestore.id;
    setSelectedRowId(file);
    setAnchorRowId(file);
    setMultiSelectedIds(new Set([file]));
  }, [branchRestore, activePath, currentBranch, changeRows]);

  const selectedRow = useMemo(
    () => changeRows.find((r) => r.id === selectedRowId) ?? null,
    [changeRows, selectedRowId],
  );

  const selectedPath = selectedRow?.path ?? null;
  const selectedBinary = !!selectedRow?.entry.binary;
  const selectedIsConflict = selectedRow?.sector === "conflict";
  const selectedUntracked = !!selectedRow?.entry.untracked;
  const selectedSector = selectedRow?.sector ?? null;
  const selectedSignature = selectedRow
    ? [
        selectedRow.entry.index_status,
        selectedRow.entry.worktree_status,
        selectedRow.entry.additions_staged,
        selectedRow.entry.deletions_staged,
        selectedRow.entry.additions_unstaged,
        selectedRow.entry.deletions_unstaged,
      ].join("|")
    : "";

  const stagingMode = diffViewMode === "stage";
  const diffKey = JSON.stringify([activePath, selectedPath, selectedSector, selectedRow?.entry.previous_path, selectedSignature]);
  const diffPayload = diffPayloadState?.key === diffKey ? diffPayloadState.payload : null;
  const diffFailed = diffFailureKey === diffKey;
  const diffLoading = diffLoadingState || (stagingMode && !!selectedPath && !selectedIsConflict && !diffPayload && !diffFailed);

  const loadDiff = useCallback(async () => {
    const request = ++diffRequestRef.current;
    const current = () => request === diffRequestRef.current && useRepoStore.getState().activePath === activePath;
    const setDiffPayload = (payload: FileDiffResponse | null) => setDiffPayloadState(payload ? { key: diffKey, payload } : null);
    if (!activePath || !selectedPath || !stagingMode || selectedIsConflict) {
      setDiffPayload(null);
      setDiffLoading(false);
      setDiffFailureKey(null);
      return;
    }
    if (selectedBinary) {
      setDiffPayload({ staged: null, unstaged: null, untracked_plain: null, is_binary: true });
      setDiffLoading(false);
      setDiffFailureKey(null);
      return;
    }
    if (isPreviewRepo(activePath)) {
      setDiffPayload({
        staged: null,
        unstaged: "diff --git a/src/components/repo/layout/empty-state.tsx b/src/components/repo/layout/empty-state.tsx\nindex 7d4a91c..9f3a7c1 100644\n--- a/src/components/repo/layout/empty-state.tsx\n+++ b/src/components/repo/layout/empty-state.tsx\n@@ -1,6 +1,18 @@\n import { Button } from \"@/components/ui/button\";\n+import { useMemo } from \"react\";\n+import { useWorkspacePrefs } from \"@/lib/workspace-prefs\";\n\n-export function EmptyState() {\n+export function EmptyState() {\n+  const rounded = useWorkspacePrefs((s) => s.uiDensity);\n   const { t } = useTranslation();",
        untracked_plain: null,
        is_binary: false,
      });
      setDiffLoading(false);
      setDiffFailureKey(null);
      return;
    }
    setDiffLoading(true);
    setDiffFailureKey(null);
    try {
      let r: FileDiffResponse;
      if (selectedUntracked) {
        const preview = await invoke<{ text: string | null; is_binary: boolean; truncated: boolean }>(
          "repo_untracked_file_preview", { path: activePath, file: selectedPath },
        );
        r = { staged: null, unstaged: null, untracked_plain: preview.text, is_binary: preview.is_binary, preview_truncated: preview.truncated };
      } else {
        r = await invoke<FileDiffResponse>("repo_file_diff", { path: activePath, file: selectedPath, untracked: false, includeFingerprint: true });
      }
      if (current()) setDiffPayload(r);
    } catch (e) {
      if (!current()) return;
      toastError(String(e));
      setDiffFailureKey(diffKey);
      setDiffPayload(null);
    } finally {
      if (current()) setDiffLoading(false);
    }
  }, [activePath, selectedPath, stagingMode, selectedIsConflict, selectedBinary, selectedUntracked, diffKey]);
  const latestLoadDiffRef = useRef(loadDiff);
  latestLoadDiffRef.current = loadDiff;

  const settleRef = useRef(false);
  useEffect(() => {
    if (!settleRef.current) {
      void loadDiff();
      return;
    }
    settleRef.current = false;
    const timer = setTimeout(() => void loadDiff(), HELD_KEY_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [loadDiff, selectedSector, selectedSignature]);

  const stableOnReload = useCallback(() => {
    if (activePath) void reloadStatus(activePath);
    void loadDiff();
  }, [activePath, reloadStatus, loadDiff]);

  const parsedDiff = useMemo<ParsedDiff | null>(() => {
    if (!selectedRow || !diffPayload) return null;
    const text =
      selectedRow.sector === "staged" ? diffPayload.staged : diffPayload.unstaged;
    if (!text?.trim()) return null;
    return parseDiffWithHunks(text);
  }, [diffPayload, selectedRow]);

  const selectedRawDiff = selectedSector === "staged" ? diffPayload?.staged : diffPayload?.unstaged;
  useEffect(() => {
    setFocusedHunkIdx(-1);
    setSelectedLines(EMPTY_LINES);
  }, [selectedRowId, stagingMode, selectedRawDiff, diffPayload?.fingerprint]);

  const hunkCount = parsedDiff?.hunks.length ?? 0;

  const onFocusPrevHunk = useCallback(() => {
    setFocusedHunkIdx((i) => (hunkCount === 0 ? -1 : i <= 0 ? hunkCount - 1 : i - 1));
  }, [hunkCount]);

  const onFocusNextHunk = useCallback(() => {
    setFocusedHunkIdx((i) => (hunkCount === 0 ? -1 : i >= hunkCount - 1 ? 0 : i + 1));
  }, [hunkCount]);

  const onToggleLine = useCallback((key: string) => {
    setSelectedLines((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  const onClearSelection = useCallback(() => {
    setSelectedLines(EMPTY_LINES);
  }, []);

  const applyHunkPatches = useCallback(
    (action: ReviewedHunkAction, patches: readonly string[], target?: ReviewedHunks) => {
      if (!patches.length || hunkPendingRef.current || (diffLoading && !target) || !activePath) return;
      const plan = target ?? (selectedRow && diffPayload ? captureReviewedHunks(activePath, selectedRow, diffPayload, action, patches) : null);
      if (!plan) {
        toastError(t("commitActions.changedHunk", { path: selectedPath ?? "" }));
        void latestLoadDiffRef.current();
        return;
      }
      if (useRepoStore.getState().activePath !== plan.path) return;
      hunkPendingRef.current = true;
      setHunkPending(true);
      void (async () => {
        try {
          await indexWrite(plan.path, applyReviewedHunks(plan, invoke, () => useRepoStore.getState().activePath));
        } catch (e) {
          toastError(String(e));
        } finally {
          setSelectedLines(EMPTY_LINES);
          try {
            await reloadStatus(plan.path);
            if (useRepoStore.getState().activePath === plan.path) await latestLoadDiffRef.current();
          } finally {
            hunkPendingRef.current = false;
            setHunkPending(false);
          }
        }
      })();
    },
    [activePath, selectedRow, selectedPath, diffPayload, diffLoading, reloadStatus, t],
  );

  const stageHunk = useCallback(
    (patches: string[]) => applyHunkPatches("stage", patches),
    [applyHunkPatches],
  );

  const unstageHunk = useCallback(
    (patches: string[]) => applyHunkPatches("unstage", patches),
    [applyHunkPatches],
  );

  const requestDiscardHunk = useCallback((patches: string[], count: number) => {
    if (!activePath || !selectedRow || !diffPayload || hunkPendingRef.current || diffLoading) return;
    const plan = captureReviewedHunks(activePath, selectedRow, diffPayload, "discard", patches);
    if (!plan) {
      toastError(t("commitActions.changedHunk", { path: selectedRow.path }));
      void latestLoadDiffRef.current();
      return;
    }
    setDiscardLinesDialog({ plan, count });
  }, [activePath, selectedRow, diffPayload, diffLoading, t]);

  const confirmDiscardLines = useCallback(() => {
    if (!discardLinesDialog) return;
    const { plan } = discardLinesDialog;
    setDiscardLinesDialog(null);
    applyHunkPatches("discard", plan.patches, plan);
  }, [discardLinesDialog, applyHunkPatches]);

  const fileListRef = useRef<FileListHandle>(null);
  const latestSelectedRowRef = useRef(selectedRow);
  latestSelectedRowRef.current = selectedRow;

  const stableOnToggleFile = useCallback(() => {
    const row = latestSelectedRowRef.current;
    if (!activePath || !row) return;
    const action = rowStagingAction(row);
    if (!action) return;
    void (async () => {
      try {
        if (action === "unstage") {
          await unstageFiles(activePath, [row.path]);
        } else {
          await stageFiles(activePath, [row.path]);
        }
      } catch (e) {
        toastError(String(e));
      }
    })();
  }, [activePath, unstageFiles, stageFiles]);

  useCommitPanelHotkeys({
    parsedDiff,
    focusedHunkIdx,
    selectedLines,
    sector:
      selectedRow?.sector === "staged" || selectedRow?.sector === "unstaged"
        ? selectedRow.sector
        : null,
    enabled: stagingMode && !!selectedRow && !selectedIsConflict && !diffLoading && !hunkPending && !discardLinesDialog,
    onClearSelection,
    onFocusPrevHunk,
    onFocusNextHunk,
    onStage: stageHunk,
    onUnstage: unstageHunk,
    onToggleFile: stableOnToggleFile,
  });

  const stagedFiles = useMemo(() => entries.filter((entry) => entry.staged).length, [entries]);

  const latestChangeRowsRef = useRef(changeRows);
  latestChangeRowsRef.current = changeRows;
  const latestAnchorRowIdRef = useRef(anchorRowId);
  latestAnchorRowIdRef.current = anchorRowId;
  const latestMultiSelectedIdsRef = useRef(multiSelectedIds);
  latestMultiSelectedIdsRef.current = multiSelectedIds;
  const visibleRowIdsRef = useRef<string[]>([]);
  const stableOnVisibleRowsChange = useCallback((ids: string[]) => {
    visibleRowIdsRef.current = ids;
    setMultiSelectedIds((previous) => {
      if (previous.size === 0) return previous;
      const hidden = new Set(previous);
      for (const id of ids) {
        hidden.delete(id);
        if (!hidden.size) return previous;
      }
      const next = new Set(previous);
      for (const id of hidden) next.delete(id);
      return next;
    });
  }, []);

  const branchRef = useRef({ activePath, currentBranch });
  branchRef.current = { activePath, currentBranch };
  const handleRowSelect = useCallback((id: string, shiftKey: boolean, settle = false) => {
    if (hunkPendingRef.current) return;
    settleRef.current = settle;
    setSelectedRowId(id);
    if (branchRef.current.activePath) rememberBranchFile(branchRef.current.activePath, branchRef.current.currentBranch, id);
    if (shiftKey) {
      const anchor = latestAnchorRowIdRef.current;
      if (anchor && anchor !== id) {
        const range = visibleSelectionRange(visibleRowIdsRef.current, anchor, id);
        if (range.length > 1) {
          setMultiSelectedIds(new Set(range));
          return;
        }
      }
    }
    setAnchorRowId(id);
    setMultiSelectedIds(new Set([id]));
  }, []);

  const stableOnToggleRow = useCallback(
    async (_entry: StatusEntry, rowId: string) => {
      if (!activePath) return;
      const multiIds = latestMultiSelectedIdsRef.current;
      const rows = latestChangeRowsRef.current;
      const clickedRow = rows.find((r) => r.id === rowId);
      if (!clickedRow) return;
      const action = rowStagingAction(clickedRow);
      if (!action) return;
      const selected = multiIds.size > 1 && multiIds.has(rowId)
        ? rows.filter((r) => multiIds.has(r.id) && r.sector === clickedRow.sector && rowStagingAction(r))
        : [clickedRow];
      const paths = [...new Set(selected.map((r) => r.path))];
      try {
        if (action === "unstage") {
          await unstageFiles(activePath, paths);
        } else {
          await stageFiles(activePath, paths);
        }
      } catch (e) {
        toastError(String(e));
      }
    },
    [activePath, unstageFiles, stageFiles],
  );

  const stableOnBlame = useCallback((path: string) => setBlameTarget(path), []);

  const stageablePaths = useMemo(() => stagingPaths(unstagedRows), [unstagedRows]);
  const stableOnStageAll = useCallback(() => {
    if (!activePath || stageablePaths.length === 0) return;
    void stageFiles(activePath, stageablePaths).catch((e) => toastError(String(e)));
  }, [activePath, stageablePaths, stageFiles]);

  const stableOnUnstageAll = useCallback(() => {
    if (!activePath) return;
    const paths = stagingPaths(stagedRows);
    if (paths.length === 0) return;
    void unstageFiles(activePath, paths).catch((e) => toastError(String(e)));
  }, [activePath, stagedRows, unstageFiles]);

  const stableOnStagePaths = useCallback(
    (paths: string[]) => {
      if (!activePath || paths.length === 0) return;
      const requested = new Set(paths);
      const eligible = latestChangeRowsRef.current.filter((row) => row.sector === "unstaged" && rowStagingAction(row) && requested.has(row.path)).map((row) => row.path);
      if (eligible.length) void stageFiles(activePath, eligible).catch((e) => toastError(String(e)));
    },
    [activePath, stageFiles],
  );

  const stableOnUnstagePaths = useCallback(
    (paths: string[]) => {
      if (!activePath || paths.length === 0) return;
      const requested = new Set(paths);
      const eligible = latestChangeRowsRef.current.filter((row) => row.sector === "staged" && rowStagingAction(row) && requested.has(row.path)).map((row) => row.path);
      if (eligible.length) void unstageFiles(activePath, eligible).catch((e) => toastError(String(e)));
    },
    [activePath, unstageFiles],
  );

  const readDiscardDiffs = useCallback((plan: DiscardPlan) => captureDiscardDiffs(plan, (file) => invoke<FileDiffResponse>("repo_file_diff", { path: plan.repoPath, file: file.path, untracked: file.entry.untracked, includeFingerprint: true })), []);

  const loadDiscardPreview = useCallback(async (plan: DiscardPlan) => {
    discardPendingRef.current = true;
    setDiscardPending(true);
    try {
      const fresh = await invoke<StatusEntry[]>("repo_status", { path: plan.repoPath });
      const next = await readDiscardDiffs(refreshDiscardPlan(plan, fresh));
      if (useRepoStore.getState().activePath !== plan.repoPath) return;
      if (next.files.length && !discardPlanVerified(next)) throw new Error(t("commitActions.missingFingerprint"));
      setDiscardDialog(next.files.length ? next : null);
      setDiscardError(null);
    } catch (e) {
      if (useRepoStore.getState().activePath === plan.repoPath) setDiscardError(translateKnownError(e instanceof Error ? e.message : String(e)));
    } finally {
      discardPendingRef.current = false;
      setDiscardPending(false);
    }
  }, [readDiscardDiffs, t]);

  const openDiscardPlan = useCallback((rows: ChangeRow[]) => {
    if (!activePath || discardPendingRef.current) return;
    const plan = makeDiscardPlan(activePath, rows);
    if (!plan.files.length) return;
    setDiscardError(null);
    setDiscardDialog(plan);
    void loadDiscardPreview(plan);
  }, [activePath, loadDiscardPreview]);

  const stableOnDiscardPaths = useCallback(
    (paths: string[], worktreeOnly: boolean) => {
      const selectedPaths = new Set(paths);
      openDiscardPlan(latestChangeRowsRef.current.filter((row) => selectedPaths.has(row.path) && row.sector === (worktreeOnly ? "unstaged" : "staged")));
    },
    [openDiscardPlan],
  );

  const stableOnIgnore = useCallback(
    (patterns: string[]) => {
      if (!activePath || patterns.length === 0) return;
      void invoke("add_to_gitignore", { path: activePath, patterns, literalPaths: true })
        .then(() => reloadStatus(activePath))
        .catch((e) => toastError(String(e)));
    },
    [activePath, reloadStatus],
  );

  const stableOnDiscardAllStaged = useCallback(() => {
    openDiscardPlan(stagedRows);
  }, [openDiscardPlan, stagedRows]);

  const discardOne = useCallback(
    (rowId: string) => {
      if (!activePath) return;
      const multiIds = latestMultiSelectedIdsRef.current;
      const rows = latestChangeRowsRef.current;

      const clickedRow = rows.find((r) => r.id === rowId);
      if (!clickedRow) return;

      openDiscardPlan(multiIds.size > 1 && multiIds.has(rowId) ? rows.filter((r) => multiIds.has(r.id)) : [clickedRow]);
    },
    [activePath, openDiscardPlan],
  );

  const confirmDiscard = useCallback(async (plan: DiscardPlan) => {
    if (discardPendingRef.current || !discardPlanVerified(plan) || useRepoStore.getState().activePath !== plan.repoPath) return;
    discardPendingRef.current = true;
    setDiscardPending(true);
    setDiscardError(null);
    setDiscardDialog(plan);
    let completedGroups = 0;
    try {
      const fresh = await invoke<StatusEntry[]>("repo_status", { path: plan.repoPath });
      const changed = changedDiscardPaths(plan, fresh);
      if (changed.length) throw new Error(t("commitActions.changedFiles", { paths: changed.join(", ") }));
      const currentDiffs = await readDiscardDiffs(plan);
      const changedContents = changedDiscardContents(plan, currentDiffs);
      if (changedContents.length) throw new Error(t("commitActions.changedFiles", { paths: changedContents.join(", ") }));
      if (useRepoStore.getState().activePath !== plan.repoPath) return;
      for (const group of discardPlanGroups(plan)) {
        await invoke(group.scope === "worktree" ? "git_discard_worktree_changes" : "git_discard_files", {
          path: plan.repoPath,
          files: group.files.map((file) => file.path),
          untracked: group.files.map((file) => file.entry.untracked),
          expectedFingerprints: group.files.map((file) => file.diff!.fingerprint!),
        });
        completedGroups += 1;
      }
      if (useRepoStore.getState().activePath === plan.repoPath) setDiscardDialog(null);
    } catch (e) {
      const error = translateKnownError(e instanceof Error ? e.message : String(e));
      if (useRepoStore.getState().activePath === plan.repoPath) {
        setDiscardError(completedGroups > 0 ? t("commitActions.partialDiscard", { error }) : error);
      }
    } finally {
      discardPendingRef.current = false;
      setDiscardPending(false);
      await reloadStatus(plan.repoPath);
      if (useRepoStore.getState().activePath === plan.repoPath) void loadDiff();
    }
  }, [reloadStatus, loadDiff, readDiscardDiffs, t]);

  const refreshDiscardPreview = useCallback(async () => {
    const plan = discardDialog;
    if (!plan || discardPendingRef.current) return;
    await loadDiscardPreview(plan);
    await reloadStatus(plan.repoPath);
  }, [discardDialog, loadDiscardPreview, reloadStatus]);

  const runAiGeneration = useCallback(async (hint?: string) => {
    if (!activePath || stagedRows.length === 0 || isCommitting(activePath)) return;
    aiAbortRef.current?.abort();
    aiStreamRef.current?.cancel();
    const controller = new AbortController();
    aiAbortRef.current = controller;
    const previousMessage = aiPreviousMessageRef.current?.message ?? useCommitMessagePrefs.getState().drafts[activePath]?.message ?? "";
    const previousResultShown = aiPreviousMessageRef.current?.resultShown ?? aiResultShown;
    aiPreviousMessageRef.current = { path: activePath, message: previousMessage, controller, resultShown: previousResultShown };
    useCommitMessagePrefs.getState().beginAiDraft(activePath);
    const stream = createCommitDraftStream((message) => {
      if (!controller.signal.aborted && aiAbortRef.current === controller) setAiPreview({ path: activePath, message });
    });
    aiStreamRef.current = stream;
    setAiPreview(null);
    setAiGenerating(true);
    setAiResultShown(true);
    let backupFinalized = false;
    try {
      const msg = await generateFreshCommitDraft({
        signal: controller.signal,
        readDiff: () => invoke<string>("repo_staged_diff", { path: activePath }),
        generate: (diff, signal) => generateAiCommitMessage(diff, activePath, { hint, signal, onDelta: (partial) => stream.push(partial) }),
      });
      if (controller.signal.aborted) return;
      stream.cancel();
      useCommitMessagePrefs.getState().completeAiDraft(activePath, msg);
      backupFinalized = true;
      setAiPreview(null);
      setAiResultShown(true);
    } catch (e) {
      if (controller.signal.aborted || (e instanceof AiError && e.kind === "aborted")) return;
      useCommitMessagePrefs.getState().cancelAiDraft(activePath);
      backupFinalized = true;
      stream.cancel();
      setAiPreview(null);
      setAiResultShown(previousResultShown);
      toastError(e instanceof StagedCommitContextChanged || e instanceof EmptyGeneratedCommitDraft ? t(e.message) : e instanceof Error ? e.message : String(e));
    } finally {
      if (aiAbortRef.current === controller) {
        if (!backupFinalized) {
          useCommitMessagePrefs.getState().cancelAiDraft(activePath);
          setAiResultShown(previousResultShown);
        }
        aiAbortRef.current = null;
        aiStreamRef.current = null;
        stream.cancel();
        aiPreviousMessageRef.current = null;
        setAiPreview(null);
        setAiGenerating(false);
      }
    }
  }, [activePath, stagedRows.length, aiResultShown, t]);

  const onGenerateAiMessage = useCallback((hint?: string) => {
    if (!activePath || stagedRows.length === 0) return;
    if (!isAiConfigured()) {
      setAiSetupOpen(true);
      return;
    }
    void runAiGeneration(hint);
  }, [activePath, stagedRows.length, runAiGeneration]);

  const cancelAiGeneration = useCallback(() => {
    aiAbortRef.current?.abort();
    aiAbortRef.current = null;
    aiStreamRef.current?.cancel();
    aiStreamRef.current = null;
    const previous = aiPreviousMessageRef.current;
    if (previous) useCommitMessagePrefs.getState().cancelAiDraft(previous.path);
    if (previous) setAiResultShown(previous.resultShown);
    aiPreviousMessageRef.current = null;
    setAiPreview(null);
    setAiGenerating(false);
  }, []);

  const preflightReason = useCommitMessagePrefs(s => commitPreflight({
    message: previewMessage ?? (activePath && s.drafts[activePath]?.message) ?? "",
    stagedFiles,
    conflictFiles: conflictRows.length,
    amend,
  }));
  const showAiResult = useCommitMessagePrefs(s => aiResultShown && (aiGenerating ||
    !!(previewMessage ?? (activePath && s.drafts[activePath]?.message))?.trim()));
  const latestComposerActionsRef = useRef({ commit: (_push?: boolean) => {}, toggleAmend: () => {} });
  const [composerActions] = useState(() => ({
    commit: () => latestComposerActionsRef.current.commit(),
    commitAndPush: () => latestComposerActionsRef.current.commit(true),
    toggleAmend: () => latestComposerActionsRef.current.toggleAmend(),
    stash: () => setStashOpen(true),
    split: () => setSplitOpen(true),
    applyPatch: () => setApplyPatchOpen(true),
    explainIgnore: () => setIgnoreExplanationOpen(true),
  }));
  const stableOnGenerateAi = useCallback(() => onGenerateAiMessage(), [onGenerateAiMessage]);
  const stableOnSetLanguage = useCallback((lang: string | undefined) => {
    if (activePath) setRepoAiLanguage(activePath, lang);
  }, [activePath, setRepoAiLanguage]);
  const stableOnUndo = useCallback(() => {
    if (!activePath) return;
    void readCommitHead(activePath).then((head) => {
      if (useRepoStore.getState().activePath !== activePath) return;
      setUndoTarget({ ...head, path: activePath });
      setUndoDialogOpen(true);
    }).catch((e) => toastError(e instanceof Error ? e.message : String(e)));
  }, [activePath]);
  const stableOnExportPatch = useCallback((staged: boolean) => {
    if (!activePath) return;
    exportChangesPatch(activePath, staged)
      .then((file) => { if (file) toast.success(t("patches.exportedChangesToast", { file })); })
      .catch((e) => toastError(String(e)));
  }, [activePath, t]);
  const nothingStaged = !amendMode && stagedFiles === 0;
  const stageFirst = nothingStaged && stageablePaths.length > 0 && conflictRows.length === 0;
  const blockReason = preflightReason === "missingSubject" && nothingStaged && !stageFirst ? "emptyIndex"
    : preflightReason === "emptyIndex" && stageFirst ? null
    : preflightReason;
  const [commitAttempted, setCommitAttempted] = useState(false);
  useEffect(() => setCommitAttempted(false), [blockReason]);
  const pushAfterCommitRef = useRef(false);
  if (!activePath) return null;

  const canCommit = draftsReady && !aiGenerating && !amendLoading && blockReason === null;
  const canStash = changeRows.length > 0;
  const amendMayBePublished = amendMode && hasUpstream && aheadCount === 0;

  const toggleAmend = async () => {
    if (isCommitting(activePath) || aiGenerating || amendLoading || !draftsReady) return;
    if (amendMode) {
      useCommitMessagePrefs.getState().cancelAmend(activePath);
      return;
    }
    setAmendLoading(true);
    try {
      // Read actual HEAD even if history hides T3 checkpoints.
      const head = await readCommitHead(activePath);
      useCommitMessagePrefs.getState().beginAmend(activePath, head.hash, head.commitMessage);
    } catch (e) {
      toastError(e instanceof Error ? e.message : String(e));
    } finally {
      setAmendLoading(false);
    }
  };

  const performCommit = async (confirmation?: IdentityConfirmation) => {
    if (!canCommit || isCommitting(activePath)) return;
    const message = previewMessage ?? useCommitMessagePrefs.getState().drafts[activePath]?.message ?? "";
    const { subject, body } = splitCommitMessage(message);
    const { profile, group } = commitIdentityAssignment(activePath);
    if (confirmation && (amendMode || confirmation.revision !== identityRevision.current || confirmation.profile !== profile)) return;
    const checkAssignment = () => {
      const current = commitIdentityAssignment(activePath);
      if (current.group !== group || current.profile !== profile) throw new Error("__COMMIT_IDENTITY_CHANGED__");
    };
    const onScreen = () => mountedRef.current && useRepoStore.getState().activePath === activePath;
    setCommitting(activePath, true);
    setCommitError(null);
    let stagedHere: string[] = [];
    try {
      const failedWrite = await indexWritesDone(activePath).then(() => null, String);
      if (failedWrite) {
        setCommitError(translateKnownError(failedWrite));
        return;
      }
      // A watcher can lag behind an external Git operation. Re-read before mutation.
      const [freshEntries, head] = await Promise.all([
        invoke<StatusEntry[]>("repo_status", { path: activePath }),
        amendMode
          ? readCommitHead(activePath)
          : Promise.resolve(undefined),
      ]);
      checkAssignment();
      const freshSections = buildChangeSections(freshEntries);
      const shown = new Set(stageFirst && freshSections.stagedRows.length === 0 ? stageablePaths : []);
      const toStage = stagingPaths(freshSections.unstagedRows).filter((file) => shown.has(file));
      const reason = commitPreflight({
        message,
        stagedFiles: freshSections.stagedRows.length + toStage.length,
        conflictFiles: freshSections.conflictRows.length,
        amend,
        headHash: head?.hash,
      });
      if (reason) {
        const error = t(`commitGuidance.preflight.${reason}`);
        setCommitError(error);
        if (!onScreen()) toastError(error);
        void reloadStatus(activePath);
        return;
      }
      const fullMessage = joinCommitMessage(subject.trim(), body.trim()).trim();
      if (amendMode) {
        await amendCommit(activePath, fullMessage, amend?.hash);
      } else {
        let identity = confirmation?.identity;
        if (profile && !identity) {
          identity = await invoke<CommitIdentity>("commit_identity_preview", { path: activePath });
          checkAssignment();
          if (!matchesCommitProfile(identity, profile)) {
            if (onScreen()) setIdentityConfirmation({ revision: identityRevision.current, identity, profile });
            else toastError(t("commitIdentity.description"));
            return;
          }
        }
        stagedHere = toStage;
        if (toStage.length) await invoke("stage_files", { path: activePath, files: toStage });
        await commitChanges(activePath, fullMessage, identity);
      }
      useCommitMessagePrefs.getState().completeCommit(activePath, getCommitMessageTemplate());
      setAiResultShown(false);
      if (pushAfterCommitRef.current) void pushWhenIdle(activePath);
    } catch (e) {
      if (stagedHere.length) await unstageFiles(activePath, stagedHere).catch(() => {});
      const rawError = e instanceof Error ? e.message : String(e);
      const error = rawError.includes("__COMMIT_IDENTITY_CHANGED__") ? t("commitIdentity.changed")
        : rawError.includes("__COMMIT_IDENTITY_OPERATION__") ? t("commitIdentity.operation")
        : rawError.includes("__HEAD_CHANGED__") ? t("commitGuidance.preflight.amendTargetChanged")
        : formatBackendError(rawError);
      setCommitError(error);
      toastError(error);
    } finally {
      setCommitting(activePath, false);
    }
  };

  const onCommit = (push = false) => {
    if (isCommitting(activePath) || identityConfirmation) return;
    if (blockReason !== null) {
      setCommitAttempted(true);
      if (blockReason === "missingSubject") focusCommitMessage();
      return;
    }
    if (!canCommit) return;
    pushAfterCommitRef.current = push;
    if (amendMayBePublished) setPublishedAmendOpen(true);
    else void performCommit();
  };
  latestComposerActionsRef.current = { commit: onCommit, toggleAmend: () => void toggleAmend() };

  const onPanelKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement;
    if (event.defaultPrevented || !event.currentTarget.contains(target)) return;
    const modifier = event.metaKey || event.ctrlKey;
    if (modifier && event.key === "Enter" && !event.nativeEvent.isComposing && !target.closest(".monaco-editor")) {
      event.preventDefault();
      flushCommitDrafts();
      onCommit();
      return;
    }
    if (modifier || event.altKey || event.shiftKey) return;
    const diff = event.currentTarget.querySelector<HTMLElement>("[data-diff-scroller]");
    if (event.key === "ArrowRight" && diff && target.closest("[data-change-row-id]")) {
      event.preventDefault();
      diff.focus();
    } else if (event.key === "ArrowLeft" && diff?.contains(target) && diff.scrollLeft <= 0) {
      event.preventDefault();
      fileListRef.current?.focusSelection();
    }
  };

  return (
    <div className="relative flex min-h-0 flex-1 flex-col outline-none" tabIndex={-1} onKeyDown={onPanelKeyDown}>
      {blameTarget && activePath && (
        <div className="absolute inset-0 z-50 overflow-hidden">
          <Suspense fallback={null}><GitBlameSheet
            path={activePath}
            file={blameTarget}
            onClose={() => setBlameTarget(null)}
          /></Suspense>
        </div>
      )}

      <MergeStatusBanner path={activePath} />
      <RebaseStatusBanner path={activePath} />

      <div ref={splitContainerRef} className="min-h-0 min-w-0 flex-1 overflow-hidden" data-testid="commit-split-container">
        <ResizablePanelGroup
          orientation={orientation}
          groupRef={groupRef}
          id="commit-panel-layout"
          defaultLayout={layouts[orientation]}
          onLayoutChanged={(layout, meta) => {
            const saved = commitPanelLayoutToPersist(layout, meta.isUserInteraction);
            if (!saved) return;
            layouts[orientation] = saved;
            writeLocalStorageDebounced(COMMIT_PANEL_LAYOUT_KEYS[orientation], JSON.stringify(saved));
          }}
        >
          <ResizablePanel
            id="files"
            defaultSize="32%"
            minSize={orientation === "horizontal" ? 220 * uiScale : splitSize.height > 0 ? Math.min(160 * uiScale, splitSize.height * 0.6) : "20%"}
            maxSize={orientation === "horizontal" ? "78%" : "65%"}
            className="flex flex-col"
          >
            <VirtualFileList
              ref={fileListRef}
              key={activePath}
              conflictRows={conflictRows}
              stagedRows={stagedRows}
              unstagedRows={unstagedRows}
              selectedRowId={selectedRowId}
              multiSelectedIds={multiSelectedIds}
              activePath={activePath}
              onReload={stableOnReload}
              onStageAll={stableOnStageAll}
              onUnstageAll={stableOnUnstageAll}
              onDiscardAllStaged={stableOnDiscardAllStaged}
              onSelect={handleRowSelect}
              onToggle={stableOnToggleRow}
              onDiscard={discardOne}
              onBlame={stableOnBlame}
              onIgnore={stableOnIgnore}
              onStagePaths={stableOnStagePaths}
              onUnstagePaths={stableOnUnstagePaths}
              onDiscardPaths={stableOnDiscardPaths}
              onVisibleRowsChange={stableOnVisibleRowsChange}
            />
          </ResizablePanel>

          <ResizableHandle className="bg-border/60" />

          <ResizablePanel id="diff" defaultSize="68%" minSize={orientation === "horizontal" ? 340 * uiScale : splitSize.height > 0 ? Math.min(140 * uiScale, splitSize.height * 0.35) : "20%"} className="flex min-h-0 min-w-0 flex-col">
            {selectedIsConflict && activePath ? (
              <CommitPanelConflictPlaceholder
                filePath={selectedPath ?? ""}
                repoPath={activePath}
              />
            ) : (
              <DiffViewer
                repoPath={activePath}
                selectedRow={selectedRow}
                isBinary={selectedBinary}
                onReload={stableOnReload}
                onBlame={stableOnBlame}
                viewMode={diffViewMode}
                onViewModeChange={setDiffViewMode}
                diffPayload={diffPayload}
                diffLoading={diffLoading || hunkPending}
                diffFailed={diffFailed}
                onStageHunk={stageHunk}
                onUnstageHunk={unstageHunk}
                onDiscardHunk={requestDiscardHunk}
                parsedDiff={parsedDiff}
                focusedHunkIdx={focusedHunkIdx}
                selectedLines={selectedLines}
                onToggleLine={onToggleLine}
                onClearSelection={onClearSelection}
              />
            )}
          </ResizablePanel>
        </ResizablePanelGroup>
      </div>

      <div className="shrink-0 border-t border-border/60">
        {showAiResult ? (
          <AiResultActions
            className="px-1.5 pt-1.5"
            busy={aiGenerating}
            disabled={stagedFiles === 0}
            onRegenerate={() => onGenerateAiMessage()}
            onRefine={(hint) => onGenerateAiMessage(hint)}
            onCancel={cancelAiGeneration}
          />
        ) : null}

        <CommitComposer
          key={activePath}
          path={activePath}
          previewMessage={previewMessage}
          setCommitError={setCommitError}
          onSubjectChange={handleSubjectChange}
          onBodyChange={handleBodyChange}
          committing={committing}
          draftsReady={draftsReady}
          amendMode={amendMode}
          amendHash={amend?.hash}
          amendMayBePublished={amendMayBePublished}
          canAmend={!!latestCommit && draftsReady && !amendLoading}
          blockReason={blockReason}
          commitAttempted={commitAttempted}
          commitError={commitError}
          cleanTree={changeRows.length === 0}
          stageFirst={stageFirst}
          commitFiles={stageFirst ? stageablePaths.length : stagedFiles}
          currentBranch={currentBranch}
          canStash={canStash}
          aiGenerating={aiGenerating}
          aiReady={aiReady}
          stagedFiles={stagedFiles}
          effectiveLanguage={effectiveLanguage}
          repoAiLanguage={repoAiLanguage}
          globalAiLanguage={globalAiLanguage}
          canUndo={!!latestCommit && (!hasUpstream || aheadCount > 0)}
          signingInfo={signingInfo}
          onCommit={composerActions.commit}
          onCommitAndPush={composerActions.commitAndPush}
          onGenerateAi={stableOnGenerateAi}
          onSetLanguage={stableOnSetLanguage}
          onToggleAmend={composerActions.toggleAmend}
          onStash={composerActions.stash}
          onUndo={stableOnUndo}
          onSplitCommits={entries.length > 0 ? composerActions.split : undefined}
          onExportPatch={patchFilesSupported() ? stableOnExportPatch : undefined}
          onApplyPatch={patchFilesSupported() ? composerActions.applyPatch : undefined}
          onExplainIgnore={composerActions.explainIgnore}
        />
      </div>

      {applyPatchOpen && activePath ? (
        <Suspense fallback={null}><ApplyPatchDialog open path={activePath} onClose={() => setApplyPatchOpen(false)} /></Suspense>
      ) : null}

      {ignoreExplanationOpen && activePath ? (
        <Suspense fallback={null}><IgnoreExplanationDialog path={activePath} onClose={() => setIgnoreExplanationOpen(false)} /></Suspense>
      ) : null}

      {identityConfirmation && (
        <AlertDialog open onOpenChange={(open) => { if (!open) setIdentityConfirmation(null); }}>
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>{t("commitIdentity.title")}</AlertDialogTitle>
              <AlertDialogDescription>{t("commitIdentity.description")}</AlertDialogDescription>
            </AlertDialogHeader>
            <dl className="grid gap-2 break-words text-sm">
              <div>
                <dt className="text-muted-foreground">{t("commitIdentity.profile", { label: identityConfirmation.profile.label })}</dt>
                <dd>{identityConfirmation.profile.name} &lt;{identityConfirmation.profile.email}&gt;</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t("commitIdentity.author")}</dt>
                <dd>{identityConfirmation.identity.author.name} &lt;{identityConfirmation.identity.author.email}&gt;</dd>
              </div>
              <div>
                <dt className="text-muted-foreground">{t("commitIdentity.committer")}</dt>
                <dd>{identityConfirmation.identity.committer.name} &lt;{identityConfirmation.identity.committer.email}&gt;</dd>
              </div>
            </dl>
            <AlertDialogFooter>
              <AlertDialogCancel size="sm">{t("common.cancel")}</AlertDialogCancel>
              <AlertDialogAction size="sm" onClick={() => {
                setIdentityConfirmation(null);
                void performCommit(identityConfirmation);
              }}>{t("commitIdentity.continue")}</AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      )}

      <AlertDialog open={publishedAmendOpen} onOpenChange={setPublishedAmendOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("commitGuidance.publishedAmendTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("commitGuidance.publishedAmendDescription", { hash: amend?.hash.slice(0, 8) ?? "" })}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel size="sm">{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction size="sm" onClick={() => void performCommit()}>{t("common.amend")}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Suspense fallback={null}>
      {splitOpen && activePath ? (
        <CommitSplitDialog aiAvailable={aiReady} open={splitOpen} onOpenChange={setSplitOpen} path={activePath} />
      ) : null}

      {stashUsed && (
        <StashCreateDialog
          open={stashOpen}
          onClose={() => setStashOpen(false)}
          path={activePath}
        />
      )}

      {aiSetupUsed && (
        <AiSetupDialog
          open={aiSetupOpen}
          onOpenChange={setAiSetupOpen}
          onReady={() => void runAiGeneration()}
        />
      )}

      {discardUsed && (
        <CommitDiscardDialog
          plan={discardDialog}
          busy={discardPending}
          error={discardError}
          onClose={() => setDiscardDialog(null)}
          onConfirm={(plan) => void confirmDiscard(plan)}
          onRefresh={() => void refreshDiscardPreview()}
          onStash={() => { setDiscardDialog(null); setStashOpen(true); }}
        />
      )}

      </Suspense>

      <AlertDialog
        open={discardLinesDialog !== null}
        onOpenChange={(open) => { if (!open) setDiscardLinesDialog(null); }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("commitPanel.discardDialogTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("commitPanel.discardLinesConfirm", {
                count: discardLinesDialog?.count ?? 0,
              })}
              <span className="mt-2 block break-all font-mono text-xs">{discardLinesDialog?.plan.file}</span>
              <span className="mt-1 block">{t("commitActions.discardKeepStaged")}</span>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel size="sm">{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              size="sm"
              onClick={confirmDiscardLines}
            >
              {t("commitPanel.discardVerb")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={undoDialogOpen}
        onOpenChange={(open) => { if (!open) setUndoDialogOpen(false); }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("commitPanel.undoConfirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("commitPanel.undoConfirmDesc", {
                subject: undoTarget ? splitCommitMessage(undoTarget.commitMessage).subject : "",
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel size="sm">{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              size="sm"
              onClick={() => {
                setUndoDialogOpen(false);
                if (!undoTarget || isCommitting(undoTarget.path)) return;
                const target = undoTarget;
                setCommitting(target.path, true);
                void (async () => {
                  try {
                    const freshHead = await readCommitHead(target.path);
                    if (freshHead.hash !== target.hash) throw new Error(t("commitGuidance.headChanged"));
                    await gitReset(target.path, "HEAD~1", "soft", target.hash);
                    useCommitMessagePrefs.getState().cancelAmend(target.path);
                    useCommitMessagePrefs.getState().setMessage(target.path, target.commitMessage);
                  } catch (e) {
                    const error = e instanceof Error ? e.message : String(e);
                    toastError(error.includes("__HEAD_CHANGED__") ? t("commitGuidance.headChanged") : error);
                  } finally {
                    setCommitting(target.path, false);
                  }
                })();
              }}
            >
              {t("commitPanel.undoVerb")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
