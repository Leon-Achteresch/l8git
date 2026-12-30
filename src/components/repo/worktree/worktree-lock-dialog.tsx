import { worktreePathParts } from "@/lib/worktree-display";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Modal } from "@/components/ui/modal";
import { toastError } from "@/lib/error-toast";
import { useRepoStore, type WorktreeEntry } from "@/lib/repo-store";
import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";

export function WorktreeLockDialog({
  open,
  onClose,
  path,
  entry,
}: {
  open: boolean;
  onClose: () => void;
  path: string;
  entry: WorktreeEntry | null;
}) {
  const { t } = useTranslation();
  const worktreeLock = useRepoStore((s) => s.worktreeLock);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) {
      setReason("");
      setBusy(false);
    }
  }, [open]);

  if (!open || !entry) return null;

  const dismiss = () => {
    if (busy) return;
    onClose();
  };

  const { name: entryName } = worktreePathParts(entry.path);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await worktreeLock(path, entry.path, reason.trim() || undefined);
      toast.success(t("worktreeLock.toastLocked"));
      onClose();
    } catch (err) {
      toastError(String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal label={t("worktreeLock.dialogAria")} onClose={dismiss}>
      <header className="mb-3 flex items-center justify-between gap-2">
        <div>
          <DialogTitle>{t("worktreeLock.title")}</DialogTitle>
          <p className="text-[0.6875rem] text-muted-foreground">{entryName}</p>
        </div>
        <Button type="button" variant="ghost" size="icon-sm" onClick={dismiss} disabled={busy} aria-label={t("worktreeLock.closeAria")}>
          <X className="h-4 w-4" />
        </Button>
      </header>

      <form onSubmit={(e) => void submit(e)} className="grid gap-3">
        <p className="text-[0.75rem] text-muted-foreground">{t("worktreeLock.intro")}</p>

        <div className="grid gap-1">
          <Label htmlFor="wt-lock-reason">{t("worktreeLock.reasonLabel")}</Label>
          <Textarea
            id="wt-lock-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={t("worktree.lockReasonPlaceholder")}
            rows={3}
            className="resize-none"
          />
          <p className="text-[0.6875rem] text-muted-foreground">{t("worktree.lockReasonHint")}</p>
        </div>

        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="ghost" size="sm" onClick={dismiss} disabled={busy}>
            {t("worktreeLock.cancel")}
          </Button>
          <Button type="submit" size="sm" disabled={busy}>
            {busy ? t("worktreeLock.submitBusy") : t("worktreeLock.submit")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
