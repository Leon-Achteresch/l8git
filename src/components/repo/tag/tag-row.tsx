import { deferredDialog } from "@/components/ui/deferred-dialog";
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
} from "@/components/ui/context-menu";
import { toastError } from "@/lib/error-toast";
import type { TagRef } from "@/lib/repo-store";
import { useRepoStore } from "@/lib/repo-store";
import { useUiStore } from "@/lib/ui-store";
import { Tag as TagIcon, Trash2 } from "lucide-react";
import { memo } from "react";
import { useTranslation } from "react-i18next";
import { useRowT } from "@/lib/i18n";
import { TagKindBadge } from "./tag-kind-badge";

export const RemoteTagDeleteDialog = deferredDialog(() =>
  import("./remote-tag-delete-dialog").then((m) => m.RemoteTagDeleteDialog),
);

function TagRowInner({
  path,
  tag,
  laneColor,
  compact = false,
}: {
  path: string;
  tag: TagRef;
  laneColor: string;
  compact?: boolean;
}) {
  const t = useRowT();
  const kind = tag.kind ?? "lightweight";
  const message = tag.message?.trim() ?? "";
  const rowTitle = [
    tag.name,
    t(`tagKind.${kind}`),
    tag.tagger ? t("tagRow.taggerPrefix", { name: tag.tagger }) : "",
    message,
  ]
    .filter(Boolean)
    .join("\n");

  if (compact) {
    return (
      <li
        role="listitem"
        tabIndex={-1}
        data-tag-name={tag.name}
        onClick={(e) => {
          if (e.button === 0) useUiStore.getState().focusCommitFromBranchTip(path, tag.commit);
        }}
        title={rowTitle}
        className="flex h-7 min-w-0 max-w-full cursor-pointer items-center rounded-md pl-7 pr-2 text-[0.8125rem] text-foreground outline-none hover:bg-foreground/[0.04] focus-visible:ring-1 focus-visible:ring-ring"
      >
        <span className="min-w-0 flex-1 truncate">{tag.name}</span>
      </li>
    );
  }

  return (
    // Explicit role: in long lists the row sits inside a presentational chunk.
    <li
      role="listitem"
      data-tag-name={tag.name}
      onClick={(e) => {
        if (e.button !== 0) return;
        useUiStore.getState().focusCommitFromBranchTip(path, tag.commit);
      }}
      title={rowTitle}
      className="group/row relative flex min-w-0 max-w-full cursor-pointer items-start gap-2 rounded-md py-1 pl-2 pr-1.5 text-[0.8125rem] text-muted-foreground transition-all hover:bg-sidebar-accent/40 hover:text-foreground hover:shadow-2xs"
    >
      <span
        aria-hidden
        className="absolute top-1/2 left-0.5 h-4 w-[2px] -translate-y-1/2 rounded-full opacity-60 transition-opacity group-hover/row:opacity-90"
        style={{ backgroundColor: laneColor }}
      />

      <span className="relative z-0 flex shrink-0 items-center justify-center pt-0.5">
        <TagIcon
          className="h-3.5 w-3.5 text-muted-foreground/80"
          aria-hidden
        />
      </span>

      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex min-w-0 items-center gap-1.5">
          <span className="min-w-0 flex-1 truncate font-mono text-[0.75rem] text-foreground/90">
            {tag.name}
          </span>
          {kind !== "lightweight" && <TagKindBadge kind={kind} compact />}
        </span>
        {message && (
          <span className="min-w-0 truncate text-[0.6875rem] leading-snug text-muted-foreground/80">
            {message.split("\n")[0]}
          </span>
        )}
      </span>
    </li>
  );
}

/** Shared context menu content mounted once per TagSection when a row is right-clicked. */
export function TagRowMenuContent({
  path,
  tagName,
  onRemoteDelete,
}: {
  path: string;
  tagName: string;
  onRemoteDelete: (name: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <ContextMenuContent>
      <ContextMenuItem
        variant="destructive"
        onSelect={() => {
          const ok = window.confirm(t("tagRow.confirmLocalDelete", { name: tagName }));
          if (!ok) return;
          void useRepoStore
            .getState()
            .deleteTag(path, tagName)
            .catch((e) => toastError(String(e)));
        }}
      >
        <Trash2 className="h-3.5 w-3.5" />
        {t("tagRow.menuLocalDelete")}
      </ContextMenuItem>
      <ContextMenuSeparator />
      <ContextMenuItem
        variant="destructive"
        onSelect={() => window.requestAnimationFrame(() => onRemoteDelete(tagName))}
      >
        <Trash2 className="h-3.5 w-3.5" />
        {t("tagRow.menuRemoteDelete")}
      </ContextMenuItem>
    </ContextMenuContent>
  );
}

export const TagRow = memo(TagRowInner, (a, b) => {
  if (a.path !== b.path) return false;
  if (a.laneColor !== b.laneColor || a.compact !== b.compact) return false;
  return (
    a.tag === b.tag ||
    (a.tag.name === b.tag.name &&
      a.tag.commit === b.tag.commit &&
      a.tag.kind === b.tag.kind &&
      a.tag.message === b.tag.message &&
      a.tag.tagger === b.tag.tagger)
  );
});
