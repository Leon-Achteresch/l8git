import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { DIM_OVERLAY, Modal, ModalTitle } from "@/components/ui/modal";
import { toastError } from "@/lib/error-toast";
import { useRepoStore } from "@/lib/repo-store";
import { join } from "@tauri-apps/api/path";
import { open as pickDirectory } from "@tauri-apps/plugin-dialog";
import { FolderOpen, Loader2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { SpinIcon } from "@/components/motion/kit";

export function InitRepoDialog({
  open,
  onClose,
}: {
  open: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const initRepo = useRepoStore((s) => s.initRepo);
  const [parentDir, setParentDir] = useState("");
  const [folderName, setFolderName] = useState(() => t("initRepo.defaultFolderName"));
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) {
      setParentDir("");
      setFolderName(t("initRepo.defaultFolderName"));
      setBusy(false);
    }
  }, [open, t]);

  async function pickParent() {
    const selected = await pickDirectory({ directory: true, multiple: false });
    if (!selected || typeof selected !== "string") return;
    setParentDir(selected);
  }

  async function runInit() {
    const name = folderName.trim();
    if (!parentDir.trim()) {
      toastError(t("initRepo.toastPickParent"));
      return;
    }
    if (!name) {
      toastError(t("initRepo.toastNeedFolderName"));
      return;
    }
    let dest: string;
    try {
      dest = await join(parentDir.trim(), name);
    } catch (e) {
      toastError(String(e));
      return;
    }
    setBusy(true);
    try {
      const opened = await initRepo(dest);
      if (opened) {
        toast.success(t("initRepo.toastCreated"));
        onClose();
      }
    } catch (e) {
      toastError(String(e));
    } finally {
      setBusy(false);
    }
  }

  function dismiss() {
    if (busy) return;
    onClose();
  }

  if (!open) return null;

  return (
    <Modal
      label={t("initRepo.dialogAriaLabel")}
      onClose={dismiss}
      overlayClassName={DIM_OVERLAY}
      className="flex max-h-[90vh] flex-col gap-0 p-0 shadow-2xl"
    >
      <header className="flex shrink-0 items-center justify-between gap-2 border-b px-4 py-3">
        <ModalTitle className="text-sm font-semibold">{t("initRepo.title")}</ModalTitle>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={dismiss}
          disabled={busy}
          aria-label={t("initRepo.closeAria")}
        >
          <X className="h-4 w-4" />
        </Button>
      </header>
      <form
        className="grid gap-4 p-4"
        onSubmit={(e) => {
          e.preventDefault();
          void runInit();
        }}
      >
        <p className="text-xs text-muted-foreground">{t("initRepo.intro")}</p>
        <div className="grid gap-1.5">
          <Label>{t("initRepo.parentFolderLabel")}</Label>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="w-fit"
            onClick={() => void pickParent()}
          >
            <FolderOpen className="h-3.5 w-3.5" />
            {t("initRepo.pickFolder")}
          </Button>
          {parentDir && (
            <p className="truncate text-xs text-muted-foreground" title={parentDir}>
              {parentDir}
            </p>
          )}
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="init-folder-name">{t("initRepo.folderNameLabel")}</Label>
          <Input
            id="init-folder-name"
            value={folderName}
            onChange={(e) => setFolderName(e.target.value)}
            spellCheck={false}
            autoComplete="off"
          />
        </div>
        <div className="flex justify-end gap-2 pt-1">
          <Button type="button" variant="ghost" onClick={dismiss} disabled={busy}>
            {t("initRepo.cancel")}
          </Button>
          <Button type="submit" disabled={busy}>
            {busy ? <SpinIcon icon={Loader2} className="h-4 w-4" /> : t("initRepo.create")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
