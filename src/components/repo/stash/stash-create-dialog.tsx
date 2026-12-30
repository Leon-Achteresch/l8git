import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Modal } from "@/components/ui/modal";
import { Textarea } from "@/components/ui/textarea";
import { toastError } from "@/lib/error-toast";
import { useRepoStore } from "@/lib/repo-store";
import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { toastGitDone } from "@/lib/git-toast";

export function StashCreateDialog({
  open,
  onClose,
  path,
}: {
  open: boolean;
  onClose: () => void;
  path: string;
}) {
  const { t } = useTranslation();
  const stashPush = useRepoStore((s) => s.stashPush);
  const [message, setMessage] = useState("");
  const [includeUntracked, setIncludeUntracked] = useState(false);
  const [keepIndex, setKeepIndex] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) {
      setMessage("");
      setIncludeUntracked(false);
      setKeepIndex(false);
      setBusy(false);
    }
  }, [open]);

  function dismiss() {
    if (busy) return;
    onClose();
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const msg = message.trim();
    setBusy(true);
    try {
      const out = await stashPush(path, msg || undefined, {
        includeUntracked,
        keepIndex,
      });
      toastGitDone(t("stash.toastCreatedFallback"), out);
      onClose();
    } catch (err) {
      toastError(String(err));
    } finally {
      setBusy(false);
    }
  }

  if (!open) return null;

  return (
    <Modal label={t("stash.createAriaDialog")} onClose={dismiss}>
      <header className="mb-3 flex items-center justify-between gap-2">
        <DialogTitle>{t("stash.createTitle")}</DialogTitle>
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
      <form onSubmit={(e) => void submit(e)} className="grid gap-3">
        <div className="grid gap-1">
          <Label htmlFor="stash-msg">{t("stash.messageOptional")}</Label>
          <Textarea
            id="stash-msg"
            value={message}
            onChange={(e) => setMessage(e.target.value)}
            placeholder={t("stash.messagePlaceholder")}
            rows={3}
            spellCheck={false}
            className="resize-none"
          />
        </div>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={includeUntracked}
            onCheckedChange={(checked) => setIncludeUntracked(checked === true)}
          />
          {t("stash.includeUntracked")}
        </label>
        <label className="flex items-center gap-2 text-sm">
          <Checkbox
            checked={keepIndex}
            onCheckedChange={(checked) => setKeepIndex(checked === true)}
          />
          {t("stash.keepIndex")}
        </label>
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
            {busy ? t("editRemote.saveBusy") : t("stash.stashVerb")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
