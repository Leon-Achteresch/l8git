import { type ReactNode } from "react";

import { AppHeaderBranchSelect } from "@/components/app/app-header-branch-select";
import { AppHeaderSearch } from "@/components/app/app-header-search";
import { AppMenuButton } from "@/components/app/app-menu-button";

import { NO_DRAG, ShellTopBar } from "./shell-chrome";
import { RepoSwitcher } from "./shell-repo-parts";

export function FocusShell({ children }: { children: ReactNode }) {
  return (
    <>
      <ShellTopBar macInset className="h-11 gap-2 px-2">
        <div className="flex min-w-0 flex-1 items-center gap-1" style={NO_DRAG}>
          <RepoSwitcher />
          <AppHeaderBranchSelect />
        </div>
        <div className="flex shrink-0 items-center gap-1" style={NO_DRAG}>
          <AppHeaderSearch variant="icon" />
          <AppMenuButton />
        </div>
      </ShellTopBar>
      {children}
    </>
  );
}
