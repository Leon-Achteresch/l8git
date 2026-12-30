import type { KeyboardEvent, PointerEvent } from "react";

const KEY_STEP = 16;

export function ColumnResizer({
  label,
  width,
  min,
  max,
  onResize,
}: {
  label: string;
  width: number;
  min: number;
  max: number;
  onResize: (width: number) => void;
}) {
  const startDrag = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    const handle = event.currentTarget;
    const column = handle.parentElement;
    if (!column) return;
    const left = column.getBoundingClientRect().left;
    const drag = new AbortController();
    handle.setPointerCapture(event.pointerId);
    handle.addEventListener(
      "pointermove",
      (move: globalThis.PointerEvent) => {
        column.style.width = `${Math.min(max, Math.max(min, move.clientX - left))}px`;
      },
      { signal: drag.signal },
    );
    const stop = () => {
      drag.abort();
      onResize(column.offsetWidth);
    };
    handle.addEventListener("pointerup", stop, { signal: drag.signal });
    handle.addEventListener("pointercancel", stop, { signal: drag.signal });
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    const visible = event.currentTarget.parentElement?.offsetWidth ?? width;
    const next =
      event.key === "Home" ? min
      : event.key === "End" ? max
      : event.key === "ArrowLeft" ? visible - KEY_STEP
      : event.key === "ArrowRight" ? visible + KEY_STEP
      : null;
    if (next === null) return;
    event.preventDefault();
    event.stopPropagation();
    onResize(next);
  };

  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label={label}
      aria-orientation="vertical"
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={Math.round(width)}
      onPointerDown={startDrag}
      onKeyDown={onKeyDown}
      className="absolute inset-y-0 -right-1 z-10 w-2 cursor-col-resize touch-none select-none outline-none after:absolute after:inset-y-0 after:left-1/2 after:w-px after:-translate-x-1/2 hover:after:bg-foreground/25 active:after:bg-primary focus-visible:after:w-0.5 focus-visible:after:bg-ring"
    />
  );
}
