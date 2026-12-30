import { formatForDisplay, useHotkeys } from "@tanstack/react-hotkeys";
import { Search } from "lucide-react";
import { memo, useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";

import { BisectStatusBanner } from "@/components/repo/bisect/bisect-status-banner";
import { AmStatusBanner } from "@/components/repo/commit/am-status-banner";
import { CherryPickStatusBanner } from "@/components/repo/commit/cherry-pick-status-banner";
import { CommitList, commitOptionId, type CommitListControls } from "@/components/repo/commit/commit-list";
import { listRowTone } from "@/components/repo/commit/commit-row";
import { HistoryFilterStatus, HistoryNoResults, HistorySelectionToolbar } from "@/components/repo/commit/history-parts";
import { EMPTY_HASH_SET, useCommitHistory, type CommitSelectMode } from "@/components/repo/commit/use-commit-history";
import { MergeStatusBanner } from "@/components/repo/merge/merge-status-banner";
import { RebaseStatusBanner } from "@/components/repo/rebase/rebase-status-banner";
import { focusSoon, outsideOverlay } from "@/lib/focus-actions";
import { normalizeGitOid } from "@/lib/graph";
import { useHotkeyBindings } from "@/lib/hotkey-prefs";
import { onIdle } from "@/lib/idle";
import { behindLayer } from "@/lib/open-layers";
import { onPress } from "@/lib/press";
import { useRepoStore, type Branch, type Commit } from "@/lib/repo-store";
import { readRepoViewState } from "@/lib/repo-view-state";
import { COMMITS_COLUMN_MAX_WIDTH, COMMITS_COLUMN_MIN_WIDTH, pageOpen, useUiStore } from "@/lib/ui-store";
import { cn } from "@/lib/utils";

import { ColumnResizer } from "./column-resizer";
import { CommitFindBar } from "./commit-find-bar";
import { CHANGES, DetailPane } from "./detail-pane";
import { commitPanel, inspectPanel } from "./panels";
import { nextRowIndex } from "./workspace-selection";

const EMPTY_BRANCHES: Branch[] = [];
const EMPTY_COMMITS: Commit[] = [];
const CHANGES_ID = "changes-option";
const FIELDS = 'input, textarea, select, [contenteditable], [role="combobox"]';
const KEEPS_ARROWS = `${FIELDS}, [role="separator"], [role="tab"], [role="slider"], [role="radio"], [role="menu"]`;

const ChangesRow = memo(function ChangesRow({ path, active, total, onSelect }: { path: string; active: boolean; total: number; onSelect: () => void }) {
  const { t } = useTranslation();
  const entries = useRepoStore((s) => s.status[path]);
  const staged = useMemo(() => entries?.filter((entry) => entry.staged).length ?? 0, [entries]);
  const count = entries?.length ?? 0;
  return (
    <div
      id={CHANGES_ID}
      role="option"
      aria-selected={active}
      aria-posinset={1}
      aria-setsize={total}
      {...onPress(onSelect)}
      className={cn("mx-1.5 my-1 flex h-8 select-none items-center gap-2 rounded-md pl-2.5 pr-10 text-[0.8125rem] tabular-nums", listRowTone(active))}
    >
      <span className={cn("truncate", count > 0 ? "font-medium" : "text-muted-foreground")}>
        {!entries ? t("focusLayout.changesTitle") : count > 0 ? t("focusLayout.changes", { count }) : t("focusLayout.noChanges")}
      </span>
      {staged > 0 && <span className="shrink-0 text-[0.71875rem] text-muted-foreground">{t("focusLayout.staged", { count: staged })}</span>}
    </div>
  );
});

function detailRow(pane: HTMLElement, path: string) {
  const file = readRepoViewState(path).selectedFile;
  return (
    pane.querySelector<HTMLElement>('[data-file-path][aria-pressed="true"]') ??
    (file ? pane.querySelector<HTMLElement>(`[data-change-row-id="${CSS.escape(file)}"]`) : null) ??
    pane.querySelector<HTMLElement>("[data-file-path], [data-change-row-id]")
  );
}

export function RepoWorkspace({ path }: { path: string }) {
  const { t } = useTranslation();
  const bindings = useHotkeyBindings();
  const commits = useRepoStore((s) => s.repos[path]?.commits ?? EMPTY_COMMITS);
  const branches = useRepoStore((s) => s.repos[path]?.branches ?? EMPTY_BRANCHES);
  const bare = useRepoStore((s) => s.repos[path]?.is_bare === true);
  const shallow = useRepoStore((s) => s.repos[path]?.is_shallow === true);
  const onChanges = useUiStore((s) => s.sidebarTab === "commit") && !bare;
  const opening = useUiStore((s) => s.openingPath === path);
  const width = useUiStore((s) => s.commitsColumnWidth);
  const setWidth = useUiStore((s) => s.setCommitsColumnWidth);
  const focusRequest = useUiStore((s) => s.commitFocusRequest);
  const findRequested = useUiStore((s) => s.historyFindPath === path);

  const history = useCommitHistory({ path, commits, alwaysSelected: true });
  const { filtered, selectedHash, navStateRef, selectOnly, selectOutside, selectRange, listProps } = history;
  const { hashIndex, onToggleSelect } = listProps;

  const listRef = useRef<HTMLDivElement>(null);
  const detailRef = useRef<HTMLDivElement>(null);
  const findRef = useRef<HTMLInputElement>(null);
  const controls = useRef<CommitListControls>(null);
  const [findOpen, setFindOpen] = useState(false);
  const findShown = findOpen || filtered;

  const target = opening ? null : onChanges ? CHANGES : selectedHash;
  const firstCommit = bare ? 0 : 1;
  const nav = navStateRef.current;
  const cursor = nav.cursorHash ?? selectedHash;
  const activeId = opening ? undefined : onChanges ? CHANGES_ID : cursor && hashIndex.has(cursor) ? commitOptionId(cursor) : undefined;

  const focusList = useCallback(() => listRef.current?.focus({ preventScroll: true }), []);
  useEffect(() => {
    if (document.activeElement === document.body) listRef.current?.focus({ preventScroll: true, focusVisible: false } as FocusOptions);
  }, []);
  const showTab = useCallback((tab: "commit" | "history") => {
    const ui = useUiStore.getState();
    if (ui.sidebarTab !== tab || ui.openingPath) ui.setSidebarTab(tab);
  }, []);
  const showChanges = useCallback(() => showTab("commit"), [showTab]);
  const onSelectCommit = useCallback((hash: string, mode: CommitSelectMode) => {
    const { sidebarTab } = useUiStore.getState();
    onToggleSelect(hash, sidebarTab === "commit" ? "single" : mode);
    showTab("history");
    controls.current?.reveal(hash);
  }, [onToggleSelect, showTab]);
  const commitsRef = useRef(listProps);
  commitsRef.current = listProps;
  const fileOf = useCallback((hash: string) => {
    const { commits, hashIndex } = commitsRef.current;
    return commits[hashIndex.get(hash) ?? -1]?.path;
  }, []);

  const closeFind = () => {
    setFindOpen(false);
    useRepoStore.getState().clearCommitSearch(path);
    if (filtered) history.clearFilters();
    focusList();
  };
  const openFind = () => {
    findRef.current?.focus();
    findRef.current?.select();
    setFindOpen(true);
  };
  useEffect(() => {
    if (findOpen) findRef.current?.focus();
  }, [findOpen]);
  useHotkeys([
    {
      hotkey: bindings.commitFilter,
      callback: outsideOverlay(() => {
        const search = document.querySelector<HTMLInputElement>("[data-page-search]");
        if (search) {
          search.focus();
          search.select();
          return;
        }
        useUiStore.getState().closePages();
        if (!pageOpen()) openFind();
      }),
      options: { preventDefault: true, ignoreDefaultPrevented: true, meta: { name: t("hotkeys.commitFilter") } },
    },
  ]);

  const applyFocusRequest = useEffectEvent((hash: string) => {
    const want = normalizeGitOid(hash);
    const known = hashIndex.has(hash) ? hash : navStateRef.current.hashList.find((candidate) => normalizeGitOid(candidate) === want);
    if (known) {
      selectOnly(known);
      controls.current?.reveal(known, true);
    } else {
      selectOutside(hash);
    }
    showTab("history");
    const focused = document.activeElement;
    if (!focused || focused === document.body || detailRef.current?.contains(focused)) focusList();
  });
  useEffect(() => {
    if (focusRequest?.path !== path) return;
    useUiStore.getState().clearCommitFocusRequest();
    applyFocusRequest(focusRequest.hash);
  }, [focusRequest, path]);
  const applyFindRequest = useEffectEvent(openFind);
  useEffect(() => {
    if (!findRequested) return;
    useUiStore.getState().requestHistoryFind(null);
    applyFindRequest();
  }, [findRequested]);

  useEffect(() => useRepoStore.getState().clearCommitSearch(path), [path]);
  useEffect(() => onIdle(() => {
    void commitPanel.preload().catch(() => {});
    void inspectPanel.preload().catch(() => {});
  }), []);

  const enterDetail = () => {
    const pane = detailRef.current;
    if (!pane || !target) return;
    pane.focus({ preventScroll: true });
    focusSoon(() => (pane.querySelector<HTMLElement>("[data-detail]")?.dataset.detail === target ? detailRow(pane, path) : null));
  };

  const moveInList = (event: KeyboardEvent) => {
    const { hashList, hashIndex, selectedHash, selectedHashes, anchorHash, cursorHash } = navStateRef.current;
    const page = controls.current?.pageSize() ?? 1;
    const at = hashIndex.get(cursorHash ?? selectedHash ?? "") ?? -1;
    if (event.shiftKey) {
      const next = onChanges ? null : nextRowIndex(event.key, at, hashList.length, page);
      if (next === null) return false;
      selectRange(anchorHash ?? selectedHash ?? hashList[0], hashList[next]);
      controls.current?.reveal(hashList[next]);
      return true;
    }
    if (event.key === "Escape") {
      if (!onChanges && selectedHashes.size > 1) history.collapseSelection();
      else if (findShown) closeFind();
      else return false;
      return true;
    }
    if (event.key === "Enter" || event.key === "ArrowRight") {
      enterDetail();
      return true;
    }
    const current = opening ? -1 : onChanges ? 0 : at < 0 ? -1 : at + firstCommit;
    const next = nextRowIndex(event.key, current, hashList.length + firstCommit, page);
    if (next === null) return false;
    focusList();
    if (next < firstCommit) {
      showChanges();
      return true;
    }
    const hash = hashList[next - firstCommit];
    selectOnly(hash);
    showTab("history");
    controls.current?.reveal(hash);
    return true;
  };

  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const element = event.target;
    if (event.defaultPrevented || event.isComposing || !(element instanceof HTMLElement) || pageOpen() || behindLayer(event)) return;
    if (element === document.body || listRef.current?.contains(element)) {
      const menuKey = event.key === "ContextMenu" || (event.shiftKey && event.key === "F10");
      const selectAll = (event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "a";
      if (menuKey) {
        if (onChanges || !cursor) return;
        controls.current?.openMenu(cursor);
      } else if (selectAll) {
        if (onChanges) return;
        history.selectAll();
      } else if (event.metaKey || event.ctrlKey || event.altKey || !moveInList(event)) {
        return;
      }
      event.preventDefault();
      return;
    }
    if (!detailRef.current?.contains(element) || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    if (event.key === "Escape" && detailRef.current.querySelector("[data-blame]")) return;
    if (event.key === "Escape" || (event.key === "ArrowLeft" && !element.closest(KEEPS_ARROWS))) {
      event.preventDefault();
      focusList();
    }
  });
  useEffect(() => {
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const findLabel = `${t("focusLayout.find")} (${formatForDisplay(bindings.commitFilter)})`;
  return (
    <div data-testid="repo-workspace" className="flex min-h-0 flex-1 overflow-hidden bg-background">
      <section
        aria-label={t("focusLayout.commits")}
        className="relative flex min-h-0 max-w-[45%] shrink-0 flex-col border-r border-border"
        style={{ width }}
      >
        {findShown && (
          <CommitFindBar
            path={path}
            inputRef={findRef}
            branches={branches}
            commits={commits}
            filtered={filtered}
            filter={history.filterValue}
            onFilterChange={history.changeFilter}
            onClose={closeFind}
          />
        )}
        {filtered && <HistoryFilterStatus history={history.history} />}
        <div className="relative flex min-h-0 flex-1 flex-col">
          <div
            ref={listRef}
            role="listbox"
            tabIndex={0}
            data-commit-listbox=""
            aria-label={t("focusLayout.listLabel")}
            aria-multiselectable
            aria-activedescendant={activeId}
            onFocus={(event) => {
              if (event.target !== event.currentTarget && event.currentTarget.contains(event.target)) focusList();
            }}
            className="group/list flex min-h-0 flex-1 flex-col outline-none"
          >
            <div role="presentation" className="shrink-0 border-b border-border">
              {bare ? (
                <div role="presentation" className="flex h-10 items-center px-4 text-[0.8125rem] text-muted-foreground">{t("focusLayout.commits")}</div>
              ) : (
                <ChangesRow path={path} active={onChanges && !opening} total={listProps.commits.length + 1} onSelect={showChanges} />
              )}
            </div>
            <div role="presentation" className="min-h-0 flex-1">
              {!history.noResults && (
                <CommitList
                  {...listProps}
                  compact
                  optionOffset={firstCommit}
                  controlsRef={controls}
                  selectedHash={target === CHANGES ? null : target}
                  selectedHashes={target && target !== CHANGES ? listProps.selectedHashes : EMPTY_HASH_SET}
                  onToggleSelect={onSelectCommit}
                />
              )}
            </div>
          </div>
          {history.noResults && <div className="absolute inset-x-0 bottom-0 top-10 flex flex-col"><HistoryNoResults onClear={history.clearFilters} /></div>}
          <button
            type="button"
            aria-label={t("focusLayout.find")}
            aria-expanded={findShown}
            title={findLabel}
            onClick={() => (findShown ? closeFind() : openFind())}
            className="absolute right-2.5 top-1.5 inline-flex size-7 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60"
          >
            <Search className="size-3.5" aria-hidden />
          </button>
        </div>
        <ColumnResizer
          label={t("focusLayout.resizeCommits")}
          width={width}
          min={COMMITS_COLUMN_MIN_WIDTH}
          max={COMMITS_COLUMN_MAX_WIDTH}
          onResize={setWidth}
        />
      </section>
      <section
        ref={detailRef}
        tabIndex={-1}
        aria-label={t("focusLayout.details")}
        className="flex min-h-0 min-w-0 flex-1 flex-col outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring/60"
      >
        {(bare || shallow) && (
          <p role="status" className="shrink-0 border-b border-border px-4 py-2 text-xs text-muted-foreground">
            {t(bare ? "repoDetails.bareNotice" : "repoDetails.shallowHistoryNotice")}
          </p>
        )}
        <BisectStatusBanner path={path} />
        <CherryPickStatusBanner path={path} />
        <AmStatusBanner path={path} />
        {!onChanges && (
          <>
            <MergeStatusBanner path={path} />
            <RebaseStatusBanner path={path} />
            <HistorySelectionToolbar
              commits={history.visibleSelection}
              onCompare={history.compareVisibleSelection}
              onClear={history.collapseSelection}
            />
          </>
        )}
        <DetailPane path={path} target={target} opening={opening} fileOf={fileOf} onClose={focusList} />
      </section>
      {history.dialogs}
    </div>
  );
}
