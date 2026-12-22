import { useSyncExternalStore } from 'react';

export const NOW_INTERVAL_MS = 60_000;

const listeners = new Set<() => void>();
let now = Date.now();
let timer: ReturnType<typeof setInterval> | null = null;

function tick(): void {
  now = Date.now();
  for (const listener of listeners) {
    listener();
  }
}

export function getNow(): number {
  if (Math.abs(Date.now() - now) >= NOW_INTERVAL_MS) {
    now = Date.now();
  }
  return now;
}

export function subscribeNow(listener: () => void): () => void {
  listeners.add(listener);
  timer ??= setInterval(tick, NOW_INTERVAL_MS);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && timer) {
      clearInterval(timer);
      timer = null;
    }
  };
}

export function useNow(): number {
  return useSyncExternalStore(subscribeNow, getNow, getNow);
}
