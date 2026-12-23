import { startTransition, useCallback, useEffect, useState } from "react";
import { flushSync } from "react-dom";

const ROW_HEIGHT = 28;
const DIALOG_HEIGHT = 0.8;
const REVEAL_DELAY_MS = 120;

export function useAfterFirstPaint(immediately: boolean) {
  const [ready, setReady] = useState(immediately);
  useEffect(() => {
    if (ready) return;
    let timer = 0;
    const frame = window.requestAnimationFrame(() => {
      timer = window.setTimeout(() => setReady(true));
    });
    return () => {
      window.cancelAnimationFrame(frame);
      window.clearTimeout(timer);
    };
  }, [ready]);
  const showNow = useCallback(() => flushSync(() => setReady(true)), []);
  return [ready || immediately, showNow] as const;
}

export function useRowLimit(results: string, total: number) {
  const [revealed, setRevealed] = useState<string | null>(null);
  const [visible] = useState(() => Math.ceil((window.innerHeight * DIALOG_HEIGHT) / ROW_HEIGHT));
  const clipped = revealed !== results && total > visible;

  useEffect(() => {
    if (!clipped) return;
    const timer = window.setTimeout(() => startTransition(() => setRevealed(results)), REVEAL_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [clipped, results]);

  const reveal = useCallback(() => {
    if (clipped) flushSync(() => setRevealed(results));
    return clipped;
  }, [clipped, results]);

  return { limit: clipped ? visible : Number.POSITIVE_INFINITY, reveal };
}
