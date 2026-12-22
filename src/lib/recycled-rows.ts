import {
  type FocusEvent,
  type MouseEvent,
  type PointerEvent,
  type RefObject,
  useLayoutEffect,
  useMemo,
  useRef,
} from "react";

export function useRecycledRows(list: RefObject<HTMLElement | null>, attribute: string) {
  const focused = useRef<{ element: HTMLElement; row: string } | null>(null);
  const pressed = useRef<string | null>(null);
  useLayoutEffect(() => {
    const current = focused.current;
    if (!current) return;
    if (current.element !== document.activeElement) {
      focused.current = null;
      return;
    }
    if (current.element.getAttribute(attribute) === current.row) return;
    const target = list.current?.querySelector<HTMLElement>(
      `[${attribute}="${CSS.escape(current.row)}"]`,
    );
    if (target) target.focus({ preventScroll: true });
    else current.element.blur();
  });
  return useMemo(() => {
    const rowAt = (target: EventTarget) =>
      (target as Element).closest(`[${attribute}]`)?.getAttribute(attribute) ?? null;
    const rejectOtherRow = (event: MouseEvent<HTMLElement>) => {
      if (rowAt(event.target) === pressed.current) return;
      event.preventDefault();
      event.stopPropagation();
    };
    return {
      onFocus: (event: FocusEvent<HTMLElement>) => {
        const row = event.target.getAttribute(attribute);
        focused.current = row === null ? null : { element: event.target, row };
      },
      onPointerDownCapture: (event: PointerEvent<HTMLElement>) => {
        pressed.current = rowAt(event.target);
      },
      onClickCapture: (event: MouseEvent<HTMLElement>) => {
        if (event.detail > 0) rejectOtherRow(event);
      },
      onContextMenuCapture: (event: MouseEvent<HTMLElement>) => {
        if (event.button === 2) rejectOtherRow(event);
      },
    };
  }, [attribute]);
}
