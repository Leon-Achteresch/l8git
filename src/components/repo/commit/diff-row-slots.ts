import { assignPoolSlots } from "@/lib/virtual-pool";
import { type RefObject, useLayoutEffect, useRef } from "react";

export function nextDiffRowSlots(
  previous: ReadonlyMap<number, number>,
  rows: readonly number[],
  recycle: boolean,
): ReadonlyMap<number, number> {
  if (recycle) return assignPoolSlots(previous, rows);
  let last = Math.max(-1, ...previous.values());
  return new Map(rows.map((row) => [row, previous.get(row) ?? ++last]));
}

export function useDiffRowSlots(
  rows: readonly number[],
  scroller: RefObject<HTMLElement | null>,
): ReadonlyMap<number, number> {
  const committed = useRef<ReadonlyMap<number, number>>(new Map());
  const selection = document.getSelection();
  const selecting =
    !!scroller.current && !!selection?.rangeCount && selection.containsNode(scroller.current, true);
  const slots = nextDiffRowSlots(committed.current, rows, !selecting);
  useLayoutEffect(() => { committed.current = slots; });
  return slots;
}
