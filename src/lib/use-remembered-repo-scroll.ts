import { useLayoutEffect, useRef, type RefObject } from "react";
import { hasRepoViewState, readRepoScroll, saveRepoViewState, type RepoScrollView } from "./repo-view-state";

const SCROLL_SAVE_DEBOUNCE_MS = 150;

/** Scroll events update a small session cache without React renders or disk writes. */
export function useRememberedRepoScroll(
  ref: RefObject<HTMLDivElement | null>,
  path: string,
  view: RepoScrollView,
  context: string,
  count: number,
) {
  const restored = useRef<{ element: HTMLElement; scope: string } | null>(null);
  useLayoutEffect(() => {
    const element = ref.current;
    // Filtered history and file status may still be loading on mount.
    if (!element || count === 0) {
      restored.current = null;
      return;
    }
    const scope = `${path}\0${view}\0${context}`;
    const remember = () => saveRepoViewState(path, {
      [view]: { context, offset: element.scrollTop },
    });
    if (restored.current?.element !== element || restored.current.scope !== scope) {
      element.scrollTop = readRepoScroll(path, view, context);
      restored.current = { element, scope };
      remember();
    }
    // Throttle scroll-position reads during active scrolling (with a trailing
    // flush once scrolling settles) so we neither force synchronous layout
    // reflow on every scroll frame nor starve saving during long scrolls.
    let timer: ReturnType<typeof setTimeout> | null = null;
    let pendingTrailing = false;
    const flushTimer = () => {
      timer = null;
      if (element.isConnected && hasRepoViewState(path) && element.scrollHeight > element.clientHeight) {
        remember();
      }
      if (pendingTrailing) {
        pendingTrailing = false;
        timer = setTimeout(flushTimer, SCROLL_SAVE_DEBOUNCE_MS);
      }
    };
    const onScroll = () => {
      if (timer !== null) {
        pendingTrailing = true;
        return;
      }
      timer = setTimeout(flushTimer, SCROLL_SAVE_DEBOUNCE_MS);
    };
    element.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      pendingTrailing = false;
      // A switch can unmount the viewport before its final scroll event arrives.
      // An empty reload may already have clamped the viewport to zero.
      if (element.isConnected && hasRepoViewState(path) && element.scrollHeight > element.clientHeight) remember();
      element.removeEventListener("scroll", onScroll);
    };
  }, [ref, path, view, context, count]);
}
