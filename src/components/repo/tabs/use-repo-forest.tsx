import {
  filterForest,
  flattenRepoPaths,
  flattenVisibleKeys,
  useRepoGroupsStore,
} from "@/lib/repo-groups-store";
import { useRepoStore } from "@/lib/repo-store";
import { useWorkspaceStore } from "@/lib/workspace-store";
import { useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  createSortableRegistry,
  RepoForestDndRegistryContext,
  type SortableRegistry,
} from "./repo-forest-dnd-context";

type DndRuntimeComponent = ComponentType<{
  registry: SortableRegistry;
  sortableKeys: string[];
  vertical?: boolean;
}>;

let cachedDndRuntime: DndRuntimeComponent | null = null;
let dndRuntimePromise: Promise<DndRuntimeComponent> | null = null;

function loadDndRuntime(): Promise<DndRuntimeComponent> {
  if (cachedDndRuntime) return Promise.resolve(cachedDndRuntime);
  if (!dndRuntimePromise) {
    dndRuntimePromise = import("./repo-forest-dnd-runtime").then((mod) => {
      cachedDndRuntime = mod.RepoForestDndRuntime;
      return mod.RepoForestDndRuntime;
    });
  }
  return dndRuntimePromise;
}

/** Keeps workspaces and repo groups in sync with the open repos. Mount exactly once, independent of the shell layout. */
export function useRepoWorkspaceSync() {
  const paths = useRepoStore((s) => s.paths);
  const activePath = useRepoStore((s) => s.activePath);

  const prevPathsRef = useRef<string[] | null>(null);
  useEffect(() => {
    const {
      initDefaultWorkspace,
      addRepoToActiveWorkspace,
      removeRepoFromAllWorkspaces,
    } = useWorkspaceStore.getState();

    if (prevPathsRef.current === null) {
      initDefaultWorkspace(paths);
      prevPathsRef.current = paths;
      return;
    }

    const prevPaths = prevPathsRef.current;
    prevPathsRef.current = paths;
    paths
      .filter((p) => !prevPaths.includes(p))
      .forEach(addRepoToActiveWorkspace);
    prevPaths
      .filter((p) => !paths.includes(p))
      .forEach(removeRepoFromAllWorkspaces);
  }, [paths]);

  useEffect(() => {
    useRepoGroupsStore.getState().reconcile(paths);
  }, [paths]);

  useEffect(() => {
    useRepoGroupsStore.getState().syncCollapseToActive(activePath);
  }, [activePath]);
}

/** The repo forest (groups + repos) of the active workspace. */
export function useRepoForest() {
  const paths = useRepoStore((s) => s.paths);
  const forest = useRepoGroupsStore((s) => s.forest);
  const { workspaces, activeWorkspaceId } = useWorkspaceStore(
    useShallow((s) => ({
      workspaces: s.workspaces,
      activeWorkspaceId: s.activeWorkspaceId,
    })),
  );

  const filteredForest = useMemo(() => {
    const activeRepoPaths =
      workspaces.find((w) => w.id === activeWorkspaceId)?.repoPaths ?? [];
    const allowed = new Set(paths.filter((p) => activeRepoPaths.includes(p)));
    return filterForest(forest, allowed);
  }, [forest, paths, workspaces, activeWorkspaceId]);

  const sortableKeys = useMemo(
    () => flattenVisibleKeys(filteredForest),
    [filteredForest],
  );
  const pickerPaths = useMemo(
    () => flattenRepoPaths(filteredForest),
    [filteredForest],
  );

  return { filteredForest, sortableKeys, pickerPaths };
}

export function RepoForestDnd({
  sortableKeys,
  vertical = false,
  children,
}: {
  sortableKeys: string[];
  vertical?: boolean;
  children: ReactNode;
}) {
  const [Runtime, setRuntime] = useState<DndRuntimeComponent | null>(() => cachedDndRuntime);
  const registry = useMemo(() => createSortableRegistry(), []);
  const needsDnd = sortableKeys.length > 1;

  // Defer loading @dnd-kit (~45 KB) out of startup; load after first paint
  // idle once there are at least 2 tabs/groups that can be reordered.
  // Render the runtime as a sibling so tabs/groups never unmount or lose focus.
  useEffect(() => {
    if (!needsDnd || Runtime) return;
    let cancelled = false;
    let idle: number | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const start = () => {
      void loadDndRuntime().then((Comp) => {
        if (!cancelled) setRuntime(() => Comp);
      });
    };
    const frame = requestAnimationFrame(() => {
      if (typeof requestIdleCallback === "function") {
        idle = requestIdleCallback(start, { timeout: 2000 });
      } else {
        timer = setTimeout(start, 50);
      }
    });
    return () => {
      cancelled = true;
      cancelAnimationFrame(frame);
      if (idle !== undefined) cancelIdleCallback(idle);
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [needsDnd, Runtime]);

  return (
    <RepoForestDndRegistryContext.Provider value={registry}>
      {children}
      {Runtime && (
        <Runtime registry={registry} sortableKeys={sortableKeys} vertical={vertical} />
      )}
    </RepoForestDndRegistryContext.Provider>
  );
}
