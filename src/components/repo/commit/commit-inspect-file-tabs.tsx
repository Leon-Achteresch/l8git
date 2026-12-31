import { FileFilterInput } from "@/components/repo/file-filter-input";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { useContainerSize } from "@/hooks/use-container-size";
import { filterChangedFiles } from "@/lib/file-path-filter";
import { commitPanelOrientation, workspaceScale, type CommitPanelOrientation } from "@/lib/responsive-workspace";
import { useWorkspacePrefs } from "@/lib/workspace-prefs";
import { useLayoutEffect, useMemo, useRef, type ReactNode } from "react";
import { useDefaultLayout, type GroupImperativeHandle } from "react-resizable-panels";
import { useTranslation } from "react-i18next";
import type { CommitChangedFile } from "@/lib/commit-details";
import { InspectFileRows, ROW_HEIGHT_PX, type InspectFileRowsHandle } from "./commit-inspect-file-rows";
import { GIT_TONE } from "./git-tone";

// Below this a filter field is just noise.
const FILTER_MIN_FILES = 6;
// v2: the list moved from above the diff to its left.
const LAYOUT_ID = "l8git.commit-inspect-split.v2";
const LAYOUTS = {
  horizontal: { id: LAYOUT_ID, sizes: { cifiles: 26, cidiff: 74 } },
  vertical: { id: "l8git.commit-inspect-split.stacked.v1", sizes: { cifiles: 32, cidiff: 68 } },
} as const;
const SIDE_BY_SIDE_PX = 480;
const LIST_CHROME_PX = 44;
const FILTER_CHROME_PX = 34;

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
  /** The diff pane, rendered right of the draggable split, or below it in a narrow pane. */
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const splitRef = useRef<HTMLDivElement>(null);
  const groupRef = useRef<GroupImperativeHandle>(null);
  const orientationRef = useRef<CommitPanelOrientation>("horizontal");
  const { width } = useContainerSize(splitRef);
  const scale = workspaceScale(useWorkspacePrefs((s) => s.uiScale));
  const orientation = commitPanelOrientation(width, scale, orientationRef.current, SIDE_BY_SIDE_PX);
  const stacked = orientation === "vertical";
  const layout = useDefaultLayout({ id: LAYOUTS[orientation].id, storage: localStorage, onlySaveAfterUserInteractions: true });
  const sizes = layout.defaultLayout ?? LAYOUTS[orientation].sizes;
  useLayoutEffect(() => {
    if (orientationRef.current === orientation) return;
    orientationRef.current = orientation;
    groupRef.current?.setLayout(sizes);
  }, [orientation, sizes]);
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
  const filtering = filterable && query.trim() !== "";
  const listRef = useRef<InspectFileRowsHandle>(null);
  const listHeight = (LIST_CHROME_PX + (filterable ? FILTER_CHROME_PX : 0) + Math.max(1, files.length) * ROW_HEIGHT_PX) * scale;

  return (
    <ResizablePanelGroup
      elementRef={splitRef}
      groupRef={groupRef}
      orientation={orientation}
      id={LAYOUT_ID}
      className="min-h-0 flex-1"
      defaultLayout={sizes}
      onLayoutChanged={layout.onLayoutChanged}
    >
      <ResizablePanel
        id="cifiles"
        minSize={stacked ? Math.min(listHeight, 92 * scale) : 180}
        maxSize={stacked ? listHeight : "50%"}
        className="flex min-h-0 min-w-0 flex-col"
      >
        <div className="flex h-9 shrink-0 items-center justify-between gap-2 px-3 text-xs font-medium tabular-nums">
          <span className="truncate" title={t("commitInspect.changedFiles")} role={filtering ? "status" : undefined}>
            {filtering ? `${visibleFiles.length}/${files.length}` : t("commitHover.files", { count: files.length })}
          </span>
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
          empty={t(files.length === 0 ? "commitInspect.noFilesInCommit" : "commitPanel.noMatchesTitle")}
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
