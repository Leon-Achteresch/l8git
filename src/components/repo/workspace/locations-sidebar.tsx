import { formatForDisplay, useHotkeys } from "@tanstack/react-hotkeys";
import {
  Archive,
  FolderGit2,
  GitCommitHorizontal,
  GitFork,
  GitPullRequest,
  ListChecks,
  type LucideIcon,
} from "lucide-react";
import { useEffect, useMemo, useState, type KeyboardEvent } from "react";
import { useTranslation } from "react-i18next";

import { useBranchDelete } from "@/components/repo/branch/use-branch-delete";
import { BranchTree } from "@/components/repo/layout/branch-tree";
import { deferredDialog } from "@/components/ui/deferred-dialog";
import { outsideOverlay } from "@/lib/focus-actions";
import { useHotkeyBindings } from "@/lib/hotkey-prefs";
import { onIdle } from "@/lib/idle";
import { onPress } from "@/lib/press";
import { usePrCapabilities, usePrProviderStore } from "@/lib/pr-provider-store";
import { useRepoStore, type Branch } from "@/lib/repo-store";
import { useSidebarPrefs } from "@/lib/sidebar-prefs";
import { useStackStore } from "@/lib/stack-store";
import { SIDEBAR_MAX_WIDTH, SIDEBAR_MIN_WIDTH, useUiStore, type SidebarTab } from "@/lib/ui-store";
import { useBranchSidebarHotkeys } from "@/lib/use-branch-hotkeys";
import { cn } from "@/lib/utils";

import { ColumnResizer } from "./column-resizer";
import { lastWorkspaceTab } from "./workspace-selection";

const NewBranchDialog = deferredDialog(() => import("@/components/repo/branch/new-branch-dialog").then(m => m.NewBranchDialog));

const NO_BRANCHES: Branch[] = [];
const ROWS = '[data-location-row], [data-slot="accordion-trigger"], [data-branch-name], [data-tag-name]';

function useHostedProvider(path: string) {
  const capabilities = usePrCapabilities(path);
  const settled = usePrProviderStore((s) => s.pending[path] === false);
  const hasOrigin = useRepoStore((s) => !!s.repos[path]?.branches.some((b) => b.is_remote && b.name.startsWith("origin/")));
  return capabilities !== null || (!settled && hasOrigin);
}

function LocationRow({
  icon: Icon,
  label,
  count,
  tab,
  active,
  onSelect,
}: {
  icon: LucideIcon;
  label: string;
  count?: number;
  tab: SidebarTab;
  active: boolean;
  onSelect?: () => void;
}) {
  return (
    <button
      type="button"
      data-location-row={tab}
      aria-current={active ? "page" : undefined}
      {...onPress(onSelect ?? (() => useUiStore.getState().setSidebarTab(tab)))}
      className={cn(
        "flex h-7 w-full min-w-0 items-center gap-1.5 rounded-md px-2 text-left text-[0.8125rem] text-foreground outline-none focus-visible:ring-1 focus-visible:ring-ring",
        active ? "bg-foreground/[0.08] font-medium" : "hover:bg-foreground/[0.04]",
      )}
    >
      <Icon className="size-3.5 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {count ? <span className="shrink-0 text-xs font-normal tabular-nums text-muted-foreground">{count}</span> : null}
    </button>
  );
}

function MainLocations({ path }: { path: string }) {
  const { t } = useTranslation();
  const tab = useUiStore((s) => s.sidebarTab);
  const hiddenTabs = useSidebarPrefs((s) => s.hiddenTabs);
  const hosted = useHostedProvider(path);
  const openPrs = useRepoStore((s) => s.prs[path]?.filter((pr) => pr.state === "open" || pr.state === "draft").length);
  return (
    <>
      <LocationRow
        icon={GitCommitHorizontal}
        label={t("focusLayout.commits")}
        tab="history"
        active={tab === "commit" || tab === "history"}
        onSelect={() => useUiStore.getState().setSidebarTab(lastWorkspaceTab(path))}
      />
      {hosted && !hiddenTabs.includes("pr") && (
        <LocationRow icon={GitPullRequest} label={t("sidebar.tabPr")} count={openPrs} tab="pr" active={tab === "pr"} />
      )}
      {hosted && !hiddenTabs.includes("ci") && (
        <LocationRow icon={ListChecks} label={t("sidebar.tabCi")} tab="ci" active={tab === "ci"} />
      )}
    </>
  );
}

function PanelLocations({ path }: { path: string }) {
  const { t } = useTranslation();
  const tab = useUiStore((s) => s.sidebarTab);
  const hiddenTabs = useSidebarPrefs((s) => s.hiddenTabs);
  const stashes = useRepoStore((s) => s.stashes[path]?.length ?? 0);
  const worktrees = useRepoStore((s) => s.worktrees[path]?.length ?? 0);
  const submodules = useRepoStore((s) => s.submodules[path]?.length ?? 0);
  const rows = [
    { tab: "stash", icon: Archive, label: t("sidebar.tabStash"), count: stashes, shown: stashes > 0 },
    { tab: "worktrees", icon: GitFork, label: t("sidebar.tabWorktrees"), count: worktrees, shown: worktrees > 1 },
    { tab: "submodules", icon: FolderGit2, label: t("sidebar.tabSubmodules"), count: submodules, shown: submodules > 0 },
  ] as const;
  const visible = rows.filter((row) => row.shown && !hiddenTabs.includes(row.tab));
  if (visible.length === 0) return null;
  return (
    <div className="mt-2">
      {visible.map((row) => (
        <LocationRow key={row.tab} icon={row.icon} label={row.label} count={row.count} tab={row.tab} active={tab === row.tab} />
      ))}
    </div>
  );
}

function useLocationData(path: string, branches: Branch[] | undefined) {
  const localTips = useMemo(
    () => branches?.filter((b) => !b.is_remote).map((b) => `${b.name}:${b.tip}`).join("|"),
    [branches],
  );
  useEffect(() => {
    if (localTips === undefined) return;
    return onIdle(() => void useStackStore.getState().load(path));
  }, [path, localTips]);
  useEffect(() => {
    const request = new AbortController();
    const cancel = onIdle(() => {
      const { worktrees, submodules, reloadWorktrees, reloadSubmodules } = useRepoStore.getState();
      if (!worktrees[path]) void reloadWorktrees(path, request.signal);
      if (!submodules[path]) void reloadSubmodules(path, true);
    });
    return () => {
      cancel();
      request.abort();
    };
  }, [path]);
}

function moveBetweenRows(event: KeyboardEvent<HTMLElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
  const target = event.target as HTMLElement;
  if (!event.currentTarget.contains(target)) return;
  const typing = target instanceof HTMLInputElement;
  const row = target.closest<HTMLElement>(ROWS);
  if (!row && !(typing && event.key === "ArrowDown")) return;
  const handled = () => {
    event.preventDefault();
    event.stopPropagation();
  };
  if (row?.matches("[data-slot='accordion-trigger']") && (event.key === "ArrowRight" || event.key === "ArrowLeft")) {
    handled();
    if ((event.key === "ArrowRight") !== (row.ariaExpanded === "true")) row.click();
    return;
  }
  if (event.key === " " || (event.key === "Enter" && row?.matches("[data-tag-name]"))) {
    handled();
    row?.click();
    return;
  }
  const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
  if (!step && event.key !== "Home" && event.key !== "End") return;
  handled();
  const rows = Array.from(event.currentTarget.querySelectorAll<HTMLElement>(ROWS)).filter((el) => el.offsetParent);
  const index = event.key === "Home" ? 0
    : event.key === "End" ? rows.length - 1
    : row ? rows.indexOf(row) + step
    : rows.findIndex((el) => el.matches("[data-branch-name], [data-tag-name]"));
  rows[index]?.focus();
}

export function LocationsSidebar({ path }: { path: string }) {
  const { t } = useTranslation();
  const bindings = useHotkeyBindings();
  const branches = useRepoStore((s) => s.repos[path]?.branches);
  const tags = useRepoStore((s) => s.repos[path]?.tags);
  const collapsed = useUiStore((s) => s.sidebarCollapsed);
  const setCollapsed = useUiStore((s) => s.setSidebarCollapsed);
  const width = useUiStore((s) => s.sidebarWidth);
  const setWidth = useUiStore((s) => s.setSidebarWidth);
  const [filterOpen, setFilterOpen] = useState(false);
  const [newBranchOpen, setNewBranchOpen] = useState(false);
  const { onDelete, forceDeleteDialog } = useBranchDelete(path);
  const openNewBranch = () => setNewBranchOpen(true);

  useLocationData(path, branches);
  useBranchSidebarHotkeys({ path, enabled: !collapsed, onNewBranch: openNewBranch });
  useHotkeys([
    {
      hotkey: bindings.branchFilter,
      callback: outsideOverlay(() => {
        setCollapsed(false);
        if (filterOpen && !collapsed) document.querySelector<HTMLInputElement>("[data-branch-filter]")?.select();
        else setFilterOpen(true);
      }),
      options: { preventDefault: true, ignoreDefaultPrevented: true, meta: { name: t("hotkeys.branchFilter") } },
    },
  ]);

  if (collapsed) return null;

  return (
    <aside
      data-testid="locations-sidebar"
      onKeyDownCapture={moveBetweenRows}
      className="relative flex h-full min-h-0 max-w-[calc(100vw-36rem)] shrink-0 flex-col border-r border-border bg-sidebar text-sidebar-foreground"
      style={{ width }}
    >
      {branches && tags && (
        <nav aria-label={t("sidebar.navAria")} className="flex min-h-0 flex-1 flex-col pt-1.5">
          <div className="shrink-0 px-1.5 pb-2">
            <MainLocations path={path} />
          </div>
          <BranchTree
            path={path}
            branches={branches}
            tags={tags}
            onDelete={onDelete}
            onNewBranch={openNewBranch}
            compact
            filterOpen={filterOpen}
            onFilterOpenChange={setFilterOpen}
            filterTitle={`${t("sidebar.filterAria")} (${formatForDisplay(bindings.branchFilter)})`}
            footer={<PanelLocations path={path} />}
          />
        </nav>
      )}
      <ColumnResizer
        label={t("audit.resizeSidebar")}
        width={width}
        min={SIDEBAR_MIN_WIDTH}
        max={SIDEBAR_MAX_WIDTH}
        onResize={setWidth}
      />
      <NewBranchDialog open={newBranchOpen} onClose={() => setNewBranchOpen(false)} path={path} branches={branches ?? NO_BRANCHES} />
      {forceDeleteDialog}
    </aside>
  );
}
