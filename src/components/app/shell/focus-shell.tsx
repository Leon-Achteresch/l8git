import { Link, useRouterState } from "@tanstack/react-router";
import { formatForDisplay } from "@tanstack/react-hotkeys";
import { ArrowLeft, PanelLeft } from "lucide-react";
import { MotionConfig } from "motion/react";
import { useLayoutEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { ActivityCenter } from "@/components/app/activity-center";
import { AppHeaderBranchSelect } from "@/components/app/app-header-branch-select";
import { AppHeaderSearch } from "@/components/app/app-header-search";
import { AppMenuButton } from "@/components/app/app-menu-button";
import { InboxHeaderButton } from "@/components/inbox/inbox-header-button";
import { RepoTabBar } from "@/components/repo/tabs/repo-tab-bar";
import { RepoWorkspaceSwitch } from "@/components/repo/tabs/repo-workspace-switch";
import { useRepoForest } from "@/components/repo/tabs/use-repo-forest";
import { useHotkeyBindings } from "@/lib/hotkey-prefs";
import { useInboxStore } from "@/lib/inbox-store";
import { repoLabel, useRepoStore } from "@/lib/repo-store";
import { useUiStore } from "@/lib/ui-store";
import { useWorkspaceStore } from "@/lib/workspace-store";

import { FocusRemoteActions } from "./focus-remote-actions";
import { NO_DRAG, ShellTopBar } from "./shell-chrome";
import { RepoSwitcher } from "./shell-repo-parts";

const ICON_BUTTON =
  "inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground outline-none transition-colors hover:bg-foreground/[0.06] hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60";

const PAGE_LABELS: Record<string, string> = {
  "/dashboard": "header.dashboard",
  "/hub": "header.hub",
  "/info": "helpCenter.title",
  "/settings": "header.settingsAria",
  "/agents": "header.agents",
  "/changelog": "changelog.title",
  "/about": "header.about",
};

function SidebarToggle() {
  const { t } = useTranslation();
  const collapsed = useUiStore((s) => s.sidebarCollapsed);
  const setCollapsed = useUiStore((s) => s.setSidebarCollapsed);
  const bindings = useHotkeyBindings();
  return (
    <button
      type="button"
      aria-label={t("hotkeys.sidebarToggle")}
      aria-expanded={!collapsed}
      title={`${t("hotkeys.sidebarToggle")} (${formatForDisplay(bindings.sidebarToggle)})`}
      onClick={() => setCollapsed(!collapsed)}
      style={NO_DRAG}
      className={ICON_BUTTON}
    >
      <PanelLeft className="size-4" strokeWidth={1.75} aria-hidden />
    </button>
  );
}

function RepoArea() {
  const { pickerPaths } = useRepoForest();
  const manyWorkspaces = useWorkspaceStore((s) => s.workspaces.length > 1);
  if (pickerPaths.length > 1) return <RepoTabBar variant="flat" withWorkspaceSwitch={manyWorkspaces} quiet />;
  return (
    <div className="flex min-w-0 items-center gap-1.5" style={NO_DRAG}>
      {manyWorkspaces && <RepoWorkspaceSwitch />}
      <RepoSwitcher addActions syncBadges={false} />
    </div>
  );
}

function PageArea({ pathname }: { pathname: string }) {
  const { t } = useTranslation();
  const activePath = useRepoStore((s) => s.activePath);
  const label = PAGE_LABELS[pathname];
  const back = t("focusLayout.backTo", { name: activePath ? repoLabel(activePath) : t("header.repo") });
  return (
    <>
      <Link to="/" aria-label={back} title={back} style={NO_DRAG} className={ICON_BUTTON}>
        <ArrowLeft className="size-4" strokeWidth={1.75} aria-hidden />
      </Link>
      {label && <span className="truncate text-[0.8125rem] font-semibold">{t(label)}</span>}
    </>
  );
}

function HeaderInbox() {
  const visible = useInboxStore(({ sections }) => Object.values(sections).some((items) => items.length > 0));
  const open = useUiStore((s) => s.inboxOpen);
  return visible || open ? <InboxHeaderButton /> : null;
}

export function FocusShell({ children }: { children: ReactNode }) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const activePath = useRepoStore((s) => s.activePath);
  const onRepo = pathname === "/";
  useLayoutEffect(() => {
    const { style } = document.body;
    style.scrollbarGutter = "auto";
    return () => {
      style.scrollbarGutter = "";
    };
  }, []);
  return (
    <>
      <MotionConfig reducedMotion="always">
        <ShellTopBar macInset className="h-11 gap-1.5 px-2 [&_.l8-button]:scale-100! [&_[data-active]_[data-repo-sync]]:hidden">
          {onRepo ? (
            <>
              {activePath && <SidebarToggle />}
              <RepoArea />
            </>
          ) : (
            <PageArea pathname={pathname} />
          )}
          <div className="ms-auto flex shrink-0 items-center gap-1" style={NO_DRAG}>
            <ActivityCenter quiet />
            <HeaderInbox />
            {onRepo && activePath && (
              <>
                <AppHeaderBranchSelect still className="mr-0 max-w-48 border-transparent bg-transparent hover:bg-foreground/[0.06]" />
                <FocusRemoteActions path={activePath} />
              </>
            )}
            <AppHeaderSearch variant="icon" />
            <AppMenuButton />
          </div>
        </ShellTopBar>
      </MotionConfig>
      {children}
    </>
  );
}
