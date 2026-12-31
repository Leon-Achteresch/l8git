import { memo, startTransition, useEffect, useRef, useState } from "react";

import { loadablePanel } from "@/components/ui/loadable-panel";
import { PanelLoading } from "@/components/ui/panel-loading";
import { prepareCommitDetails } from "@/lib/commit-details";
import { rememberedCommitFile } from "@/lib/repo-view-state";

const SETTLE_MS = 120;
const KEEP_PREVIOUS_MS = 150;

const detailPanel = loadablePanel(() => import("./commit-inspect-detail").then(m => m.CommitInspectDetail), <PanelLoading />);
const CommitInspectDetail = memo(detailPanel.Component);

export const preloadCommitDetail = () => void detailPanel.preload().catch(() => {});

export function CommitDetailPane({
  path,
  commitHash,
  focusFile,
  onClose,
}: {
  path: string;
  commitHash: string;
  focusFile?: string;
  onClose: () => void;
}) {
  const [shown, setShown] = useState<{ commitHash: string; focusFile?: string } | null>(null);
  const filled = useRef(false);
  const changedAt = useRef(0);
  const wantedFile = useRef(focusFile);
  wantedFile.current = focusFile;

  useEffect(() => {
    const now = performance.now();
    const quick = now - changedAt.current < SETTLE_MS;
    changedAt.current = filled.current ? now : 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let done = false;
    const show = () => {
      if (done) return;
      done = true;
      filled.current = true;
      startTransition(() => setShown({ commitHash, focusFile: wantedFile.current }));
    };
    const load = () => {
      const ready = prepareCommitDetails(path, commitHash, wantedFile.current ?? rememberedCommitFile(path, commitHash)).catch(() => {});
      if (!filled.current) return show();
      timer = setTimeout(show, KEEP_PREVIOUS_MS);
      void ready.then(show);
    };
    if (quick) timer = setTimeout(load, SETTLE_MS);
    else load();
    return () => {
      done = true;
      clearTimeout(timer);
    };
  }, [path, commitHash]);

  const current = shown?.commitHash === commitHash;
  return (
    <div aria-busy={!current || undefined} className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background">
      {shown && (
        <CommitInspectDetail
          path={path}
          commitHash={shown.commitHash}
          focusFile={current ? focusFile : shown.focusFile}
          onClose={onClose}
        />
      )}
    </div>
  );
}
