import { Ellipsis } from "lucide-react";
import { useTranslation } from "react-i18next";

import { Button } from "@/components/ui/button";
import { useRepoActions } from "@/lib/repo-actions";

export function AppMenuButton() {
  const { t } = useTranslation();
  const openPalette = useRepoActions((s) => s.openPalette);
  return (
    <Button
      variant="ghost"
      size="icon"
      className="size-7"
      aria-label={t("appMenu.open")}
      title={t("appMenu.open")}
      onClick={() => openPalette("commands")}
    >
      <Ellipsis className="size-4" />
    </Button>
  );
}
