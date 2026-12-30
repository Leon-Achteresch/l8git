import { useEffect, useRef } from "react";

import { useRepoStore } from "@/lib/repo-store";

const OPEN = ':not([data-state="closed"])';
const LAYER = `:is([role="dialog"], [role="alertdialog"], [role="menu"])${OPEN}`;
const MODAL = `:is([aria-modal="true"], [data-slot="dialog-content"], [data-slot="alert-dialog-content"], [data-slot="sheet-content"]):not([data-palette])${OPEN}`;

export const layerOpen = () => document.querySelector(LAYER) !== null;

export const modalOpen = () => document.querySelector(MODAL) !== null;

export const behindLayer = (event: Event) =>
  modalOpen() || (event.target instanceof Element && event.target.closest(LAYER) !== null);

export function useCloseOnRepoSwitch(open: boolean, close: () => void) {
  const latest = useRef(close);
  useEffect(() => {
    latest.current = close;
  });
  useEffect(() => {
    if (!open) return;
    return useRepoStore.subscribe((state, previous) => {
      if (state.activePath !== previous.activePath) latest.current();
    });
  }, [open]);
}
