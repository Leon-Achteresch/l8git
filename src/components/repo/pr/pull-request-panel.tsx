import { readGit } from '@/lib/ipc/git';
import { toastError } from '@/lib/error-toast';
import type { PullRequest } from '@/lib/repo-store';
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { useRepoStore, type Branch } from "@/lib/repo-store";
import { useUiStore } from "@/lib/ui-store";
import { writeLocalStorageDebounced } from "@/lib/utils";
import { lazy, Suspense, useCallback, useEffect, useState, useRef } from "react";
import { PanelLoading } from "@/components/ui/panel-loading";
import { PullRequestList } from "./pull-request-list";

const PullRequestInspectDetail = lazy(() =>
  import("./pull-request-inspect-detail").then((m) => ({
    default: m.PullRequestInspectDetail,
  })),
);

const layoutStorageKey = "l8git.pr-split.layout.v1";
const EMPTY_BRANCHES: Branch[] = [];

export function PullRequestPanel({ path }: { path: string }) {
  const prs = useRepoStore((s) => s.prs[path]);
  const loading = useRepoStore((s) => !!s.prsLoading[path]);
  const loadPRs = useRepoStore((s) => s.loadPRs);
  const currentBranch = useRepoStore((s) => s.repos[path]?.branch ?? "");
  const branches = useRepoStore((s) => s.repos[path]?.branches ?? EMPTY_BRANCHES);
  const prCreateRequest = useUiStore((s) => s.prCreateRequest);
  const clearPrCreateRequest = useUiStore((s) => s.clearPrCreateRequest);
  const [selectedNumber, setSelectedNumber] = useState<number | null>(null);
  const toggleSelected = useCallback((n: number) => {
    setSelectedNumber((cur) => (cur === n ? null : n));
  }, []);
  const historyEpoch = useRef(0);
  const [historyPage, setHistoryPage] = useState<number | null>(2);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historyRows, setHistoryRows] = useState<PullRequest[]>([]);
  const [createOpen, setCreateOpen] = useState(false);
  const [createInitialHead, setCreateInitialHead] = useState<string | undefined>(undefined);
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
    setSelectedNumber(null);
    setCreateOpen(false);
    setCreateInitialHead(undefined);
    historyEpoch.current++;
    setHistoryLoading(false);
    setHistoryPage(2);
    setHistoryRows([]);
  }, [path]);

  useEffect(() => {
    if (!prs) {
      void loadPRs(path);
    }
  }, [path, prs, loadPRs]);

  useEffect(() => {
    if (!prCreateRequest) return;
    if (prCreateRequest.path !== path) return;
    setCreateInitialHead(prCreateRequest.head);
    setCreateOpen(true);
    setSelectedNumber(null);
    clearPrCreateRequest();
  }, [prCreateRequest, path, clearPrCreateRequest]);

  const prFocusRequest = useUiStore((s) => s.prFocusRequest);
  const clearPrFocusRequest = useUiStore((s) => s.clearPrFocusRequest);
  useEffect(() => {
    if (!prFocusRequest) return;
    if (prFocusRequest.path !== path) return;
    if (!prs?.some((pr) => pr.number === prFocusRequest.number)) return;
    setSelectedNumber(prFocusRequest.number);
    setCreateOpen(false);
    clearPrFocusRequest();
  }, [prFocusRequest, path, prs, clearPrFocusRequest]);

  const loadHistory = async () => {
    if (historyLoading || historyPage === null) return;
    const epoch = historyEpoch.current;
    setHistoryLoading(true);
    try {
      const page = await readGit('pr_list_page', { path, page: historyPage, history: true });
      if (historyEpoch.current !== epoch) return;
      setHistoryRows(rows => [...rows, ...page.items]);
      setHistoryPage(page.next_page);
    } catch (error) { toastError(String(error)); }
    finally { if (historyEpoch.current === epoch) setHistoryLoading(false); }
  };
  const combined = prs ? [...new Map([...historyRows, ...prs].map(pr => [pr.number, pr])).values()] : prs;
  const listProps = {
    path,
    prs: combined,
    loading,
    historyLoading,
    hasMoreHistory: historyPage !== null,
    onLoadHistory: loadHistory,
    selectedNumber,
    branches,
    currentBranch,
    createOpen,
    createInitialHead,
    onOpenCreate: () => {
      setCreateInitialHead(undefined);
      setCreateOpen(true);
    },
    onCloseCreate: () => {
      setCreateOpen(false);
      setCreateInitialHead(undefined);
    },
    onCreated: (pr: { number: number }) => {
      void loadPRs(path, true);
      setSelectedNumber(pr.number);
    },
    onReload: () => { historyEpoch.current++; setHistoryLoading(false); setHistoryRows([]); setHistoryPage(2); void loadPRs(path, true); },
  };

  return (
    <div className="flex h-full min-h-0 flex-col overflow-hidden bg-background">
      {selectedNumber != null ? (
        <ResizablePanelGroup
          orientation="horizontal"
          id="pr-split"
          defaultLayout={defaultLayout}
          onLayoutChanged={(layout) =>
            writeLocalStorageDebounced(layoutStorageKey, JSON.stringify(layout))
          }
        >
          <ResizablePanel
            id="pr-list"
            defaultSize="40%"
            minSize="24%"
            maxSize="65%"
            className="min-h-0 flex flex-col border-r border-border/70"
          >
            <PullRequestList {...listProps} onSelect={toggleSelected} />
          </ResizablePanel>
          <ResizableHandle
            withHandle
            className="bg-border/60 transition-colors hover:bg-primary/30"
          />
          <ResizablePanel
            id="pr-inspect"
            defaultSize="60%"
            minSize="35%"
            className="flex min-h-0 flex-col"
          >
            <Suspense fallback={<PanelLoading />}>
              <PullRequestInspectDetail
                path={path}
                number={selectedNumber}
                onClose={() => setSelectedNumber(null)}
                onMutated={() => loadPRs(path, true)}
              />
            </Suspense>
          </ResizablePanel>
        </ResizablePanelGroup>
      ) : (
        <PullRequestList {...listProps} onSelect={setSelectedNumber} />
      )}
    </div>
  );
}
