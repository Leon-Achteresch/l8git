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
import { useExplainSheet } from "@/components/ai/use-explain-sheet";
import { GitBlameSheet } from "@/components/repo/blame/git-blame-sheet";
import { Button } from "@/components/ui/button";
import { DropdownMenuCheckboxItem, DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { KeepWhileLoading } from "@/components/ui/keep-while-loading";
import { backendErrorCode } from "@/lib/backend-error";
import {
  firstShownFile,
  knownCommitDetails,
  knownCommitFileDiff,
  readCommitDetails,
  readCommitFileDiff,
  type CommitDetails,
} from "@/lib/commit-details";
import { rawCommitHeader } from "@/lib/commit-inspect-metadata";
import { copyText } from "@/lib/copy-text";
import { toastError } from "@/lib/error-toast";
import { externalToolsSupported, openExternalDiff } from "@/lib/external-tools";
import { isTarget, useGithubTarget } from "@/lib/github-ui/target";
import { isHubPath } from "@/lib/hub/store";
import { hasRepoViewState, rememberedCommitFile, saveRepoViewState } from "@/lib/repo-view-state";
import { useRepoStore } from "@/lib/repo-store";
import { X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { CommitDecisionTrail } from "../github/commit-decision-trail";
import { CommitInspectDiff, type FileDiffPayload } from "./commit-inspect-diff";
import { CommitInspectFileTabs } from "./commit-inspect-file-tabs";
import { CommitInspectNote } from "./commit-inspect-note";
import { CommitInspectSummary } from "./commit-inspect-summary";
import { OverflowMenu } from "./overflow-menu";

const HELD_KEY_SETTLE_MS = 120;

type DiffError = "readFailed" | "missingLocalContent" | null;
type ExtraPanel = "note" | "trail" | "metadata";

export function CommitInspectDetail({
  path,
  commitHash,
  onClose,
  readOnly = false,
  focusFile,
}: {
  path: string;
  commitHash: string | null;
  onClose: () => void;
  readOnly?: boolean;
  /** File to open first, e.g. the path a followed file had at this commit. */
  focusFile?: string;
}) {
  const { t } = useTranslation();
  // Read at load time only: a changed focus must not refetch the commit.
  const focusFileRef = useRef(focusFile);
  focusFileRef.current = focusFile;
  const inspectKey = JSON.stringify([path, commitHash]);
  const appliedFocus = useRef<{ key: string; file?: string } | null>(null);
  const inspectEpoch = useRef(0);
  const diffEpoch = useRef(0);
  const [inspectState, setInspectState] = useState({ key: '', payload: null as CommitDetails | null, loading: false, failed: false });
  const payload = (inspectState.key === inspectKey ? inspectState.payload : null) ?? (commitHash ? knownCommitDetails(path, commitHash) : null) ?? null;
  const loading = !!commitHash && (inspectState.key !== inspectKey || inspectState.loading);
  const failed = inspectState.key === inspectKey && inspectState.failed;
  const [fileSelection, setFileSelection] = useState(() => {
    const file = commitHash ? rememberedCommitFile(path, commitHash) : undefined;
    return { key: file ? inspectKey : '', file: file ?? null };
  });
  const selectedFile = fileSelection.key === inspectKey ? fileSelection.file : payload ? firstShownFile(payload.files, focusFile)?.path ?? null : null;
  const setSelectedFile = useCallback((next: string | null | ((current: string | null) => string | null)) => {
    setFileSelection(previous => ({ key: inspectKey, file: typeof next === 'function' ? next(previous.key === inspectKey ? previous.file : null) : next }));
  }, [inspectKey]);
  const selectedEntry = useMemo(() => payload?.files.find(file => file.path === selectedFile), [payload, selectedFile]);
  const previousFile = selectedEntry?.previous_path ?? undefined;
  const diffKey = JSON.stringify([path, commitHash, selectedFile, previousFile]);
  const [diffState, setDiffState] = useState({ key: '', data: null as FileDiffPayload | null, loading: false, error: null as DiffError });
  const fileDiff = (diffState.key === diffKey ? diffState.data : null) ?? (commitHash && selectedFile ? knownCommitFileDiff(path, commitHash, selectedFile, previousFile) : null) ?? null;
  const diffError = diffState.key === diffKey ? diffState.error : null;
  const diffLoading = !!commitHash && !!selectedFile && !fileDiff && !diffError;
  const [blameActive, setBlameActive] = useState(false);
  const blameOpen = blameActive && !!selectedFile;
  const [fileQuery, setFileQuery] = useState("");
  const [restoreDialog, setRestoreDialog] = useState<{ path: string; commitHash: string; files: string[] } | null>(null);
  const explain = useExplainSheet();
  const target = useGithubTarget(path);
  const trailTarget = isTarget(target) && !!commitHash && /^[0-9a-f]{40,64}$/i.test(commitHash) ? target : null;
  const [extraState, setExtraState] = useState<{ key: string; panel: ExtraPanel } | null>(null);
  const extraPanel = extraState?.key === inspectKey ? extraState.panel : null;
  const rootRef = useRef<HTMLElement>(null);
  const extraRef = useRef<HTMLElement>(null);
  const focusExtraRef = useRef(false);

  const loadInspect = useCallback(async (fresh = false) => {
    const epoch = ++inspectEpoch.current;
    if (!commitHash) {
      setInspectState({ key: inspectKey, payload: null, loading: false, failed: false });
      return;
    }
    setInspectState(previous => ({ key: inspectKey, payload: previous.key === inspectKey ? previous.payload : null, loading: true, failed: false }));
    try {
      const out = await readCommitDetails(path, commitHash, fresh);
      if (inspectEpoch.current !== epoch) return;
      setInspectState({ key: inspectKey, payload: out, loading: false, failed: false });
      setSelectedFile(current => firstShownFile(out.files, current, focusFileRef.current)?.path ?? null);
    } catch (error) {
      if (inspectEpoch.current !== epoch) return;
      setInspectState({ key: inspectKey, payload: null, loading: false, failed: true });
      toastError(String(error));
    }
  }, [path, commitHash, inspectKey, setSelectedFile]);

  useEffect(() => {
    if (!payload || appliedFocus.current?.key === inspectKey && appliedFocus.current.file === focusFile) return;
    appliedFocus.current = { key: inspectKey, file: focusFile };
    if (focusFile && payload?.files.some(file => file.path === focusFile)) setSelectedFile(focusFile);
  }, [focusFile, inspectKey, payload, setSelectedFile]);

  const loadFileDiff = useCallback(async (fresh = false) => {
    const epoch = ++diffEpoch.current;
    if (!commitHash || !selectedFile) {
      setDiffState({ key: diffKey, data: null, loading: false, error: null });
      return;
    }
    setDiffState({ key: diffKey, data: null, loading: true, error: null });
    try {
      const out = await readCommitFileDiff(path, commitHash, selectedFile, previousFile, fresh);
      if (diffEpoch.current !== epoch) return;
      setDiffState({ key: diffKey, data: out, loading: false, error: null });
    } catch (error) {
      if (diffEpoch.current !== epoch) return;
      const missingLocalContent = backendErrorCode(error) === "git.missingLocalCommitFile";
      setDiffState({
        key: diffKey,
        data: null,
        loading: false,
        error: missingLocalContent ? "missingLocalContent" : "readFailed",
      });
      if (!missingLocalContent) toastError(String(error));
    }
  }, [path, commitHash, selectedFile, previousFile, diffKey]);

  useEffect(() => {
    setBlameActive(false);
    setFileQuery("");
    setRestoreDialog(null);
  }, [path, commitHash]);

  useEffect(() => {
    void loadInspect();
    return () => { inspectEpoch.current++; };
  }, [loadInspect]);

  useEffect(() => {
    if (commitHash && selectedFile && hasRepoViewState(path)) saveRepoViewState(path, { commitFile: { commit: commitHash, file: selectedFile } });
  }, [path, commitHash, selectedFile]);

  const diffStartedAt = useRef(-Infinity);
  useEffect(() => {
    let timer: number | undefined;
    const keyHeld = performance.now() - diffStartedAt.current < HELD_KEY_SETTLE_MS;
    if (selectedFile) diffStartedAt.current = performance.now();
    if (selectedFile && keyHeld) timer = window.setTimeout(() => void loadFileDiff(), HELD_KEY_SETTLE_MS);
    else void loadFileDiff();
    return () => { window.clearTimeout(timer); diffEpoch.current++; };
  }, [loadFileDiff, selectedFile]);

  useEffect(() => {
    if (!commitHash) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented || restoreDialog || blameOpen) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [contenteditable], [role="dialog"], [role="combobox"]')) return;
      onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [commitHash, onClose, restoreDialog, blameOpen]);

  const restoreFilesAtCommit = useRepoStore((s) => s.restoreFilesAtCommit);

  const discardFile = useCallback(
    (filePath: string) => {
      if (!commitHash || readOnly) return;
      setRestoreDialog({ path, commitHash, files: [filePath] });
    },
    [path, commitHash, readOnly],
  );

  const selectFile = useCallback((file: string | null) => {
    setSelectedFile(file);
    setBlameActive(false);
  }, [setSelectedFile]);

  const blameFile = useCallback((file: string) => {
    setSelectedFile(file);
    setBlameActive(true);
  }, [setSelectedFile]);

  const openFileDiff = useCallback((file: string) => {
    if (commitHash) void openExternalDiff(path, file, { mode: "commit", commit: commitHash });
  }, [path, commitHash]);

  const confirmRestore = useCallback(async () => {
    if (!restoreDialog || readOnly) return;
    const { path: restorePath, commitHash: restoreCommitHash, files } = restoreDialog;
    setRestoreDialog(null);
    try {
      await restoreFilesAtCommit(restorePath, restoreCommitHash, files);
    } catch (e) {
      toastError(String(e));
    }
  }, [restoreDialog, restoreFilesAtCommit, readOnly]);

  const refreshAll = useCallback(() => {
    void loadInspect(true);
    void loadFileDiff(true);
  }, [loadInspect, loadFileDiff]);

  if (!commitHash) {
    return <p className="px-3 py-3 text-[0.8125rem] text-muted-foreground">{t("commitInspect.pickCommit")}</p>;
  }

  const extraTitles: Record<ExtraPanel, string> = {
    note: t("commitInspect.localNote.title"),
    trail: t("decision.title"),
    metadata: t("commitInspect.metadata"),
  };
  const extraItem = (panel: ExtraPanel) => (
    <DropdownMenuCheckboxItem
      checked={extraPanel === panel}
      disabled={!payload}
      onCheckedChange={(open) => {
        focusExtraRef.current = open;
        setExtraState(open ? { key: inspectKey, panel } : null);
      }}
    >
      {extraTitles[panel]}
    </DropdownMenuCheckboxItem>
  );

  return (
    <section
      ref={rootRef}
      tabIndex={-1}
      aria-busy={(loading && !payload) || undefined}
      aria-label={t("commitInspect.panelTitle")}
      className="[container-type:size] flex h-full min-w-0 flex-col overflow-hidden bg-background outline-none"
    >
      <CommitInspectSummary
        path={path}
        commitHash={commitHash}
        header={payload?.header ?? null}
        placeholder={t(failed ? "commitInspect.detailLoadFailed" : "commitInspect.loadingDetails")}
        onClose={onClose}
        menu={
          <OverflowMenu
            label={t("commitInspect.actions")}
            onCloseAutoFocus={(event) => {
              if (!focusExtraRef.current) return;
              focusExtraRef.current = false;
              event.preventDefault();
              extraRef.current?.focus();
            }}
          >
            <DropdownMenuItem inset onSelect={() => explain.open({ kind: "commit", repoPath: path, commitHash })}>
              {t("commitRow.explainCommit")}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            {!isHubPath(path) && extraItem("note")}
            {trailTarget && extraItem("trail")}
            {extraItem("metadata")}
            <DropdownMenuSeparator />
            <DropdownMenuItem inset disabled={loading} onSelect={refreshAll}>
              {t("common.refresh")}
            </DropdownMenuItem>
          </OverflowMenu>
        }
      />
      {failed && (
        <div className="px-3 py-3">
          <Button variant="outline" size="sm" onClick={() => void loadInspect()}>{t("common.retry")}</Button>
        </div>
      )}
      {payload && extraPanel && (
        <section
          ref={extraRef}
          tabIndex={-1}
          aria-label={extraTitles[extraPanel]}
          className="flex max-h-[35%] shrink-0 flex-col border-b border-border/60 text-xs outline-none"
        >
          <div className="flex h-8 shrink-0 items-center justify-between gap-2 pr-2 pl-3 font-medium">
            {extraTitles[extraPanel]}
            <Button
              type="button"
              variant="subtle"
              size="icon-xs"
              aria-label={`${t("common.close")}: ${extraTitles[extraPanel]}`}
              title={t("common.close")}
              onClick={() => {
                setExtraState(null);
                rootRef.current?.focus();
              }}
            >
              <X aria-hidden />
            </Button>
          </div>
          <div className="min-h-0 overflow-auto px-3 pb-3">
            {extraPanel === "note" && <CommitInspectNote key={inspectKey} path={path} commit={commitHash} />}
            {extraPanel === "trail" && trailTarget && <CommitDecisionTrail target={trailTarget} sha={commitHash} />}
            {extraPanel === "metadata" && (
              <pre className="font-mono break-all whitespace-pre-wrap text-muted-foreground">{rawCommitHeader(payload.header)}</pre>
            )}
          </div>
        </section>
      )}
      {payload && (
        <div className="relative min-h-0 flex-1">
          <div inert={blameOpen} className="flex h-full min-h-0 flex-col">
            <CommitInspectFileTabs
              files={payload.files}
              statsUnavailable={payload.file_stats_unavailable}
              selectedFile={selectedFile}
              onSelectFile={selectFile}
              onBlame={blameFile}
              onExternalDiff={externalToolsSupported() ? openFileDiff : undefined}
              onDiscardFile={readOnly ? undefined : discardFile}
              query={fileQuery}
              onQueryChange={setFileQuery}
            >
              {payload.files.length > 0 && (
                <KeepWhileLoading loading={diffLoading}>
                  <CommitInspectDiff
                    key={diffKey}
                    repoPath={path}
                    commitHash={commitHash}
                    selectedFile={selectedFile}
                    previousFile={previousFile}
                    stats={payload.file_stats_unavailable || selectedEntry?.binary ? undefined : selectedEntry}
                    fileDiff={fileDiff}
                    loading={diffLoading}
                    failed={diffError === "readFailed"}
                    missingLocalContent={diffError === "missingLocalContent"}
                    previewable
                    menu={selectedFile && (
                      <>
                        <DropdownMenuItem inset onSelect={() => blameFile(selectedFile)}>{t("commitPanel.fileRowBlame")}</DropdownMenuItem>
                        {externalToolsSupported() && (
                          <DropdownMenuItem inset onSelect={() => openFileDiff(selectedFile)}>{t("externalTools.openDiff")}</DropdownMenuItem>
                        )}
                        <DropdownMenuItem inset onSelect={() => void copyText(selectedFile, t("worktree.cardPathCopied"), t("crash.copyFailed"))}>
                          {t("worktree.cardCopyPath")}
                        </DropdownMenuItem>
                        {!readOnly && (
                          <DropdownMenuItem inset variant="destructive" onSelect={() => discardFile(selectedFile)}>
                            {t("commitInspect.fileResetMenu")}
                          </DropdownMenuItem>
                        )}
                      </>
                    )}
                  />
                </KeepWhileLoading>
              )}
            </CommitInspectFileTabs>
          </div>
          {blameOpen && (
            <div className="absolute inset-0 z-20 overflow-hidden">
              <GitBlameSheet
                path={path}
                file={selectedFile}
                commit={commitHash}
                onClose={() => setBlameActive(false)}
              />
            </div>
          )}
        </div>
      )}
      <AlertDialog open={!!restoreDialog} onOpenChange={(open) => { if (!open) setRestoreDialog(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("commitInspect.resetDialogTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {restoreDialog && restoreDialog.files.length === 1
                ? t("commitInspect.resetConfirmOne", { path: restoreDialog.files[0] })
                : t("commitInspect.resetConfirmMany", { count: restoreDialog?.files.length ?? 0 })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel size="sm">{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction size="sm" variant="destructive" onClick={() => void confirmRestore()}>
              {t("commitInspect.resetConfirmAction")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      {explain.element}
    </section>
  );
}
