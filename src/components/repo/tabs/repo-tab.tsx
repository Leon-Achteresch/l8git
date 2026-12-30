import { deferredDialog } from "@/components/ui/deferred-dialog";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuShortcut,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { SpinIcon } from "@/components/motion/kit";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { toastError } from "@/lib/error-toast";
import { onPress } from "@/lib/press";
import { repoAvatarHue, repoInitialChar } from "@/lib/repo-avatar";
import { useRepoGroupsStore } from "@/lib/repo-groups-store";
import { useRepoStore } from "@/lib/repo-store";
import { cn } from "@/lib/utils";
import { invoke } from "@tauri-apps/api/core";
import { open as pickFile } from "@tauri-apps/plugin-dialog";
import { formatForDisplay } from "@tanstack/react-hotkeys";
import { useLazySortable } from "./repo-forest-dnd-context";
import { useRouter } from "@tanstack/react-router";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ChartPie,
  ImageIcon,
  Loader2,
  RefreshCw,
  RotateCcw,
  X,
} from "lucide-react";
import { m } from "motion/react";
import { memo, useEffect, useState, type CSSProperties } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { RepoTabGroupActions } from "./repo-tab-group-actions";
import { RepoWorkspaceMoveActions } from "./repo-workspace-move-actions";

const RepoGroupDialog = deferredDialog(() => import("./repo-group-dialog").then(m => m.RepoGroupDialog));
const RepoLanguageStats = deferredDialog(() => import("./repo-language-stats").then(m => m.RepoLanguageStats));

export type RepoTabVariant = "bar" | "group" | "labeled" | "flat" | "rail" | "list";

type RepoTabProps = {
  path: string;
  label: string;
  active: boolean;
  variant?: RepoTabVariant;
};

const INDICATOR_SPRING = {
  type: "spring",
  stiffness: 520,
  damping: 38,
  mass: 0.55,
} as const;

function TabCornerLeft() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 15 15"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className="absolute -left-[15px] bottom-0 [filter:drop-shadow(-1.2px_-0.5px_1px_rgba(0,0,0,0.10))]"
    >
      <path
        d="M15 15H0C8.28427 15 15 8.28427 15 0V15Z"
        fill="var(--background)"
      />
    </svg>
  );
}

function TabCornerRight() {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 15 15"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      className="absolute -right-[15px] bottom-0 [filter:drop-shadow(1.2px_-0.5px_1px_rgba(0,0,0,0.10))]"
    >
      <path
        d="M0 15L6.5568e-07 0C2.93563e-07 8.28427 6.71573 15 15 15L0 15Z"
        fill="var(--background)"
      />
    </svg>
  );
}

export const RepoTab = memo(function RepoTab({
  path,
  label,
  active,
  variant = "bar",
}: RepoTabProps) {
  const { t } = useTranslation();
  const router = useRouter();
  const {
    loading,
    favicon,
    hasCustomIcon,
    ahead,
    behind,
    hasUpstream,
    mergeConflictCount,
    cherryConflictCount,
    branch,
  } = useRepoStore(
    useShallow((s) => {
      const sync = s.upstreamSync[path];
      const m = s.mergeState[path];
      const c = s.cherryPickState[path];
      const mc = m?.conflicted_paths?.length ?? 0;
      const cc = c?.conflicted_paths?.length ?? 0;
      return {
        loading: !!s.loading[path],
        favicon: s.customFavicons?.[path] ?? s.favicons[path] ?? null,
        hasCustomIcon: !!s.customFavicons?.[path],
        ahead: sync?.ahead ?? 0,
        behind: sync?.behind ?? 0,
        hasUpstream: !!s.hasUpstream[path],
        mergeConflictCount: mc,
        cherryConflictCount: cc,
        branch: s.repos[path]?.branch ?? null,
      };
    }),
  );
  const [iconBroken, setIconBroken] = useState(false);
  const [langOpen, setLangOpen] = useState(false);
  const [createGroupOpen, setCreateGroupOpen] = useState(false);
  useEffect(() => {
    setIconBroken(false);
  }, [favicon]);
  const showFavicon = !!favicon && !iconBroken;
  const hue = repoAvatarHue(label);
  const avatarBg = `hsl(${hue} 42% 36%)`;
  const isBar = variant === "bar";
  // "labeled" shares the browser-tab look of "bar" but keeps every tab labeled.
  const isTab = isBar || variant === "labeled";
  const isRail = variant === "rail";
  const isList = variant === "list";

  const { attributes, listeners, setNodeRef, transform, isDragging, binder } =
    useLazySortable(path);

  const style = {
    transform,
    WebkitAppRegion: "no-drag",
  } as CSSProperties;

  const conflictCount = Math.max(mergeConflictCount, cherryConflictCount);
  const showConflictBadge = conflictCount > 0;
  const showAhead = hasUpstream && ahead > 0 && !showConflictBadge;
  const showBehind = hasUpstream && behind > 0 && !showConflictBadge;
  const showSyncMini = showConflictBadge || showAhead || showBehind;

  const compact = (isBar && !active) || isRail;
  const syncDot = showConflictBadge
    ? "bg-git-modified"
    : showBehind
      ? "bg-git-removed"
      : showAhead
        ? "bg-git-branch"
        : null;

  const content = (
    <>
      <span
        className={cn(
          "relative flex shrink-0 items-center justify-center font-mono font-bold text-white shadow-[inset_0_-1px_0_rgba(0,0,0,0.12),inset_0_1px_0_rgba(255,255,255,0.18)]",
          isRail
            ? cn(
                "size-9 text-sm transition-[border-radius,opacity] duration-200",
                active
                  ? "rounded-[18px] rounded-tr-md rounded-bl-md"
                  : "rounded-[18px] opacity-85 group-hover:rounded-tr-md group-hover:rounded-bl-md group-hover:opacity-100",
              )
            : "size-[18px] rounded text-[0.5625rem]",
        )}
        style={showFavicon ? undefined : { backgroundColor: avatarBg }}
      >
        {loading ? (
          <SpinIcon icon={Loader2} className={cn("text-white/90", isRail ? "size-4" : "size-3")} />
        ) : showFavicon ? (
          <img
            src={favicon ?? undefined}
            alt=""
            onError={() => setIconBroken(true)}
            className={cn("object-contain", isRail ? "size-9 rounded-[inherit]" : "size-[18px] rounded")}
          />
        ) : (
          repoInitialChar(label)
        )}
        {isRail
          ? syncDot && (
              <span className={cn("absolute -right-1 -bottom-1 size-3 rounded-full ring-[2.5px] ring-sidebar", syncDot)} />
            )
          : compact && showConflictBadge && (
              <span className="absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-git-modified" />
            )}
      </span>

      {!compact && (
        <span
          className={cn(
            "min-w-[3ch] shrink truncate font-semibold",
            isList ? "flex-1 text-[0.8125rem] font-medium" : "max-w-[160px] text-xs",
            active ? "text-foreground" : "text-foreground/85",
          )}
        >
          {label}
        </span>
      )}

      {!compact && showSyncMini && (
        <span className="inline-flex shrink-0 items-center gap-1 font-mono text-[0.625rem] text-muted-foreground">
          {showConflictBadge ? (
            <span className="inline-flex items-center gap-0.5 font-semibold text-git-modified">
              <AlertTriangle className="size-3" aria-hidden />
              {conflictCount}
            </span>
          ) : (
            <span data-repo-sync="" className="inline-flex items-center gap-1">
              {showAhead && (
                <span className="inline-flex items-center gap-px font-semibold text-git-branch">
                  <ArrowUp className="size-3" aria-hidden />
                  {ahead}
                </span>
              )}
              {showBehind && (
                <span className="inline-flex items-center gap-px font-semibold text-git-removed">
                  <ArrowDown className="size-3" aria-hidden />
                  {behind}
                </span>
              )}
            </span>
          )}
        </span>
      )}

      {!compact && (
        <span
          role="button"
          tabIndex={-1}
          aria-label={t("repoTab.closeTabAria")}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            useRepoStore.getState().removeRepo(path);
          }}
          className={cn(
            "ms-auto flex size-5 shrink-0 items-center justify-center rounded-full transition-colors duration-100",
            active && !isList
              ? "text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
              : "text-muted-foreground/70 opacity-0 group-hover:opacity-100 hover:bg-foreground/10 hover:text-foreground",
          )}
        >
          <X className="size-3" />
        </span>
      )}
    </>
  );

  const trigger = (
          <button
            ref={setNodeRef}
            style={style}
            type="button"
            {...onPress((event) => {
              event.preventDefault();
              if (event.detail > 0 && !active) (document.activeElement as HTMLElement | null)?.blur();
              useRepoStore.getState().setActive(path);
              void router.navigate({ to: "/" });
            })}
            onAuxClick={(e) => {
              if (e.button === 1) useRepoStore.getState().removeRepo(path);
            }}
            title={isRail ? undefined : `${label}\n${path}`}
            aria-label={isRail ? label : undefined}
            data-repo-path={path}
            data-active={active || undefined}
            aria-current={active || undefined}
            {...attributes}
            {...listeners}
            className={cn(
              "group relative isolate flex min-w-0 touch-none select-none items-center text-left text-xs font-medium transition-colors duration-150",
              isTab
                ? cn(
                    "h-full self-stretch rounded-t-2xl",
                    isBar
                      ? cn("shrink-0", active ? "max-w-[260px]" : "w-8")
                      : "min-w-[92px] max-w-[200px] shrink",
                  )
                : variant === "flat"
                  ? "h-full max-w-[220px] shrink-0 gap-1.5 self-stretch px-2.5"
                  : isRail
                    ? "size-10 shrink-0 justify-center"
                    : isList
                      ? cn(
                          "h-8 w-full shrink-0 gap-2 rounded-lg px-2",
                          !active && "hover:bg-foreground/[0.05]",
                        )
                      : "h-7 max-w-[240px] shrink-0 gap-1.5 rounded-lg pl-1.5 pr-1.5",
              active ? "text-foreground" : "text-muted-foreground",
              variant === "flat" && !active && "hover:text-foreground",
              isDragging && "z-10 cursor-grabbing opacity-40",
            )}
          >
            {active &&
              (isTab ? (
                <m.span
                  layoutId="repo-tab-bar-indicator"
                  layoutDependency={path}
                  className="absolute inset-0 -z-10"
                  transition={INDICATOR_SPRING}
                  aria-hidden
                >
                  <span className="absolute inset-0 rounded-t-2xl bg-background [box-shadow:-1px_-1px_1px_0.1px_rgba(0,0,0,0.08),1px_-1px_1px_0.1px_rgba(0,0,0,0.08)]" />
                  <TabCornerLeft />
                  <TabCornerRight />
                </m.span>
              ) : variant === "flat" ? (
                <m.span
                  layoutId="repo-tab-flat-indicator"
                  layoutDependency={path}
                  className="absolute inset-x-2 bottom-0 h-0.5 rounded-full bg-foreground"
                  transition={INDICATOR_SPRING}
                  aria-hidden
                />
              ) : isRail ? (
                <m.span
                  layoutId="repo-rail-indicator"
                  layoutDependency={path}
                  className="absolute -left-2.5 top-1/2 h-6 w-1 -translate-y-1/2 rounded-r-full bg-foreground"
                  transition={INDICATOR_SPRING}
                  aria-hidden
                />
              ) : (
                <m.span
                  layoutId={isList ? "repo-list-indicator" : "repo-tab-group-indicator"}
                  layoutDependency={path}
                  className="absolute inset-0 -z-10 rounded-lg border border-border bg-card shadow-[0_1px_0_rgba(0,0,0,0.04),0_1px_2px_rgba(0,0,0,0.06)] dark:shadow-[0_1px_0_rgba(255,255,255,0.04),0_1px_2px_rgba(0,0,0,0.35)]"
                  transition={INDICATOR_SPRING}
                  aria-hidden
                />
              ))}
            {isTab ? (
              <span
                className={cn(
                  "flex h-full w-full min-w-0 items-center rounded-[12px]",
                  compact ? "justify-center px-1" : "gap-1.5 px-2",
                  !active && "group-hover:bg-foreground/10",
                )}
              >
                {content}
              </span>
            ) : (
              content
            )}
          </button>
  );

  const menu = (
      <ContextMenu>
        <ContextMenuTrigger asChild>
          {isRail ? <TooltipTrigger asChild>{trigger}</TooltipTrigger> : trigger}
        </ContextMenuTrigger>
        <ContextMenuContent>
          <ContextMenuItem
            onSelect={() => void useRepoStore.getState().reload(path, true)}
          >
            <RefreshCw className="h-3.5 w-3.5" />
            {t("repoTab.reload")}
            <ContextMenuShortcut>
              {formatForDisplay("F5")} · {formatForDisplay("Mod+R")}
            </ContextMenuShortcut>
          </ContextMenuItem>
          <ContextMenuItem onSelect={() => setLangOpen(true)}>
            <ChartPie className="h-3.5 w-3.5" />
            {t("repoTab.showLanguages")}
          </ContextMenuItem>
          <ContextMenuItem
            onSelect={() => {
              void (async () => {
                const picked = await pickFile({
                  multiple: false,
                  directory: false,
                  title: t("repoTab.setIconTitle"),
                  filters: [
                    {
                      name: t("repoTab.iconFilter"),
                      extensions: ["png", "jpg", "jpeg", "gif", "webp", "svg", "ico"],
                    },
                  ],
                });
                const filePath =
                  typeof picked === "string"
                    ? picked
                    : Array.isArray(picked)
                      ? picked[0]
                      : null;
                if (!filePath) return;
                try {
                  const dataUrl = await invoke<string>("read_image_data_url", {
                    path: filePath,
                  });
                  useRepoStore.getState().setCustomFavicon(path, dataUrl);
                } catch (e) {
                  toastError(String(e));
                }
              })();
            }}
          >
            <ImageIcon className="h-3.5 w-3.5" />
            {t("repoTab.setIcon")}
          </ContextMenuItem>
          {hasCustomIcon && (
            <ContextMenuItem
              onSelect={() => useRepoStore.getState().clearCustomFavicon(path)}
            >
              <RotateCcw className="h-3.5 w-3.5" />
              {t("repoTab.resetIcon")}
            </ContextMenuItem>
          )}
          <RepoTabGroupActions
            path={path}
            onCreateGroup={() => setCreateGroupOpen(true)}
          />
          <RepoWorkspaceMoveActions paths={[path]} />
          <ContextMenuSeparator />
          <ContextMenuItem
            variant="destructive"
            onSelect={() => useRepoStore.getState().removeRepo(path)}
          >
            <X className="h-3.5 w-3.5" />
            {t("repoTab.close")}
          </ContextMenuItem>
        </ContextMenuContent>
      </ContextMenu>
  );

  return (
    <>
      {isRail ? (
        <Tooltip delayDuration={200}>
          {menu}
          <TooltipContent side="right" sideOffset={10}>
            <span className="flex flex-col gap-0.5">
              <span className="font-semibold">{label}</span>
              {(branch || showSyncMini) && (
                <span className="inline-flex items-center gap-1.5 opacity-80">
                  {branch && <span className="font-mono text-[0.6875rem]">{branch}</span>}
                  {showConflictBadge && (
                    <span className="inline-flex items-center gap-0.5"><AlertTriangle className="size-3" aria-hidden />{conflictCount}</span>
                  )}
                  {showAhead && <span className="inline-flex items-center"><ArrowUp className="size-3" aria-hidden />{ahead}</span>}
                  {showBehind && <span className="inline-flex items-center"><ArrowDown className="size-3" aria-hidden />{behind}</span>}
                </span>
              )}
            </span>
          </TooltipContent>
        </Tooltip>
      ) : (
        menu
      )}
      {binder}
      <RepoLanguageStats
        open={langOpen}
        path={path}
        onClose={() => setLangOpen(false)}
      />
      <RepoGroupDialog
        open={createGroupOpen}
        mode="create"
        onSubmit={(name) =>
          useRepoGroupsStore.getState().createGroup(name, [path])
        }
        onClose={() => setCreateGroupOpen(false)}
      />
    </>
  );
});
