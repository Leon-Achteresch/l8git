import { historySectionTitleResolver } from "@/lib/commit-history-sections";
import { useVirtualPoolSlots } from "@/lib/virtual-pool";
import { useSteadyRange } from "@/lib/recycled-rows";
import { rememberedViewport } from "@/lib/remembered-viewport";
import { readRepoScroll } from "@/lib/repo-view-state";
import { useRememberedRepoScroll } from "@/lib/use-remembered-repo-scroll";
import {
  historyGraph,
  compareBranchesDisplay,
  normalizeGitOid,
  type GraphRow,
} from "@/lib/graph";
import { CommitGraphShapes, graphColWidth } from "./commit-graph-cell";
import type { Branch, Commit } from "@/lib/repo-store";
import { useRepoStore } from "@/lib/repo-store";
import { pageOpen, useUiStore } from "@/lib/ui-store";
import { useCommitPrefs } from "@/lib/commit-prefs";
import { useStackLabels } from "@/lib/stack-store";
import { useWorkspacePrefs } from "@/lib/workspace-prefs";
import { workspaceScale } from "@/lib/responsive-workspace";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
import { hasStagedChanges } from "@/components/repo/rebase/rebase-quick-actions";
import type { BisectRole } from "./commit-row";
import { useVirtualizer } from "@tanstack/react-virtual";
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
} from "react";
import { useTranslation } from "react-i18next";
import type { CommitSelectMode } from "./use-commit-history";
import { CommitRow, CommitRowActions, CompactCommitRow } from "./commit-row";
import {
  estimateHistoryHeaderHeight,
  estimateHistoryRowHeight,
  createHistoryRowObserver,
} from "./history-row-measurement";
import { HistoryVirtualRow } from "./history-virtual-row";
import { exportCommitPatches, oldestFirst, patchFilesSupported } from "@/lib/patches";
import { toastError } from "@/lib/error-toast";
import { toast } from "sonner";

const EMPTY_HASHES: ReadonlySet<string> = new Set();
const EMPTY_BRANCHES: Branch[] = [];
const historyViewport = rememberedViewport();
const COMPACT_GRAPH_MIN_PX = 28;
const COMPACT_GRAPH_MAX_PX = 96;

export type CommitListControls = {
  reveal: (hash: string, jump?: boolean) => void;
  openMenu: (hash: string) => void;
  pageSize: () => number;
};

export const commitOptionId = (hash: string) => `commit-option-${hash}`;

const HEADER_ROW = { role: "presentation", tabIndex: undefined } as const;

type FlatItem =
  | { kind: "header"; key: string; label: string }
  | { kind: "commit"; rowIndex: number };

function arrowNavBlocked(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  return !!el.closest(
    'input, textarea, select, [contenteditable="true"], [role="combobox"], [role="menu"], [role="dialog"], [role="alertdialog"]',
  );
}

function resolveNextSearchMatchRowIndex(
  direction: "prev" | "next",
  rows: GraphRow[],
  matchIndices: number[],
  navHash: string | null,
  selectedHash: string | null,
): number | undefined {
  if (matchIndices.length === 0) return undefined;
  let curRow = -1;
  if (navHash) {
    curRow = rows.findIndex(
      (r) => normalizeGitOid(r.commit.hash) === normalizeGitOid(navHash),
    );
  }
  if (curRow < 0 && selectedHash) {
    curRow = rows.findIndex(
      (r) => normalizeGitOid(r.commit.hash) === normalizeGitOid(selectedHash),
    );
  }
  const down = direction === "next";
  if (curRow < 0) {
    return down ? matchIndices[0] : matchIndices[matchIndices.length - 1];
  }
  if (down) {
    return matchIndices.find((idx) => idx > curRow) ?? matchIndices[0];
  }
  const rev = [...matchIndices].reverse();
  return (
    rev.find((idx) => idx < curRow) ?? matchIndices[matchIndices.length - 1]
  );
}

export function CommitList({
  path,
  viewContext,
  commits,
  hashIndex,
  matchPathsByHash,
  searchActive,
  searchHitsExhausted,
  searchEpoch,
  selectedHash,
  selectedHashes,
  onToggleSelect,
  onCherryPick,
  onCheckout,
  onLoadMore,
  compact = false,
  optionOffset = 0,
  controlsRef,
}: {
  path: string;
  viewContext: string;
  compact?: boolean;
  optionOffset?: number;
  controlsRef?: Ref<CommitListControls>;
  onLoadMore?: () => unknown;
  commits: Commit[];
  hashIndex: ReadonlyMap<string, number>;
  matchPathsByHash: ReadonlyMap<string, string[]>;
  searchActive: boolean;
  searchHitsExhausted: boolean;
  searchEpoch: number;
  selectedHash: string | null;
  selectedHashes: ReadonlySet<string>;
  onToggleSelect: (hash: string, mode: CommitSelectMode) => void;
  onCherryPick: (
    hashes: string[],
    opts?: { mainline?: number },
  ) => Promise<void>;
  onCheckout: (commit: Commit) => void;
}) {
  const { i18n } = useTranslation();
  const bisect = useRepoStore((s) => s.bisect[path]);
  const bisectPending = useUiStore((s) => s.bisectPending[path]);
  const bisectVisible = useUiStore((s) => s.bisectVisible);
  const showCommitDateGroups = useCommitPrefs((s) => s.showCommitDateGroups) && !compact;
  const graphLanePxMin = useCommitPrefs((s) => s.graphLanePxMin);
  const graphLanePxMax = useCommitPrefs((s) => s.graphLanePxMax);
  const showConventionalIcons = useCommitPrefs(
    (s) => s.showConventionalCommitIcons,
  );
  const stackLabels = useStackLabels(path);
  const uiScale = workspaceScale(useWorkspacePrefs((s) => s.uiScale));
  const branches = useRepoStore(
    (s) => s.repos[path]?.branches ?? EMPTY_BRANCHES,
  );

  const { rows, maxLanes, originColors } = useMemo(
    () => historyGraph(commits, branches),
    [commits, branches],
  );
  const colW = compact
    ? graphColWidth(maxLanes, COMPACT_GRAPH_MIN_PX, Math.min(graphLanePxMax, COMPACT_GRAPH_MAX_PX))
    : graphColWidth(maxLanes, graphLanePxMin, graphLanePxMax);

  const branchesByTipOid = useMemo(() => {
    const m = new Map<string, Branch[]>();
    for (const b of branches) {
      const oid = normalizeGitOid(b.tip);
      const list = m.get(oid);
      if (list) list.push(b);
      else m.set(oid, [b]);
    }
    for (const list of m.values()) list.sort(compareBranchesDisplay);
    return m;
  }, [branches]);

  const bisectRoleMap = useMemo((): Map<string, BisectRole> => {
    const m = new Map<string, BisectRole>();
    if (!bisectVisible) return m;
    if (bisect?.active) {
      for (const h of bisect.marked_bad) m.set(normalizeGitOid(h), "bad");
      for (const h of bisect.marked_good) m.set(normalizeGitOid(h), "good");
      if (bisect.done && bisect.result_hash) {
        m.set(normalizeGitOid(bisect.result_hash), "result");
      } else if (bisect.current_hash) {
        m.set(normalizeGitOid(bisect.current_hash), "current");
      }
    } else if (bisectPending) {
      if (bisectPending.bad)
        m.set(normalizeGitOid(bisectPending.bad), "pending-bad");
      if (bisectPending.good)
        m.set(normalizeGitOid(bisectPending.good), "pending-good");
    }
    return m;
  }, [bisect, bisectPending, bisectVisible]);

  const flatItems = useMemo((): FlatItem[] => {
    const out: FlatItem[] = [];
    const seen = new Map<string, number>();
    let last = "";
    const sectionTitle = showCommitDateGroups
      ? historySectionTitleResolver()
      : null;
    for (let i = 0; i < rows.length; i++) {
      if (sectionTitle) {
        const sec = sectionTitle(rows[i].commit.date);
        if (sec !== last) {
          // Keyed by label and repeat, so new commits on top keep every header's key.
          const repeat = seen.get(sec) ?? 0;
          seen.set(sec, repeat + 1);
          out.push({ kind: "header", key: `header:${sec}:${repeat}`, label: sec });
          last = sec;
        }
      }
      out.push({ kind: "commit", rowIndex: i });
    }
    return out;
  }, [rows, showCommitDateGroups, i18n.language]);

  const scrollerRef = useRef<HTMLDivElement>(null);
  const focusedRowRef = useRef<{
    element: HTMLElement;
    hash: string;
    path: string;
  } | null>(null);
  // Share the menu across virtual rows. Action/dialog state outlives closing the
  // menu, while row providers and closed dialog trees stay out of the hot path.
  const contextRowRef = useRef<GraphRow | null>(null);
  const contextElementRef = useRef<HTMLElement | null>(null);
  const contextReturnHashRef = useRef<string | null>(null);
  const contextPointerIntentRef = useRef<{ path: string; hash: string } | null>(
    null,
  );
  const keyboardContextRef = useRef(false);
  const contextOwnerPathRef = useRef(path);
  const livePathRef = useRef(path);
  livePathRef.current = path;
  const [contextMenuEpoch, setContextMenuEpoch] = useState(0);
  const [contextSelection, setContextSelection] = useState<{
    path: string;
    commit: Commit;
    multiSelected: boolean;
    selectedHashes: ReadonlySet<string>;
    bisectRole: BisectRole | null;
    bisectActive: boolean;
    staged: boolean;
  } | null>(null);
  const captureContextRow = useCallback(
    (target: EventTarget | null) => {
      const element =
        target instanceof Element
          ? target.closest<HTMLElement>("[data-commit-hash]")
          : null;
      contextElementRef.current = element;
      const index = hashIndex.get(element?.dataset.commitHash ?? "");
      contextRowRef.current = index === undefined ? null : rows[index];
      return contextRowRef.current !== null;
    },
    [hashIndex, rows],
  );
  const restoreContextRowFocus = useCallback((event: Event) => {
    event.preventDefault();
    const hash = contextReturnHashRef.current;
    if (!hash || contextOwnerPathRef.current !== livePathRef.current) return;
    const listbox = scrollerRef.current?.closest<HTMLElement>('[role="listbox"]');
    if (listbox) return listbox.focus({ preventScroll: true });
    let element = contextElementRef.current;
    // A connected pooled node can now represent another commit. Restore only
    // the captured OID, and never move focus to a row which reused its slot.
    if (!element?.isConnected || element.dataset.commitHash !== hash) {
      element =
        scrollerRef.current?.querySelector<HTMLElement>(
          `[data-commit-hash="${CSS.escape(hash)}"]`,
        ) ?? null;
    }
    element?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (
      contextSelection &&
      (contextSelection.path !== path ||
        !hashIndex.has(contextSelection.commit.hash))
    ) {
      setContextSelection(null);
      contextRowRef.current = null;
      contextElementRef.current = null;
      contextReturnHashRef.current = null;
      // Unmount the Radix root too, so an invalidated menu cannot stay open.
      setContextMenuEpoch((epoch) => epoch + 1);
    }
  }, [path, hashIndex, contextSelection]);
  const commitFocusRequest = useUiStore((s) => s.commitFocusRequest);
  const clearCommitFocusRequest = useUiStore((s) => s.clearCommitFocusRequest);
  const requestCommitHistoryFocus = useUiStore(
    (s) => s.requestCommitHistoryFocus,
  );
  const commitSearchMatchStepRequest = useUiStore(
    (s) => s.commitSearchMatchStepRequest,
  );
  const clearCommitSearchMatchStepRequest = useUiStore(
    (s) => s.clearCommitSearchMatchStepRequest,
  );
  const sidebarTab = useUiStore((s) => s.sidebarTab);
  const activePath = useRepoStore((s) => s.activePath);
  const lastSearchNavHashRef = useRef<string | null>(null);
  const [focusRingPulse, setFocusRingPulse] = useState<{
    hash: string;
    token: number;
  } | null>(null);

  useEffect(() => {
    lastSearchNavHashRef.current = null;
    setFocusRingPulse(null);
  }, [path, searchEpoch]);

  useEffect(() => {
    lastSearchNavHashRef.current = null;
  }, [selectedHash]);

  const matchIndices = useMemo(() => {
    const idxs: number[] = [];
    if (matchPathsByHash.size === 0) return idxs;
    rows.forEach((r, i) => {
      if (matchPathsByHash.has(normalizeGitOid(r.commit.hash))) idxs.push(i);
    });
    return idxs;
  }, [rows, matchPathsByHash]);

  const rowIndexFromFlatIndex = useCallback(
    (flatIndex: number) => {
      const it = flatItems[flatIndex];
      return it?.kind === "commit" ? it.rowIndex : -1;
    },
    [flatItems],
  );

  const onCherryPickCb = useCallback(
    (hashes: string[], opts?: { mainline?: number }) => {
      void onCherryPick(hashes, opts);
    },
    [onCherryPick],
  );

  const onExportPatchesCb = useCallback(
    (hashes: string[]) => {
      exportCommitPatches(path, oldestFirst(hashes, commits))
        .then((files) => {
          if (files) toast.success(i18n.t("patches.exportedToast", { count: files.length }));
        })
        .catch((err) => toastError(String(err)));
    },
    [path, commits, i18n],
  );

  const getItemKey = useCallback(
    (index: number) => {
      const it = flatItems[index];
      if (!it) return index;
      if (it.kind === "header") return it.key;
      return rows[it.rowIndex]?.commit.hash ?? index;
    },
    [flatItems, rows],
  );

  const scrollContext = useMemo(
    () => JSON.stringify([viewContext, searchActive, searchEpoch, showCommitDateGroups, uiScale, compact]),
    [viewContext, searchActive, searchEpoch, showCommitDateGroups, uiScale, compact],
  );
  const rangeExtractor = useSteadyRange();
  const virtualizer = useVirtualizer({
    ...historyViewport,
    count: flatItems.length,
    rangeExtractor,
    initialOffset: () => readRepoScroll(path, "historyScroll", scrollContext),
    getScrollElement: () => scrollerRef.current,
    estimateSize: (index) => {
      const it = flatItems[index];
      if (!it || it.kind === "header")
        return estimateHistoryHeaderHeight(uiScale);
      const row = rows[it.rowIndex];
      if (!row || matchPathsByHash.size === 0) return estimateHistoryRowHeight(uiScale, false, compact);
      const matched = matchPathsByHash.get(normalizeGitOid(row.commit.hash));
      return estimateHistoryRowHeight(uiScale, compact ? !!matched?.length : matched !== undefined, compact);
    },
    overscan: 8,
    getItemKey,
  });
  useRememberedRepoScroll(scrollerRef, path, "historyScroll", scrollContext, flatItems.length);
  const rowObserver = useMemo(
    () =>
      createHistoryRowObserver((index, height, key) => {
        if (virtualizer.options.getItemKey(index) === key)
          virtualizer.resizeItem(index, height);
      }),
    [virtualizer],
  );
  useLayoutEffect(() => {
    rowObserver.start();
    return () => rowObserver.disconnect();
  }, [rowObserver]);
  const previousScale = useRef(uiScale);
  useLayoutEffect(() => {
    if (previousScale.current === uiScale) return;
    previousScale.current = uiScale;
    virtualizer.measure();
  }, [uiScale, virtualizer]);

  const loadMoreCommits = useRepoStore((s) => s.loadMoreCommits);
  const loadMoreSearchCommits = useRepoStore((s) => s.loadMoreSearchCommits);
  const lastLoadedAt = useRef(0);
  const virtualItems = virtualizer.getVirtualItems();
  // Date headers keep their own keys; only commit rows share pooled nodes.
  const poolSlots = useVirtualPoolSlots(
    virtualItems.map((vi) => vi.key),
    (i) => flatItems[virtualItems[i].index]?.kind === "commit",
  );
  useLayoutEffect(() => {
    const focused = focusedRowRef.current;
    if (!focused) return;
    const active = document.activeElement;
    if (
      active !== focused.element &&
      (focused.element.isConnected || active !== document.body)
    ) {
      focusedRowRef.current = null;
      return;
    }
    const currentHash = focused.element.closest<HTMLElement>(
      "[data-commit-hash]",
    )?.dataset.commitHash;
    if (
      focused.path !== path ||
      currentHash !== focused.hash ||
      !focused.element.isConnected
    ) {
      // Reconcile after React restores selection for the commit. Blurring a
      // recycled slot in its ref cleanup lets React refocus the wrong commit.
      const target =
        focused.path === path
          ? scrollerRef.current?.querySelector<HTMLElement>(
              `[data-commit-hash="${CSS.escape(focused.hash)}"]`,
            )
          : null;
      if (target) {
        target.focus({ preventScroll: true });
        return;
      }
      focused.element.blur();
      focusedRowRef.current = null;
    }
  });
  const maxVisibleRowIndex = useMemo(() => {
    let m = 0;
    for (const vi of virtualItems) {
      const ri = rowIndexFromFlatIndex(vi.index);
      if (ri >= 0) m = Math.max(m, ri);
    }
    return m;
  }, [virtualItems, rowIndexFromFlatIndex]);
  useEffect(() => {
    if (rows.length === 0) return;
    if (maxVisibleRowIndex < rows.length - 20) return;
    const now = performance.now();
    if (now - lastLoadedAt.current < 250) return;
    lastLoadedAt.current = now;
    if (onLoadMore) {
      onLoadMore();
      return;
    }
    void loadMoreCommits(path, 80);
    if (searchActive && !searchHitsExhausted) {
      void loadMoreSearchCommits(path, 80);
    }
  }, [
    onLoadMore,
    maxVisibleRowIndex,
    rows.length,
    path,
    loadMoreCommits,
    loadMoreSearchCommits,
    searchActive,
    searchHitsExhausted,
  ]);

  useEffect(() => {
    const req = commitFocusRequest;
    if (compact || !req || req.path !== path) return;
    const want = normalizeGitOid(req.hash);
    const index = rows.findIndex(
      (r) => normalizeGitOid(r.commit.hash) === want,
    );
    if (index < 0) {
      if (useUiStore.getState().commitFocusRequest === req)
        clearCommitFocusRequest();
      return;
    }
    setFocusRingPulse({ hash: want, token: req.id });
    const flatIndex = flatItems.findIndex(
      (item) => item.kind === "commit" && item.rowIndex === index,
    );
    // Date-group headers occupy virtual rows of their own.
    virtualizer.scrollToIndex(flatIndex, { align: "center", behavior: "auto" });
    const deadline = performance.now() + 450;
    let raf = 0;
    const focusRequestedCommit = () => {
      // Rapid navigation can replace the request before the virtual row mounts.
      if (useUiStore.getState().commitFocusRequest !== req) return;
      const el = scrollerRef.current?.querySelector<HTMLElement>(
        `[data-commit-hash="${CSS.escape(rows[index].commit.hash)}"]`,
      );
      if (el) {
        el.focus({ preventScroll: true });
      } else if (performance.now() < deadline) {
        raf = window.requestAnimationFrame(focusRequestedCommit);
      }
    };
    raf = window.requestAnimationFrame(focusRequestedCommit);
    const timeoutId = window.setTimeout(() => {
      if (useUiStore.getState().commitFocusRequest === req)
        clearCommitFocusRequest();
    }, 450);
    const pulseClearId = window.setTimeout(() => {
      setFocusRingPulse((p) => (p?.token === req.id ? null : p));
    }, 1000);
    return () => {
      window.cancelAnimationFrame(raf);
      if (timeoutId) window.clearTimeout(timeoutId);
      if (pulseClearId) window.clearTimeout(pulseClearId);
    };
  }, [
    compact,
    path,
    rows,
    flatItems,
    commitFocusRequest,
    clearCommitFocusRequest,
    virtualizer,
  ]);

  const openMenuAt = (target: HTMLElement) => {
    const rect = target.getBoundingClientRect();
    keyboardContextRef.current = true;
    contextPointerIntentRef.current = null;
    try {
      target.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          button: 2,
          clientX: Math.min(rect.left + 16, window.innerWidth - 16),
          clientY: Math.min(
            rect.top + rect.height / 2,
            window.innerHeight - 16,
          ),
        }),
      );
    } finally {
      keyboardContextRef.current = false;
    }
  };

  useImperativeHandle(controlsRef, () => ({
    reveal: (hash, jump = false) => {
      const rowIndex = hashIndex.get(hash);
      if (rowIndex === undefined) return;
      const index = flatItems.findIndex(
        (item) => item.kind === "commit" && item.rowIndex === rowIndex,
      );
      const top = virtualizer.scrollOffset ?? 0;
      const bottom = top + (virtualizer.scrollRect?.height ?? 0);
      const item = virtualizer.measurementsCache[index];
      const visible = !!item && item.start >= top && item.end <= bottom;
      if (!visible) virtualizer.scrollToIndex(index, { align: jump ? "center" : "auto" });
    },
    openMenu: (hash) => {
      const target = scrollerRef.current?.querySelector<HTMLElement>(
        `[data-commit-hash="${CSS.escape(hash)}"]`,
      );
      if (target) openMenuAt(target);
    },
    pageSize: () =>
      Math.max(
        1,
        Math.floor(
          (virtualizer.scrollRect?.height ?? 0) /
            estimateHistoryRowHeight(uiScale, false, compact),
        ) - 1,
      ),
  }));

  useEffect(() => {
    const req = commitSearchMatchStepRequest;
    if (!req || req.path !== path) return;
    clearCommitSearchMatchStepRequest();
    const enabled =
      searchActive &&
      (sidebarTab === "history" || (compact && sidebarTab === "commit")) &&
      activePath === path &&
      matchIndices.length > 0;
    if (!enabled) return;
    const nextRowIdx = resolveNextSearchMatchRowIndex(
      req.direction,
      rows,
      matchIndices,
      lastSearchNavHashRef.current,
      selectedHash,
    );
    if (nextRowIdx === undefined) return;
    const row = rows[nextRowIdx];
    if (!row) return;
    lastSearchNavHashRef.current = row.commit.hash;
    requestCommitHistoryFocus(path, row.commit.hash);
  }, [
    commitSearchMatchStepRequest,
    compact,
    path,
    searchActive,
    sidebarTab,
    activePath,
    matchIndices,
    rows,
    selectedHash,
    requestCommitHistoryFocus,
    clearCommitSearchMatchStepRequest,
  ]);

  useEffect(() => {
    const enabled =
      !compact &&
      searchActive &&
      sidebarTab === "history" &&
      activePath === path &&
      matchIndices.length > 0;
    if (!enabled) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (pageOpen()) return;
      if (e.defaultPrevented) return;
      if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
      if (e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
      if (arrowNavBlocked(e.target)) return;
      e.preventDefault();
      const direction = e.key === "ArrowDown" ? "next" : "prev";
      const nextRowIdx = resolveNextSearchMatchRowIndex(
        direction,
        rows,
        matchIndices,
        lastSearchNavHashRef.current,
        selectedHash,
      );
      if (nextRowIdx === undefined) return;
      const row = rows[nextRowIdx];
      if (!row) return;
      lastSearchNavHashRef.current = row.commit.hash;
      requestCommitHistoryFocus(path, row.commit.hash);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    compact,
    searchActive,
    sidebarTab,
    activePath,
    path,
    matchIndices,
    rows,
    selectedHash,
    requestCommitHistoryFocus,
  ]);

  // The parent allocates this viewport's size. Keep virtual content from
  // invalidating the document's intrinsic layout on every scroll frame.
  return (
    <div
      ref={scrollerRef}
      tabIndex={compact ? -1 : undefined}
      className={`relative isolate h-full min-h-0 overflow-y-auto overflow-x-hidden ${compact ? "bg-background outline-none" : "bg-card"}`}
      style={{ contain: "strict", overflowAnchor: "none" }}
      onFocusCapture={(event) => {
        const element = event.target;
        const row =
          element instanceof HTMLElement
            ? element.closest<HTMLElement>("[data-commit-hash]")
            : null;
        focusedRowRef.current =
          element instanceof HTMLElement && row?.dataset.commitHash
            ? { element, hash: row.dataset.commitHash, path }
            : null;
      }}
      onBlurCapture={(event) => {
        if (focusedRowRef.current?.element === event.target)
          focusedRowRef.current = null;
      }}
    >
      <ContextMenu
        key={`${path}:${contextMenuEpoch}`}
        onOpenChange={(open) => {
          if (!open) return;
          const contextRow = contextRowRef.current;
          const element = contextElementRef.current;
          if (
            !contextRow ||
            !element?.isConnected ||
            element.dataset.commitHash !== contextRow.commit.hash
          ) {
            setContextSelection(null);
            setContextMenuEpoch((epoch) => epoch + 1);
            return;
          }
          const commit = contextRow.commit;
          contextReturnHashRef.current = commit.hash;
          contextOwnerPathRef.current = path;
          const multiSelected = selectedHashes.has(commit.hash);
          setContextSelection({
            path,
            commit,
            multiSelected,
            selectedHashes: multiSelected ? selectedHashes : EMPTY_HASHES,
            bisectRole: bisectRoleMap.get(normalizeGitOid(commit.hash)) ?? null,
            bisectActive: bisect?.active ?? false,
            staged: hasStagedChanges(path),
          });
        }}
      >
        <ContextMenuTrigger asChild>
          <ul
            onKeyDown={(event) => {
              if (
                event.key !== "ContextMenu" &&
                !(event.shiftKey && event.key === "F10")
              )
                return;
              if (
                arrowNavBlocked(event.target) ||
                !captureContextRow(event.target)
              )
                return;
              event.preventDefault();
              const target = (event.target as Element).closest<HTMLElement>(
                "[data-commit-hash]",
              );
              if (target) openMenuAt(target);
            }}
            onContextMenuCapture={(event) => {
              const intent = contextPointerIntentRef.current;
              contextPointerIntentRef.current = null;
              const element =
                event.target instanceof Element
                  ? event.target.closest<HTMLElement>("[data-commit-hash]")
                  : null;
              if (
                !keyboardContextRef.current &&
                intent &&
                (intent.path !== path ||
                  intent.hash !== element?.dataset.commitHash)
              ) {
                // Windows can dispatch contextmenu on right-button release.
                // A pool slot reused since right-down is a different target.
                event.preventDefault();
                return;
              }
              if (!captureContextRow(event.target)) event.preventDefault();
            }}
            onPointerDownCapture={(event) => {
              contextPointerIntentRef.current = null;
              if (event.button === 2 || event.pointerType !== "mouse") {
                if (!captureContextRow(event.target)) {
                  event.preventDefault();
                  return;
                }
                contextPointerIntentRef.current = {
                  path,
                  hash: contextRowRef.current!.commit.hash,
                };
              }
            }}
            onPointerCancelCapture={() => {
              contextPointerIntentRef.current = null;
            }}
            role={compact ? "presentation" : undefined}
            className="@container"
            style={{
              height: virtualizer.getTotalSize(),
              position: "relative",
              contain: "layout style",
            }}
          >
            {virtualItems.map((vi) => {
              const slot = poolSlots.get(vi.key);
              const item = flatItems[vi.index];
              if (!item) return null;
              if (item.kind === "header") {
                return (
                  <HistoryVirtualRow
                    key={`${path}:${vi.key}`}
                    item={vi}
                    observer={rowObserver}
                    {...(compact && HEADER_ROW)}
                  >
                    <div className="px-3 pb-0.5 pt-2 text-[0.625rem] font-medium uppercase tracking-wide text-muted-foreground">
                      {item.label}
                    </div>
                  </HistoryVirtualRow>
                );
              }
              const row = rows[item.rowIndex];
              if (!row) return null;
              const oid = normalizeGitOid(row.commit.hash);
              const matchedPaths = matchPathsByHash.get(oid);
              const searchHit = searchActive && matchedPaths !== undefined;
              const focusPulseToken =
                focusRingPulse && focusRingPulse.hash === oid
                  ? focusRingPulse.token
                  : undefined;
              const multiSel = selectedHashes.has(row.commit.hash);
              const isSelected =
                !!selectedHash && normalizeGitOid(selectedHash) === oid;
              const rowProps = {
                row,
                colW,
                branchesAtCommit: branchesByTipOid.get(oid) ?? EMPTY_BRANCHES,
                stackLabels,
                matchedPaths,
                searchHit,
                selected: isSelected,
                multiSelected: multiSel,
                onSelectHash: onToggleSelect,
                bisectRole: bisectRoleMap.get(oid) ?? null,
              };
              return (
                <HistoryVirtualRow
                  key={`${path}:${slot}`}
                  item={vi}
                  hash={row.commit.hash}
                  observer={rowObserver}
                  {...(compact && {
                    id: commitOptionId(row.commit.hash),
                    role: "option",
                    tabIndex: undefined,
                    "aria-selected": isSelected || multiSel,
                    "aria-posinset": item.rowIndex + 1 + optionOffset,
                    "aria-setsize": rows.length + optionOffset,
                  })}
                >
                  {compact ? (
                    <CompactCommitRow {...rowProps} />
                  ) : (
                    <CommitRow
                      {...rowProps}
                      path={path}
                      showConventionalIcons={showConventionalIcons}
                      focusPulseToken={focusPulseToken}
                    />
                  )}
                </HistoryVirtualRow>
              );
            })}
          </ul>
        </ContextMenuTrigger>
        {contextSelection?.path === path &&
          hashIndex.has(contextSelection.commit.hash) && (
            <CommitRowActions
              key={`${path}:${contextSelection.commit.hash}`}
              {...contextSelection}
              isMergeCommit={contextSelection.commit.parents.length > 1}
              onCherryPick={onCherryPickCb}
              onCheckout={onCheckout}
              onExportPatches={patchFilesSupported() ? onExportPatchesCb : undefined}
              onCloseAutoFocus={restoreContextRowFocus}
            />
          )}
      </ContextMenu>
      {/* One SVG draws the graph for every row in the window, over the rows'
          graph column (their mx-1.5 inset and my-px gaps); it scrolls with them. */}
      <svg
        aria-hidden="true"
        data-commit-graph=""
        className="pointer-events-none absolute left-1.5 top-0 text-foreground"
        width={colW}
        height={virtualizer.getTotalSize()}
      >
        {virtualItems.map((vi) => {
          const item = flatItems[vi.index];
          const row = item?.kind === "commit" ? rows[item.rowIndex] : undefined;
          if (!row) return null;
          return (
            <CommitGraphShapes
              key={`${path}:${poolSlots.get(vi.key)}`}
              row={row}
              maxLanes={maxLanes}
              isBranchTip={branchesByTipOid.has(normalizeGitOid(row.commit.hash))}
              originColors={originColors}
              colWidth={colW}
              top={compact ? vi.start : vi.start + 1}
              rowHeight={compact ? vi.size : vi.size - 2}
            />
          );
        })}
      </svg>
    </div>
  );
}
