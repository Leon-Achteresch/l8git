import { X } from "lucide-react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import { GIT_TONE } from "./git-tone";

export function RemovableChip({
  label,
  title,
  warning = false,
  disabled = false,
  onRemove,
}: {
  label: string;
  title?: string;
  warning?: boolean;
  disabled?: boolean;
  onRemove?: () => void;
}) {
  const { t } = useTranslation();
  return (
    <span
      title={title}
      className={cn(
        "inline-flex h-6 min-w-0 max-w-full items-center gap-0.5 rounded-full border border-border text-xs",
        onRemove ? "pl-2.5 pr-0.5" : "px-2.5",
        warning ? GIT_TONE.modified : "text-foreground",
      )}
    >
      <span className="truncate">{label}</span>
      {onRemove && (
        <button
          type="button"
          disabled={disabled}
          onClick={onRemove}
          aria-label={`${t("common.remove")}: ${label}`}
          className="flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground outline-none hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50"
        >
          <X className="size-3" aria-hidden />
        </button>
      )}
    </span>
  );
}
