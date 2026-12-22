import { useEffect } from "react";

import { branchSwitches, handleBranchSwitch, useBranchContextBridge } from "@/lib/github-ui/branch-context";
import { useCheckReminderPoller } from "@/lib/github-ui/check-reminders";
import { useRepoStore } from "@/lib/repo-store";

export function GithubBackground({ startBranches }: { startBranches: ReadonlyMap<string, string> }) {
  useCheckReminderPoller();
  useBranchContextBridge();
  useEffect(() => {
    branchSwitches(startBranches, useRepoStore.getState().repos).switches.forEach(handleBranchSwitch);
  }, [startBranches]);
  return null;
}
