import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { toastError } from "@/lib/error-toast";
import { useRepoStore, type SubmoduleEntry } from "@/lib/repo-store";
import { cn } from "@/lib/utils";
import {
  Download,
  Filter,
  FolderGit2,
  Loader2,
  Plus,
  RefreshCw,
} from "lucide-react";
import { useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { toastGitDone } from "@/lib/git-toast";
import { ListHeader } from "@/components/repo/list-header";
import { SubmoduleDetail } from "./submodule-detail";
import { SubmoduleRow } from "./submodule-row";
import { getDisplayStatus } from "./submodule-status-badge";
import { SpinIcon, StaggerItem } from "@/components/motion/kit";
import { WorkflowHelpLink } from '@/components/help/workflow-help-link';

const EMPTY: SubmoduleEntry[] = [];

export function SubmoduleList({
  path,
  onOpenAdd,
}: {
  path: string;
  onOpenAdd: () => void;
}) {
  const { t } = useTranslation();
  const submodules = useRepoStore((s) => s.submodules[path] ?? EMPTY);
  const loading = useRepoStore((s) => !!s.submodulesLoading[path]);
  const reloadSubmodules = useRepoStore((s) => s.reloadSubmodules);
  const submoduleUpdate = useRepoStore((s) => s.submoduleUpdate);
  const submoduleSync = useRepoStore((s) => s.submoduleSync);
  const [selected, setSelected] = useState<string | null>(null);
  const [bulkBusy, setBulkBusy] = useState(false);
  const [showProblems, setShowProblems] = useState(false);
  const toggle = useCallback(
    (entryPath: string) => setSelected((p) => (p === entryPath ? null : entryPath)),
    [],
  );

  const selectedEntry = submodules.find((m) => m.path === selected) ?? null;

  const behindTotal = submodules.reduce(
    (s, m) => s + (m.behind_count ?? 0),
    0,
  );
  const localModifiedCount = submodules.filter(
    (m) => getDisplayStatus(m) === "local_modified",
  ).length;
  const detachedCount = submodules.filter(
    (m) => getDisplayStatus(m) === "detached",
  ).length;
  const problemCount = submodules.filter((m) => {
    const ds = getDisplayStatus(m);
    return (
      ds === "behind" ||
      ds === "local_modified" ||
      ds === "detached" ||
      ds === "conflict"
    );
  }).length;

  const summary = [
    String(submodules.length),
    behindTotal > 0 && `${t("submodule.statBehindLabel")}: ${behindTotal}`,
    localModifiedCount > 0 && `${t("submodule.statLocalModifiedLabel")}: ${localModifiedCount}`,
    detachedCount > 0 && `${t("submodule.statDetachedLabel")}: ${detachedCount}`,
  ].filter(Boolean).join(" · ");

  const displayList = showProblems
    ? submodules.filter((m) => {
        const ds = getDisplayStatus(m);
        return (
          ds === "behind" ||
          ds === "local_modified" ||
          ds === "detached" ||
          ds === "conflict"
        );
      })
    : submodules;

  const bulkRun = async (fn: () => Promise<string>, msg: string) => {
    setBulkBusy(true);
    try {
      const out = await fn();
      toastGitDone(msg, out);
    } catch (e) {
      toastError(String(e));
    } finally {
      setBulkBusy(false);
    }
  };

  const handlePull = (entry: SubmoduleEntry) => {
    void bulkRun(
      () =>
        submoduleUpdate(
          path,
          entry.path,
          entry.status === "uninitialized",
          false,
        ),
      t("submodule.toastUpdatedOne", { name: entry.name }),
    );
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <ListHeader title={t("submodule.statSubmodulesLabel")} detail={summary}>
        <WorkflowHelpLink guideId="submodule-work" />
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="gap-1.5 text-[0.6875rem]"
            disabled={bulkBusy || submodules.length === 0}
            onClick={() =>
              void bulkRun(
                () => submoduleUpdate(path, undefined, true, false),
                t("submodule.toastAllUpdated"),
              )
            }
          >
            <Download className="h-3.5 w-3.5" />
            {t("submodule.listInitUpdate")}
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            className="gap-1.5 text-[0.6875rem]"
            disabled={bulkBusy || submodules.length === 0}
            onClick={() =>
              void bulkRun(
                () => submoduleSync(path),
                t("submodule.toastUrlsSynced"),
              )
            }
          >
            <SpinIcon icon={RefreshCw} active={bulkBusy} className="h-3.5 w-3.5" />
            {t("submodule.listSyncUrls")}
          </Button>
          {behindTotal > 0 && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className="gap-1.5 text-[0.6875rem] text-git-removed hover:text-git-removed"
              disabled={bulkBusy}
              onClick={() =>
                void bulkRun(
                  () => submoduleUpdate(path, undefined, true, false),
                  t("submodule.toastAllPulled"),
                )
              }
            >
              <Download className="h-3.5 w-3.5" />
              {t("submodule.listPullAll")}
              <span className="rounded-full bg-git-removed/15 px-1.5 py-0.5 text-[0.5625rem] font-bold text-git-removed">
                {behindTotal}
              </span>
            </Button>
          )}
        </div>
        <div className="flex items-center gap-1">
          {problemCount > 0 && (
            <Button
              type="button"
              variant={showProblems ? "secondary" : "ghost"}
              size="xs"
              className="gap-1 text-[0.6875rem]"
              onClick={() => setShowProblems((v) => !v)}
            >
              <Filter className="h-3 w-3" />
              {t("submodule.listProblemsWith", { count: problemCount })}
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
                        onClick={() => onOpenAdd()}
            aria-label={t("submodule.addAria")}
          >
            <Plus className="h-3.5 w-3.5" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
                        disabled={loading}
            onClick={() => void reloadSubmodules(path)}
            aria-label={t("submodule.reloadAria")}
          >
            <SpinIcon icon={RefreshCw} active={loading} className="h-3.5 w-3.5" />
          </Button>
        </div>
      </ListHeader>

      <div className="flex min-h-0 flex-1">
        <div
          className={cn(
            "flex min-h-0 flex-col border-border/50",
            selectedEntry ? "w-[45%] min-w-[220px] border-r" : "flex-1",
          )}
        >
          {submodules.length > 0 && (
            <div className="grid shrink-0 grid-cols-[2fr_1fr_1fr_1fr_auto] border-b border-border/40 bg-muted/30 px-0 text-[0.625rem] font-semibold uppercase tracking-wider text-muted-foreground">
              <div className="px-3 py-1.5">{t("submodule.colSubmodule")}</div>
              <div className="px-2 py-1.5">{t("submodule.colBranch")}</div>
              <div className="px-2 py-1.5">{t("submodule.colPinned")}</div>
              <div className="px-2 py-1.5">{t("submodule.colRemote")}</div>
              <div className="px-3 py-1.5">{t("submodule.colStatus")}</div>
            </div>
          )}

          <ScrollArea className="min-h-0 flex-1">
            {loading && submodules.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 py-16 text-muted-foreground">
                <SpinIcon icon={Loader2} className="h-8 w-8 opacity-40" />
                <span className="text-sm font-medium">{t("submodule.loading")}</span>
              </div>
            ) : submodules.length === 0 ? (
              <div className="flex flex-col items-center justify-center gap-2 py-16 text-center text-muted-foreground">
                <FolderGit2 className="h-10 w-10 opacity-20" />
                <span className="text-sm font-medium">{t("submodule.none")}</span>
                <span className="max-w-[220px] text-xs opacity-80">
                  {t("submodule.emptyHint")}
                </span>
              </div>
            ) : (
              <div className="divide-y divide-border/30">
                {displayList.map((m, i) => (
                  <StaggerItem key={m.path} index={i}>
                  <SubmoduleRow
                    path={path}
                    entry={m}
                    selected={selected === m.path}
                    onSelect={toggle}
                  />
                  </StaggerItem>
                ))}
              </div>
            )}
          </ScrollArea>
        </div>

        {selectedEntry && (
          <div className="min-h-0 flex-1">
            <SubmoduleDetail
              key={selectedEntry.path}
              repoPath={path}
              entry={selectedEntry}
              onPull={() => handlePull(selectedEntry)}
            />
          </div>
        )}
      </div>
    </div>
  );
}
