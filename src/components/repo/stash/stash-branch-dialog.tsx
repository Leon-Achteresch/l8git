import { Button } from "@/components/ui/button";
import { DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Modal } from "@/components/ui/modal";
import { toastError } from "@/lib/error-toast";
import { useRepoStore } from "@/lib/repo-store";
import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { toastGitDone } from "@/lib/git-toast";

export function StashBranchDialog({
  open,
  onClose,
  path,
  stashIndex,
  expectedHash,
}: {
  open: boolean;
  onClose: () => void;
  path: string;
  stashIndex: number;
  expectedHash: string;
}) {
  const { t } = useTranslation();
  const stashBranch = useRepoStore((s) => s.stashBranch);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) {
      setName("");
      setBusy(false);
    }
  }, [open]);

  function dismiss() {
    if (busy) return;
    onClose();
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const n = name.trim();
    if (!n) {
      toastError(t("stash.newBranchEmptyToast"));
      return;
    }
    setBusy(true);
    try {
      const out = await stashBranch(path, stashIndex, n, expectedHash);
      toastGitDone(t("stash.toastBranchCreatedFallback"), out);
      onClose();
    } catch (err) {
      toastError(String(err));
    } finally {
      setBusy(false);
    }
  }

  if (!open) return null;

  return (
    <Modal label={t("stash.branchDialogTitle")} onClose={dismiss}>
      <header className="mb-3 flex items-center justify-between gap-2">
        <DialogTitle>
          {t("stash.branchDialogTitle")}
        </DialogTitle>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={dismiss}
          disabled={busy}
          aria-label={t("dialogs.closeAria")}
        >
          <X className="h-4 w-4" />
        </Button>
      </header>
      <p className="mb-3 text-xs text-muted-foreground">
        {t("stash.branchIntro")}{" "}
        <span className="font-mono text-foreground">{`stash@{${stashIndex}}`}</span>
      </p>
      <form onSubmit={(e) => void submit(e)} className="grid gap-3">
        <div className="grid gap-1">
          <Label htmlFor="stash-branch-name">{t("stash.branchNameLabel")}</Label>
          <Input
            id="stash-branch-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="fix/stash-…"
            spellCheck={false}
            autoComplete="off"
            autoFocus
            required
          />
        </div>
        <div className="flex justify-end gap-2 pt-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={dismiss}
            disabled={busy}
          >
            {t("common.cancel")}
          </Button>
          <Button type="submit" size="sm" disabled={busy}>
            {busy ? t("editRemote.saveBusy") : t("newBranchDialog.create")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
