import type { VirtualItem, Virtualizer } from "@tanstack/react-virtual";
import { useLayoutEffect } from "react";
import { hasRepoViewState, onPackRepoView, readRepoViewState, saveRepoViewState } from "@/lib/repo-view-state";

const KEY_LENGTH = 12;
const shortKey = (key: VirtualItem["key"]) => String(key).slice(-KEY_LENGTH);

export function rememberedRowHeights(
  path: string,
  context: string,
  count: number,
  keyAt: (index: number) => VirtualItem["key"],
): VirtualItem[] {
  const saved = readRepoViewState(path).historyRows;
  if (saved?.context !== context || saved.heights.size === 0) return [];
  const rows: VirtualItem[] = [];
  for (let index = 0; index < count; index++) {
    const key = keyAt(index);
    const size = saved.heights.get(shortKey(key));
    if (size) rows.push({ index, key, size, start: 0, end: 0, lane: 0 });
  }
  return rows;
}

export function useRememberRowHeights(
  virtualizer: Virtualizer<HTMLDivElement, Element>,
  path: string,
  context: string,
  usualHeight: number,
) {
  useLayoutEffect(() => {
    const save = () => {
      if (!hasRepoViewState(path)) return;
      const heights = new Map<string, number>();
      for (const [key, size] of virtualizer.itemSizeCache) {
        if (size !== usualHeight) heights.set(shortKey(key), size);
      }
      saveRepoViewState(path, { historyRows: { context, heights } });
    };
    const stop = onPackRepoView(save);
    return () => {
      stop();
      save();
    };
  }, [virtualizer, path, context, usualHeight]);
}
