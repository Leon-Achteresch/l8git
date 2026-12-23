import { useRef } from "react";

export function sameItems<T>(a: readonly T[] | undefined, b: readonly T[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (!Object.is(a[i], b[i])) return false;
  return true;
}

export function useStableList<T>(next: T[]): T[] {
  const current = useRef(next);
  if (!sameItems(current.current, next)) current.current = next;
  return current.current;
}
