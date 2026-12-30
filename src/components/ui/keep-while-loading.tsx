import { useEffect, useRef, useState, type ReactNode } from "react";

const KEEP_MS = 200;

export function KeepWhileLoading({ loading, children }: { loading: boolean; children: ReactNode }) {
  const last = useRef<ReactNode>(null);
  const [late, setLate] = useState(false);
  useEffect(() => {
    if (!loading) return;
    const timer = setTimeout(() => setLate(true), KEEP_MS);
    return () => {
      clearTimeout(timer);
      setLate(false);
    };
  }, [loading]);
  const keep = loading && !late && last.current !== null;
  if (!loading) last.current = children;
  return (
    <div aria-busy={keep || undefined} className={keep ? "pointer-events-none h-full min-h-0" : "h-full min-h-0"}>
      {keep ? last.current : children}
    </div>
  );
}
