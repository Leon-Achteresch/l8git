import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

export const SIDEBAR_MIN_WIDTH = 240;
export const SIDEBAR_MAX_WIDTH = 560;
export const SIDEBAR_DEFAULT_WIDTH = 256;

export const GRID_SIDEBAR_MIN_WIDTH = 160;
export const GRID_SIDEBAR_MAX_WIDTH = 480;
export const GRID_SIDEBAR_DEFAULT_WIDTH = 200;

export const COMMITS_COLUMN_MIN_WIDTH = 280;
export const COMMITS_COLUMN_MAX_WIDTH = 720;
export const COMMITS_COLUMN_DEFAULT_WIDTH = 400;

export type SidebarTab =
  | 'commit'
  | 'history'
  | 'stash'
  | 'pr'
  | 'ci'
  | 'submodules'
  | 'worktrees'
  | 'hooks'
  | 'tools';

export type CommitFocusRequest = {
  path: string;
  hash: string;
  id: number;
};

export type CommitSearchMatchStepDirection = 'prev' | 'next';

export type CommitSearchMatchStepRequest = {
  path: string;
  direction: CommitSearchMatchStepDirection;
  id: number;
};

export type PrCreateRequest = {
  path: string;
  head: string;
  id: number;
};

type UiState = {
  sidebarWidth: number;
  setSidebarWidth: (width: number) => void;
  sidebarCollapsed: boolean;
  setSidebarCollapsed: (collapsed: boolean) => void;
  commitsColumnWidth: number;
  setCommitsColumnWidth: (width: number) => void;
  gridSidebarWidth: number;
  setGridSidebarWidth: (width: number) => void;
  sidebarTab: SidebarTab;
  setSidebarTab: (tab: SidebarTab) => void;
  openingPath: string | null;
  commitFocusRequest: CommitFocusRequest | null;
  requestCommitHistoryFocus: (path: string, hash: string) => void;
  focusCommitFromBranchTip: (path: string, tipHash: string) => void;
  clearCommitFocusRequest: () => void;
  commitSearchMatchStepRequest: CommitSearchMatchStepRequest | null;
  requestCommitSearchMatchStep: (
    path: string,
    direction: CommitSearchMatchStepDirection
  ) => void;
  clearCommitSearchMatchStepRequest: () => void;
  historyFindPath: string | null;
  requestHistoryFind: (path: string | null) => void;
  prCreateRequest: PrCreateRequest | null;
  requestPrCreate: (path: string, head: string) => void;
  clearPrCreateRequest: () => void;
  prFocusRequest: { path: string; number: number } | null;
  requestPrFocus: (path: string, number: number) => void;
  clearPrFocusRequest: () => void;
  branchFilterByPath: Record<string, ReadonlySet<string>>;
  setBranchFilter: (path: string, names: ReadonlySet<string>) => void;
  clearBranchFilter: (path: string) => void;
  mergeEditorPath: string | null;
  mergeEditorInitialFile: string | null;
  openMergeEditor: (path: string, file?: string) => void;
  closeMergeEditor: () => void;
  blameEditorPath: string | null;
  blameEditorFile: string | null;
  blameEditorQuery: string;
  openBlameEditor: (path: string, file?: string, query?: string) => void;
  closeBlameEditor: () => void;
  reflogViewPath: string | null;
  openReflogView: (path: string) => void;
  closeReflogView: () => void;
  timeTravelPath: string | null;
  openTimeTravel: (path: string) => void;
  closeTimeTravel: () => void;
  commandLogOpen: boolean;
  openCommandLog: () => void;
  closeCommandLog: () => void;
  closePages: () => void;
  inboxOpen: boolean;
  openInbox: () => void;
  closeInbox: () => void;
  setInboxOpen: (open: boolean) => void;
  bisectVisible: boolean;
  setBisectVisible: (v: boolean) => void;
  bisectPending: Record<string, { bad: string | null; good: string | null }>;
  setBisectPendingBad: (path: string, hash: string | null) => void;
  setBisectPendingGood: (path: string, hash: string | null) => void;
  clearBisectPending: (path: string) => void;
};

const clamp = (v: number) =>
  Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, v));

const clampCommitsColumn = (v: number) =>
  Math.min(COMMITS_COLUMN_MAX_WIDTH, Math.max(COMMITS_COLUMN_MIN_WIDTH, v));

const clampGrid = (v: number) =>
  Math.min(GRID_SIDEBAR_MAX_WIDTH, Math.max(GRID_SIDEBAR_MIN_WIDTH, v));

export const useUiStore = create<UiState>()(
  persist(
    set => ({
      sidebarWidth: SIDEBAR_DEFAULT_WIDTH,
      setSidebarWidth: width => set({ sidebarWidth: clamp(width) }),
      sidebarCollapsed: false,
      setSidebarCollapsed: sidebarCollapsed => set({ sidebarCollapsed }),
      commitsColumnWidth: COMMITS_COLUMN_DEFAULT_WIDTH,
      setCommitsColumnWidth: width => set({ commitsColumnWidth: clampCommitsColumn(width) }),
      gridSidebarWidth: GRID_SIDEBAR_DEFAULT_WIDTH,
      setGridSidebarWidth: width => set({ gridSidebarWidth: clampGrid(width) }),
      sidebarTab: 'history',
      setSidebarTab: tab => set({ sidebarTab: tab, openingPath: null }),
      openingPath: null,
      commitFocusRequest: null,
      requestCommitHistoryFocus: (path, hash) =>
        set(s => ({
          commitFocusRequest: {
            path,
            hash,
            id: (s.commitFocusRequest?.id ?? 0) + 1,
          },
        })),
      focusCommitFromBranchTip: (path, tipHash) =>
        set(s => ({
          sidebarTab: 'history',
          openingPath: null,
          commitFocusRequest: {
            path,
            hash: tipHash,
            id: (s.commitFocusRequest?.id ?? 0) + 1,
          },
        })),
      clearCommitFocusRequest: () => set({ commitFocusRequest: null }),
      commitSearchMatchStepRequest: null,
      requestCommitSearchMatchStep: (path, direction) =>
        set(s => ({
          commitSearchMatchStepRequest: {
            path,
            direction,
            id: (s.commitSearchMatchStepRequest?.id ?? 0) + 1,
          },
        })),
      clearCommitSearchMatchStepRequest: () =>
        set({ commitSearchMatchStepRequest: null }),
      historyFindPath: null,
      requestHistoryFind: path => set({ historyFindPath: path }),
      prCreateRequest: null,
      requestPrCreate: (path, head) =>
        set(s => ({
          sidebarTab: 'pr',
          prCreateRequest: {
            path,
            head,
            id: (s.prCreateRequest?.id ?? 0) + 1,
          },
        })),
      clearPrCreateRequest: () => set({ prCreateRequest: null }),
      prFocusRequest: null,
      requestPrFocus: (path, number) =>
        set({ sidebarTab: 'pr', prFocusRequest: { path, number } }),
      clearPrFocusRequest: () => set({ prFocusRequest: null }),
      branchFilterByPath: {},
      setBranchFilter: (path, names) =>
        set(s => ({
          branchFilterByPath: { ...s.branchFilterByPath, [path]: names },
        })),
      clearBranchFilter: path =>
        set(s => {
          const { [path]: _removed, ...rest } = s.branchFilterByPath;
          return { branchFilterByPath: rest };
        }),
      mergeEditorPath: null,
      mergeEditorInitialFile: null,
      openMergeEditor: (path, file) => set({ mergeEditorPath: path, mergeEditorInitialFile: file ?? null }),
      closeMergeEditor: () => set({ mergeEditorPath: null, mergeEditorInitialFile: null }),
      blameEditorPath: null,
      blameEditorFile: null,
      blameEditorQuery: "",
      openBlameEditor: (path, file, query = "") => set({ blameEditorPath: path, blameEditorFile: file ?? null, blameEditorQuery: query }),
      closeBlameEditor: () => set({ blameEditorPath: null, blameEditorFile: null, blameEditorQuery: "" }),
      reflogViewPath: null,
      openReflogView: path => set({ reflogViewPath: path, timeTravelPath: null, commandLogOpen: false }),
      closeReflogView: () => set({ reflogViewPath: null }),
      timeTravelPath: null,
      openTimeTravel: path => set({ timeTravelPath: path, reflogViewPath: null, commandLogOpen: false }),
      closeTimeTravel: () => set({ timeTravelPath: null }),
      commandLogOpen: false,
      openCommandLog: () => set({ commandLogOpen: true, reflogViewPath: null, timeTravelPath: null }),
      closeCommandLog: () => set({ commandLogOpen: false }),
      closePages: () =>
        set({
          reflogViewPath: null,
          timeTravelPath: null,
          commandLogOpen: false,
          blameEditorPath: null,
          blameEditorFile: null,
          blameEditorQuery: "",
        }),
      inboxOpen: false,
      openInbox: () => set({ inboxOpen: true }),
      closeInbox: () => set({ inboxOpen: false }),
      setInboxOpen: open => set({ inboxOpen: open }),
      bisectVisible: true,
      setBisectVisible: v => set({ bisectVisible: v }),
      bisectPending: {},
      setBisectPendingBad: (path, hash) =>
        set(s => ({
          bisectPending: {
            ...s.bisectPending,
            [path]: { bad: hash, good: s.bisectPending[path]?.good ?? null },
          },
        })),
      setBisectPendingGood: (path, hash) =>
        set(s => ({
          bisectPending: {
            ...s.bisectPending,
            [path]: { bad: s.bisectPending[path]?.bad ?? null, good: hash },
          },
        })),
      clearBisectPending: path =>
        set(s => {
          const { [path]: _removed, ...rest } = s.bisectPending;
          return { bisectPending: rest };
        }),
    }),
    {
      name: 'l8git-ui',
      storage: createJSONStorage(() => localStorage),
      partialize: s => ({
        sidebarWidth: s.sidebarWidth,
        sidebarCollapsed: s.sidebarCollapsed,
        commitsColumnWidth: s.commitsColumnWidth,
        gridSidebarWidth: s.gridSidebarWidth,
        sidebarTab: s.sidebarTab,
        bisectVisible: s.bisectVisible,
      }),
      merge: (persisted, current) => {
        const p = persisted as Partial<
          Pick<
            UiState,
            | 'sidebarWidth'
            | 'sidebarCollapsed'
            | 'commitsColumnWidth'
            | 'gridSidebarWidth'
            | 'sidebarTab'
            | 'bisectVisible'
          >
        >;
        return {
          ...current,
          sidebarTab: p.sidebarTab ?? current.sidebarTab,
          sidebarWidth: clamp(p.sidebarWidth ?? current.sidebarWidth),
          sidebarCollapsed: p.sidebarCollapsed ?? current.sidebarCollapsed,
          commitsColumnWidth: clampCommitsColumn(p.commitsColumnWidth ?? current.commitsColumnWidth),
          gridSidebarWidth: clampGrid(p.gridSidebarWidth ?? current.gridSidebarWidth),
          bisectVisible: p.bisectVisible ?? current.bisectVisible,
        };
      },
    }
  )
);

export function pageOpen() {
  const { timeTravelPath, reflogViewPath, commandLogOpen, mergeEditorPath, blameEditorPath } = useUiStore.getState();
  return !!(timeTravelPath || reflogViewPath || commandLogOpen || mergeEditorPath || blameEditorPath);
}
