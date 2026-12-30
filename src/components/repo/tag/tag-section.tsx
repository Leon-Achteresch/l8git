import { useCallback, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";

import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
import { laneColor } from "@/lib/graph";
import type { TagRef } from "@/lib/repo-store";
import { cn } from "@/lib/utils";
import { ChunkedList } from "@/components/ui/chunked-list";
import { RemoteTagDeleteDialog, TagRow, TagRowMenuContent } from "./tag-row";

export function TagSection({
  path,
  title,
  tags,
  emptyLabel,
  hideHeader,
  compact = false,
}: {
  path: string;
  title: string;
  tags: TagRef[];
  emptyLabel?: string;
  hideHeader?: boolean;
  compact?: boolean;
}) {
  const { t } = useTranslation();
  const isEmpty = tags.length === 0;
  const tagNames = useMemo(() => new Set(tags.map((tag) => tag.name)), [tags]);
  const menuTriggerRef = useRef<HTMLSpanElement>(null);
  const [menuTagName, setMenuTagName] = useState<string | null>(null);
  const [remoteDeleteTag, setRemoteDeleteTag] = useState<string | null>(null);

  const openTagMenu = useCallback((name: string, clientX: number, clientY: number) => {
    flushSync(() => setMenuTagName(name));
    menuTriggerRef.current?.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        clientX,
        clientY,
      }),
    );
  }, []);

  const tagKey = useCallback((tag: TagRef) => tag.name, []);
  const renderTag = useCallback(
    (tag: TagRef) => (
      <TagRow key={tag.name} path={path} tag={tag} laneColor={laneColor(tag.name)} compact={compact} />
    ),
    [path, compact],
  );

  const liveMenuTag = menuTagName && tagNames.has(menuTagName) ? menuTagName : null;

  return (
    <section
      className="flex w-full min-w-0 max-w-full flex-col overflow-x-hidden"
      onContextMenu={(event) => {
        if (!path || event.defaultPrevented) return;
        const row = (event.target as Element | null)?.closest<HTMLElement>("[data-tag-name]");
        const name = row?.dataset.tagName;
        if (!name || !tagNames.has(name)) return;
        event.preventDefault();
        event.stopPropagation();
        openTagMenu(name, event.clientX, event.clientY);
      }}
    >
      {!hideHeader && (
        <header
          className={cn(
            "mb-1 grid w-full min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 px-2",
          )}
        >
          <h3 className="min-w-0 justify-self-stretch truncate text-[0.65625rem] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
            {title}
          </h3>
          <span className="flex shrink-0 items-center justify-end gap-0.5">
            <span
              className="flex h-[18px] min-w-[20px] items-center justify-center rounded-md bg-muted/60 px-1.5 text-[0.625rem] font-medium tabular-nums text-muted-foreground"
              aria-label={`${tags.length} ${t("sidebar.tags")}`}
            >
              {tags.length}
            </span>
          </span>
        </header>
      )}

      {isEmpty ? (
        <p className={cn("px-2 pb-1 text-[0.6875rem] text-muted-foreground/70", hideHeader && "pt-1")}>
          {emptyLabel ?? t("tag.defaultEmpty")}
        </p>
      ) : (
        <ChunkedList
          className="mb-0.5 min-w-0"
          rowsClassName={compact ? "" : "space-y-px"}
          gap={compact ? "0px" : "1px"}
          rowRem={compact ? 1.75 : 1.625}
          items={tags}
          getKey={tagKey}
          renderItem={renderTag}
        />
      )}

      {path && (
        <>
          <ContextMenu
            key={`${path}\n${menuTagName && !liveMenuTag ? "stale" : "ok"}`}
            onOpenChange={(open) => {
              if (!open) setMenuTagName(null);
            }}
          >
            <ContextMenuTrigger asChild>
              <span ref={menuTriggerRef} hidden aria-hidden="true" />
            </ContextMenuTrigger>
            {liveMenuTag && (
              <TagRowMenuContent
                path={path}
                tagName={liveMenuTag}
                onRemoteDelete={setRemoteDeleteTag}
              />
            )}
          </ContextMenu>
          {remoteDeleteTag && (
            <RemoteTagDeleteDialog
              open
              onClose={() => setRemoteDeleteTag(null)}
              path={path}
              tagName={remoteDeleteTag}
            />
          )}
        </>
      )}
    </section>
  );
}
