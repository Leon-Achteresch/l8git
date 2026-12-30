import { loadablePanel } from "@/components/ui/loadable-panel";
import { PanelLoading } from "@/components/ui/panel-loading";
import { scheduleStartupServices } from "@/lib/startup-services";

export const commitPanel = loadablePanel(() => import("@/components/repo/commit/commit-panel").then(m => m.CommitPanel), <PanelLoading />, scheduleStartupServices);
export const inspectPanel = loadablePanel(() => import("@/components/repo/commit/commit-inspect-detail").then(m => m.CommitInspectDetail), <PanelLoading />);
export const workspacePanel = loadablePanel(() => import("./repo-workspace").then(m => m.RepoWorkspace), <PanelLoading />, scheduleStartupServices);
