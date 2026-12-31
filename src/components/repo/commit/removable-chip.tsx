import { X } from "lucide-react";
import { useTranslation } from "react-i18next";

export function RemovableChip({ label, onRemove }: { label: string; onRemove: () => void }) {
  const { t } = useTranslation();
  return (
    <span className="inline-flex h-6 min-w-0 max-w-full items-center gap-0.5 rounded-full border border-border pl-2.5 pr-0.5 text-xs text-foreground">
      <span className="truncate">{label}</span>
      <button
        type="button"
        onClick={onRemove}
        aria-label={`${t("common.remove")}: ${label}`}
        className="flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        <X className="size-3" aria-hidden />
      </button>
    </span>
  );
}
