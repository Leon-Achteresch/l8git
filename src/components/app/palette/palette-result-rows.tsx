import { memo, type ReactNode } from "react";
import { GitBranch, GitCommitHorizontal, Tag } from "lucide-react";
import { useTranslation } from "react-i18next";
import { formatForDisplay } from "@tanstack/react-hotkeys";

import type { PaletteGroupId } from "@/components/app/palette/git-flows";
import { Highlight, PaletteRowMeta } from "@/components/app/palette/palette-step-view";
import { PaletteGroup, PaletteItem, PaletteShortcut } from "@/components/app/palette/palette-list";
import { sameItems } from "@/lib/command-palette/stable-list";
import type { HotkeyActionId, useHotkeyBindings } from "@/lib/hotkey-prefs";
import type { Branch, Commit, TagRef } from "@/lib/repo-store";

export type ActionItem = {
  id: string;
  group: PaletteGroupId;
  label: string;
  icon: ReactNode;
  onSelect: () => void;
  keywords?: string;
  disabled?: boolean;
  hint?: string;
  hotkey?: HotkeyActionId;
  flowId?: string;
  alias?: string;
};

type PaletteActionRowProps = {
  item: ActionItem;
  value: string;
  positions?: readonly number[];
  binding?: ReturnType<typeof useHotkeyBindings>[HotkeyActionId];
  onRun: (item: ActionItem) => void;
};

export const PaletteActionRow = memo(
  function PaletteActionRow({ item, value, positions, binding, onRun }: PaletteActionRowProps) {
    return (
      <PaletteItem value={value} disabled={item.disabled} onSelect={() => onRun(item)}>
        {item.icon}
        <span className="min-w-0 flex-1 truncate text-xs">
          <Highlight text={item.label} positions={positions} />
        </span>
        <PaletteRowMeta hint={item.hint} shortcut={binding ? formatForDisplay(binding) : undefined} />
      </PaletteItem>
    );
  },
  (previous, next) =>
    previous.item === next.item &&
    previous.value === next.value &&
    previous.binding === next.binding &&
    previous.onRun === next.onRun &&
    sameItems(previous.positions, next.positions),
);

export const PaletteBranchGroup = memo(function PaletteBranchGroup({
  branches,
  modKey,
  onSelect,
}: {
  branches: Branch[];
  modKey: string;
  onSelect: (name: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <PaletteGroup heading={t("appSearch.groupBranches")}>
      {branches.map((b) => (
        <PaletteItem
          key={`branch:${b.name}`}
          value={`branch:${b.name}`}
          onSelect={() => onSelect(b.name)}
          className={b.is_current || b.is_remote ? undefined : "pr-2"}
        >
          <GitBranch className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate font-mono text-xs">
            {b.name}
          </span>
          {b.is_current ? (
            <span className="shrink-0 text-[0.625rem] text-muted-foreground">
              {t("appSearch.badgeCurrent")}
            </span>
          ) : b.is_remote ? (
            <span className="shrink-0 text-[0.625rem] text-muted-foreground">
              {t("appSearch.badgeRemote")}
            </span>
          ) : (
            <PaletteShortcut title={t("appSearch.checkoutShortcutTitle", { mod: modKey })}>
              {modKey}↵
            </PaletteShortcut>
          )}
        </PaletteItem>
      ))}
    </PaletteGroup>
  );
});

export const PaletteTagGroup = memo(function PaletteTagGroup({
  tags,
  onSelect,
}: {
  tags: TagRef[];
  onSelect: (name: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <PaletteGroup heading={t("appSearch.groupTags")}>
      {tags.map((tag) => (
        <PaletteItem
          key={`tag:${tag.name}`}
          value={`tag:${tag.name}`}
          onSelect={() => onSelect(tag.name)}
        >
          <Tag className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate font-mono text-xs">
            {tag.name}
          </span>
          <span className="shrink-0 font-mono text-[0.625rem] text-muted-foreground">
            {tag.commit.slice(0, 7)}
          </span>
        </PaletteItem>
      ))}
    </PaletteGroup>
  );
});

export const PaletteCommitGroup = memo(function PaletteCommitGroup({
  commits,
  onSelect,
}: {
  commits: Commit[];
  onSelect: (hash: string) => void;
}) {
  const { t } = useTranslation();
  return (
    <PaletteGroup heading={t("appSearch.groupCommits")}>
      {commits.map((c) => (
        <PaletteItem
          key={`commit:${c.hash}`}
          value={`commit:${c.hash}`}
          onSelect={() => onSelect(c.hash)}
        >
          <GitCommitHorizontal className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="shrink-0 font-mono text-[0.625rem] text-muted-foreground">
            {c.short_hash}
          </span>
          <span className="min-w-0 flex-1 truncate text-xs">
            {c.subject}
          </span>
        </PaletteItem>
      ))}
    </PaletteGroup>
  );
});
