import { useInboxRefresh } from "@/lib/use-inbox-refresh";
import { createRootRoute, Outlet, useRouterState } from "@tanstack/react-router";
import { lazy, Suspense, useEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { isTauri } from "@tauri-apps/api/core";

const AppUpdateDialog = lazy(() =>
  import("@/components/app/app-update-dialog").then((m) => ({
    default: m.AppUpdateDialog,
  })),
);

import { AppShell } from "@/components/app/shell/app-shell";
import { RouteErrorBoundary } from "@/components/app/route-error-boundary";
import { Toaster } from "@/components/ui/sonner";
import { deferredDialog } from "@/components/ui/deferred-dialog";

const ContextReviewDialog = deferredDialog<{ open: boolean }>(() => import("@/components/ai/context-review-dialog").then(m => m.ContextReviewDialog));
const HotkeysOverlay = deferredDialog(() => import("@/components/app/hotkeys-overlay").then(m => m.HotkeysOverlay));
import { IdleBackground } from "@/components/app/idle-background";
import { RemoteProgressDock } from "@/components/app/remote-progress-dock";
import { RepoActionDialogs } from "@/components/repo/repo-action-dialogs";

const ReflogPage = lazy(() =>
  import("@/components/repo/reflog/reflog-page").then((m) => ({
    default: m.ReflogPage,
  })),
);

const TimeTravelPage = lazy(() =>
  import("@/components/repo/time-travel/time-travel-page").then((m) => ({
    default: m.TimeTravelPage,
  })),
);

const GitCommandLogPage = lazy(() =>
  import("@/components/repo/cmdlog/git-command-log-page").then((m) => ({
    default: m.GitCommandLogPage,
  })),
);
import { MotionProvider } from "@/components/motion/motion-provider";
import { useRepoStore } from "@/lib/repo-store";
import { useAppHotkeys } from "@/lib/use-app-hotkeys";
import { useUiStore } from "@/lib/ui-store";
import { useWorkspacePrefs } from "@/lib/workspace-prefs";
import { seedPreviewRepo } from "@/lib/preview-repo";
import { useState } from "react";
import { scheduleStartupServices } from "@/lib/startup-services";
import { useAiContextReview } from "@/lib/ai/context-review";
import { useAppUpdateDialogRequested } from "@/lib/app-update-signal";

export const Route = createRootRoute({
  component: RootLayout,
});

function RootLayout() {
  return (
    <MotionProvider>
      <RootFrame>
        <AppShell>
          <RoutedMain />
        </AppShell>
      </RootFrame>
    </MotionProvider>
  );
}

function RoutedMain() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  useEffect(() => {
    if (pathname !== "/") scheduleStartupServices();
  }, [pathname]);
  const fillsHeight = pathname === "/settings" || pathname === "/hub";
  return (
    <main
      id="main-content"
      className={`min-h-0 flex-1 bg-background ${fillsHeight ? "overflow-hidden" : "overflow-y-auto"}`}
      tabIndex={-1}
    >
      <div className={fillsHeight ? "h-full min-h-0 overflow-hidden" : "h-full"}>
        <RouteErrorBoundary resetKey={pathname}>
          <Outlet />
        </RouteErrorBoundary>
      </div>
    </main>
  );
}

function RootFrame({ children }: { children: ReactNode }) {
  useInboxRefresh();
  useEffect(() => {
    if (!import.meta.env.DEV || isTauri()) return;
    const seed = () => seedPreviewRepo();
    if (useRepoStore.persist.hasHydrated()) {
      seed();
      return;
    }
    return useRepoStore.persist.onFinishHydration(seed);
  }, []);
  const { t } = useTranslation();
  const [hotkeysOpen, setHotkeysOpen] = useState(false);
  useAppHotkeys({ onShowShortcuts: () => setHotkeysOpen(true) });
  const addRepo = useRepoStore((s) => s.addRepo);
  const uiDensity = useWorkspacePrefs((s) => s.uiDensity);
  const uiScale = useWorkspacePrefs((s) => s.uiScale);
  const reflogViewPath = useUiStore((s) => s.reflogViewPath);
  const closeReflogView = useUiStore((s) => s.closeReflogView);
  const timeTravelPath = useUiStore((s) => s.timeTravelPath);
  const closeTimeTravel = useUiStore((s) => s.closeTimeTravel);
  const commandLogOpen = useUiStore((s) => s.commandLogOpen);
  const closeCommandLog = useUiStore((s) => s.closeCommandLog);
  const updateDialogRequested = useAppUpdateDialogRequested();
  const contextReviewPending = useAiContextReview((s) => s.pending !== null);

  useEffect(() => {
    document.documentElement.dataset.density = uiDensity;
    document.documentElement.style.fontSize = uiScale === 1 ? "" : `${uiScale * 100}%`;
  }, [uiScale, uiDensity]);

  // Accept folder drops anywhere in the window to open a repository.
  useEffect(() => {
    if (!isTauri()) return;
    let unlisten: (() => void) | undefined;
    void import("@tauri-apps/api/webview")
      .then(({ getCurrentWebview }) => getCurrentWebview().onDragDropEvent((event) => {
        if (event.payload.type !== "drop") return;
        const paths: string[] = (event.payload as { paths?: string[] }).paths ?? [];
        for (const p of paths) {
          void addRepo(p);
        }
      }))
      .then((fn) => { unlisten = fn; });
    return () => unlisten?.();
  }, [addRepo]);
  return (
    <div className="flex h-dvh min-h-0 flex-col overflow-hidden bg-sidebar text-foreground">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:top-1 focus:left-1/2 focus:z-[100] focus:-translate-x-1/2 focus:rounded-lg focus:bg-primary focus:px-3 focus:py-1.5 focus:text-xs focus:font-medium focus:text-primary-foreground"
      >
        {t("common.skipToContent")}
      </a>
      <ContextReviewDialog open={contextReviewPending} />
      <div id="app-content" className="contents">{children}</div>
      <div aria-live="off" className="contents">
        <Toaster />
      </div>
      {reflogViewPath && (
        <Suspense fallback={null}>
          <ReflogPage path={reflogViewPath} onClose={closeReflogView} />
        </Suspense>
      )}
      {timeTravelPath && (
        <Suspense fallback={null}>
          <TimeTravelPage path={timeTravelPath} onClose={closeTimeTravel} />
        </Suspense>
      )}
      {commandLogOpen && (
        <Suspense fallback={null}>
          <GitCommandLogPage onClose={closeCommandLog} />
        </Suspense>
      )}
      <RemoteProgressDock />
      <RepoActionDialogs />
      <IdleBackground />
      <HotkeysOverlay open={hotkeysOpen} onClose={() => setHotkeysOpen(false)} />
      {updateDialogRequested && (
        <Suspense fallback={null}>
          <AppUpdateDialog />
        </Suspense>
      )}
    </div>
  );
}
