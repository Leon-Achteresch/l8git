import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { useRowT } from "@/lib/i18n";
import { listNavigationIndex } from "@/lib/list-navigation";
import { onPress } from "@/lib/press";
import { useRecycledRows } from "@/lib/recycled-rows";
import { workspaceScale } from "@/lib/responsive-workspace";
import { cn } from "@/lib/utils";
import { useSkipTransitionOnRecycle, useVirtualPoolSlots } from "@/lib/virtual-pool";
import { useWorkspacePrefs } from "@/lib/workspace-prefs";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  memo,
  useCallback,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type Ref,
} from "react";
import type { CommitChangedFile } from "@/lib/commit-details";
import { FilePathLabel, PATH_DETAIL } from "./file-path-label";
import { GIT_TONE } from "./git-tone";

export const ROW_HEIGHT_PX = 24;

export type InspectFileRowsHandle = {
  moveSelection: (event: KeyboardEvent, fromFilter: boolean) => void;
};

type InspectFileRowsProps = {
  ref?: Ref<InspectFileRowsHandle>;
  files: CommitChangedFile[];
  empty: string;
  label: string;
  statsUnavailable: boolean;
  selectedFile: string | null;
  onSelectFile: (path: string | null) => void;
  onBlame?: (path: string) => void;
  onExternalDiff?: (path: string) => void;
  onDiscardFile?: (path: string) => void;
};

export const InspectFileRows = memo(function InspectFileRows({
  ref,
  files,
  empty,
  label,
  statsUnavailable,
  selectedFile,
  onSelectFile,
  onBlame,
  onExternalDiff,
  onDiscardFile,
}: InspectFileRowsProps) {
  const t = useRowT();
  const rowHeight = ROW_HEIGHT_PX * workspaceScale(useWorkspacePrefs((state) => state.uiScale));
  const listRef = useRef<HTMLDivElement>(null);
  const indices = useMemo(() => new Map(files.map((file, index) => [file.path, index])), [files]);
  const getItemKey = useCallback((index: number) => files[index].path, [files]);
  const virtualizer = useVirtualizer({
    count: files.length,
    getScrollElement: () => listRef.current,
    estimateSize: () => rowHeight,
    getItemKey,
    overscan: 8,
  });
  useLayoutEffect(() => { virtualizer.measure(); }, [rowHeight, virtualizer]);

  const items = virtualizer.getVirtualItems();
  const slots = useVirtualPoolSlots(items.map((item) => item.key));
  const rowEvents = useRecycledRows(listRef, "data-file-path");

  const pendingFocus = useRef<string | null>(null);
  useLayoutEffect(() => {
    if (pendingFocus.current === null) return;
    const row = listRef.current?.querySelector<HTMLElement>(
      `[data-file-path="${CSS.escape(pendingFocus.current)}"]`,
    );
    if (!row) return;
    pendingFocus.current = null;
    row.focus({ preventScroll: true });
  });

  useLayoutEffect(() => {
    const index = selectedFile === null ? undefined : indices.get(selectedFile);
    if (index !== undefined) virtualizer.scrollToIndex(index, { align: "auto" });
  }, [indices, selectedFile, virtualizer]);

  const moveSelection = (event: KeyboardEvent, fromFilter: boolean) => {
    const arrow = event.key === "ArrowDown" || event.key === "ArrowUp";
    if (!arrow && (fromFilter || !["Home", "End", "PageDown", "PageUp"].includes(event.key))) return;
    const modified =
      event.shiftKey || event.altKey || event.ctrlKey || event.metaKey;
    if (fromFilter && modified) return;
    const target = event.target as HTMLElement;
    if (!fromFilter && !listRef.current?.contains(target)) return;
    if (files.length === 0) return;
    event.preventDefault();
    const from = fromFilter
      ? selectedFile
      : (target.closest<HTMLElement>("[data-file-path]")?.dataset.filePath ??
        selectedFile);
    const index = from === null ? -1 : indices.get(from) ?? -1;
    const pageSize = Math.max(1, (virtualizer.range?.endIndex ?? 0) - (virtualizer.range?.startIndex ?? 0));
    const nextIndex = listNavigationIndex(event.key, index, files.length, pageSize);
    if (nextIndex === undefined) return;
    const next = files[nextIndex];
    const row = listRef.current?.querySelector<HTMLElement>(`[data-index="${nextIndex}"]`);
    pendingFocus.current = fromFilter || row ? null : next.path;
    virtualizer.scrollToIndex(nextIndex, { align: "auto" });
    if (!fromFilter) row?.focus({ preventScroll: true });
    onSelectFile(next.path);
  };
  useImperativeHandle(ref, () => ({ moveSelection }));

  const [menuPath, setMenuPath] = useState<string | null>(null);
  const [menuEpoch, setMenuEpoch] = useState(0);
  const menuFile = menuPath !== null && indices.has(menuPath) ? menuPath : null;
  useLayoutEffect(() => {
    if (menuPath === null || indices.has(menuPath)) return;
    setMenuPath(null);
    setMenuEpoch((epoch) => epoch + 1);
  }, [indices, menuPath]);
  const captureMenuFile = (target: EventTarget): boolean => {
    const row = (target as Element).closest<HTMLElement>("[data-file-path]");
    if (!row) return false;
    setMenuPath(row.dataset.filePath ?? null);
    return true;
  };

  return (
    <div
      ref={listRef}
      role="group"
      aria-label={label}
      onKeyDown={(event) => moveSelection(event, false)}
      {...rowEvents}
      className="min-h-0 flex-1 overflow-y-auto px-1 pb-2 [scrollbar-width:thin]"
      style={{ overflowAnchor: "none" }}
    >
      {files.length === 0 && (
        <p className="px-3 py-2 text-xs text-muted-foreground">{empty}</p>
      )}
      <ContextMenu key={menuEpoch}>
        <ContextMenuTrigger asChild>
          <div
            className="relative"
            style={{ height: virtualizer.getTotalSize() }}
            onContextMenuCapture={(event) => {
              if (!captureMenuFile(event.target)) {
                event.preventDefault();
                event.stopPropagation();
              }
            }}
            onPointerDownCapture={(event) => {
              if (event.pointerType !== "mouse") captureMenuFile(event.target);
            }}
          >
            {items.map((item) => {
              const file = files[item.index];
              return (
                <InspectFileRow
                  key={slots.get(item.key)}
                  file={file}
                  index={item.index}
                  start={item.start}
                  height={rowHeight}
                  active={selectedFile === file.path}
                  statsUnavailable={statsUnavailable}
                  onSelectFile={onSelectFile}
                />
              );
            })}
          </div>
        </ContextMenuTrigger>
        {menuFile !== null && (
          <ContextMenuContent>
            <ContextMenuItem onSelect={() => onBlame?.(menuFile)} disabled={!onBlame}>
              {t("commitPanel.fileRowBlame")}
            </ContextMenuItem>
            {onExternalDiff && (
              <ContextMenuItem onSelect={() => onExternalDiff(menuFile)}>
                {t("externalTools.openDiff")}
              </ContextMenuItem>
            )}
            {onDiscardFile && (
              <ContextMenuItem variant="destructive" onSelect={() => onDiscardFile(menuFile)}>
                {t("commitInspect.fileResetMenu")}
              </ContextMenuItem>
            )}
          </ContextMenuContent>
        )}
      </ContextMenu>
    </div>
  );
});

const InspectFileRow = memo(function InspectFileRow({
  file,
  index,
  start,
  height,
  active,
  statsUnavailable,
  onSelectFile,
}: {
  file: CommitChangedFile;
  index: number;
  start: number;
  height: number;
  active: boolean;
  statsUnavailable: boolean;
  onSelectFile: (path: string | null) => void;
}) {
  const t = useRowT();
  const rowRef = useRef<HTMLButtonElement>(null);
  useSkipTransitionOnRecycle(rowRef, file.path);
  const title = file.previous_path ? `${file.previous_path} → ${file.path}` : file.path;
  return (
    <button
      ref={rowRef}
      type="button"
      tabIndex={0}
      {...onPress(() => onSelectFile(file.path))}
      data-index={index}
      data-file-path={file.path}
      style={{ height, transform: `translateY(${start}px)` }}
      aria-pressed={active}
      title={title}
      className={cn(
        "absolute inset-x-0 top-0 flex w-full min-w-0 items-center gap-2 rounded-lg px-2 text-left text-[0.8125rem] outline-none select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        active ? "bg-accent" : "hover:bg-muted",
      )}
    >
      <FilePathLabel path={file.path} title={null} className="flex-1">
        {file.previous_path && (
          <span className={PATH_DETAIL}>{t("pr.previousPath", { path: file.previous_path })}</span>
        )}
      </FilePathLabel>
      {file.untracked && <span className="shrink-0 text-xs text-muted-foreground">{t("audit.untracked")}</span>}
      {!statsUnavailable && (
        <span className="flex shrink-0 gap-1.5 text-xs tabular-nums">
          {file.binary ? (
            <span className="text-muted-foreground">
              {t("commitInspect.binaryBadge")}
            </span>
          ) : (
            <>
              <span className={GIT_TONE.added}>+{file.additions}</span>
              <span className={GIT_TONE.removed}>−{file.deletions}</span>
            </>
          )}
        </span>
      )}
    </button>
  );
});
