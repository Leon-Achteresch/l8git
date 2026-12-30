import { useRouter } from "@tanstack/react-router";
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  ChevronsUpDown,
  Download,
  FolderGit2,
  FolderPlus,
  LayoutGrid,
  Loader2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";
import { useShallow } from "zustand/react/shallow";

import { SpinIcon } from "@/components/motion/kit";
import { deferredDialog } from "@/components/ui/deferred-dialog";
import { RepoTabPicker } from "@/components/repo/tabs/repo-tab-picker";
import { useRepoForest } from "@/components/repo/tabs/use-repo-forest";
import { repoAvatarHue, repoInitialChar } from "@/lib/repo-avatar";
import { useRepoActions } from "@/lib/repo-actions";
import { repoLabel, useRepoStore } from "@/lib/repo-store";
import { usePickRepo } from "@/lib/use-pick-repo";
import { cn } from "@/lib/utils";
import { useWorkspaceStore } from "@/lib/workspace-store";

const RepoExposeOverlay = deferredDialog<{ open: boolean; onClose: () => void }>(() => import("./repo-expose-overlay").then((m) => m.RepoExposeOverlay));

const useRecentRepoStore = create<{ recent: string[]; touch: (path: string) => void }>()(
  persist(
    (set) => ({
      recent: [],
      touch: (path) =>
        set((s) => ({ recent: [path, ...s.recent.filter((p) => p !== path)].slice(0, 12) })),
    }),
    { name: "l8git-recent-repos", storage: createJSONStorage(() => localStorage) },
  ),
);

/** Records the active repo in the most-recently-used list. Mount once. */
export function useTrackRecentRepos() {
  const activePath = useRepoStore((s) => s.activePath);
  useEffect(() => {
    if (activePath) useRecentRepoStore.getState().touch(activePath);
  }, [activePath]);
}

export function useOpenRepo() {
  const router = useRouter();
  return (path: string) => {
    useRepoStore.getState().setActive(path);
    void router.navigate({ to: "/" });
  };
}

export function useRepoSummary(path: string) {
  return useRepoStore(
    useShallow((s) => {
      const sync = s.upstreamSync[path];
      const upstream = !!s.hasUpstream[path];
      const conflicts = Math.max(
        s.mergeState[path]?.conflicted_paths?.length ?? 0,
        s.cherryPickState[path]?.conflicted_paths?.length ?? 0,
      );
      return {
        favicon: s.customFavicons?.[path] ?? s.favicons[path] ?? null,
        loading: !!s.loading[path],
        branch: s.repos[path]?.branch ?? null,
        lastSubject: s.repos[path]?.commits?.[0]?.subject ?? null,
        ahead: upstream && !conflicts ? (sync?.ahead ?? 0) : 0,
        behind: upstream && !conflicts ? (sync?.behind ?? 0) : 0,
        conflicts,
      };
    }),
  );
}

export function RepoAvatar({ path, className }: { path: string; className?: string }) {
  const label = repoLabel(path);
  const { favicon, loading } = useRepoSummary(path);
  const [broken, setBroken] = useState(false);
  useEffect(() => setBroken(false), [favicon]);
  const showFavicon = !!favicon && !broken;
  return (
    <span
      aria-hidden
      className={cn(
        "relative flex size-[18px] shrink-0 items-center justify-center overflow-hidden rounded font-mono text-[0.5625rem] font-bold text-white shadow-[inset_0_-1px_0_rgba(0,0,0,0.12),inset_0_1px_0_rgba(255,255,255,0.18)]",
        className,
      )}
      style={showFavicon ? undefined : { backgroundColor: `hsl(${repoAvatarHue(label)} 42% 36%)` }}
    >
      {loading ? (
        <SpinIcon icon={Loader2} className="size-3 text-white/90" />
      ) : showFavicon ? (
        <img src={favicon ?? undefined} alt="" onError={() => setBroken(true)} className="size-full object-contain" />
      ) : (
        repoInitialChar(label)
      )}
    </span>
  );
}

export function RepoSyncBadges({ path, className }: { path: string; className?: string }) {
  const { ahead, behind, conflicts } = useRepoSummary(path);
  if (!ahead && !behind && !conflicts) return null;
  return (
    <span className={cn("inline-flex shrink-0 items-center gap-1 font-mono text-[0.625rem] font-semibold", className)}>
      {conflicts > 0 && (
        <span className="inline-flex items-center gap-0.5 text-git-modified">
          <AlertTriangle className="size-3" aria-hidden />
          {conflicts}
        </span>
      )}
      {ahead > 0 && (
        <span className="inline-flex items-center gap-px text-git-branch">
          <ArrowUp className="size-3" aria-hidden />
          {ahead}
        </span>
      )}
      {behind > 0 && (
        <span className="inline-flex items-center gap-px text-git-removed">
          <ArrowDown className="size-3" aria-hidden />
          {behind}
        </span>
      )}
    </span>
  );
}

/** Name of the active repo, used as page title in layouts without repo tabs. */
export function ActiveRepoTitle() {
  const activePath = useRepoStore((s) => s.activePath);
  if (!activePath) return null;
  return (
    <span className="flex min-w-0 items-center gap-2">
      <RepoAvatar path={activePath} />
      <span className="truncate text-sm font-semibold tracking-tight">{repoLabel(activePath)}</span>
      <RepoSyncBadges path={activePath} />
    </span>
  );
}

export function ActiveWorkspaceName() {
  const { t } = useTranslation();
  const name = useWorkspaceStore(
    (s) => (s.workspaces.find((w) => w.id === s.activeWorkspaceId) ?? s.workspaces[0])?.name ?? "",
  );
  const { pickerPaths } = useRepoForest();
  return (
    <span className="flex min-w-0 flex-col leading-tight">
      <span className="truncate text-[0.8125rem] font-semibold">{name}</span>
      <span className="truncate text-[0.6875rem] text-muted-foreground">
        {t("shellLayout.repoCount", { count: pickerPaths.length })}
      </span>
    </span>
  );
}

function RepoAddActions({ onDone }: { onDone: () => void }) {
  const { t } = useTranslation();
  const pickRepo = usePickRepo();
  const openDialog = useRepoActions((s) => s.openDialog);
  const actions = [
    { icon: FolderGit2, label: t("addRepo.openLocal"), run: () => void pickRepo() },
    { icon: FolderPlus, label: t("addRepo.createEmpty"), run: () => openDialog("init") },
    { icon: Download, label: t("addRepo.clone"), run: () => openDialog("clone") },
  ];
  return (
    <div className="border-t border-border/60 p-1">
      {actions.map(({ icon: Icon, label, run }) => (
        <button
          key={label}
          type="button"
          onClick={() => {
            onDone();
            run();
          }}
          className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-[0.8125rem] outline-none hover:bg-foreground/[0.04] focus-visible:bg-foreground/[0.06]"
        >
          <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
          {label}
        </button>
      ))}
    </div>
  );
}

/** Breadcrumb segment that opens the searchable repo picker. */
export function RepoSwitcher({ addActions = false, syncBadges = true }: { addActions?: boolean; syncBadges?: boolean } = {}) {
  const { t } = useTranslation();
  const activePath = useRepoStore((s) => s.activePath);
  const { pickerPaths } = useRepoForest();
  const label = t("repoTabPicker.openAria");
  return (
    <RepoTabPicker
      paths={pickerPaths}
      activePath={activePath}
      align="start"
      footer={addActions ? (close) => <RepoAddActions onDone={close} /> : undefined}
      trigger={
        <button
          type="button"
          title={label}
          aria-label={activePath ? `${repoLabel(activePath)}, ${label}` : label}
          className="inline-flex h-8 min-w-0 shrink items-center gap-2 rounded-lg px-2 text-[0.8125rem] font-semibold leading-4 transition-colors hover:bg-foreground/[0.06] data-[state=open]:bg-foreground/[0.08]"
        >
          {activePath ? (
            <>
              <RepoAvatar path={activePath} className="size-5 rounded-md" />
              <span className="truncate">{repoLabel(activePath)}</span>
              {syncBadges && <RepoSyncBadges path={activePath} />}
            </>
          ) : (
            <span className="text-muted-foreground">{t("shellLayout.noRepo")}</span>
          )}
          <ChevronsUpDown className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        </button>
      }
    />
  );
}

export function BreadcrumbSlash() {
  return (
    <span aria-hidden className="shrink-0 select-none text-lg font-light text-foreground/20">
      /
    </span>
  );
}

/** Active repo pill plus the most recently used repos of the workspace. */
export function RecentRepoPills({ limit = 3 }: { limit?: number }) {
  const activePath = useRepoStore((s) => s.activePath);
  const recent = useRecentRepoStore((s) => s.recent);
  const { pickerPaths } = useRepoForest();
  const open = useOpenRepo();
  const others = useMemo(() => {
    const ranked = recent.filter((p) => p !== activePath && pickerPaths.includes(p));
    const rest = pickerPaths.filter((p) => p !== activePath && !ranked.includes(p));
    return [...ranked, ...rest].slice(0, limit);
  }, [recent, pickerPaths, activePath, limit]);
  return (
    <div className="flex min-w-0 items-center gap-1">
      {activePath && (
        <span className="flex h-8 min-w-0 shrink-0 items-center gap-2 rounded-xl bg-card px-2 shadow-xs ring-1 ring-border">
          <RepoAvatar path={activePath} className="size-5 rounded-md" />
          <span className="max-w-[160px] truncate text-[0.8125rem] font-semibold">{repoLabel(activePath)}</span>
          <RepoSyncBadges path={activePath} />
        </span>
      )}
      {others.map((path) => (
        <button
          key={path}
          type="button"
          onClick={() => open(path)}
          title={path}
          className="flex h-7 min-w-0 shrink items-center gap-1.5 rounded-lg px-1.5 text-xs font-medium text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground"
        >
          <RepoAvatar path={path} />
          <span className="max-w-[120px] truncate">{repoLabel(path)}</span>
          <RepoSyncBadges path={path} />
        </button>
      ))}
    </div>
  );
}

/** Full-window overview of all repos of the workspace, grouped like the tab strip. */
export function RepoExposeButton() {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const { pickerPaths } = useRepoForest();
  const close = useCallback(() => setOpen(false), []);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        aria-label={t("shellLayout.exposeOpen")}
        title={t("shellLayout.exposeOpen")}
        className={cn(
          "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-lg px-2 text-xs font-medium text-muted-foreground transition-colors hover:bg-foreground/[0.06] hover:text-foreground",
          open && "bg-muted text-foreground",
        )}
      >
        <LayoutGrid className="size-3.5" aria-hidden />
        <span className="tabular-nums">{t("shellLayout.exposeAll", { count: pickerPaths.length })}</span>
      </button>
      <RepoExposeOverlay open={open} onClose={close} />
    </>
  );
}
