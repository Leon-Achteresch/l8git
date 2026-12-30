import { copyText } from "@/lib/copy-text";
import { worktreePathParts } from "@/lib/worktree-display";
import { ListRow } from "@/components/ui/list-row";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { toastError } from "@/lib/error-toast";
import { useRepoStore, type WorktreeEntry } from "@/lib/repo-store";
import { cn } from "@/lib/utils";
import { invoke } from "@tauri-apps/api/core";
import {
  Copy,
  FolderOpen,
  GitBranch,
  GitFork,
  Lock,
  LockOpen,
  Scissors,
  Terminal,
  Trash2,
  Move,
} from "lucide-react";
import { m } from "motion/react";
import { memo, useState } from "react";
import { useTranslation } from "react-i18next";
import { toastGitDone } from "@/lib/git-toast";
import { toast } from "sonner";
import { shallow } from "zustand/shallow";
import { WorktreeStatusBadge } from "./worktree-status-badge";

export const WorktreeCard = memo(function WorktreeCard({
  path,
  entry,
  index,
  animated,
  selected,
  onSelectPath,
  onRequestMove,
  onRequestLock,
}: {
  path: string;
  entry: WorktreeEntry;
  index: number;
  animated: boolean;
  selected: boolean;
  onSelectPath: (path: string | null) => void;
  onRequestMove: (entry: WorktreeEntry) => void;
  onRequestLock: (entry: WorktreeEntry) => void;
}) {
  const { t } = useTranslation();
  const worktreeRemove = useRepoStore((s) => s.worktreeRemove);
  const worktreeUnlock = useRepoStore((s) => s.worktreeUnlock);
  const worktreePrune = useRepoStore((s) => s.worktreePrune);
  const [busy, setBusy] = useState(false);
  const [enters] = useState(animated);

  const { name, parent } = worktreePathParts(entry.path);

  const handleRemove = async () => {
    const ok = window.confirm(
      t("worktree.cardConfirmRemove", { name, path: entry.path }),
    );
    if (!ok) return;
    setBusy(true);
    try {
      await worktreeRemove(path, entry.path, false);
      toast.success(t("worktree.cardToastRemoved"));
    } catch (e) {
      const msg = String(e);
      if (/dirty|modified|changes/i.test(msg)) {
        const force = window.confirm(t("worktree.cardConfirmForceRemove"));
        if (force) {
          try {
            await worktreeRemove(path, entry.path, true);
            toast.success(t("worktree.cardToastRemovedForce"));
          } catch (e2) {
            toastError(String(e2));
          }
        }
      } else {
        toastError(msg);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleUnlock = async () => {
    const ok = window.confirm(t("worktree.cardConfirmUnlock", { name }));
    if (!ok) return;
    setBusy(true);
    try {
      await worktreeUnlock(path, entry.path);
      toast.success(t("worktree.cardToastUnlocked"));
    } catch (e) {
      toastError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const handlePrune = async () => {
    setBusy(true);
    try {
      const out = await worktreePrune(path);
      toastGitDone(t("worktree.cardPrunedFallback"), out);
    } catch (e) {
      toastError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const row = (
    <ListRow
      variant="accent"
      active={selected}
      aria-pressed={selected}
      data-worktree-path={entry.path}
      onClick={() => onSelectPath(selected ? null : entry.path)}
      disabled={busy}
      className={cn(
        "group relative block overflow-hidden rounded-xl border",
        "px-3.5 py-3",
        selected
          ? "border-primary/30 bg-primary/8 shadow-sm ring-1 ring-primary/20"
          : "border-border/60 bg-card shadow-xs hover:border-border hover:shadow-sm",
        entry.is_locked && !selected && "border-l-2 border-l-git-modified/60",
        entry.is_prunable && !selected && "opacity-70",
        entry.is_main &&
          !selected &&
          "bg-git-branch/5 ring-1 ring-git-branch/15",
      )}
    >
      <div className="flex items-start gap-3">
        <div
          className={cn(
            "mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg",
            entry.is_main
              ? "bg-primary/12 text-primary"
              : "bg-muted/70 text-git-branch",
          )}
        >
          <GitFork className="h-4 w-4" />
        </div>

        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="truncate font-semibold text-foreground/90 text-sm">
              {name}
            </span>
            <WorktreeStatusBadge entry={entry} />
          </div>

          {parent && (
            <p className="mt-0.5 truncate text-[0.6875rem] text-muted-foreground/60">
              {parent}
            </p>
          )}

          <div className="mt-1.5 flex flex-wrap items-center gap-2.5">
            {entry.branch ? (
              <span className="flex items-center gap-1 text-[0.6875rem] font-medium text-git-branch">
                <GitBranch className="h-3 w-3" />
                {entry.branch}
              </span>
            ) : (
              <span className="text-[0.6875rem] italic text-muted-foreground/60">
                {t(entry.is_bare ? "worktree.bareRepository" : "worktree.detachedHead")}
              </span>
            )}
            {entry.head && (
              <span className="font-mono text-[0.625rem] text-muted-foreground/50" title={entry.head_oid ?? entry.head}>
                {entry.head.slice(0, 7)}
              </span>
            )}
          </div>
        </div>
      </div>
    </ListRow>
  );

  const card = (
    <ContextMenu deferMount>
      <ContextMenuTrigger asChild><div>{row}</div></ContextMenuTrigger>
      <ContextMenuContent className="w-52">
        <ContextMenuItem
          onSelect={() => void invoke("reveal_repo_folder", { path: entry.path }).catch(e => toastError(String(e)))}
        >
          <FolderOpen className="h-3.5 w-3.5" />
          {t("worktree.openFolder")}
        </ContextMenuItem>
        <ContextMenuItem
          onSelect={() =>
            void invoke("open_repo_terminal", {
              path: entry.path,
              useGitBash: false,
            }).catch(e => toastError(String(e)))
          }
        >
          <Terminal className="h-3.5 w-3.5" />
          {t("worktree.openTerminal")}
        </ContextMenuItem>
        <ContextMenuItem
          onSelect={() => void copyText(entry.path, t("worktree.cardPathCopied"), t("crash.copyFailed"))}
        >
          <Copy className="h-3.5 w-3.5" />
          {t("worktree.cardCopyPath")}
        </ContextMenuItem>

        {!entry.is_main && (
          <>
            <ContextMenuSeparator />
            {!entry.is_locked && (
              <ContextMenuItem onSelect={() => onRequestMove(entry)}>
                <Move className="h-3.5 w-3.5" />
                {t("worktree.cardMoveEllipsis")}
              </ContextMenuItem>
            )}
            {entry.is_locked ? (
              <ContextMenuItem onSelect={() => void handleUnlock()}>
                <LockOpen className="h-3.5 w-3.5" />
                {t("worktree.cardUnlock")}
              </ContextMenuItem>
            ) : (
              <ContextMenuItem onSelect={() => onRequestLock(entry)}>
                <Lock className="h-3.5 w-3.5" />
                {t("worktree.cardLockEllipsis")}
              </ContextMenuItem>
            )}
            {entry.is_prunable && (
              <ContextMenuItem onSelect={() => void handlePrune()}>
                <Scissors className="h-3.5 w-3.5" />
                {t("worktree.cardPrune")}
              </ContextMenuItem>
            )}
            <ContextMenuSeparator />
            <ContextMenuItem
              variant="destructive"
              disabled={busy}
              onSelect={() => void handleRemove()}
            >
              <Trash2 className="h-3.5 w-3.5" />
              {t("worktree.remove")}
            </ContextMenuItem>
          </>
        )}
      </ContextMenuContent>
    </ContextMenu>
  );

  if (!enters) return <div>{card}</div>;
  return (
    <m.div
      initial={{ opacity: 0, y: 16, filter: "blur(8px)" }}
      animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
      transition={{
        type: "spring",
        stiffness: 300,
        damping: 28,
        mass: 0.8,
        delay: Math.min(index, 5) * 0.04,
        filter: { duration: 0.2 },
      }}
    >
      {card}
    </m.div>
  );
}, (previous, next) =>
  previous.path === next.path &&
  previous.selected === next.selected &&
  previous.onSelectPath === next.onSelectPath &&
  previous.onRequestMove === next.onRequestMove &&
  previous.onRequestLock === next.onRequestLock &&
  shallow(previous.entry, next.entry));
