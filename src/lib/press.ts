import type { MouseEvent } from "react";

function pressedOnRow({ currentTarget, ctrlKey, detail, target }: MouseEvent) {
  const control = (target as Element).closest('a, button, input, [role="button"]');
  return detail > 0 && !ctrlKey && currentTarget.contains(target as Node) && (!control || control.contains(currentTarget));
}

export function onPress<T extends Element>(run: (event: MouseEvent<T>) => void) {
  return {
    "data-press": "",
    onMouseDown: (event: MouseEvent<T>) => {
      if (event.button === 0 && pressedOnRow(event)) run(event);
    },
    onClick: (event: MouseEvent<T>) => {
      if (!pressedOnRow(event)) run(event);
    },
  };
}
