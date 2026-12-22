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
import { memo, useRef, type ComponentProps } from "react";
import { useSkipTransitionOnRecycle } from "@/lib/virtual-pool";
import { useTranslation } from "react-i18next";
import { useRowT } from "@/lib/i18n";
import { StatusIcon } from "./commit-panel-status-icon";
import { previousPathForRow, type ChangeRow } from "./commit-panel-types";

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
  depth,
}: {
  row: ChangeRow;
  selected: boolean;
  inMultiSelection: boolean;
  onSelect: (id: string, shiftKey: boolean) => void;
  onToggle: (entry: StatusEntry, rowId: string) => void;
  depth?: number;
}) {
  const t = useRowT();
  const rowRef = useRef<HTMLDivElement>(null);
  useSkipTransitionOnRecycle(rowRef, row.id);
  const checked = row.sector === "staged";
  const toggleLabel = formatToggleLabel(t, checked, row.path);
  const separator = row.path.lastIndexOf("/");
  const fileName = row.path.slice(separator + 1);
  const previousPath = previousPathForRow(row);
  const directory = separator === -1 ? "" : row.path.slice(0, separator);
  const additions =
    row.sector === "staged" ? row.entry.additions_staged : row.entry.additions_unstaged;
  const deletions =
    row.sector === "staged" ? row.entry.deletions_staged : row.entry.deletions_unstaged;

  const rowClass =
    "group relative flex h-full cursor-pointer items-center gap-3 px-4 py-2 text-sm transition-colors " +
    (selected
      ? "bg-accent/40 text-foreground before:absolute before:left-0 before:top-0 before:h-full before:w-[2px] before:bg-primary"
      : inMultiSelection
        ? "bg-accent/20 text-foreground"
        : "text-muted-foreground hover:bg-muted/30 hover:text-foreground");

  return (
    <div
      ref={rowRef}
      data-change-row-id={row.id}
      tabIndex={0}
      onClick={(e) => {
        if (e.shiftKey) e.preventDefault();
        onSelect(row.id, e.shiftKey);
      }}
      onKeyDown={(event) => {
        if (event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault();
          onSelect(row.id, event.shiftKey);
        }
      }}
      className={rowClass + " select-none focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-primary"}
      style={depth === undefined ? undefined : { paddingLeft: 16 + depth * 14 }}
    >
      <button
        type="button"
        className="flex items-center justify-center rounded-sm focus-visible:outline-2 focus-visible:outline-primary disabled:cursor-not-allowed disabled:opacity-40"
        disabled={row.entry.embedded_repo || row.sector === "conflict"}
        aria-label={toggleLabel}
        title={toggleLabel}
        aria-pressed={checked}
        onClick={(e) => {
          e.stopPropagation();
          if (!row.entry.embedded_repo) onToggle(row.entry, row.id);
        }}
      >
        {checked ? (
          <CheckSquare className="h-[18px] w-[18px] text-primary" />
        ) : (
          <Square className="h-[18px] w-[18px] text-muted-foreground/40 group-hover:text-muted-foreground" />
        )}
      </button>
      <StatusIcon entry={row.entry} sector={row.sector} />
      <span className="min-w-0 flex-1 truncate text-sm" title={previousPath ? `${previousPath} → ${row.path}` : row.path}>
        <span className="font-medium">{fileName}</span>
        {previousPath && <span className="ml-2 text-[0.6875rem] text-muted-foreground">← {previousPath}</span>}
        {row.entry.embedded_repo && <EmbeddedRepoBadge />}
        {depth === undefined && (
          <span className="ml-2 truncate text-[0.6875rem] opacity-50">
            {directory}
          </span>
        )}
      </span>
      <div className="flex shrink-0 items-center gap-2 font-mono text-[0.6875rem] tabular-nums">
        {!row.entry.binary && (
          <>
            {additions > 0 && <span className="text-git-added">+{additions}</span>}
            {deletions > 0 && <span className="text-git-removed">−{deletions}</span>}
          </>
        )}
      </div>
    </div>
  );
}

function EmbeddedRepoBadge() {
  const { t } = useTranslation();
  return (
    <span className="ml-2 rounded bg-git-merge/15 px-1 py-0.5 text-[0.625rem] font-medium text-git-merge">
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
  const canBlame = !row.entry.untracked && row.entry.index_status !== "A";
  return (
    <ContextMenuContent onCloseAutoFocus={onCloseAutoFocus}>
      {canBlame && (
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
