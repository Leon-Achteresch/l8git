import { Button } from "@/components/ui/button";
import { DialogTitle } from "@/components/ui/dialog";
import { Modal } from "@/components/ui/modal";
import { toastError } from "@/lib/error-toast";
import { useRepoStore } from "@/lib/repo-store";
import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { toastGitDone } from "@/lib/git-toast";

export function RemoteDeleteConfirmDialog({
  open,
  onClose,
  path,
  remoteRef,
}: {
  open: boolean;
  onClose: () => void;
  path: string;
  remoteRef: string;
}) {
  const { t } = useTranslation();
  const deleteRemoteBranch = useRepoStore((s) => s.deleteRemoteBranch);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) setBusy(false);
  }, [open]);

  function dismiss() {
    if (busy) return;
    onClose();
  }

  async function confirmDelete() {
    setBusy(true);
    try {
      const out = await deleteRemoteBranch(path, remoteRef);
      toastGitDone(t("remoteDelete.toastSuccessFallback"), out);
      onClose();
    } catch (e) {
      toastError(String(e));
    } finally {
      setBusy(false);
    }
  }

  if (!open) return null;

  return (
    <Modal label={t("remoteDelete.title")} onClose={dismiss}>
      <header className="mb-3 flex items-center justify-between gap-2">
        <DialogTitle>{t("remoteDelete.title")}</DialogTitle>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={dismiss}
          disabled={busy}
          aria-label={t("remoteDelete.closeAria")}
        >
          <X className="h-4 w-4" />
        </Button>
      </header>
      <p className="mb-4 text-sm text-muted-foreground">
        {t("remoteDelete.bodyPart1")}
        <span className="font-mono font-medium text-foreground">{remoteRef}</span>
        {t("remoteDelete.bodyPart2")}
      </p>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={dismiss} disabled={busy}>
          {t("remoteDelete.cancel")}
        </Button>
        <Button
          type="button"
          variant="destructive"
          size="sm"
          disabled={busy}
          onClick={() => void confirmDelete()}
        >
          {busy ? t("remoteDelete.deleteBusy") : t("common.delete")}
        </Button>
      </div>
    </Modal>
  );
}
