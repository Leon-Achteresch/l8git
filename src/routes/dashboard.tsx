import { createFileRoute, useRouter } from "@tanstack/react-router";
import {
  ArrowLeft,
  Languages as LanguagesIcon,
  ListChecks,
  Activity as ActivityIcon,
} from "lucide-react";
import { memo, useDeferredValue, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";

import { ActivityPanel } from "@/components/dashboard/activity-panel";
import { AllReposTable } from "@/components/dashboard/all-repos-table";
import { ContributorsPanel } from "@/components/dashboard/contributors-panel";
import { HeatmapPanel } from "@/components/dashboard/heatmap-panel";
import { LanguageBreakdown } from "@/components/dashboard/language-breakdown";
import { MonthlyPanel } from "@/components/dashboard/monthly-panel";
import type { RangeKey } from "@/components/dashboard/ranges";
import { RecentActivityFeed } from "@/components/dashboard/recent-activity-feed";
import { RepoHealthList } from "@/components/dashboard/repo-health-list";
import { StatusStrip } from "@/components/dashboard/status-strip";
import { useDashboardPrs, type DashboardPrs } from "@/components/dashboard/use-dashboard-prs";
import { useDashboardRepoData } from "@/components/dashboard/use-dashboard-repo-data";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { MountLater } from "@/components/ui/mount-later";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { selectRecentActivity, selectRepoHealth } from "@/lib/dashboard-aggregations";
import { useRepoStore, type Commit } from "@/lib/repo-store";
import { useWorkspaceStore } from "@/lib/workspace-store";

export const Route = createFileRoute("/dashboard")({
  component: DashboardPage,
});

const EMPTY_COMMITS: Commit[] = [];
const EMPTY_PATHS: string[] = [];

function DashboardPage() {
  const { t } = useTranslation();
  const router = useRouter();
  const activePath = useRepoStore((s) => s.activePath);
  const activeRepoName = useRepoStore((s) =>
    s.activePath ? (s.repos[s.activePath]?.path?.split(/[\\/]/).pop() ?? "") : "",
  );

  const activeWorkspaceId = useWorkspaceStore((s) => s.activeWorkspaceId);
  const workspacePaths = useWorkspaceStore(
    (s) => s.workspaces.find((w) => w.id === s.activeWorkspaceId)?.repoPaths ?? EMPTY_PATHS,
  );
  const knownPaths = useRepoStore((s) => s.paths);
  const allPaths = useMemo(() => {
    const set = new Set<string>();
    for (const p of workspacePaths) set.add(p);
    for (const p of knownPaths) set.add(p);
    return Array.from(set);
  }, [workspacePaths, knownPaths]);

  // The panels render in an interruptible pass after the header's first frame.
  const ready = useDeferredValue(true, false);

  return (
    <main className="mx-auto w-full max-w-[1400px] space-y-6 px-6 py-6">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            onClick={() => router.history.back()}
            aria-label={t("dashboard.backAria")}
          >
            <ArrowLeft className="size-4" />
          </Button>
          <div>
            <h1 className="font-heading text-2xl font-semibold leading-tight">
              {t("dashboard.title")}
            </h1>
            <p className="text-xs text-muted-foreground">{t("dashboard.subtitle")}</p>
          </div>
        </div>
      </div>

      {ready && <Tabs defaultValue="active" key={activeWorkspaceId}>
        <TabsList variant="line" className="rounded-2xl border border-border/60 bg-card/60 p-1">
          <TabsTrigger value="active">{t("dashboard.tabs.active")}</TabsTrigger>
          <TabsTrigger value="all">
            {t("dashboard.tabs.all")}
            <span className="ml-1 rounded-full bg-muted px-1.5 text-[0.625rem] text-muted-foreground">
              {allPaths.length}
            </span>
          </TabsTrigger>
        </TabsList>

        <TabsContent value="active" className="mt-4">
          <ActiveRepoDashboard path={activePath} repoName={activeRepoName} />
        </TabsContent>
        <TabsContent value="all" className="mt-4">
          <AllReposTable key={JSON.stringify(allPaths)} paths={allPaths} />
        </TabsContent>
      </Tabs>}
    </main>
  );
}

const RecentActivity = memo(function RecentActivity({ path, prs }: { path: string; prs: DashboardPrs }) {
  const commits = useRepoStore((s) => s.repos[path]?.commits ?? EMPTY_COMMITS);
  const stashes = useRepoStore((s) => s.stashes[path]);
  const items = useMemo(
    () => selectRecentActivity({ commits, prs: prs.data ?? undefined, stashes, limit: 10 }),
    [commits, prs.data, stashes],
  );
  return <RecentActivityFeed items={items} loading={prs.loading && !prs.data} />;
});

function ActiveRepoDashboard({ path, repoName }: { path: string | null; repoName: string }) {
  const { t } = useTranslation();
  const [range, setRange] = useState<RangeKey>("1m");

  const healthReads = useDashboardRepoData(path);
  const prState = useDashboardPrs(path);

  const health = useMemo(
    () => selectRepoHealth({ ...healthReads.data, sources: healthReads.sources }),
    [healthReads.data, healthReads.sources],
  );

  if (!path) {
    return (
      <Card>
        <CardContent className="py-10 text-center text-sm text-muted-foreground">
          {t("dashboard.noActiveRepo")}
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>{t("dashboard.activeRepoLabel")}</span>
        <span className="rounded-full bg-muted px-2.5 py-0.5 font-medium text-foreground">
          {repoName || path}
        </span>
      </div>

      <StatusStrip path={path} prs={prState} />

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
        <ActivityPanel
          path={path}
          range={range}
          onRangeChange={setRange}
          className="lg:col-span-2"
        />
        <MonthlyPanel path={path} />
      </div>

      <MountLater>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
          <HeatmapPanel path={path} className="lg:col-span-2" />
          <ContributorsPanel path={path} range={range} />
        </div>
      </MountLater>

      <MountLater steps={2}>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-4">
          <Card className="lg:col-span-1">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-sm">
                <LanguagesIcon className="size-4 text-muted-foreground" />
                {t("dashboard.languages.title")}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <LanguageBreakdown path={path} />
            </CardContent>
          </Card>
          <Card className="lg:col-span-2">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-sm">
                <ActivityIcon className="size-4 text-muted-foreground" />
                {t("dashboard.activityFeed.title")}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <RecentActivity path={path} prs={prState} />
            </CardContent>
          </Card>
          <Card className="lg:col-span-1">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-sm">
                <ListChecks className="size-4 text-muted-foreground" />
                {t("dashboard.health.title")}
              </CardTitle>
            </CardHeader>
            <CardContent>
              <RepoHealthList items={health} refreshing={healthReads.refreshing} onRefresh={() => { void healthReads.refresh(); }} />
            </CardContent>
          </Card>
        </div>
      </MountLater>
    </div>
  );
}
