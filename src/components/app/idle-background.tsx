import { useEffect, useState, type ComponentType } from "react";

import { useRepoStore } from "@/lib/repo-store";

const LOAD_DELAY_MS = 1000;

export function IdleBackground() {
  const [startBranches] = useState(() => new Map<string, string>());
  const [Background, setBackground] = useState<ComponentType<{ startBranches: Map<string, string> }> | null>(null);

  useEffect(() => {
    if (Background) return;
    const remember = () => {
      for (const [path, repo] of Object.entries(useRepoStore.getState().repos)) {
        if (repo?.branch && !startBranches.has(path)) startBranches.set(path, repo.branch);
      }
    };
    remember();
    const unsubscribe = useRepoStore.subscribe(remember);
    const timer = window.setTimeout(() => {
      void import("@/components/app/github-background")
        .then((m) => setBackground(() => m.GithubBackground))
        .catch((error) => console.error("[l8git] GitHub background services failed to load", error));
    }, LOAD_DELAY_MS);
    return () => {
      unsubscribe();
      window.clearTimeout(timer);
    };
  }, [Background, startBranches]);

  return Background && <Background startBranches={startBranches} />;
}
