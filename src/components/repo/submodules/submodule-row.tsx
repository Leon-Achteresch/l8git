import { ListRow } from "@/components/ui/list-row";
import {
  ContextMenu,
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu";
import { toastError } from "@/lib/error-toast";
import { useRepoStore, type SubmoduleEntry } from "@/lib/repo-store";
import { cn } from "@/lib/utils";
import { Download, ExternalLink, FolderGit2, RefreshCw, Trash2 } from "lucide-react";
import { memo, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { shallow } from "zustand/shallow";
import { SubmoduleStatusBadge } from "./submodule-status-badge";

export const SubmoduleRow = memo(function SubmoduleRow({
  path,
  entry,
  selected,
  onSelect,
}: {
  path: string;
  entry: SubmoduleEntry;
  selected: boolean;
  onSelect: (path: string) => void;
}) {
  const { t } = useTranslation();
  const submoduleInit = useRepoStore((s) => s.submoduleInit);
  const submoduleUpdate = useRepoStore((s) => s.submoduleUpdate);
  const submoduleSync = useRepoStore((s) => s.submoduleSync);
  const submoduleDeinit = useRepoStore((s) => s.submoduleDeinit);
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<string>, successMsg?: string) => {
    setBusy(true);
    try {
      const out = await fn();
      toast.success(successMsg ?? (out || t("submodule.rowToastDefault")));
    } catch (e) {
      toastError(String(e));
    } finally {
      setBusy(false);
    }
  };

  const shortName = entry.path.split("/").pop() ?? entry.path;
  const parentPath = entry.path.includes("/")
    ? entry.path.slice(0, entry.path.lastIndexOf("/"))
    : null;

  const shortPinned = entry.commit ? entry.commit.slice(0, 7) : "—";
  const shortRemote = entry.remote_commit ?? "—";

  const row = (
    <ListRow
      variant="accent"
      active={selected}
      onClick={() => onSelect(entry.path)}
      className="grid cursor-pointer grid-cols-[2fr_1fr_1fr_1fr_auto] gap-0 rounded-none px-0 py-0"
      style={{ minHeight: 48 }}
    >
      {/* SUBMODUL */}
      <div className="flex min-w-0 items-center gap-2 px-3 py-2.5">
        <FolderGit2
          className={cn(
            "h-4 w-4 shrink-0",
            selected ? "text-primary" : "text-muted-foreground/60",
          )}
        />
        <div className="min-w-0">
          <p className="truncate text-[0.8125rem] font-medium leading-tight">
            {shortName}
          </p>
          {parentPath && (
            <p className="truncate text-[0.625rem] text-muted-foreground/60 leading-tight">
              {parentPath}
            </p>
          )}
        </div>
      </div>

      {/* BRANCH */}
      <div className="px-2 py-2.5">
        {entry.branch ? (
          <span className="inline-flex items-center rounded bg-muted px-1.5 py-0.5 font-mono text-[0.625rem] text-muted-foreground">
            {entry.branch}
          </span>
        ) : (
          <span className="text-[0.6875rem] text-muted-foreground/40">—</span>
        )}
      </div>

      {/* PINNED */}
      <div className="px-2 py-2.5">
        <span className="font-mono text-[0.6875rem] text-muted-foreground">
          {shortPinned}
        </span>
      </div>

      {/* REMOTE */}
      <div className="flex items-center gap-1 px-2 py-2.5">
        <span className="font-mono text-[0.6875rem] text-muted-foreground">
          {shortRemote}
        </span>
        {entry.behind_count != null && entry.behind_count > 0 && (
          <span className="text-[0.625rem] font-medium text-git-removed">
            ↓{entry.behind_count}
          </span>
        )}
      </div>

      {/* STATUS */}
      <div className="px-3 py-2.5">
        <SubmoduleStatusBadge entry={entry} />
      </div>
    </ListRow>
  );

  return (
    <ContextMenu deferMount>
      <ContextMenuTrigger asChild>{row}</ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem
          disabled={busy}
          onSelect={() =>
            void run(
              () => submoduleInit(path, entry.path),
              t("submodule.rowToastInit"),
            )
          }
        >
          {t("submodule.rowMenuInit")}
        </ContextMenuItem>
        <ContextMenuItem
          disabled={busy}
          onSelect={() =>
            void run(
              () =>
                submoduleUpdate(
                  path,
                  entry.path,
                  entry.status === "uninitialized",
                  false,
                ),
              t("submodule.rowToastUpdate"),
            )
          }
        >
          <Download className="h-3.5 w-3.5" />
          {t("submodule.rowMenuUpdate")}
        </ContextMenuItem>
        <ContextMenuItem
          disabled={busy}
          onSelect={() =>
            void run(
              () => submoduleUpdate(path, entry.path, true, true),
              t("submodule.rowToastUpdateRecursive"),
            )
          }
        >
          <Download className="h-3.5 w-3.5" />
          {t("submodule.rowMenuUpdateRecursive")}
        </ContextMenuItem>
        <ContextMenuItem
          disabled={busy}
          onSelect={() =>
            void run(
              () => submoduleSync(path, entry.path),
              t("submodule.rowToastSyncUrl"),
            )
          }
        >
          <RefreshCw className="h-3.5 w-3.5" />
          {t("submodule.rowMenuSyncUrl")}
        </ContextMenuItem>
        {entry.url && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem
              onSelect={() => {
                navigator.clipboard.writeText(entry.url).catch(() => {});
                toast.success(t("submodule.rowToastUrlCopied"));
              }}
            >
              <ExternalLink className="h-3.5 w-3.5" />
              {t("submodule.rowMenuCopyUrl")}
            </ContextMenuItem>
          </>
        )}
        <ContextMenuSeparator />
        <ContextMenuItem
          variant="destructive"
          disabled={busy}
          onSelect={() => {
            const ok = window.confirm(t("submodule.confirmDeinit", { path: entry.path }));
            if (!ok) return;
            void run(
              () => submoduleDeinit(path, entry.path, false),
              t("submodule.rowToastDeinit"),
            );
          }}
        >
          <Trash2 className="h-3.5 w-3.5" />
          {t("submodule.rowMenuDeinit")}
        </ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  );
}, (previous, next) =>
  previous.path === next.path &&
  previous.selected === next.selected &&
  previous.onSelect === next.onSelect &&
  shallow(previous.entry, next.entry));
