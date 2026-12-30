import { memo, startTransition, useEffect, useRef, useState } from "react";

import { commitPanel, inspectPanel } from "./panels";

export const CHANGES = "changes";

const SETTLE_MS = 120;

const Changes = memo(commitPanel.Component);
const CommitDetail = memo(inspectPanel.Component);

function useSettled(value: string | null) {
  const [settled, setSettled] = useState<string | null>(null);
  const changedAt = useRef(0);
  useEffect(() => {
    const now = performance.now();
    const quick = now - changedAt.current < SETTLE_MS;
    changedAt.current = now;
    const show = () => startTransition(() => setSettled(value));
    if (!quick) return show();
    const timer = setTimeout(show, SETTLE_MS);
    return () => clearTimeout(timer);
  }, [value]);
  return settled;
}

export const DetailPane = memo(function DetailPane({
  path,
  target,
  fileOf,
  onClose,
}: {
  path: string;
  target: string | null;
  fileOf: (hash: string) => string | undefined;
  onClose: () => void;
}) {
  const shown = useSettled(target);
  return (
    <div data-detail={shown ?? undefined} className="flex min-h-0 flex-1 flex-col overflow-hidden [&_[data-inspect-close]]:hidden">
      {shown === CHANGES ? (
        <Changes />
      ) : shown ? (
        <CommitDetail path={path} commitHash={shown} focusFile={fileOf(shown)} onClose={onClose} />
      ) : null}
    </div>
  );
});
