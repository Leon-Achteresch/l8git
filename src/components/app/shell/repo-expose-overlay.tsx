import { Search, X } from "lucide-react";
import { AnimatePresence, m } from "motion/react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { OverlayPortal } from "@/components/ui/overlay-portal";
import { useRepoForest } from "@/components/repo/tabs/use-repo-forest";
import { groupRepoPaths } from "@/lib/repo-groups-store";
import { repoLabel, useRepoStore } from "@/lib/repo-store";
import { cn } from "@/lib/utils";

import { RepoAvatar, RepoSyncBadges, useOpenRepo, useRepoSummary } from "./shell-repo-parts";

function ExposeCard({ path, active, onPick }: { path: string; active: boolean; onPick: () => void }) {
  const { branch, lastSubject } = useRepoSummary(path);
  return (
    <button
      type="button"
      onClick={onPick}
      title={path}
      className={cn(
        "flex min-w-0 flex-col gap-2 rounded-2xl bg-card p-3.5 text-left shadow-[var(--ag-shadow-raise)] ring-1 transition-[box-shadow,transform] duration-150 hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
        active ? "ring-2 ring-foreground" : "ring-border hover:ring-foreground/25",
      )}
    >
      <span className="flex min-w-0 items-center gap-2.5">
        <RepoAvatar path={path} className="size-8 rounded-[10px] text-xs" />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[0.8125rem] font-semibold">{repoLabel(path)}</span>
          {branch && <span className="truncate font-mono text-[0.6875rem] text-muted-foreground">{branch}</span>}
        </span>
        <RepoSyncBadges path={path} />
      </span>
      <span className="truncate text-xs text-muted-foreground">{lastSubject ?? " "}</span>
    </button>
  );
}

export function RepoExposeOverlay({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const activePath = useRepoStore((s) => s.activePath);
  const { filteredForest } = useRepoForest();
  const openRepo = useOpenRepo();

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, onClose]);

  const sections = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    const match = (p: string) =>
      !needle || repoLabel(p).toLocaleLowerCase().includes(needle) || p.toLocaleLowerCase().includes(needle);
    const loose = filteredForest.flatMap((n) => (n.type === "repo" ? [n.path] : []));
    const out = [{ id: "_repos", name: t("shellLayout.exposeRepos"), paths: loose.filter(match) }];
    for (const node of filteredForest) {
      if (node.type === "group") out.push({ id: node.id, name: node.name, paths: groupRepoPaths(node).filter(match) });
    }
    return out.filter((s) => s.paths.length > 0);
  }, [filteredForest, query, t]);

  const close = () => {
    onClose();
    setQuery("");
  };

  return (
    <OverlayPortal>
      <AnimatePresence>
        {open && (
          <m.div
            key="expose"
            role="dialog"
            aria-modal="true"
            aria-label={t("shellLayout.exposeOpen")}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.16 }}
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) close();
            }}
            className="fixed inset-x-0 bottom-0 top-12 z-[70] overflow-y-auto bg-background/85 px-10 py-6 backdrop-blur-md"
          >
            <m.div
              initial={{ y: 8, scale: 0.99 }}
              animate={{ y: 0, scale: 1 }}
              transition={{ type: "spring", stiffness: 420, damping: 34 }}
              className="mx-auto flex max-w-6xl flex-col gap-5"
            >
              <div className="flex items-center gap-2">
                <label className="flex h-9 w-full max-w-sm items-center gap-2 rounded-xl bg-card px-3 shadow-xs ring-1 ring-border">
                  <Search className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                  <input
                    autoFocus
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    placeholder={t("repoTabPicker.searchPlaceholder")}
                    className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground/60"
                  />
                </label>
                <div className="flex-1" />
                <button
                  type="button"
                  onClick={close}
                  aria-label={t("common.close")}
                  className="flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground"
                >
                  <X className="size-4" />
                </button>
              </div>
              {sections.length === 0 && (
                <p className="py-10 text-center text-sm text-muted-foreground">{t("repoTabPicker.empty")}</p>
              )}
              {sections.map((section) => (
                <section key={section.id} className="flex flex-col gap-2.5">
                  <h3 className="text-[0.6875rem] font-semibold uppercase tracking-wide text-muted-foreground">
                    {section.name}
                  </h3>
                  <div className="grid grid-cols-[repeat(auto-fill,minmax(240px,1fr))] gap-3">
                    {section.paths.map((path) => (
                      <ExposeCard
                        key={path}
                        path={path}
                        active={path === activePath}
                        onPick={() => {
                          openRepo(path);
                          close();
                        }}
                      />
                    ))}
                  </div>
                </section>
              ))}
            </m.div>
          </m.div>
        )}
      </AnimatePresence>
    </OverlayPortal>
  );
}
