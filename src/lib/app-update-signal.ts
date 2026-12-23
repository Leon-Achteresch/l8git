import { useSyncExternalStore } from "react";

let requested = false;
const listeners = new Set<() => void>();

/** Marks that the update dialog should mount. Keeps app-update-dialog + plugin-updater out of startup. */
export function markAppUpdateDialogRequested(): void {
  if (requested) return;
  requested = true;
  for (const listener of listeners) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

const getSnapshot = () => requested;

export function useAppUpdateDialogRequested(): boolean {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}
