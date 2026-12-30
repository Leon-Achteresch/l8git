import { AgentDock } from "@/components/repo/agent-dock";
import { InAppTerminalLayout } from "@/components/repo/layout/in-app-terminal-layout";
import { agentTabs } from "@/lib/agent-integrations";
import { useTerminalStore } from "@/lib/terminal-store";
import { useWorkspacePrefs } from "@/lib/workspace-prefs";

interface Props {
  path: string;
  children: React.ReactNode;
}

export function RepoTabLayout({ path, children }: Props) {
  const calm = useWorkspacePrefs((s) => s.shellLayout === "focus");
  const hasAgents = useTerminalStore((s) => agentTabs(s.tabsByPath[path] ?? []).length > 0);
  return (
    <InAppTerminalLayout path={path}>
      <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        {children}
        {(!calm || hasAgents) && <AgentDock path={path} />}
      </div>
    </InAppTerminalLayout>
  );
}
