import { useHotkeys } from '@tanstack/react-hotkeys';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';
import { create } from 'zustand';

import { LETTER_KEY, letterKey } from './focus-actions';
import { useHotkeyBindings } from './hotkey-prefs';
import { layerOpen } from './open-layers';
import { type Commit } from './repo-store';
import { pageOpen } from './ui-store';

export type HistorySelection = {
  path: string;
  hash: string;
  shortHash: string;
  subject: string;
  parentHash: string | null;
  picked: boolean;
};

type HistorySelectionState = {
  selection: HistorySelection | null;
  setSelection: (selection: HistorySelection | null) => void;
  clearSelectionForPath: (path: string) => void;
};

export const useHistorySelectionStore = create<HistorySelectionState>(set => ({
  selection: null,
  setSelection: selection => set({ selection }),
  clearSelectionForPath: path =>
    set(s => (s.selection?.path === path ? { selection: null } : s)),
}));

const covered = () => layerOpen() || pageOpen();

export function useHistorySelection(): HistorySelection | null {
  return useHistorySelectionStore(s => s.selection);
}

export function useHistoryHotkeys({
  path,
  commit,
  picked,
  enabled,
  onRebaseInteractive,
  onCheckoutChoice,
}: {
  path: string;
  commit: Commit | null;
  picked: boolean;
  enabled: boolean;
  onRebaseInteractive: (baseHash: string) => void;
  onCheckoutChoice: (commit: Commit) => void;
}) {
  const { t } = useTranslation();
  const bindings = useHotkeyBindings();
  const setSelection = useHistorySelectionStore(s => s.setSelection);
  const clearSelectionForPath = useHistorySelectionStore(
    s => s.clearSelectionForPath
  );

  useEffect(() => {
    if (!enabled || !commit) {
      clearSelectionForPath(path);
      return;
    }
    setSelection({
      path,
      hash: commit.hash,
      shortHash: commit.short_hash,
      subject: commit.subject,
      parentHash: commit.parents[0] ?? null,
      picked,
    });
  }, [enabled, commit, picked, path, setSelection, clearSelectionForPath]);

  useEffect(
    () => () => {
      clearSelectionForPath(path);
    },
    [path, clearSelectionForPath]
  );

  const hasCommit = enabled && !!commit;
  const parentHash = commit?.parents[0] ?? null;

  useHotkeys([
    {
      hotkey: bindings.historyCheckoutCommit,
      callback: letterKey(() => {
        if (commit && !covered()) onCheckoutChoice(commit);
      }),
      options: {
        ...LETTER_KEY,
        enabled: hasCommit,
        meta: { name: t('hotkeys.historyCheckoutCommit') },
      },
    },
    {
      hotkey: bindings.historyRebaseInteractive,
      callback: letterKey(() => {
        if (parentHash && !covered()) onRebaseInteractive(parentHash);
      }),
      options: {
        ...LETTER_KEY,
        enabled: hasCommit && !!parentHash,
        meta: { name: t('hotkeys.historyRebaseInteractive') },
      },
    },
    {
      hotkey: bindings.historyCopyHash,
      callback: letterKey(() => {
        if (!commit || covered()) return;
        void navigator.clipboard
          ?.writeText(commit.hash)
          .then(() =>
            toast.success(
              t('hotkeys.historyCopyHashToast', { hash: commit.short_hash })
            )
          )
          .catch(() => {});
      }),
      options: {
        ...LETTER_KEY,
        enabled: hasCommit,
        meta: { name: t('hotkeys.historyCopyHash') },
      },
    },
  ]);
}
