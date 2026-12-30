import { HistoryFilters } from './history-filters';
import { HistoryFilterStatus, HistoryNoResults, HistorySelectionToolbar } from './history-parts';
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from '@/components/ui/resizable';
import type { Commit } from '@/lib/repo-store';
import { useRepoStore } from '@/lib/repo-store';
import { hasRepoViewState } from '@/lib/repo-view-state';
import { useUiStore } from '@/lib/ui-store';
import { writeLocalStorageDebounced } from '@/lib/utils';
import { useEffect, useRef, useState } from 'react';
import { StackGraphLegend } from '../branch/stack-graph-legend';
import { BisectStatusBanner } from '../bisect/bisect-status-banner';
import { AmStatusBanner } from './am-status-banner';
import { CherryPickStatusBanner } from './cherry-pick-status-banner';
import { loadablePanel } from '@/components/ui/loadable-panel';
import { MountLater } from '@/components/ui/mount-later';
import { PanelLoading } from '@/components/ui/panel-loading';
import { CommitList } from './commit-list';
import { MergeStatusBanner } from '../merge/merge-status-banner';
import { RebaseStatusBanner } from '../rebase/rebase-status-banner';
import { useCommitHistory } from './use-commit-history';

const CommitInspectDetail = loadablePanel(() => import("./commit-inspect-detail").then(m => m.CommitInspectDetail), <PanelLoading />).Component;

const layoutStorageKey = 'l8git.history-split.layout.v1';

function isInputFocused(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  return !!el?.closest(
    'input, textarea, select, [contenteditable], [role="combobox"], [role="menu"], [role="dialog"], [role="alertdialog"]',
  );
}

export function CommitHistoryPanel({
  path,
  commits,
}: {
  path: string;
  commits: Commit[];
}) {
  const [listSteps] = useState(() => (hasRepoViewState(path) ? 1 : 0));
  const historyView = useCommitHistory({ path, commits });
  const {
    filtered,
    isSearch,
    selectedHash,
    selectedCommit,
    navStateRef,
    selectOnly,
    selectRange,
    selectAll,
    collapseSelection,
    closeDetail,
  } = historyView;

  const sidebarTab = useUiStore(s => s.sidebarTab);
  const activePath = useRepoStore(s => s.activePath);
  const requestCommitHistoryFocus = useUiStore(
    s => s.requestCommitHistoryFocus,
  );

  const [defaultLayout] = useState<Record<string, number> | undefined>(() => {
    const raw = localStorage.getItem(layoutStorageKey);
    if (!raw) return undefined;
    try {
      return JSON.parse(raw) as Record<string, number>;
    } catch {
      return undefined;
    }
  });

  useEffect(() => {
    if (sidebarTab !== 'history' || activePath !== path) return;

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || isInputFocused(e.target) || useUiStore.getState().timeTravelPath) return;
      const {
        hashList,
        hashIndex,
        selectedHash,
        selectedHashes,
        anchorHash,
        cursorHash,
      } = navStateRef.current;

      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key === 'a') {
        e.preventDefault();
        selectAll();
        return;
      }

      if (e.key === 'Escape' && selectedHashes.size > 1) {
        e.preventDefault();
        collapseSelection();
        return;
      }

      if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      // Text-search match navigation is handled by the list; Shift still
      // expands the ordinary commit selection.
      if (isSearch && !filtered && !e.shiftKey) return;
      e.preventDefault();
      if (hashList.length === 0) return;

      const dir = e.key === 'ArrowDown' ? 1 : -1;

      if (e.shiftKey) {
        const anchor = anchorHash ?? selectedHash ?? hashList[0];
        const cur = cursorHash ?? anchor;
        const curIdx = hashIndex.get(cur) ?? -1;
        const nextIdx = Math.max(
          0,
          Math.min(hashList.length - 1, (curIdx < 0 ? 0 : curIdx) + dir),
        );
        const nextHash = hashList[nextIdx];
        if (!nextHash) return;

        selectRange(anchor, nextHash);
        requestCommitHistoryFocus(path, nextHash);
      } else {
        const cur = cursorHash ?? selectedHash ?? anchorHash;
        const curIdx = cur ? (hashIndex.get(cur) ?? -1) : -1;
        const nextIdx = Math.max(
          0,
          Math.min(hashList.length - 1, curIdx < 0 ? 0 : curIdx + dir),
        );
        const nextHash = hashList[nextIdx];
        if (!nextHash) return;

        selectOnly(nextHash);
        requestCommitHistoryFocus(path, nextHash);
      }
    };

    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [sidebarTab, activePath, path, requestCommitHistoryFocus, isSearch, filtered, navStateRef, selectOnly, selectRange, selectAll, collapseSelection]);

  const shellRef = useRef<HTMLDivElement>(null);
  const [stackInspect, setStackInspect] = useState(false);

  useEffect(() => {
    const el = shellRef.current;
    if (!el) return;
    const ro = new ResizeObserver((entries) => {
      const w = entries[0]?.contentRect.width ?? 0;
      setStackInspect(w < 720);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const list = historyView.noResults ? (
    <HistoryNoResults onClear={historyView.clearFilters} />
  ) : (
    <CommitList {...historyView.listProps} />
  );

  return (
    <div ref={shellRef} className="flex h-full min-h-0 flex-col overflow-hidden rounded-lg bg-white shadow-sm dark:bg-zinc-950">
      <HistoryFilters path={path} commits={commits} value={historyView.filterValue} onChange={historyView.changeFilter} />
      {filtered && <HistoryFilterStatus history={historyView.history} />}
      <HistorySelectionToolbar
        commits={historyView.visibleSelection}
        onCompare={historyView.compareVisibleSelection}
        onClear={() => selectOnly(null)}
      />
      <BisectStatusBanner path={path} />
      <CherryPickStatusBanner path={path} />
      <AmStatusBanner path={path} />
      <MergeStatusBanner path={path} />
      <RebaseStatusBanner path={path} />
      <StackGraphLegend path={path} />
      {/* Keep the list and its scroll viewport mounted as details come and go. */}
      <div className="relative min-h-0 flex-1">
      <ResizablePanelGroup
        orientation={stackInspect ? 'vertical' : 'horizontal'}
        id={stackInspect ? 'history-split-v' : 'history-split'}
        className='absolute inset-0'
        defaultLayout={stackInspect ? undefined : defaultLayout}
        onLayoutChanged={layout => {
          if (stackInspect || !('inspect' in layout)) return;
          writeLocalStorageDebounced(layoutStorageKey, JSON.stringify(layout));
        }}
      >
        <ResizablePanel
          id='commits'
          defaultSize={stackInspect ? '58%' : '52%'}
          minSize={stackInspect ? '28%' : '24%'}
          maxSize={selectedHash ? '78%' : '100%'}
          className='min-h-0 flex flex-col'
        >
          <MountLater steps={listSteps}>{list}</MountLater>
        </ResizablePanel>
        {selectedHash && (
          <>
            <ResizableHandle
              withHandle
              className='bg-border/50 transition-colors hover:bg-primary/20'
            />
            <ResizablePanel
              id='inspect'
              defaultSize={stackInspect ? '42%' : '48%'}
              minSize='22%'
              className='flex min-h-0 flex-col'
            >
              <CommitInspectDetail
                path={path}
                commitHash={selectedHash}
                focusFile={selectedCommit?.path}
                onClose={closeDetail}
              />
            </ResizablePanel>
          </>
        )}
      </ResizablePanelGroup>
      </div>
      {historyView.dialogs}
    </div>
  );
}
