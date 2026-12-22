import { deferredDialog } from "@/components/ui/deferred-dialog";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { repoLabel } from "@/lib/repo-store";
import {
  countRepos,
  groupContainsPath,
  groupRepoPaths,
  nodeKey,
  useRepoGroupsStore,
  type ForestNode,
  type GroupNode,
} from "@/lib/repo-groups-store";
import { cn } from "@/lib/utils";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { ChevronRight, FolderClosed, FolderOpen, FolderPlus, Pencil, Ungroup } from "lucide-react";
import { AnimatePresence, m } from "motion/react";
import { Fragment, useState } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { isVerticalStrip, useRepoStripStyle } from "./repo-strip-style";
import { RepoTab, type RepoTabVariant } from "./repo-tab";
import { RepoWorkspaceMoveActions } from "./repo-workspace-move-actions";

const RepoGroupDialog = deferredDialog(() => import("./repo-group-dialog").then(m => m.RepoGroupDialog));

function nodeContainsActive(node: ForestNode, activePath: string | null) {
  if (!activePath) return false;
  return node.type === "repo"
    ? node.path === activePath
    : groupContainsPath(node, activePath);
}

export function ForestNodes({
  nodes,
  activePath,
  nested = false,
}: {
  nodes: ForestNode[];
  activePath: string | null;
  nested?: boolean;
}) {
  const style = useRepoStripStyle();
  const vertical = isVerticalStrip(style);
  const topVariant: RepoTabVariant =
    style === "classic" ? "bar" : style;
  const showSeparators = !nested && (style === "classic" || style === "labeled");
  return (
    <>
      {nodes.map((node, i) => {
        const key = node.type === "repo" ? node.path : node.id;
        const prevNode = nodes[i - 1] ?? null;
        const hideSeparator =
          nodeContainsActive(node, activePath) ||
          (prevNode !== null && nodeContainsActive(prevNode, activePath));
        return (
          <Fragment key={key}>
            {i > 0 && showSeparators && (
              <span
                data-tab-sep
                className={cn(
                  "mb-1 h-4 w-0.5 shrink-0 self-center rounded-full bg-foreground/5 transition-opacity",
                  "[*:hover+&]:opacity-0 [&:has(+*:hover)]:opacity-0",
                  hideSeparator && "opacity-0",
                )}
                aria-hidden
              />
            )}
            {node.type === "repo" ? (
              <RepoTab
                path={node.path}
                label={repoLabel(node.path)}
                active={node.path === activePath}
                variant={nested && !vertical ? "group" : topVariant}
              />
            ) : (
              <RepoGroup group={node} activePath={activePath} />
            )}
          </Fragment>
        );
      })}
    </>
  );
}

const expandSpring = { type: "spring", stiffness: 460, damping: 40, mass: 0.7 } as const;

function RepoGroup({
  group,
  activePath,
}: {
  group: GroupNode;
  activePath: string | null;
}) {
  const { t } = useTranslation();
  const { toggleCollapse, renameGroup, deleteGroup, createSubgroup } =
    useRepoGroupsStore(
      useShallow((s) => ({
        toggleCollapse: s.toggleCollapse,
        renameGroup: s.renameGroup,
        deleteGroup: s.deleteGroup,
        createSubgroup: s.createSubgroup,
      })),
    );

  const [renameOpen, setRenameOpen] = useState(false);
  const [subgroupOpen, setSubgroupOpen] = useState(false);

  const { attributes, listeners, setNodeRef, transform, isDragging } =
    useSortable({ id: nodeKey(group), animateLayoutChanges: () => false });

  const count = countRepos(group);
  const hasActive = activePath ? groupContainsPath(group, activePath) : false;
  const collapsed = group.collapsed;

  const tint = `hsl(${group.hue} 60% 50%)`;
  const style = useRepoStripStyle();

  const menuContent = (
          <ContextMenuContent>
            <ContextMenuItem onSelect={() => toggleCollapse(group.id)}>
              {collapsed ? (
                <FolderOpen className="h-3.5 w-3.5" />
              ) : (
                <FolderClosed className="h-3.5 w-3.5" />
              )}
              {collapsed ? t("repoGroup.expand") : t("repoGroup.collapse")}
            </ContextMenuItem>
            <ContextMenuItem onSelect={() => setRenameOpen(true)}>
              <Pencil className="h-3.5 w-3.5" />
              {t("repoGroup.rename")}
            </ContextMenuItem>
            <ContextMenuItem onSelect={() => setSubgroupOpen(true)}>
              <FolderPlus className="h-3.5 w-3.5" />
              {t("repoGroup.newSubgroup")}
            </ContextMenuItem>
            <RepoWorkspaceMoveActions paths={groupRepoPaths(group)} />
            <ContextMenuSeparator />
            <ContextMenuItem
              variant="destructive"
              onSelect={() => deleteGroup(group.id)}
            >
              <Ungroup className="h-3.5 w-3.5" />
              {t("repoGroup.dissolve")}
            </ContextMenuItem>
          </ContextMenuContent>
  );

  const dialogs = (
    <>
      <RepoGroupDialog
        open={renameOpen}
        mode="rename"
        initialName={group.name}
        onSubmit={(name) => renameGroup(group.id, name)}
        onClose={() => setRenameOpen(false)}
      />
      <RepoGroupDialog
        open={subgroupOpen}
        mode="subgroup"
        onSubmit={(name) => createSubgroup(group.id, name)}
        onClose={() => setSubgroupOpen(false)}
      />
    </>
  );

  if (isVerticalStrip(style)) {
    const rail = style === "rail";
    const FolderIcon = collapsed ? FolderClosed : FolderOpen;
    return (
      <>
        <div
          ref={setNodeRef}
          style={{
            transform: CSS.Transform.toString(transform),
            backgroundColor: rail ? `hsl(${group.hue} 50% 50% / 0.08)` : undefined,
          }}
          className={cn(
            "flex shrink-0 touch-none select-none flex-col",
            rail ? "items-center gap-1.5 rounded-2xl p-1" : "w-full gap-0.5",
            isDragging && "z-10 opacity-40",
          )}
        >
          <ContextMenu>
            <ContextMenuTrigger asChild>
              <button
                type="button"
                onClick={() => toggleCollapse(group.id)}
                title={group.name}
                aria-label={group.name}
                aria-expanded={!collapsed}
                {...attributes}
                {...listeners}
                className={cn(
                  "relative flex shrink-0 cursor-pointer items-center transition-colors duration-150 hover:bg-foreground/[0.06]",
                  rail
                    ? "size-10 justify-center rounded-xl"
                    : "h-7 w-full gap-1.5 rounded-lg px-2 text-left text-[0.6875rem] font-semibold uppercase tracking-wide text-muted-foreground",
                )}
              >
                {rail ? (
                  <>
                    <FolderIcon className="size-5" style={{ color: tint }} aria-hidden />
                    {collapsed && (
                      <span
                        className="absolute -right-0.5 -bottom-0.5 flex h-4 min-w-4 items-center justify-center rounded-full px-1 font-mono text-[0.5625rem] font-bold tabular-nums ring-2 ring-sidebar"
                        style={{
                          color: `hsl(${group.hue} 55% 30%)`,
                          backgroundColor: `hsl(${group.hue} 60% 80%)`,
                        }}
                      >
                        {count}
                      </span>
                    )}
                  </>
                ) : (
                  <>
                    <ChevronRight
                      className={cn("size-3 shrink-0 transition-transform duration-200", !collapsed && "rotate-90")}
                      style={{ color: tint }}
                      aria-hidden
                    />
                    <span className="min-w-0 flex-1 truncate">{group.name}</span>
                    {hasActive && collapsed && <span className="size-1.5 rounded-full bg-foreground/60" aria-hidden />}
                    <span className="font-mono text-[0.625rem] tabular-nums">{count}</span>
                  </>
                )}
              </button>
            </ContextMenuTrigger>
            {menuContent}
          </ContextMenu>
          <AnimatePresence initial={false}>
            {!collapsed && (
              <m.div
                key="children"
                initial={{ height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={{ height: 0, opacity: 0 }}
                transition={expandSpring}
                className={cn(
                  "flex flex-col overflow-hidden",
                  rail ? "items-center gap-1.5" : "gap-0.5 pl-2",
                )}
              >
                <ForestNodes nodes={group.children} activePath={activePath} nested />
              </m.div>
            )}
          </AnimatePresence>
        </div>
        {dialogs}
      </>
    );
  }
  const containerStyle = {
    transform: CSS.Transform.toString(transform),
    borderColor: hasActive
      ? "transparent"
      : `hsl(${group.hue} 45% 50% / 0.28)`,
    backgroundColor: hasActive
      ? "var(--background)"
      : `hsl(${group.hue} 50% 50% / ${collapsed ? 0.08 : 0.05})`,
    boxShadow: hasActive
      ? "-1px -1px 1px 0.1px rgba(0,0,0,0.08), 1px -1px 1px 0.1px rgba(0,0,0,0.08)"
      : undefined,
    WebkitAppRegion: "no-drag",
  } as React.CSSProperties;

  return (
    <>
      <div
        ref={setNodeRef}
        style={containerStyle}
        className={cn(
          "relative inline-flex shrink-0 touch-none select-none items-center border p-0.5 transition-colors duration-150",
          hasActive
            ? "self-stretch rounded-t-2xl rounded-b-none"
            : "self-center rounded-[12px]",
          isDragging && "z-10 opacity-40",
        )}
      >
        {hasActive && (
          <>
            <svg
              width="15"
              height="15"
              viewBox="0 0 15 15"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
              className="pointer-events-none absolute -left-[15px] bottom-0 [filter:drop-shadow(-1.2px_-0.5px_1px_rgba(0,0,0,0.10))]"
              aria-hidden
            >
              <path d="M15 15H0C8.28427 15 15 8.28427 15 0V15Z" fill="var(--background)" />
            </svg>
            <svg
              width="15"
              height="15"
              viewBox="0 0 15 15"
              fill="none"
              xmlns="http://www.w3.org/2000/svg"
              className="pointer-events-none absolute -right-[15px] bottom-0 [filter:drop-shadow(1.2px_-0.5px_1px_rgba(0,0,0,0.10))]"
              aria-hidden
            >
              <path
                d="M0 15L6.5568e-07 0C2.93563e-07 8.28427 6.71573 15 15 15L0 15Z"
                fill="var(--background)"
              />
            </svg>
          </>
        )}
        <ContextMenu>
          <ContextMenuTrigger asChild>
            <button
              type="button"
              onClick={() => toggleCollapse(group.id)}
              title={group.name}
              {...attributes}
              {...listeners}
              className={cn(
                "group/header relative inline-flex h-7 min-w-0 cursor-pointer items-center gap-1.5 rounded-lg px-2 text-left text-xs font-medium transition-colors duration-150 hover:bg-foreground/[0.06]",
              )}
            >
              <m.span
                className="flex shrink-0 items-center justify-center"
                animate={{ rotate: collapsed ? 0 : 90 }}
                transition={{ type: "spring", stiffness: 600, damping: 32 }}
              >
                <ChevronRight
                  className="size-3.5"
                  style={{ color: tint }}
                  aria-hidden
                />
              </m.span>

              <span className="flex size-[22px] shrink-0 items-center justify-center">
                <AnimatePresence mode="wait" initial={false}>
                  {collapsed ? (
                    <m.span
                      key="closed"
                      initial={{ opacity: 0, scale: 0.6 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={{ opacity: 0, scale: 0.6 }}
                      transition={{ duration: 0.12 }}
                    >
                      <FolderClosed
                        className="size-[18px]"
                        style={{ color: tint }}
                        aria-hidden
                      />
                    </m.span>
                  ) : (
                    <m.span
                      key="open"
                      initial={{ opacity: 0, scale: 0.6 }}
                      animate={{ opacity: 1, scale: 1 }}
                      exit={{ opacity: 0, scale: 0.6 }}
                      transition={{ duration: 0.12 }}
                    >
                      <FolderOpen
                        className="size-[18px]"
                        style={{ color: tint }}
                        aria-hidden
                      />
                    </m.span>
                  )}
                </AnimatePresence>
              </span>

              <span className="max-w-[120px] truncate text-xs font-semibold text-foreground/90">
                {group.name}
              </span>

              <span
                className="ml-0.5 inline-flex h-[18px] min-w-[18px] shrink-0 items-center justify-center rounded-full px-1 font-mono text-[0.625rem] font-semibold tabular-nums"
                style={{
                  color: `hsl(${group.hue} 55% 38%)`,
                  backgroundColor: `hsl(${group.hue} 55% 50% / 0.16)`,
                }}
              >
                {count}
              </span>
            </button>
          </ContextMenuTrigger>
          {menuContent}
        </ContextMenu>

        <AnimatePresence initial={false}>
          {!collapsed && (
            <m.div
              key="children"
              initial={{ width: 0, opacity: 0 }}
              animate={{ width: "auto", opacity: 1 }}
              exit={{ width: 0, opacity: 0 }}
              transition={expandSpring}
              className="flex items-center overflow-hidden"
            >
              <span
                className="mx-1 h-5 w-px shrink-0"
                style={{ backgroundColor: `hsl(${group.hue} 45% 50% / 0.3)` }}
                aria-hidden
              />
              <div className="flex items-center gap-1 pr-0.5">
                <ForestNodes
                  nodes={group.children}
                  activePath={activePath}
                  nested
                />
                {group.children.length === 0 && (
                  <span className="px-2 text-[0.6875rem] italic text-muted-foreground">
                    {t("repoGroup.empty")}
                  </span>
                )}
              </div>
            </m.div>
          )}
        </AnimatePresence>
      </div>

      {dialogs}
    </>
  );
}
