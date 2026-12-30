import { Button } from "@/components/ui/button";
import { useTranslation } from "react-i18next";

import { useUiStore } from "@/lib/ui-store";
import { FilePathLabel } from "./file-path-label";

export function CommitPanelConflictPlaceholder({
  filePath,
  repoPath,
}: {
  filePath: string;
  repoPath: string;
}) {
  const { t } = useTranslation();
  const openMergeEditor = useUiStore((s) => s.openMergeEditor);
  return (
    <div className="flex h-full flex-col text-[0.8125rem]">
      <div className="flex h-9 shrink-0 items-center border-b border-border/60 px-3">
        <FilePathLabel path={filePath} />
      </div>
      <div className="flex flex-col items-start gap-3 px-3 py-3">
        <div>
          <p className="font-medium">{t("commitPanel.mergeConflict")}</p>
          <p className="text-muted-foreground">{t("commitPanel.mergeConflictHint")}</p>
        </div>
        <Button type="button" size="pill" onClick={() => openMergeEditor(repoPath, filePath || undefined)}>
          {t("commitPanel.openConflictEditor")}
        </Button>
      </div>
    </div>
  );
}
