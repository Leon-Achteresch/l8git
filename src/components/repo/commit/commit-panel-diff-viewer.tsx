import { useExplainSheet } from "@/components/ai/use-explain-sheet";
import {
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { lazy, memo, Suspense, useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";

import type { CommitDiffViewMode } from "@/lib/commit-prefs";
import { copyText } from "@/lib/copy-text";
import { externalToolsSupported, openExternalDiff } from "@/lib/external-tools";
import { looksLikeLfsPointerText } from "@/lib/media";
import { useLfsPointer } from "@/lib/use-media-file";
import type { ParsedDiff } from "@/lib/unified-diff";
import { submodulePins } from "@/lib/submodule-pin-diff";

import { canBlameRow, previousPathForRow, type ChangeRow, type FileDiffResponse } from "./commit-panel-types";
import { UnifiedDiffBody } from "./unified-diff-body";
import { useDiffPreview } from "./commit-diff-viewer";
import { DiffFileHeading } from "./diff-file-heading";
import { DiffLayoutItems, DiffOptionBar, DiffOptionItems } from "./diff-view-options";
import { RemovableChip } from "./removable-chip";

const loadStagingDiff = () => import("./monaco-staging-diff");
const MonacoStagingDiff = lazy(() =>
  loadStagingDiff().then((m) => ({ default: m.MonacoStagingDiff })),
);
const MediaDiffPanel = lazy(() =>
  import("@/components/repo/media/media-diff-panel").then((m) => ({ default: m.MediaDiffPanel })),
);
const SubmodulePinDiffDialog = lazy(() =>
  import("@/components/repo/submodules/submodule-pin-diff-dialog").then((m) => ({ default: m.SubmodulePinDiffDialog })),
);

// Memoized: the commit panel re-renders on every keystroke in the message field.
export const DiffViewer = memo(function DiffViewer({
  repoPath,
  selectedRow,
  isBinary,
  onReload,
  onBlame,
  viewMode,
  onViewModeChange,
  diffPayload,
  diffLoading,
  diffFailed,
  onStageHunk,
  onUnstageHunk,
  onDiscardHunk,
  parsedDiff,
  focusedHunkIdx,
  selectedLines,
  onToggleLine,
  onClearSelection,
}: {
  repoPath: string;
  selectedRow: ChangeRow | null;
  isBinary: boolean;
  onReload: () => void;
  onBlame: (path: string) => void;
  viewMode: CommitDiffViewMode;
  onViewModeChange: (mode: CommitDiffViewMode) => void;
  diffPayload: FileDiffResponse | null;
  diffLoading: boolean;
  diffFailed: boolean;
  onStageHunk: (patches: string[]) => void;
  onUnstageHunk: (patches: string[]) => void;
  onDiscardHunk: (patches: string[], count: number) => void;
  parsedDiff: ParsedDiff | null;
  focusedHunkIdx: number;
  selectedLines: ReadonlySet<string>;
  onToggleLine: (key: string) => void;
  onClearSelection: () => void;
}) {
  const { t } = useTranslation();
  const explain = useExplainSheet();
  // Display-only options for tracked text diffs; staging always uses the original patch.
  const untracked = selectedRow?.sector === "unstaged" && !!selectedRow.entry.untracked;
  const preview = useDiffPreview(
    selectedRow && !diffPayload?.is_binary && !isBinary && selectedRow.sector !== "conflict" && !untracked && viewMode === "stage"
      ? { path: repoPath, request: {
        kind: selectedRow.sector === "staged" ? "staged" : "unstaged",
        file: selectedRow.path,
        previousFile: previousPathForRow(selectedRow),
      } }
      : undefined,
    diffPayload,
  );
  const movedLines = useMemo(() => new Set(preview.res?.movedLines ?? []), [preview.res]);

  useEffect(() => {
    if (viewMode !== "edit") return;
    const idle =
      typeof requestIdleCallback === "function"
        ? requestIdleCallback
        : (cb: () => void) => setTimeout(cb, 500);
    idle(() => void loadStagingDiff());
  }, [viewMode]);

  const unifiedText = useMemo(() => {
    if (!diffPayload || !selectedRow) return null;
    if (selectedRow.sector === "staged" && diffPayload.staged?.trim()) {
      return diffPayload.staged;
    }
    if (selectedRow.sector === "unstaged" && diffPayload.unstaged?.trim()) {
      return diffPayload.unstaged;
    }
    return null;
  }, [diffPayload, selectedRow]);

  const untrackedPlain = useMemo(() => {
    if (
      !diffPayload ||
      !selectedRow ||
      selectedRow.sector !== "unstaged" ||
      diffPayload.untracked_plain == null
    ) {
      return null;
    }
    return diffPayload.untracked_plain;
  }, [diffPayload, selectedRow]);

  const pins = useMemo(() => submodulePins(unifiedText), [unifiedText]);
  const pointerFromDiff =
    looksLikeLfsPointerText(unifiedText) || looksLikeLfsPointerText(untrackedPlain);

  const workingTreePointer = useLfsPointer(
    repoPath,
    selectedRow?.path ?? null,
    null,
    !!selectedRow && !isBinary && !pointerFromDiff && viewMode === "edit",
  );

  const isLfs = pointerFromDiff || !!workingTreePointer.pointer?.isPointer;
  const showMedia = isBinary || !!diffPayload?.is_binary || isLfs;

  if (!selectedRow) return <div data-testid="diff-empty" className="h-full" />;

  const { path, entry } = selectedRow;
  const staged = selectedRow.sector === "staged";
  const sector = staged ? "staged" : "unstaged";
  const previousPath = previousPathForRow(selectedRow);
  const transformed = preview.active;
  const explainableDiff = showMedia ? null : unifiedText?.trim() || null;

  return (
    <div className="flex h-full flex-col overflow-hidden">
      <DiffFileHeading
        path={path}
        title={previousPath ? `${previousPath} → ${path}` : path}
        stats={entry.binary ? undefined : {
          additions: staged ? entry.additions_staged : entry.additions_unstaged,
          deletions: staged ? entry.deletions_staged : entry.deletions_unstaged,
        }}
        menu={
          <>
            <DropdownMenuRadioGroup value={viewMode} onValueChange={(value) => onViewModeChange(value as CommitDiffViewMode)}>
              <DropdownMenuRadioItem value="stage" title={t("commitPanel.viewModeStageTitle")}>
                {t("commitPanel.viewModeStage")}
              </DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="edit" title={t("commitPanel.viewModeEditTitle")}>
                {t("commitPanel.viewModeEdit")}
              </DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
            {(viewMode === "edit" || (!untracked && !showMedia)) && (
              <>
                {viewMode === "edit" ? <DiffLayoutItems /> : <DiffOptionItems preview={preview} />}
                <DropdownMenuSeparator />
              </>
            )}
            <DropdownMenuItem
              inset
              disabled={!explainableDiff}
              onSelect={() => {
                if (explainableDiff) explain.open({ kind: "diff", repoPath, file: path, diff: explainableDiff });
              }}
            >
              {t("commitPanel.explainDiff")}
            </DropdownMenuItem>
            {canBlameRow(selectedRow) && (
              <DropdownMenuItem inset onSelect={() => onBlame(path)}>{t("commitPanel.fileRowBlame")}</DropdownMenuItem>
            )}
            {externalToolsSupported() && !untracked && (
              <DropdownMenuItem inset onSelect={() => void openExternalDiff(repoPath, path, { mode: sector })}>
                {t("externalTools.openDiff")}
              </DropdownMenuItem>
            )}
            <DropdownMenuItem inset onSelect={() => void copyText(path, t("worktree.cardPathCopied"), t("crash.copyFailed"))}>
              {t("worktree.cardCopyPath")}
            </DropdownMenuItem>
            <DropdownMenuItem inset onSelect={onReload}>{t("commitPanel.reloadDiff")}</DropdownMenuItem>
          </>
        }
      >
        {pins && (
          <Suspense fallback={null}>
            <SubmodulePinDiffDialog
              key={JSON.stringify([repoPath, selectedRow.id, pins.before, pins.after])}
              path={repoPath}
              submodulePath={path}
              pins={pins}
            />
          </Suspense>
        )}
        {staged && <span className="shrink-0 text-xs text-muted-foreground">{t("commitPanel.sectorStaged")}</span>}
        {viewMode === "edit" && (
          <RemovableChip label={t("commitPanel.viewModeEdit")} onRemove={() => onViewModeChange("stage")} />
        )}
      </DiffFileHeading>

      {viewMode === "stage" && diffPayload?.preview_truncated && (
        <p role="status" className="shrink-0 border-b border-border/60 px-3 py-1.5 text-xs text-muted-foreground">
          {t("commitPanel.untrackedPreviewLimit")}
        </p>
      )}
      <div className="relative flex-1 overflow-hidden">
        {showMedia ? (
          <Suspense fallback={<Skeleton className="h-full w-full" />}>
            <MediaDiffPanel
              key={selectedRow.id}
              repoPath={repoPath}
              filePath={path}
              beforeTreeish="HEAD"
              afterTreeish={null}
              beforeLabel={t("media.sideHead")}
              afterLabel={t("media.sideWorkingTree")}
              checkLfs={isLfs}
            />
          </Suspense>
        ) : viewMode === "stage" && transformed ? (
          <div className="flex h-full flex-col">
            <DiffOptionBar preview={preview}>
              <span role="status">
                {preview.error ? t("diffView.previewFailed", { error: preview.error }) : t("diffView.stagingDisabled")}
                {preview.res?.truncated && <> · {t("diffView.truncated")}</>}
              </span>
            </DiffOptionBar>
            <div className="min-h-0 flex-1">
              <UnifiedDiffBody
                loading={preview.loading && !preview.res}
                failed={!!preview.error}
                isBinary={!!preview.res?.binary}
                unifiedText={preview.res?.patch ?? null}
                untrackedPlain={null}
                emptyHint={preview.opts.ignoreWhitespace ? t("diffView.whitespaceOnly") : t("commitInspect.noTextChanges")}
                failedHint={t("commitPanel.diffLoadFailed")}
                filePath={path}
                movedLines={movedLines}
              />
            </div>
          </div>
        ) : viewMode === "stage" ? (
          <UnifiedDiffBody
            loading={diffLoading}
            failed={diffFailed}
            isBinary={!!diffPayload?.is_binary}
            unifiedText={unifiedText}
            untrackedPlain={untrackedPlain}
            emptyHint={t("commitInspect.noTextChanges")}
            failedHint={t("commitPanel.diffLoadFailed")}
            filePath={path}
            sector={sector}
            onStageHunk={onStageHunk}
            onUnstageHunk={onUnstageHunk}
            onDiscardHunk={onDiscardHunk}
            parsedDiff={parsedDiff}
            focusedHunkIdx={focusedHunkIdx}
            selectedLines={selectedLines}
            onToggleLine={onToggleLine}
            onClearSelection={onClearSelection}
          />
        ) : (
          <Suspense
            fallback={
              <div
                role="status"
                aria-label={t("diff.loading", { defaultValue: "Loading editor" })}
                className="flex h-full flex-col gap-2 p-4"
              >
                <Skeleton className="h-4 w-1/4" />
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-4 w-5/6" />
                <Skeleton className="h-32 w-full" />
              </div>
            }
          >
            <MonacoStagingDiff
              key={JSON.stringify([repoPath, path, entry.previous_path])}
              repoPath={repoPath}
              filePath={path}
              originalFilePath={entry.previous_path ?? path}
              onSaved={onReload}
            />
          </Suspense>
        )}
      </div>
      {explain.element}
    </div>
  );
});
