import { deferredDialog } from "@/components/ui/deferred-dialog";
import { Input } from "@/components/ui/input";
import { Button } from "@/components/ui/button";
import { useBranchCleanupPrefs } from "@/lib/branch-cleanup-prefs";
import { useBranchCleanupStore } from "@/lib/branch-cleanup-store";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { BranchSection } from "@/components/repo/branch/branch-section";
import { CompactSectionTrigger } from "@/components/repo/branch/compact-section-trigger";
import { StackSection } from "@/components/repo/branch/stack-section";
import { totalStackBranches } from "@/lib/stack";
import { useStackStore } from "@/lib/stack-store";
import { TagSection } from "@/components/repo/tag/tag-section";
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { PopIn } from "@/components/motion/pop-in";
import { ScrollArea } from "@/components/ui/scroll-area";
import { useSidebarPrefs } from "@/lib/sidebar-prefs";
import type { Branch, TagRef } from "@/lib/repo-store";
import { onIdle } from "@/lib/idle";
import { cn } from "@/lib/utils";
import { Brush, ListFilter, Plus, Search, X } from "lucide-react";
import { memo, useEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

const BranchCleanupDialog = deferredDialog(() => import("@/components/repo/branch/branch-cleanup-dialog").then(m => m.BranchCleanupDialog));

const ALL_SECTIONS = ["local", "stacks", "remote", "tags"];

function SectionCount({ count }: { count: number }) {
  return (
    <PopIn key={count} className="shrink-0">
      <span className="text-[0.6875rem] font-medium tabular-nums text-muted-foreground/80">
        {count > 99 ? "99+" : count}
      </span>
    </PopIn>
  );
}

function Section({
  value,
  label,
  count,
  onCleanup,
  cleanupCount,
  onNewBranch,
  compact = false,
  action,
  children,
}: {
  value: string;
  label: string;
  count: number;
  onCleanup?: () => void;
  cleanupCount?: number;
  onNewBranch?: () => void;
  compact?: boolean;
  action?: ReactNode;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const trigger = compact ? (
    <CompactSectionTrigger label={label} count={count} />
  ) : (
    <AccordionTrigger className="group/trigger my-px flex w-full min-w-0 items-center gap-1.5 rounded-lg px-2 py-1.5 text-left hover:bg-foreground/[0.04] hover:no-underline [&>svg]:size-3.5 [&>svg]:shrink-0 [&>svg]:text-muted-foreground/60">
        <span className="min-w-0 flex-1 truncate text-[0.75rem] font-medium text-muted-foreground group-data-[state=open]/trigger:text-foreground">
          {label}
        </span>
      <SectionCount count={count} />
    </AccordionTrigger>
  );

  return (
    <AccordionItem value={value} className={compact ? "relative min-w-0 border-0" : "min-w-0 border-0"}>
      {onCleanup ? (
        <ContextMenu>
          <ContextMenuTrigger asChild>{trigger}</ContextMenuTrigger>
          <ContextMenuContent>
            {onNewBranch ? (
              <ContextMenuItem onSelect={onNewBranch}>
                <Plus className="h-3.5 w-3.5" aria-hidden />
                <span>{t("sidebar.newBranchTitle")}</span>
              </ContextMenuItem>
            ) : null}
            <ContextMenuItem onSelect={onCleanup}>
              <Brush className="h-3.5 w-3.5" aria-hidden />
              <span>{t("branchCleanup.buttonLabel")}</span>
              {cleanupCount ? (
                <span className="ml-auto text-[0.625rem] font-semibold tabular-nums text-git-modified">
                  {cleanupCount > 99 ? "99+" : cleanupCount}
                </span>
              ) : null}
            </ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      ) : (
        trigger
      )}
      {action}
      <AccordionContent className={compact ? "[&>div]:pb-0" : "pb-0 pt-0 [&>div]:pb-1 [&>div]:pt-0.5"}>
        {children}
      </AccordionContent>
    </AccordionItem>
  );
}

interface BranchTreeProps {
  path: string;
  branches: Branch[];
  tags: TagRef[];
  onDelete: (b: Branch, force: boolean) => void | Promise<void>;
  onNewBranch?: () => void;
  compact?: boolean;
  filterOpen?: boolean;
  onFilterOpenChange?: (open: boolean) => void;
  filterTitle?: string;
  footer?: ReactNode;
}

// Memoized: the sidebar re-renders on every tab switch and repo refresh, and this tree holds thousands of rows.
export const BranchTree = memo(function BranchTree({
  path,
  branches,
  tags,
  onDelete,
  onNewBranch,
  compact = false,
  filterOpen = false,
  onFilterOpenChange,
  filterTitle,
  footer,
}: BranchTreeProps) {
  const { t } = useTranslation();
  const showBranchFilterPref = useSidebarPrefs((s) => s.showBranchFilter);
  const showBranchFilter = compact ? filterOpen : showBranchFilterPref;
  const defaultOpenSections = useSidebarPrefs((s) => s.defaultOpenSections);
  const showStacksSection = useSidebarPrefs((s) => s.showStacksSection);
  const showTagsSection = useSidebarPrefs((s) => s.showTagsSection);
  const openSections = useSidebarPrefs((s) => s.openSections);
  const setOpenSections = useSidebarPrefs((s) => s.setOpenSections);
  const locationSections = useSidebarPrefs((s) => s.locationSections);
  const setLocationSections = useSidebarPrefs((s) => s.setLocationSections);
  const [typedQuery, setQuery] = useState("");
  const query = showBranchFilter || !compact ? typedQuery : "";
  const hasQuery = query.trim().length > 0;

  const { localBranches, remoteBranches } = useMemo(() => {
    const q = query.trim().toLowerCase();
    const match = (b: Branch) => !q || b.name.toLowerCase().includes(q);
    return {
      localBranches: branches.filter((b) => !b.is_remote && match(b)),
      remoteBranches: branches.filter((b) => b.is_remote && match(b)),
    };
  }, [branches, query]);

  const filteredTags = useMemo(() => {
    const q = query.trim().toLowerCase();
    return tags.filter((tg) => !q || tg.name.toLowerCase().includes(q));
  }, [tags, query]);

  const totalRemoteBranches = useMemo(
    () => branches.filter((b) => b.is_remote).length,
    [branches],
  );
  const hasAnyMatch =
    localBranches.length + remoteBranches.length + filteredTags.length > 0;

  const stackList = useStackStore((s) => s.lists[path]);
  const stackCount = stackList ? totalStackBranches(stackList) : 0;

  const [cleanupOpen, setCleanupOpen] = useState(false);
  const staleDays = useBranchCleanupPrefs((s) => s.staleDays);
  const hintOnRepoOpen = useBranchCleanupPrefs((s) => s.hintOnRepoOpen);
  const loadCleanup = useBranchCleanupStore((s) => s.load);
  const cleanupCount = useBranchCleanupStore((s) => s.candidates[path]?.length ?? 0);

  useEffect(() => {
    if (!hintOnRepoOpen || !path) return;
    if (compact) return onIdle(() => void loadCleanup(path, staleDays));
    void loadCleanup(path, staleDays);
  }, [hintOnRepoOpen, path, staleDays, loadCleanup, compact]);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {showBranchFilter && (
        <div className="shrink-0 px-2 pb-1.5 pt-0.5">
          <label className="group relative flex items-center">
            <Search
              aria-hidden
              className="pointer-events-none absolute left-2.5 h-3.5 w-3.5 text-muted-foreground/60 transition-colors group-focus-within:text-foreground"
            />
            <Input
              type="search"
              inputSize="sm"
              autoFocus={compact}
              data-branch-filter=""
              value={typedQuery}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (!compact || e.key !== "Escape") return;
                e.preventDefault();
                e.stopPropagation();
                setQuery("");
                onFilterOpenChange?.(false);
              }}
              placeholder={t("sidebar.filterPlaceholder")}
              aria-label={t("sidebar.filterAria")}
              className={cn(
                "border-border/50 bg-background pl-8 pr-7 shadow-none focus-visible:border-ring dark:bg-white/[0.04] [&::-webkit-search-cancel-button]:hidden",
                compact ? "h-7 rounded-lg" : "h-8 rounded-xl",
              )}
            />
            {hasQuery && (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                onClick={() => setQuery("")}
                aria-label={t("sidebar.resetFilterAria")}
                className="absolute right-1"
              >
                <X />
              </Button>
            )}
          </label>
        </div>
      )}

      <ScrollArea className="min-h-0 min-w-0 flex-1">
        <div className="w-full min-w-0 max-w-full overflow-x-hidden px-1.5 pb-3 pt-0.5">
          <Accordion
            type="multiple"
            value={
              compact
                ? hasQuery ? ALL_SECTIONS : locationSections
                : openSections ?? [...defaultOpenSections, "stacks"]
            }
            onValueChange={compact ? (hasQuery ? undefined : setLocationSections) : setOpenSections}
            className="w-full min-w-0"
          >
            {(!compact || !hasQuery || localBranches.length > 0) && (
              <Section
                value="local"
                label={t("sidebar.local")}
                count={localBranches.length}
                onCleanup={path ? () => setCleanupOpen(true) : undefined}
                cleanupCount={cleanupCount}
                onNewBranch={onNewBranch}
                compact={compact}
                action={
                  compact && !filterOpen ? (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      title={filterTitle}
                      aria-label={t("sidebar.filterAria")}
                      onClick={() => onFilterOpenChange?.(true)}
                      className="absolute right-0.5 top-0.5 text-muted-foreground"
                    >
                      <ListFilter strokeWidth={1.75} />
                    </Button>
                  ) : null
                }
              >
                <BranchSection
                  path={path}
                  title={t("sidebar.local")}
                  groupScope="local"
                  branches={localBranches}
                  emptyLabel={hasQuery ? t("common.noResults") : t("sidebar.noLocalBranches")}
                  onDelete={onDelete}
                  hideHeader
                  compact={compact}
                  expandAll={compact && hasQuery}
                />
              </Section>
            )}

            {path && showStacksSection && (!compact || stackCount > 0) ? (
              <Section
                value="stacks"
                label={t("stack.sectionTitle")}
                count={stackCount}
                compact={compact}
              >
                <StackSection path={path} />
              </Section>
            ) : null}

            {(compact ? remoteBranches.length : totalRemoteBranches) > 0 && (
              <Section
                value="remote"
                label={t("sidebar.remote")}
                count={remoteBranches.length}
                onCleanup={path ? () => setCleanupOpen(true) : undefined}
                cleanupCount={cleanupCount}
                compact={compact}
              >
                <BranchSection
                  path={path}
                  title={t("sidebar.remote")}
                  groupScope="remote"
                  branches={remoteBranches}
                  emptyLabel={t("common.noResults")}
                  hideHeader
                  compact={compact}
                  expandAll={compact && hasQuery}
                />
              </Section>
            )}

            {showTagsSection && (compact ? filteredTags.length : tags.length) > 0 && (
              <Section
                value="tags"
                label={t("sidebar.tags")}
                count={filteredTags.length}
                onCleanup={path ? () => setCleanupOpen(true) : undefined}
                cleanupCount={cleanupCount}
                compact={compact}
              >
                <TagSection
                  path={path}
                  title={t("sidebar.tags")}
                  tags={filteredTags}
                  emptyLabel={hasQuery ? t("common.noResults") : t("sidebar.noTags")}
                  hideHeader
                  compact={compact}
                />
              </Section>
            )}
          </Accordion>

          {hasQuery && !hasAnyMatch && (
            <PopIn className="w-full">
              <div className="mx-1 w-full rounded-xl px-3 py-5 text-center text-xs text-muted-foreground">
                {t("sidebar.noBranchesForQuery", { query: query.trim() })}
              </div>
            </PopIn>
          )}
          {footer}
        </div>
      </ScrollArea>

      {path ? (
        <BranchCleanupDialog
          open={cleanupOpen}
          onClose={() => setCleanupOpen(false)}
          path={path}
        />
      ) : null}
    </div>
  );
});
