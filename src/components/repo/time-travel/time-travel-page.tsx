import { AppHeader } from "@/components/app/app-header";
import { saveBytes } from "@/components/repo/github-ci/ci-shared";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Progress } from "@/components/ui/progress";
import { SpinIcon } from "@/components/motion/kit";
import { errorMessage, isTimeTravelCanceled, loadTimeTravel } from "@/lib/time-travel/load";
import type { TravelHistory } from "@/lib/time-travel/model";
import type { ColorMode, SceneTheme } from "@/lib/time-travel/scene";
import { VIDEO_TOO_LARGE, recordVideo, videoFormat } from "@/lib/time-travel/video";
import { formatDate } from "@/lib/format";
import { toastError } from "@/lib/error-toast";
import { repoLabel, useRepoStore } from "@/lib/repo-store";
import { router } from "@/lib/router";
import { useUiStore } from "@/lib/ui-store";
import { History, Loader2, Telescope, Video, X } from "lucide-react";
import { useReducedMotionConfig } from "motion/react";
import { Suspense, lazy, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { toast } from "sonner";
import { TimeTravelPlayer } from "./time-travel-player";

const CommitInspectDetail = lazy(() => import("@/components/repo/commit/commit-inspect-detail").then((module) => ({ default: module.CommitInspectDetail })));

type LoadState = { kind: "loading"; commits: number } | { kind: "ready"; history: TravelHistory } | { kind: "canceled" } | { kind: "error"; message: string };

export function TimeTravelPage({ path, onClose }: { path: string; onClose: () => void }) {
  const { t } = useTranslation();
  const reduced = useReducedMotionConfig() ?? false;
  const [state, setState] = useState<LoadState>({ kind: "loading", commits: 0 });
  const [attempt, setAttempt] = useState(0);
  const [inspect, setInspect] = useState<string | null>(null);
  const [exportShare, setExportShare] = useState<number | null>(null);
  const cancelLoad = useRef<() => void>(() => {});
  const exporting = useRef<AbortController | null>(null);
  const page = useRef<HTMLElement>(null);
  const requestCommitHistoryFocus = useUiStore((s) => s.requestCommitHistoryFocus);
  const setSidebarTab = useUiStore((s) => s.setSidebarTab);
  const inspectLoaded = useRepoStore((s) => !!inspect && !!s.repos[path]?.commits.some((commit) => commit.hash === inspect));

  useEffect(() => {
    const before = document.activeElement;
    const covered = document.getElementById("app-content");
    if (covered) covered.inert = true;
    page.current?.focus();
    return () => {
      exporting.current?.abort();
      if (covered) covered.inert = false;
      if (before instanceof HTMLElement && before.isConnected) before.focus();
    };
  }, []);

  useEffect(() => {
    setState({ kind: "loading", commits: 0 });
    setInspect(null);
    let active = true;
    const load = loadTimeTravel(path, (commits) => active && setState({ kind: "loading", commits }));
    cancelLoad.current = load.cancel;
    load.result.then(
      (history) => active && setState({ kind: "ready", history }),
      (error) => active && setState(isTimeTravelCanceled(error) ? { kind: "canceled" } : { kind: "error", message: errorMessage(error, t) }),
    );
    return () => {
      active = false;
      load.cancel();
      exporting.current?.abort();
    };
  }, [path, attempt, t]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented && !document.querySelector('[role="dialog"], [role="alertdialog"]')) onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  async function exportVideo(history: TravelHistory, mode: ColorMode, theme: SceneTheme) {
    if (exporting.current) return;
    const controller = new AbortController();
    exporting.current = controller;
    setExportShare(0);
    try {
      const name = repoLabel(path);
      const video = await recordVideo({
        history,
        title: name,
        mode,
        theme,
        animate: !reduced,
        formatDate: (seconds) => formatDate(new Date(seconds * 1000).toISOString()),
        signal: controller.signal,
        onProgress: (share) => setExportShare(Math.round(share * 100) / 100),
      });
      setExportShare(null);
      if (await saveBytes(`${name.replace(/[^\p{L}\p{N}.-]+/gu, "_")}-time-travel.${video.extension}`, video.base64, video.type)) toast.success(t("timeTravel.videoSaved"));
    } catch (error) {
      if (!controller.signal.aborted) toastError(String(error).includes(VIDEO_TOO_LARGE) ? t("timeTravel.videoTooLarge") : t("timeTravel.videoFailed", { error: String(error) }));
    } finally {
      exporting.current = null;
      setExportShare(null);
    }
  }

  return (
    <section ref={page} tabIndex={-1} aria-label={t("timeTravel.title")} data-time-travel data-transient className="fixed inset-0 z-50 flex flex-col bg-background outline-none">
      <AppHeader />
      <div className="flex shrink-0 items-center gap-2 border-b border-border/40 px-4 py-2.5">
        <div className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
          <Telescope className="size-4" />
        </div>
        <div className="min-w-0">
          <h2 className="truncate text-sm font-semibold tracking-tight">{t("timeTravel.title")}</h2>
          <p className="truncate text-[0.6875rem] text-muted-foreground">
            {state.kind === "ready"
              ? t(state.history.truncated ? "timeTravel.subtitleTruncated" : "timeTravel.subtitle", { repo: repoLabel(path), count: state.history.commits.length })
              : repoLabel(path)}
          </p>
        </div>
        <Button type="button" variant="ghost" size="icon-sm" className="ml-auto" title={t("common.close")} aria-label={t("common.close")} onClick={onClose}>
          <X className="size-4" />
        </Button>
      </div>

      {state.kind === "ready" && state.history.commits.length > 0 ? (
        <TimeTravelPlayer
          key={`${path}:${attempt}`}
          history={state.history}
          reduced={reduced}
          suspended={!!inspect || exportShare !== null}
          onInspect={setInspect}
          onExport={videoFormat() ? (mode, theme) => void exportVideo(state.history, mode, theme) : null}
        />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center text-sm text-muted-foreground">
          {state.kind === "loading" ? (
            <>
              <SpinIcon icon={Loader2} active className="size-5" />
              <p className="tabular-nums">{t("timeTravel.loading", { count: state.commits })}</p>
              <Button variant="outline" size="sm" onClick={() => cancelLoad.current()}>{t("common.cancel")}</Button>
            </>
          ) : (
            <>
              <History className="size-10 opacity-20" />
              <p role={state.kind === "error" ? "alert" : "status"} className="max-w-md break-words">
                {state.kind === "error" ? state.message : t(state.kind === "canceled" ? "timeTravel.canceled" : "timeTravel.empty")}
              </p>
              <Button variant="outline" size="sm" onClick={() => setAttempt((n) => n + 1)}>{t("common.retry")}</Button>
            </>
          )}
        </div>
      )}

      <Dialog open={exportShare !== null} onOpenChange={(open) => !open && exporting.current?.abort()}>
        <DialogContent showCloseButton={false} className="sm:max-w-sm">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2"><Video className="size-4" />{t("timeTravel.exporting")}</DialogTitle>
            <DialogDescription>{t("timeTravel.exportHint")}</DialogDescription>
          </DialogHeader>
          <Progress value={(exportShare ?? 0) * 100} aria-label={t("timeTravel.exporting")} />
          <Button variant="outline" size="sm" className="justify-self-end" onClick={() => exporting.current?.abort()}>{t("common.cancel")}</Button>
        </DialogContent>
      </Dialog>

      <Dialog open={!!inspect} onOpenChange={(open) => !open && setInspect(null)}>
        <DialogContent showCloseButton={false} className="flex h-[90dvh] w-[calc(100vw-1.5rem)] max-w-none flex-col gap-0 overflow-hidden p-0 sm:max-w-6xl">
          <DialogHeader className="shrink-0 border-b border-border/50 px-4 py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <DialogTitle>{t("timeTravel.details")}</DialogTitle>
              {inspectLoaded && (
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    if (!inspect) return;
                    useRepoStore.getState().setActive(path);
                    setSidebarTab("history");
                    void router.navigate({ to: "/" });
                    requestCommitHistoryFocus(path, inspect);
                    onClose();
                  }}
                >
                  <History className="size-3.5" />
                  {t("timeTravel.showInHistory")}
                </Button>
              )}
            </div>
            <DialogDescription className="break-all font-mono text-xs">{inspect}</DialogDescription>
          </DialogHeader>
          <div className="min-h-0 flex-1">
            {inspect && (
              <Suspense fallback={<div className="grid h-full place-items-center"><SpinIcon icon={Loader2} active className="size-5" /></div>}>
                <CommitInspectDetail path={path} commitHash={inspect} readOnly onClose={() => setInspect(null)} />
              </Suspense>
            )}
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}
