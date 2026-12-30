import { memo, startTransition, useEffect, useRef, useState } from "react";

import { prepareCommitDetails } from "@/lib/commit-details";
import { rememberedCommitFile } from "@/lib/repo-view-state";
import { commitPanel, inspectPanel } from "./panels";

export const CHANGES = "changes";

const SETTLE_MS = 120;
const KEEP_PREVIOUS_MS = 150;

const Changes = memo(commitPanel.Component);
const CommitDetail = memo(inspectPanel.Component);

function useShown(value: string | null, prepare: (value: string) => Promise<unknown>) {
  const [shown, setShown] = useState<string | null>(null);
  const changedAt = useRef(0);
  const filled = useRef(false);
  const prepareRef = useRef(prepare);
  prepareRef.current = prepare;
  useEffect(() => {
    const now = performance.now();
    const quick = now - changedAt.current < SETTLE_MS;
    changedAt.current = filled.current ? now : 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let done = false;
    const show = () => {
      if (done) return;
      done = true;
      filled.current = value !== null;
      startTransition(() => setShown(value));
    };
    const load = () => {
      const ready = value && value !== CHANGES ? prepareRef.current(value).catch(() => {}) : null;
      if (!ready || !filled.current) return show();
      timer = setTimeout(show, KEEP_PREVIOUS_MS);
      void ready.then(show);
    };
    if (quick) timer = setTimeout(load, SETTLE_MS);
    else load();
    return () => {
      done = true;
      clearTimeout(timer);
    };
  }, [value]);
  return shown;
}

export const DetailPane = memo(function DetailPane({
  path,
  target,
  opening,
  fileOf,
  onClose,
}: {
  path: string;
  target: string | null;
  opening: boolean;
  fileOf: (hash: string) => string | undefined;
  onClose: () => void;
}) {
  const shown = useShown(target, (hash) => prepareCommitDetails(path, hash, fileOf(hash) ?? rememberedCommitFile(path, hash)));
  return (
    <div data-detail={shown ?? undefined} aria-busy={opening || shown !== target || undefined} className="flex min-h-0 flex-1 flex-col overflow-hidden [&_[data-inspect-close]]:hidden">
      {shown === CHANGES ? (
        <Changes />
      ) : shown ? (
        <CommitDetail path={path} commitHash={shown} focusFile={fileOf(shown)} onClose={onClose} />
      ) : null}
    </div>
  );
});
