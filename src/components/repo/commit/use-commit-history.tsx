import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { deferredDialog } from '@/components/ui/deferred-dialog';
import { comparisonRefsFromSelection, type CommitCompareRefs } from '@/lib/commit-compare';
import { toastError } from '@/lib/error-toast';
import { normalizeGitOid } from '@/lib/graph';
import { hasHistoryFilters, historyFilterKey } from '@/lib/history-filters';
import { useHistoryPrefs } from '@/lib/history-prefs';
import type { Branch, Commit } from '@/lib/repo-store';
import { useRepoStore } from '@/lib/repo-store';
import { readRepoViewState, saveRepoViewState } from '@/lib/repo-view-state';
import { useUiStore } from '@/lib/ui-store';
import { useHistoryHotkeys } from '@/lib/use-history-hotkeys';
import { EMPTY_HISTORY_FILTER, useHistoryQuery, type HistoryFilter } from '@/lib/use-history-query';

const CommitCompareDialog = deferredDialog(() => import("../compare/commit-compare-dialog").then(m => m.CommitCompareDialog));
const NewBranchDialog = deferredDialog(() => import("@/components/repo/branch/new-branch-dialog").then(m => m.NewBranchDialog));
const RebaseInteractiveEditor = deferredDialog(() => import("../rebase/rebase-interactive-editor").then(m => m.RebaseInteractiveEditor));

export const EMPTY_HASH_SET: ReadonlySet<string> = new Set();
const EMPTY_BRANCH_SET: ReadonlySet<string> = new Set();
const EMPTY_BRANCHES: Branch[] = [];

export type CommitSelectMode = 'single' | 'toggle' | 'range';

export function useCommitHistory({
  path,
  commits,
  alwaysSelected = false,
}: {
  path: string;
  commits: Commit[];
  alwaysSelected?: boolean;
}) {
  const { t } = useTranslation();
  const branches = useRepoStore(s => s.repos[path]?.branches ?? EMPTY_BRANCHES);
  const selectedBranchNames =
    useUiStore(s => s.branchFilterByPath[path]) ?? EMPTY_BRANCH_SET;
  const [savedSelection] = useState(() => readRepoViewState(path).historySelection);
  const [pickedHash, setSelectedHash] = useState<string | null>(savedSelection?.selectedHash ?? null);
  const [pickedHashes, setSelectedHashes] =
    useState<ReadonlySet<string>>(savedSelection?.selectedHashes ?? EMPTY_HASH_SET);
  const [anchorHash, setAnchorHash] = useState<string | null>(savedSelection?.anchorHash ?? null);
  const [cursorHash, setCursorHash] = useState<string | null>(savedSelection?.cursorHash ?? null);
  const [outsideHash, setOutsideHash] = useState<string | null>(null);

  useLayoutEffect(() => {
    saveRepoViewState(path, { historySelection: { selectedHash: pickedHash, selectedHashes: pickedHashes, anchorHash, cursorHash } });
  }, [path, pickedHash, pickedHashes, anchorHash, cursorHash]);

  const sidebarTab = useUiStore(s => s.sidebarTab);
  const activePath = useRepoStore(s => s.activePath);

  const bisectActive = useRepoStore(s => !!s.bisect[path]?.active);
  const bisectStart = useRepoStore(s => s.bisectStart);
  const reloadBisect = useRepoStore(s => s.reloadBisect);
  const bisectPending = useUiStore(s => s.bisectPending[path]);
  const clearBisectPending = useUiStore(s => s.clearBisectPending);

  // Load bisect state when the panel mounts or path changes
  useEffect(() => {
    void reloadBisect(path);
  }, [path, reloadBisect]);

  // Auto-start bisect when both pending bad + good are set
  useEffect(() => {
    if (!bisectPending?.bad || !bisectPending?.good) return;
    if (bisectActive) return;
    const { bad, good } = bisectPending;
    clearBisectPending(path);
    void bisectStart(path, bad, good);
  }, [bisectPending?.bad, bisectPending?.good, bisectActive, path, bisectStart, clearBisectPending]);

  const searchSlice = useRepoStore(s => s.commitSearchByPath[path]);
  const historyFilter = useHistoryPrefs(state => state.repositories[path]?.filter ?? EMPTY_HISTORY_FILTER);
  const setHistoryFilter = useHistoryPrefs(state => state.setFilter);
  // Restore the repository's last branch selection only when no newer sidebar
  // selection exists. Then keep selections made in the sidebar in the preset.
  useEffect(() => {
    const ui = useUiStore.getState();
    const savedRefs = useHistoryPrefs.getState().repositories[path]?.filter.refs ?? [];
    if (!(path in ui.branchFilterByPath) && savedRefs.length > 0) ui.setBranchFilter(path, new Set(savedRefs));
  }, [path]);
  useEffect(() => {
    const saved = useHistoryPrefs.getState().repositories[path]?.filter ?? EMPTY_HISTORY_FILTER;
    const refs = [...(useUiStore.getState().branchFilterByPath[path] ?? EMPTY_BRANCH_SET)];
    if (historyFilterKey(saved) !== historyFilterKey({ ...saved, refs })) setHistoryFilter(path, { ...saved, refs });
  }, [path, selectedBranchNames, setHistoryFilter]);
  const branchRefs = useMemo(() => [...selectedBranchNames].map(name => branches.find(b => b.name === name)?.tip ?? name).sort(), [selectedBranchNames, branches]);
  const queryFilter = useMemo(() => ({ ...historyFilter, refs: branchRefs }), [historyFilter, branchRefs]);
  const filtered = hasHistoryFilters(queryFilter);
  const history = useHistoryQuery(path, queryFilter, filtered, commits[0]?.hash ?? '');
  const filteredCommits = filtered ? history.commits : commits;

  const fallbackHash = alwaysSelected ? (filteredCommits[0]?.hash ?? null) : null;
  const selectedHash = outsideHash ?? pickedHash ?? fallbackHash;
  const selectedHashes = useMemo(
    () => (pickedHashes.size === 0 && alwaysSelected && selectedHash ? new Set([selectedHash]) : pickedHashes),
    [pickedHashes, alwaysSelected, selectedHash],
  );
  const visibleSelection = useMemo(() => selectedHashes.size > 1 ? filteredCommits.filter(commit => selectedHashes.has(commit.hash)) : [], [filteredCommits, selectedHashes]);

  const isSearch = !!searchSlice?.query?.trim();
  const matchPathsByHash = useMemo(() => {
    const m = new Map<string, string[]>();
    for (const h of searchSlice?.hits ?? []) {
      m.set(normalizeGitOid(h.commit.hash), h.matched_paths);
    }
    return m;
  }, [searchSlice?.hits]);

  const hashList = useMemo(
    () => filteredCommits.map(c => c.hash),
    [filteredCommits],
  );
  const hashIndex = useMemo(() => {
    const m = new Map<string, number>();
    for (let i = 0; i < hashList.length; i++) m.set(hashList[i], i);
    return m;
  }, [hashList]);

  useEffect(() => {
    if (filtered && history.loading) return;
    setSelectedHash(hash => hash && !hashIndex.has(hash) ? null : hash);
    setSelectedHashes(previous => {
      const visible = new Set([...previous].filter(hash => hashIndex.has(hash)));
      return visible.size === previous.size ? previous : visible;
    });
    setAnchorHash(hash => hash && !hashIndex.has(hash) ? null : hash);
    setCursorHash(hash => hash && !hashIndex.has(hash) ? null : hash);
  }, [hashIndex, filtered, history.loading]);

  const navStateRef = useRef({
    hashList,
    hashIndex,
    selectedHash,
    selectedHashes,
    anchorHash,
    cursorHash,
  });
  navStateRef.current = {
    hashList,
    hashIndex,
    selectedHash,
    selectedHashes,
    anchorHash,
    cursorHash,
  };

  const selectOnly = useCallback((hash: string | null) => {
    setOutsideHash(null);
    setSelectedHash(hash);
    setSelectedHashes(hash ? new Set([hash]) : EMPTY_HASH_SET);
    setAnchorHash(hash);
    setCursorHash(hash);
  }, []);

  const selectOutside = useCallback((hash: string) => {
    selectOnly(null);
    setOutsideHash(hash);
  }, [selectOnly]);

  const selectRange = useCallback((anchor: string, hash: string) => {
    const { hashList, hashIndex } = navStateRef.current;
    const a = hashIndex.get(anchor) ?? 0;
    const b = hashIndex.get(hash) ?? 0;
    const [lo, hi] = a <= b ? [a, b] : [b, a];
    const next = new Set<string>();
    for (let i = lo; i <= hi; i++) next.add(hashList[i]);
    setOutsideHash(null);
    setSelectedHashes(next);
    setCursorHash(hash);
  }, []);

  const selectAll = useCallback(() => {
    const { hashList } = navStateRef.current;
    if (hashList.length === 0) return;
    setOutsideHash(null);
    setSelectedHashes(new Set(hashList));
    setAnchorHash(hashList[0]);
    setCursorHash(hashList[hashList.length - 1]);
  }, []);

  const collapseSelection = useCallback(() => {
    const { selectedHash, selectedHashes } = navStateRef.current;
    selectOnly(selectedHash ?? [...selectedHashes][0] ?? null);
  }, [selectOnly]);

  const closeDetail = useCallback(() => setSelectedHash(null), []);

  const onToggleSelect = useCallback(
    (hash: string, mode: CommitSelectMode) => {
      const { hashIndex, anchorHash, selectedHash, selectedHashes } = navStateRef.current;
      setOutsideHash(null);
      if (mode === 'single') {
        setSelectedHash(h => (h === hash && !alwaysSelected ? null : hash));
        setSelectedHashes(new Set([hash]));
        setAnchorHash(hash);
        setCursorHash(hash);
        return;
      }

      if (mode === 'toggle') {
        const next = new Set(selectedHashes);
        if (next.has(hash)) next.delete(hash);
        else next.add(hash);
        setSelectedHashes(next);
        setAnchorHash(hash);
        setCursorHash(hash);
        return;
      }

      const anchor = anchorHash ?? (alwaysSelected ? selectedHash : null) ?? hash;
      if (!hashIndex.has(anchor) || !hashIndex.has(hash)) {
        setSelectedHashes(new Set([hash]));
        setCursorHash(hash);
        return;
      }
      selectRange(anchor, hash);
    },
    [alwaysSelected, selectRange],
  );

  const selectedCommit = selectedHash ? (filteredCommits[hashIndex.get(selectedHash) ?? -1] ?? null) : null;

  const [rebaseBase, setRebaseBase] = useState<string | null>(null);
  const [checkoutChoice, setCheckoutChoice] = useState<Commit | null>(null);
  const [branchFromCommit, setBranchFromCommit] = useState<Commit | null>(null);
  const [compareSelection, setCompareSelection] = useState<CommitCompareRefs | null>(null);
  useEffect(() => { setCompareSelection(null); }, [path]);

  useHistoryHotkeys({
    path,
    commit: selectedCommit,
    picked: !!(outsideHash ?? pickedHash),
    enabled: sidebarTab === 'history' && activePath === path,
    onRebaseInteractive: setRebaseBase,
    onCheckoutChoice: setCheckoutChoice,
  });

  const checkoutDetached = useCallback(
    (commit: Commit) => {
      setCheckoutChoice(null);
      void useRepoStore
        .getState()
        .checkoutBranch(path, commit.hash)
        .then(() =>
          toast.success(
            t('hotkeys.historyCheckoutToast', { hash: commit.short_hash }),
          ),
        )
        .catch(e => toastError(String(e)));
    },
    [path, t],
  );

  const onCherryPick = useCallback(
    async (hashes: string[], opts?: { mainline?: number }) => {
      if (hashes.length === 0) return;
      const ordered = [...hashes].sort(
        (a, b) => (hashIndex.get(b) ?? 0) - (hashIndex.get(a) ?? 0),
      );
      try {
        const out = await useRepoStore
          .getState()
          .cherryPick(path, ordered, opts);
        toast.success(
          out.trim() ||
            (ordered.length === 1
              ? 'Commit cherry-gepickt.'
              : `${ordered.length} Commits cherry-gepickt.`),
        );
        setSelectedHashes(EMPTY_HASH_SET);
      } catch (err) {
        const state = useRepoStore.getState().cherryPickState[path];
        if (!state?.in_progress) {
          toastError(String(err));
        }
      }
    },
    [hashIndex, path],
  );

  const filterValue: HistoryFilter = { ...historyFilter, refs: [...selectedBranchNames] };
  const changeFilter = (value: HistoryFilter) => {
    setHistoryFilter(path, value);
    useUiStore.getState().setBranchFilter(path, new Set(value.refs));
  };

  const dialogs = (
    <>
      {rebaseBase ? (
        <RebaseInteractiveEditor
          open
          onClose={() => setRebaseBase(null)}
          path={path}
          base={rebaseBase}
        />
      ) : null}
      <AlertDialog
        open={!!checkoutChoice}
        onOpenChange={open => {
          if (!open) setCheckoutChoice(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('commitHistory.checkoutChoiceTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {t('commitHistory.checkoutChoiceDesc', {
                hash: checkoutChoice?.short_hash ?? '',
                subject: checkoutChoice?.subject ?? '',
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              size='sm'
              variant='outline'
              onClick={() => {
                const commit = checkoutChoice;
                setCheckoutChoice(null);
                if (commit) setBranchFromCommit(commit);
              }}
            >
              {t('commitHistory.checkoutChoiceBranch')}
            </AlertDialogAction>
            <AlertDialogAction
              size='sm'
              onClick={() => {
                if (checkoutChoice) checkoutDetached(checkoutChoice);
              }}
            >
              {t('commitHistory.checkoutChoiceDetached')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
      <NewBranchDialog
        open={!!branchFromCommit}
        onClose={() => setBranchFromCommit(null)}
        path={path}
        branches={branches}
        commitRef={branchFromCommit?.short_hash}
        commitLabel={branchFromCommit?.subject}
      />
      {compareSelection && <CommitCompareDialog open onClose={() => setCompareSelection(null)} path={path} initialBase={compareSelection.base} initialHead={compareSelection.head} />}
    </>
  );

  return {
    history,
    filtered,
    filterValue,
    changeFilter,
    clearFilters: () => changeFilter(EMPTY_HISTORY_FILTER),
    noResults: filtered && !history.loading && !history.error && filteredCommits.length === 0,
    isSearch,
    selectedHash,
    selectedCommit,
    visibleSelection,
    compareVisibleSelection: () => setCompareSelection(comparisonRefsFromSelection(visibleSelection)),
    navStateRef,
    selectOnly,
    selectOutside,
    selectRange,
    selectAll,
    collapseSelection,
    closeDetail,
    dialogs,
    listProps: {
      path,
      viewContext: historyFilterKey(filterValue),
      commits: filteredCommits,
      hashIndex,
      matchPathsByHash,
      onLoadMore: filtered ? history.loadMore : undefined,
      searchActive: isSearch && !filtered,
      searchHitsExhausted: searchSlice?.exhausted ?? true,
      searchEpoch: searchSlice?.epoch ?? 0,
      selectedHash,
      selectedHashes,
      onToggleSelect,
      onCherryPick,
      onCheckout: setCheckoutChoice,
    },
  };
}
