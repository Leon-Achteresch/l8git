import { FileFilterInput } from "@/components/repo/file-filter-input";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { filterChangedFiles } from "@/lib/file-path-filter";
import { useMemo, useRef, type ReactNode } from "react";
import { useDefaultLayout } from "react-resizable-panels";
import { useTranslation } from "react-i18next";
import type { CommitChangedFile } from "./commit-inspect-file-item";
import { InspectFileRows, type InspectFileRowsHandle } from "./commit-inspect-file-rows";
import { GIT_TONE } from "./git-tone";

// Below this a filter field is just noise.
const FILTER_MIN_FILES = 6;
// v2: the list moved from above the diff to its left.
const LAYOUT_ID = "l8git.commit-inspect-split.v2";

export function CommitInspectFileTabs({
  files,
  statsUnavailable = false,
  selectedFile,
  onSelectFile,
  onBlame,
  onExternalDiff,
  onDiscardFile,
  query,
  onQueryChange,
  children,
}: {
  files: CommitChangedFile[];
  statsUnavailable?: boolean;
  selectedFile: string | null;
  onSelectFile: (path: string | null) => void;
  onBlame?: (path: string) => void;
  onExternalDiff?: (path: string) => void;
  onDiscardFile?: (path: string) => void;
  /** Owned by the parent so the filter survives the reload spinner. */
  query: string;
  onQueryChange: (query: string) => void;
  /** The diff pane, rendered right of the draggable split. */
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const layout = useDefaultLayout({ id: LAYOUT_ID, storage: localStorage });
  const totals = useMemo(() => {
    let additions = 0;
    let deletions = 0;
    for (const file of files) {
      additions += file.additions;
      deletions += file.deletions;
    }
    return { additions, deletions };
  }, [files]);
  const { additions, deletions } = totals;
  const filterable = files.length >= FILTER_MIN_FILES;
  const visibleFiles = useMemo(
    () => filterable ? filterChangedFiles(files, query) : files,
    [files, filterable, query],
  );
  const listRef = useRef<InspectFileRowsHandle>(null);

  return (
    <ResizablePanelGroup
      orientation="horizontal"
      id={LAYOUT_ID}
      className="min-h-0 flex-1"
      defaultLayout={layout.defaultLayout}
      onLayoutChanged={layout.onLayoutChanged}
    >
      <ResizablePanel
        id="cifiles"
        defaultSize="26%"
        minSize="180px"
        maxSize="50%"
        className="flex min-h-0 min-w-0 flex-col"
      >
        <div className="flex h-9 shrink-0 items-center justify-between gap-2 px-3 text-xs font-medium tabular-nums">
          <span className="truncate" title={t("commitInspect.changedFiles")}>{t("commitHover.files", { count: files.length })}</span>
          {!statsUnavailable && additions + deletions > 0 && (
            <span className="flex shrink-0 gap-1.5">
              <span className={GIT_TONE.added}>+{additions}</span>
              <span className={GIT_TONE.removed}>−{deletions}</span>
            </span>
          )}
        </div>
        {filterable && (
          <div className="shrink-0 px-2 pb-1.5">
            <FileFilterInput
              value={query}
              onChange={onQueryChange}
              onPickFirstMatch={() => { if (visibleFiles[0]) onSelectFile(visibleFiles[0].path); }}
              onKeyDown={(event) => listRef.current?.moveSelection(event, true)}
            />
          </div>
        )}
        <InspectFileRows
          ref={listRef}
          files={visibleFiles}
          empty={files.length === 0 ? t("commitInspect.noFilesInCommit") : t("common.noResults")}
          label={t("commitInspect.changedFiles")}
          statsUnavailable={statsUnavailable}
          selectedFile={selectedFile}
          onSelectFile={onSelectFile}
          onBlame={onBlame}
          onExternalDiff={onExternalDiff}
          onDiscardFile={onDiscardFile}
        />
      </ResizablePanel>
      <ResizableHandle className="bg-border/60" />
      <ResizablePanel
        id="cidiff"
        minSize="40%"
        className="flex min-h-0 min-w-0 flex-col"
      >
        {children}
      </ResizablePanel>
    </ResizablePanelGroup>
  );
}
