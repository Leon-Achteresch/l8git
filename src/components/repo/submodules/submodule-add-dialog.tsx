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

export function SubmoduleAddDialog({
  open,
  onClose,
  path,
}: {
  open: boolean;
  onClose: () => void;
  path: string;
}) {
  const { t } = useTranslation();
  const submoduleAdd = useRepoStore((s) => s.submoduleAdd);
  const [url, setUrl] = useState("");
  const [subpath, setSubpath] = useState("");
  const [name, setName] = useState("");
  const [branch, setBranch] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) {
      setUrl("");
      setSubpath("");
      setName("");
      setBranch("");
      setBusy(false);
    }
  }, [open]);

  const dismiss = () => {
    if (busy) return;
    onClose();
  };

  const autoFillPath = (rawUrl: string) => {
    if (subpath) return;
    try {
      const lastSegment = rawUrl
        .replace(/\.git$/, "")
        .split(/[/\\]/)
        .filter(Boolean)
        .pop();
      if (lastSegment) setSubpath(lastSegment);
    } catch {
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimUrl = url.trim();
    const trimPath = subpath.trim();
    if (!trimUrl || !trimPath) return;
    setBusy(true);
    try {
      const out = await submoduleAdd(
        path,
        trimUrl,
        trimPath,
        name.trim() || undefined,
        branch.trim() || undefined,
      );
      toastGitDone(t("submoduleAdd.successFallback"), out);
      onClose();
    } catch (err) {
      toastError(String(err));
    } finally {
      setBusy(false);
    }
  };

  if (!open) return null;

  return (
    <Modal label={t("submoduleAdd.aria")} onClose={dismiss}>
      <header className="mb-3 flex items-center justify-between gap-2">
        <DialogTitle>
          {t("submoduleAdd.title")}
        </DialogTitle>
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          onClick={dismiss}
          disabled={busy}
          aria-label={t("submoduleAdd.closeAria")}
        >
          <X className="h-4 w-4" />
        </Button>
      </header>
      <form onSubmit={(e) => void submit(e)} className="grid gap-3">
        <div className="grid gap-1">
          <Label htmlFor="sub-url">{t("submoduleAdd.urlLabel")}</Label>
          <Input
            id="sub-url"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            onBlur={(e) => autoFillPath(e.target.value)}
            placeholder={t("submoduleAdd.urlPlaceholder")}
            spellCheck={false}
            required
          />
        </div>
        <div className="grid gap-1">
          <Label htmlFor="sub-path">{t("submoduleAdd.localPathLabel")}</Label>
          <Input
            id="sub-path"
            value={subpath}
            onChange={(e) => setSubpath(e.target.value)}
            placeholder={t("submoduleAdd.localPathPlaceholder")}
            spellCheck={false}
            required
          />
          <p className="text-[0.6875rem] text-muted-foreground">
            {t("submoduleAdd.localPathHint")}
          </p>
        </div>
        <div className="grid gap-1">
          <Label htmlFor="sub-name">{t("submoduleAdd.nameOptionalLabel")}</Label>
          <Input
            id="sub-name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={t("submoduleAdd.pathDerivedPlaceholder")}
            spellCheck={false}
          />
        </div>
        <div className="grid gap-1">
          <Label htmlFor="sub-branch">{t("submoduleAdd.branchOptionalLabel")}</Label>
          <Input
            id="sub-branch"
            value={branch}
            onChange={(e) => setBranch(e.target.value)}
            placeholder={t("submoduleAdd.branchPlaceholder")}
            spellCheck={false}
          />
          <p className="text-[0.6875rem] text-muted-foreground">
            {t("submoduleAdd.branchHint")}
          </p>
        </div>
        <div className="flex justify-end gap-2 pt-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={dismiss}
            disabled={busy}
          >
            {t("submoduleAdd.cancel")}
          </Button>
          <Button type="submit" size="sm" disabled={busy || !url.trim() || !subpath.trim()}>
            {busy ? t("submoduleAdd.adding") : t("submoduleAdd.add")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}
