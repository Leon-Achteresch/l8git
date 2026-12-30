import { useCallback, useLayoutEffect, useRef, type ComponentPropsWithoutRef } from "react";
import type { VirtualItem } from "@tanstack/react-virtual";
import type { HistoryRowObserver } from "./history-row-measurement";

/** A physical viewport slot; the virtualizer retains the commit's logical key. */
export function HistoryVirtualRow({
  item,
  hash,
  observer,
  children,
  ...option
}: {
  item: VirtualItem;
  hash?: string;
  observer: HistoryRowObserver;
} & Pick<
  ComponentPropsWithoutRef<"li">,
  "children" | "id" | "role" | "tabIndex" | "aria-selected" | "aria-posinset" | "aria-setsize"
>) {
  const elementRef = useRef<HTMLLIElement | null>(null);
  const pointerKeyRef = useRef<VirtualItem["key"] | null>(null);
  const latestItemRef = useRef(item);
  latestItemRef.current = item;
  const setElement = useCallback(
    (element: HTMLLIElement | null) => {
      const previous = elementRef.current;
      if (previous && previous !== element) {
        observer.unbind(previous);
      }
      elementRef.current = element;
      if (element) {
        const current = latestItemRef.current;
        observer.bind(element, current.index, current.key, current.size);
      }
    },
    [observer],
  );
  useLayoutEffect(() => {
    const element = elementRef.current;
    if (element) observer.bind(element, item.index, item.key, item.size);
  }, [observer, item.index, item.key, item.size]);

  return (
    <li
      ref={setElement}
      data-index={item.index}
      data-commit-hash={hash}
      tabIndex={-1}
      {...option}
      className="outline-none focus:outline-none"
      onPointerDownCapture={() => {
        pointerKeyRef.current = item.key;
      }}
      onPointerCancelCapture={() => {
        pointerKeyRef.current = null;
      }}
      onClickCapture={(event) => {
        if (event.detail > 0 && pointerKeyRef.current !== item.key) {
          // Scrolling between pointer-down and pointer-up can recycle this DOM
          // node. Never select the new row for a gesture begun on the old one.
          event.preventDefault();
          event.stopPropagation();
        }
        pointerKeyRef.current = null;
      }}
      style={{
        position: "absolute",
        contain: "layout style",
        top: 0,
        left: 0,
        right: 0,
        transform: `translateY(${item.start}px)`,
      }}
    >
      {children}
    </li>
  );
}
