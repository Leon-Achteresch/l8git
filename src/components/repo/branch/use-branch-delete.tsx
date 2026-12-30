import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";

import { deferredDialog } from "@/components/ui/deferred-dialog";
import { toastError } from "@/lib/error-toast";
import { useRepoStore, type Branch } from "@/lib/repo-store";

const BranchForceDeleteDialog = deferredDialog(() => import("./branch-force-delete-dialog").then(m => m.BranchForceDeleteDialog));

export function useBranchDelete(path: string | null) {
  const { t } = useTranslation();
  const deleteBranch = useRepoStore((s) => s.deleteBranch);
  const [forceDeleteTarget, setForceDeleteTarget] = useState<Branch | null>(null);

  const onDelete = useCallback(
    async (b: Branch, force: boolean) => {
      if (!path) return;
      try {
        await deleteBranch(path, b.name, force);
      } catch (e) {
        const msg = String(e);
        if (!force && /not fully merged/i.test(msg)) {
          setForceDeleteTarget(b);
          return;
        }
        toastError(t("sidebar.branchDeleteFailed", { error: msg }));
      }
    },
    [path, deleteBranch, t],
  );

  const confirmForceDelete = useCallback(async () => {
    if (!path || !forceDeleteTarget) return;
    const b = forceDeleteTarget;
    setForceDeleteTarget(null);
    try {
      await deleteBranch(path, b.name, true);
    } catch (e2) {
      toastError(t("sidebar.branchDeleteFailed", { error: String(e2) }));
    }
  }, [path, deleteBranch, forceDeleteTarget, t]);

  const forceDeleteDialog = (
    <BranchForceDeleteDialog
      open={!!forceDeleteTarget}
      name={forceDeleteTarget?.name ?? ""}
      onClose={() => setForceDeleteTarget(null)}
      onConfirm={confirmForceDelete}
    />
  );

  return { onDelete, forceDeleteDialog };
}
