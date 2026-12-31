type HistorySelection = {
  selectedHash: string | null;
  selectedHashes: ReadonlySet<string>;
  anchorHash: string | null;
  cursorHash: string | null;
};

type ScrollPosition = { context: string; offset: number };

export type SavedScroll = [at: number[], top: number, left: number][];

type RepoViewState = {
  workspaceTab?: "commit" | "history";
  historySelection?: HistorySelection;
  selectedFile?: string | null;
  commitFile?: { commit: string; file: string };
  startScroll?: SavedScroll;
  fileList?: {
    query: string;
    collapsed: ReadonlySet<"conflicts" | "staged" | "unstaged">;
    collapsedFolders: ReadonlySet<string>;
  };
  historyScroll?: ScrollPosition;
  historyRows?: { context: string; heights: ReadonlyMap<string, number> };
  filesScroll?: ScrollPosition;
};

// Store only view state, never mounted panels, diffs or file contents.
const views = new Map<string, RepoViewState>();
const MAX_REPOSITORIES = 24;
const EMPTY_VIEW: RepoViewState = {};

export function readRepoViewState(path: string): Readonly<RepoViewState> {
  return views.get(path) ?? EMPTY_VIEW;
}

export function saveRepoViewState(path: string, patch: Partial<RepoViewState>) {
  if (!path) return;
  const next = { ...views.get(path), ...patch };
  views.delete(path);
  views.set(path, next);
  if (views.size > MAX_REPOSITORIES) views.delete(views.keys().next().value!);
}

export function forgetRepoViewState(path: string) {
  views.delete(path);
}

export function hasRepoViewState(path: string) {
  return views.has(path);
}

export function rememberedCommitFile(path: string, commit: string) {
  const saved = readRepoViewState(path).commitFile;
  return saved?.commit === commit ? saved.file : undefined;
}

const beforePack = new Set<() => void>();

export function onPackRepoView(save: () => void): () => void {
  beforePack.add(save);
  return () => void beforePack.delete(save);
}

function pack(_: string, value: unknown) {
  if (value instanceof Set) return { set: [...value] };
  return value instanceof Map ? { map: [...value] } : value;
}

export function packRepoViewState(path: string): string | null {
  for (const save of beforePack) save();
  const view = views.get(path);
  return view ? JSON.stringify({ path, view }, pack) : null;
}

function unpack(_: string, value: { set?: unknown; map?: unknown } | null) {
  if (Array.isArray(value?.set)) return new Set(value.set);
  return Array.isArray(value?.map) ? new Map(value.map) : value;
}

export function unpackRepoViewState(packed: string) {
  try {
    const { path, view } = JSON.parse(packed, unpack);
    saveRepoViewState(path, view);
  } catch (error) {
    console.warn("[l8git] Could not restore the last view", error);
  }
}

export type RepoScrollView = "historyScroll" | "filesScroll";

export function readRepoScroll(path: string, view: RepoScrollView, context: string) {
  const saved = readRepoViewState(path)[view];
  return saved?.context === context ? saved.offset : 0;
}
