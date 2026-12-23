import { createFileRoute } from "@tanstack/react-router";
import { lazy, Suspense, useCallback, useDeferredValue, useState, type CSSProperties } from "react";

import { useHubNav, type HubView } from "@/components/hub/hub-bits";
import { HubSidebar } from "@/components/hub/hub-sidebar";
import { HomeView, HubWelcome, InboxView, PullsView, ReposView } from "@/components/hub/hub-views";
import { deferredDialog } from "@/components/ui/deferred-dialog";
import { PanelLoading } from "@/components/ui/panel-loading";
import { accountKey, hubRepoPath, useActiveAccount, useHubStore } from "@/lib/hub/store";
import { useHubQuery } from "@/lib/hub/use-hub-query";

const HubConnectDialog = deferredDialog(() =>
  import("@/components/hub/hub-connect-dialog").then((m) => m.HubConnectDialog),
);
const HubRepoPage = lazy(() =>
  import("@/components/hub/hub-repo").then((m) => ({ default: m.HubRepoPage })),
);
const IssueDetailSheet = lazy(() =>
  import("@/components/repo/github/issue-detail-sheet").then((m) => ({ default: m.IssueDetailSheet })),
);
const PullRequestInspectDetail = lazy(() =>
  import("@/components/repo/pr/pull-request-inspect-detail").then((m) => ({ default: m.PullRequestInspectDetail })),
);

const VIEWS: HubView[] = ["home", "inbox", "prs", "reviews", "starred", "repos", "repo", "pr"];

export const Route = createFileRoute("/hub")({
  validateSearch: (s: Record<string, unknown>): { view?: HubView; repo?: string; pr?: number; issue?: number } => ({
    view: VIEWS.includes(s.view as HubView) ? (s.view as HubView) : undefined,
    repo: typeof s.repo === "string" && s.repo.includes("/") ? s.repo : undefined,
    pr: Number.isInteger(s.pr) && (s.pr as number) > 0 ? (s.pr as number) : undefined,
    issue: Number.isInteger(s.issue) && (s.issue as number) > 0 ? (s.issue as number) : undefined,
  }),
  component: HubPage,
});

// Warm amber for stars/highlights, matching the reference look.
const ROOT_STYLE = { "--hub-accent": "oklch(0.76 0.15 65)" } as CSSProperties;

function HubPage() {
  const { view = "home", repo, pr, issue } = Route.useSearch();
  const nav = useHubNav();
  const refresh = useHubStore((s) => s.refresh);
  const account = useActiveAccount();
  const [connecting, setConnecting] = useState(false);
  const connect = useCallback(() => setConnecting(true), []);
  const sidebar = useHubQuery(account, "sidebar", (ad, a) => ad.sidebar(a));
  // The views render in an interruptible pass after the sidebar's first frame.
  const ready = useDeferredValue(true, false);

  return (
    <div className="flex h-full min-h-0" style={ROOT_STYLE}>
      {account ? (
        <>
          <HubSidebar account={account} view={view} repo={repo} sidebar={sidebar} onConnect={connect} />
          <main className="min-w-0 flex-1 overflow-y-auto">
            {!ready ? null : view === "pr" && repo && pr ? (
              <Suspense fallback={<PanelLoading />}>
                <PullRequestInspectDetail
                  key={`${accountKey(account)}/${repo}#${pr}`}
                  path={hubRepoPath(account, repo)}
                  number={pr}
                  onClose={() => nav("repo", repo)}
                  onMutated={refresh}
                />
              </Suspense>
            ) : view === "repo" && repo ? (
              <>
                <Suspense fallback={<PanelLoading />}>
                  <HubRepoPage key={`${account.login}@${account.host}/${repo}`} account={account} fullName={repo} />
                </Suspense>
                {issue && account.provider === "github" && (
                  <Suspense fallback={null}>
                    <IssueDetailSheet key={`${repo}#${issue}`} account={account} fullName={repo} number={issue} onClose={() => nav("repo", repo)} onChanged={refresh} />
                  </Suspense>
                )}
              </>
            ) : view === "prs" || view === "reviews" ? (
              <PullsView key={view} account={account} initial={view === "reviews" ? "review" : "authored"} />
            ) : view === "starred" || view === "repos" ? (
              <ReposView key={view} account={account} starred={view === "starred"} />
            ) : view === "inbox" ? (
              <InboxView account={account} />
            ) : (
              <HomeView account={account} sidebar={sidebar} />
            )}
          </main>
        </>
      ) : (
        <main className="flex-1">
          <HubWelcome onConnect={connect} />
        </main>
      )}
      <HubConnectDialog open={connecting} onOpenChange={setConnecting} />
    </div>
  );
}
