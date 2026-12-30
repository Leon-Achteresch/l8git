import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { Button } from "@/components/ui/button";
import { ContextMenu, ContextMenuTrigger } from "@/components/ui/context-menu";
import { useExplainSheet } from "@/components/ai/use-explain-sheet";
import { groupBranchesByKind } from "@/lib/branch-groups";
import { useSidebarPrefs } from "@/lib/sidebar-prefs";
import { laneColor } from "@/lib/graph";
import { useRepoStore, type Branch } from "@/lib/repo-store";
import { cn } from "@/lib/utils";
import { Plus } from "lucide-react";
import { useCallback, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { useTranslation } from "react-i18next";
import { ChunkedList } from "@/components/ui/chunked-list";
import { CompactSectionTrigger } from "./compact-section-trigger";
import {
  BranchMergeDialog,
  BranchRebaseDialog,
  BranchRemoteCheckoutDialog,
  BranchRemoteDeleteConfirmDialog,
  BranchRow,
  BranchRowMenuContent,
  defaultLocalFromRemote,
  type CheckoutDraft,
} from "./branch-row";

/** Roughly a branch row plus its space-y-0.5 gap (rows with badges are taller). */
const BRANCH_ROW_REM = 1.95;
const COMPACT_ROW_REM = 1.75;
const EAGER_ROWS = 50;

export function BranchSection({
  path,
  title,
  icon,
  branches,
  emptyLabel,
  onDelete,
  showNewBranch,
  onNewBranch,
  hideHeader,
  groupScope,
  compact = false,
  expandAll = false,
}: {
  path: string;
  title: string;
  groupScope?: string;
  icon?: React.ReactNode;
  branches: Branch[];
  emptyLabel?: string;
  onDelete?: (b: Branch, force: boolean) => void;
  showNewBranch?: boolean;
  onNewBranch?: () => void;
  hideHeader?: boolean;
  compact?: boolean;
  expandAll?: boolean;
}) {
  const { t } = useTranslation();
  const grouping = useMemo(() => groupBranchesByKind(branches), [branches]);
  const closedGroups = useSidebarPrefs((s) => s.closedBranchGroups);
  const hideGroupPrefix = useSidebarPrefs((s) => s.hideBranchGroupPrefix);
  const setBranchGroupsOpen = useSidebarPrefs((s) => s.setBranchGroupsOpen);
  const scope = groupScope ?? title.toLowerCase();
  const deferredGroups = useMemo(() => {
    const ids = new Set<string>();
    let above = grouping.flat.length;
    for (const g of grouping.groups) {
      if (above >= EAGER_ROWS) ids.add(g.id);
      if (!closedGroups.includes(`${scope}:${g.id}`)) above += g.branches.length;
    }
    return ids;
  }, [grouping, closedGroups, scope]);
  const openedByUser = useRef(new Set<string>());
  const openGroups = useMemo(
    () =>
      grouping.groups
        .map((g) => g.id)
        .filter((id) => expandAll || !closedGroups.includes(`${scope}:${id}`)),
    [grouping, closedGroups, scope, expandAll],
  );

  // One shared dormant menu + dialogs for the entire section so mounting a
  // 25-row chunk creates plain <li> elements instead of 25 Radix providers.
  const branchByName = useMemo(() => {
    const map = new Map<string, Branch>();
    for (const b of branches) map.set(b.name, b);
    return map;
  }, [branches]);
  const menuTriggerRef = useRef<HTMLSpanElement>(null);
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const [menuBranch, setMenuBranch] = useState<Branch | null>(null);
  const [checkoutDraft, setCheckoutDraft] = useState<CheckoutDraft | null>(null);
  const [deleteRemoteRef, setDeleteRemoteRef] = useState<string | null>(null);
  const [mergeSource, setMergeSource] = useState<string | null>(null);
  const [rebaseUpstream, setRebaseUpstream] = useState<string | null>(null);
  const explain = useExplainSheet();

  const openBranchMenu = useCallback(
    (branch: Branch, clientX: number, clientY: number, returnFocus: HTMLElement | null = null) => {
      returnFocusRef.current = returnFocus;
      flushSync(() => setMenuBranch(branch));
      menuTriggerRef.current?.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX,
          clientY,
        }),
      );
    },
    [],
  );

  const handleExplain = useCallback(
    (branch: Branch) => {
      const allBranches = useRepoStore.getState().repos[path]?.branches ?? [];
      void import("@/lib/ai/explain-inputs").then(({ pickDefaultBaseBranch }) => {
        explain.open({
          kind: "branch",
          repoPath: path,
          branch: branch.name,
          base: pickDefaultBaseBranch(allBranches, branch.name),
        });
      });
    },
    [explain, path],
  );

  const handleRemoteCheckout = useCallback((branch: Branch) => {
    setCheckoutDraft({
      remoteRef: branch.name,
      defaultLocalName: defaultLocalFromRemote(branch.name),
    });
  }, []);

  const handleRemoteDelete = useCallback((branch: Branch) => {
    setDeleteRemoteRef(branch.name);
  }, []);

  const handleMerge = useCallback((branch: Branch) => {
    setMergeSource(branch.name);
  }, []);

  const handleRebase = useCallback((branch: Branch) => {
    setRebaseUpstream(branch.name);
  }, []);

  const isEmpty = grouping.flat.length === 0 && grouping.groups.length === 0;
  const branchKey = useCallback((b: Branch) => b.name, []);
  const renderBranch = useCallback(
    (b: Branch) => (
      <BranchRow
        key={b.name}
        path={path}
        branch={b}
        laneColor={laneColor(b.name)}
        hideGroupPrefix={compact || hideGroupPrefix}
        compact={compact}
      />
    ),
    [path, hideGroupPrefix, compact],
  );

  const liveMenuBranch = menuBranch ? branchByName.get(menuBranch.name) ?? null : null;

  return (
    <section
      className="flex w-full min-w-0 max-w-full flex-col overflow-x-clip"
      onContextMenu={(event) => {
        if (!path || event.defaultPrevented) return;
        const row = (event.target as Element | null)?.closest<HTMLElement>("[data-branch-name]");
        const name = row?.dataset.branchName;
        if (!name) return;
        const branch = branchByName.get(name);
        if (!branch) return;
        event.preventDefault();
        event.stopPropagation();
        openBranchMenu(branch, event.clientX, event.clientY, row);
      }}
      onKeyDownCapture={(event) => {
        if (!path) return;
        if (event.key !== "ContextMenu" && !(event.shiftKey && event.key === "F10")) return;
        const row = (event.target as Element | null)?.closest<HTMLElement>("[data-branch-name]");
        const name = row?.dataset.branchName;
        if (!row || !name) return;
        const branch = branchByName.get(name);
        if (!branch) return;
        event.preventDefault();
        event.stopPropagation();
        const rect = row.getBoundingClientRect();
        openBranchMenu(branch, rect.left + Math.min(32, rect.width / 2), rect.top + rect.height / 2, row);
      }}
    >
      {!hideHeader && (
        <header
          className={cn(
            "mb-1 grid w-full min-w-0 items-center gap-2 px-2",
            icon != null
              ? "grid-cols-[auto_minmax(0,1fr)_auto]"
              : "grid-cols-[minmax(0,1fr)_auto]",
          )}
        >
          {icon ? <span className="justify-self-start text-muted-foreground">{icon}</span> : null}
          <h3 className="min-w-0 justify-self-stretch truncate text-[0.75rem] font-medium text-muted-foreground">
            {title}
          </h3>
          <span className="flex shrink-0 items-center justify-end gap-0.5">
            <span
              className="text-[0.6875rem] font-medium tabular-nums text-muted-foreground/80"
              aria-label={t("branch.countAria", { count: branches.length })}
            >
              {branches.length}
            </span>
            {showNewBranch && onNewBranch ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="h-5 w-5 text-muted-foreground hover:text-foreground"
                title={t("sidebar.newBranchTitle")}
                aria-label={t("sidebar.newBranchAria")}
                onClick={() => onNewBranch()}
              >
                <Plus className="h-3 w-3" />
              </Button>
            ) : null}
          </span>
        </header>
      )}

      {isEmpty ? (
        <p className={cn("px-2 pb-1 text-[0.6875rem] text-muted-foreground/70", hideHeader && "pt-1")}>
          {emptyLabel ?? t("branch.defaultEmpty")}
        </p>
      ) : (
        <>
          {grouping.flat.length > 0 && (
            <ChunkedList
              className={compact ? "min-w-0" : "mb-0.5 min-w-0"}
              rowsClassName={compact ? "" : "space-y-0.5"}
              gap={compact ? "0px" : "0.125rem"}
              rowRem={compact ? COMPACT_ROW_REM : BRANCH_ROW_REM}
              items={grouping.flat}
              getKey={branchKey}
              renderItem={renderBranch}
            />
          )}

          {grouping.groups.length > 0 && (
            <Accordion
              type="multiple"
              value={openGroups}
              onValueChange={(open) => {
                for (const id of open) if (!openGroups.includes(id)) openedByUser.current.add(id);
                setBranchGroupsOpen(
                  Object.fromEntries(grouping.groups.map((g) => [`${scope}:${g.id}`, open.includes(g.id)])),
                );
              }}
              className="w-full min-w-0 max-w-full"
            >
              {grouping.groups.map((g) => (
                <AccordionItem key={g.id} value={g.id} className="min-w-0 border-0">
                  {compact ? (
                    <CompactSectionTrigger label={g.label} count={g.branches.length} className="pl-[1.125rem] text-foreground" />
                  ) : (
                  <AccordionTrigger className="group/trigger my-px flex w-full min-w-0 max-w-full items-center justify-start gap-1.5 rounded-lg py-1 pl-2 pr-1.5 text-left text-[0.75rem] font-medium text-muted-foreground transition-colors hover:bg-foreground/[0.04] hover:text-foreground hover:no-underline data-[state=open]:text-foreground [&>svg]:size-3.5 [&>svg]:shrink-0 [&>svg]:text-muted-foreground/60">
                    <span className="min-w-0 flex-1 truncate">{g.label}</span>
                    <span className="shrink-0 text-[0.6875rem] font-medium tabular-nums text-muted-foreground/70">
                      {g.branches.length}
                    </span>
                  </AccordionTrigger>
                  )}
                  <AccordionContent className={compact ? "[&>div]:pt-0 [&>div]:pb-0" : "pb-0 pt-0 [&>div]:pb-1 [&>div]:pt-0.5"}>
                    <ChunkedList
                      className={compact ? "min-w-0 pl-4" : "min-w-0 pl-1"}
                      rowsClassName={compact ? "" : "space-y-0.5"}
                      gap={compact ? "0px" : "0.125rem"}
                      rowRem={compact ? COMPACT_ROW_REM : BRANCH_ROW_REM}
                      deferred={deferredGroups.has(g.id) && !openedByUser.current.has(g.id)}
                      items={g.branches}
                      getKey={branchKey}
                      renderItem={renderBranch}
                    />
                  </AccordionContent>
                </AccordionItem>
              ))}
            </Accordion>
          )}
        </>
      )}

      {path && (
        <>
          <ContextMenu
            key={`${path}\n${menuBranch && !liveMenuBranch ? "stale" : "ok"}`}
            onOpenChange={(open) => {
              if (!open) setMenuBranch(null);
            }}
          >
            <ContextMenuTrigger asChild>
              <span ref={menuTriggerRef} hidden aria-hidden="true" />
            </ContextMenuTrigger>
            {liveMenuBranch && (
              <BranchRowMenuContent
                path={path}
                branch={liveMenuBranch}
                onExplain={handleExplain}
                onMerge={handleMerge}
                onRebase={handleRebase}
                onRemoteCheckout={handleRemoteCheckout}
                onRemoteDelete={handleRemoteDelete}
                onDelete={onDelete}
                onCloseAutoFocus={(event) => {
                  event.preventDefault();
                  const target = returnFocusRef.current;
                  returnFocusRef.current = null;
                  if (target?.isConnected) target.focus({ preventScroll: true });
                }}
              />
            )}
          </ContextMenu>
          {checkoutDraft && (
            <BranchRemoteCheckoutDialog
              open
              onClose={() => setCheckoutDraft(null)}
              path={path}
              remoteRef={checkoutDraft.remoteRef}
              defaultLocalName={checkoutDraft.defaultLocalName}
            />
          )}
          {deleteRemoteRef && (
            <BranchRemoteDeleteConfirmDialog
              open
              onClose={() => setDeleteRemoteRef(null)}
              path={path}
              remoteRef={deleteRemoteRef}
            />
          )}
          {mergeSource && (
            <BranchMergeDialog
              open
              onClose={() => setMergeSource(null)}
              path={path}
              sourceBranch={mergeSource}
            />
          )}
          {rebaseUpstream && (
            <BranchRebaseDialog
              open
              onClose={() => setRebaseUpstream(null)}
              path={path}
              upstream={rebaseUpstream}
            />
          )}
          {explain.element}
        </>
      )}
    </section>
  );
}
