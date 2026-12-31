import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import {
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@/components/ui/dropdown-menu";
import { useCommitPrefs, type DiffLayoutMode } from "@/lib/commit-prefs";
import { DEFAULT_CONTEXT, nextContext } from "@/lib/workbench-ui/diff-view-options";
import type { useDiffPreview } from "./commit-diff-viewer";
import { RemovableChip } from "./removable-chip";

type DiffPreviewState = ReturnType<typeof useDiffPreview>;

export function DiffLayoutItems() {
  const { t } = useTranslation();
  const layoutMode = useCommitPrefs((s) => s.diffLayoutMode);
  const setLayoutMode = useCommitPrefs((s) => s.setDiffLayoutMode);
  return (
    <DropdownMenuRadioGroup value={layoutMode} onValueChange={(value) => setLayoutMode(value as DiffLayoutMode)}>
      <DropdownMenuRadioItem value="inline" title={t("diff.layoutInlineTitle")}>
        {t("diff.layoutInline")}
      </DropdownMenuRadioItem>
      <DropdownMenuRadioItem value="sideBySide" title={t("diff.layoutSideBySideTitle")}>
        {t("diff.layoutSideBySide")}
      </DropdownMenuRadioItem>
    </DropdownMenuRadioGroup>
  );
}

export function DiffOptionItems({ preview }: { preview: DiffPreviewState }) {
  const { t } = useTranslation();
  const { opts, context, setContext } = preview;
  const lines = nextContext(context);
  return (
    <>
      <DropdownMenuCheckboxItem checked={opts.ignoreWhitespace} onCheckedChange={(value) => opts.set({ ignoreWhitespace: value })}>
        {t("diffView.ignoreWhitespace")}
      </DropdownMenuCheckboxItem>
      <DropdownMenuCheckboxItem checked={opts.colorMoved} onCheckedChange={(value) => opts.set({ colorMoved: value })}>
        {t("diffView.moved")}
      </DropdownMenuCheckboxItem>
      <DropdownMenuItem
        inset
        disabled={context >= lines}
        onSelect={(event) => {
          event.preventDefault();
          setContext(lines);
        }}
      >
        {t("diffView.moreContext", { lines })}
      </DropdownMenuItem>
    </>
  );
}

export function DiffOptionBar({ preview, children }: { preview: DiffPreviewState; children?: ReactNode }) {
  const { t } = useTranslation();
  const { opts, context, setContext, active } = preview;
  if (!active) return null;
  return (
    <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-1.5 border-b border-border/60 px-3 py-1.5 text-xs text-muted-foreground">
      {opts.ignoreWhitespace && (
        <RemovableChip label={t("diffView.ignoreWhitespace")} onRemove={() => opts.set({ ignoreWhitespace: false })} />
      )}
      {opts.colorMoved && <RemovableChip label={t("diffView.moved")} onRemove={() => opts.set({ colorMoved: false })} />}
      {context !== DEFAULT_CONTEXT && (
        <RemovableChip label={t("diffView.context", { lines: context })} onRemove={() => setContext(DEFAULT_CONTEXT)} />
      )}
      {children}
    </div>
  );
}
