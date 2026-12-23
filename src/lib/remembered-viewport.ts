import { observeElementRect, type Rect, type Virtualizer } from "@tanstack/react-virtual";

const FIRST_HEIGHT_SHARE = 0.6;

export function rememberedViewport() {
  let last: Rect | undefined;
  return {
    get initialRect(): Rect {
      return last ?? { width: 0, height: Math.round(window.innerHeight * FIRST_HEIGHT_SHARE) };
    },
    observeElementRect: <Scroller extends Element, Item extends Element>(
      instance: Virtualizer<Scroller, Item>,
      report: (rect: Rect) => void,
    ) =>
      observeElementRect(instance, (rect) => {
        if (rect.height > 0) last = rect;
        report(rect);
      }),
  };
}
