import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

export const PALETTE_HISTORY_LIMIT = 30;

type PaletteHistoryState = {
  recent: string[];
  record: (id: string) => void;
  clear: () => void;
};

export function pushRecent(recent: readonly string[], id: string): string[] {
  return [id, ...recent.filter(entry => entry !== id)].slice(0, PALETTE_HISTORY_LIMIT);
}

export function recencyBonus(recent: readonly string[], id: string): number {
  const index = recent.indexOf(id);
  return index < 0 ? 0 : Math.max(1, 12 - index);
}

export const usePaletteHistory = create<PaletteHistoryState>()(
  persist(
    set => ({
      recent: [],
      record: id => set(state => ({ recent: pushRecent(state.recent, id) })),
      clear: () => set({ recent: [] }),
    }),
    {
      name: "l8git-command-palette-history",
      storage: createJSONStorage(() => localStorage),
      merge: (persisted, current) => {
        const recent = (persisted as { recent?: unknown } | null)?.recent;
        return {
          ...current,
          recent: Array.isArray(recent)
            ? recent.filter((id): id is string => typeof id === "string").slice(0, PALETTE_HISTORY_LIMIT)
            : [],
        };
      },
    },
  ),
);
