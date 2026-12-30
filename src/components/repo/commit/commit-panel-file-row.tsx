import {
  ContextMenuContent,
  ContextMenuItem,
} from "@/components/ui/context-menu";
import type { StatusEntry } from "@/lib/repo-store";
import {
  CheckSquare,
  Columns2,
  EyeOff,
  GitCommitHorizontal,
  GitMerge,
  Square,
  Undo2,
} from "lucide-react";
import { externalToolsSupported, openExternalDiff, openExternalMerge } from "@/lib/external-tools";
import { memo, type ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { useRowT } from "@/lib/i18n";
import { StatusLetter } from "./commit-panel-status-letter";
import { canBlameRow, previousPathForRow, type ChangeRow } from "./commit-panel-types";
import { FilePathLabel, PATH_DETAIL } from "./file-path-label";

export const TREE_INDENT_PX = 14;

export const rowSurface = (selected: boolean, inMultiSelection = false) =>
  "group mx-1.5 flex h-full cursor-pointer select-none items-center rounded-lg pr-2 text-[0.8125rem] outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring " +
  (selected ? "bg-accent" : inMultiSelection ? "bg-accent/60" : "hover:bg-muted");

// Cache interpolated label templates per translator identity so pooled file rows
// avoid re-running i18next's interpolation parser on every scroll frame.
const toggleLabelPartsCache = new WeakMap<
  ReturnType<typeof useRowT>,
  { stage: [string, string]; unstage: [string, string] }
>();

function formatToggleLabel(t: ReturnType<typeof useRowT>, checked: boolean, path: string): string {
  let parts = toggleLabelPartsCache.get(t);
  if (!parts) {
    const split = (key: string): [string, string] => {
      const marker = "\u0000";
      const raw = t(key, { path: marker });
      const idx = raw.indexOf(marker);
      return idx === -1 ? [raw, ""] : [raw.slice(0, idx), raw.slice(idx + 1)];
    };
    parts = {
      stage: split("commitActions.stageFile"),
      unstage: split("commitActions.unstageFile"),
    };
    toggleLabelPartsCache.set(t, parts);
  }
  const [prefix, suffix] = checked ? parts.unstage : parts.stage;
  return suffix ? `${prefix}${path}${suffix}` : `${prefix}${path}`;
}

function FileRowInner({
  row,
  selected,
  inMultiSelection,
  onSelect,
  onToggle,
  onDiscard,
  depth,
}: {
  row: ChangeRow;
  selected: boolean;
  inMultiSelection: boolean;
  onSelect: (id: string, shiftKey: boolean) => void;
  onToggle: (entry: StatusEntry, rowId: string) => void;
  onDiscard: (rowId: string) => void;
  depth?: number;
}) {
  const t = useRowT();
  const checked = row.sector === "staged";
  const toggleLabel = formatToggleLabel(t, checked, row.path);
  const previousPath = previousPathForRow(row);
  const embedded = !!row.entry.embedded_repo;

  return (
    <div
      data-change-row-id={row.id}
      aria-current={selected || undefined}
      tabIndex={selected ? 0 : -1}
      onClick={(e) => {
        if (e.shiftKey) e.preventDefault();
        onSelect(row.id, e.shiftKey);
      }}
      className={rowSurface(selected, inMultiSelection)}
      style={depth ? { paddingLeft: depth * TREE_INDENT_PX } : undefined}
    >
      <button
        type="button"
        tabIndex={-1}
        className="flex h-full w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-muted-foreground outline-none hover:text-foreground focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
        disabled={embedded}
        aria-label={toggleLabel}
        title={toggleLabel}
        aria-pressed={checked}
        onClick={(e) => {
          e.stopPropagation();
          onToggle(row.entry, row.id);
        }}
      >
        {checked ? <CheckSquare className="size-4 text-primary" /> : <Square className="size-4" />}
      </button>
      <FilePathLabel
        path={row.path}
        title={previousPath ? `${previousPath} → ${row.path}` : row.path}
        folder={depth === undefined}
        className="flex-1"
      >
        {previousPath && <span className={PATH_DETAIL}>← {previousPath}</span>}
        {embedded && <EmbeddedRepoBadge />}
      </FilePathLabel>
      {!embedded && (
        <button
          type="button"
          tabIndex={-1}
          aria-label={t("commitPanel.fileRowDiscard")}
          title={t("commitPanel.fileRowDiscard")}
          onClick={(e) => {
            e.stopPropagation();
            onDiscard(row.id);
          }}
          className="ml-1 flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground opacity-0 outline-none hover:text-destructive focus-visible:opacity-100 focus-visible:ring-1 focus-visible:ring-ring group-hover:opacity-100 [@media(hover:none)]:opacity-100"
        >
          <Undo2 className="size-3.5" />
        </button>
      )}
      <StatusLetter entry={row.entry} sector={row.sector} t={t} />
    </div>
  );
}

function EmbeddedRepoBadge() {
  const { t } = useTranslation();
  return (
    <span className="shrink-0 rounded-full border border-border px-1.5 text-[0.6875rem] text-muted-foreground">
      {t("commitPanel.embeddedRepo")}
    </span>
  );
}

export function FileRowMenu({
  repoPath,
  row,
  inMultiSelection,
  multiSelectedCount,
  onDiscard,
  onBlame,
  onIgnore,
  onCloseAutoFocus,
}: {
  repoPath: string;
  row: ChangeRow;
  inMultiSelection: boolean;
  multiSelectedCount: number;
  onDiscard: (rowId: string) => void;
  onBlame: (path: string) => void;
  onIgnore?: (patterns: string[]) => void;
  onCloseAutoFocus?: ComponentProps<typeof ContextMenuContent>["onCloseAutoFocus"];
}) {
  const { t } = useTranslation();
  return (
    <ContextMenuContent onCloseAutoFocus={onCloseAutoFocus}>
      {canBlameRow(row) && (
        <ContextMenuItem onSelect={() => onBlame(row.path)}>
          <GitCommitHorizontal className="h-3.5 w-3.5" />
          {t("commitPanel.fileRowBlame")}
        </ContextMenuItem>
      )}
      {!externalToolsSupported() ? null : row.sector === "conflict" ? (
        <ContextMenuItem onSelect={() => void openExternalMerge(repoPath, row.path)}>
          <GitMerge className="h-3.5 w-3.5" />
          {t("externalTools.openMerge")}
        </ContextMenuItem>
      ) : !row.entry.untracked && (
        <ContextMenuItem onSelect={() => void openExternalDiff(repoPath, row.path, { mode: row.sector === "staged" ? "staged" : "unstaged" })}>
          <Columns2 className="h-3.5 w-3.5" />
          {t("externalTools.openDiff")}
        </ContextMenuItem>
      )}
      {onIgnore && (
        <ContextMenuItem onSelect={() => onIgnore([row.path])}>
          <EyeOff className="h-3.5 w-3.5" />
          {t(row.entry.untracked ? "commitPanel.fileRowIgnore" : "commitPanel.fileRowIgnoreTracked")}
        </ContextMenuItem>
      )}
      <ContextMenuItem disabled={row.entry.embedded_repo || row.sector === "conflict"} variant="destructive" onSelect={() => onDiscard(row.id)}>
        <Undo2 className="h-3.5 w-3.5" />
        {inMultiSelection && multiSelectedCount > 1
          ? t("commitPanel.fileRowDiscardMultiple", { count: multiSelectedCount })
          : t("commitPanel.fileRowDiscard")}
      </ContextMenuItem>
    </ContextMenuContent>
  );
}

export const FileRow = memo(FileRowInner);
