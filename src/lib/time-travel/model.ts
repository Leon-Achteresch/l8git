export type TravelCommit = { hash: string; ts: number; author: number; subject: string; changes: number[] };

export type TravelHistory = {
  paths: string[];
  files: number[];
  authors: string[];
  commits: TravelCommit[];
  truncated: boolean;
};

export type ChangeKind = "M" | "A" | "D";

export type TravelDir = {
  id: number;
  name: string;
  parent: TravelDir | null;
  dirs: TravelDir[];
  files: number[];
  live: number;
  heat: number;
};

const KINDS: ChangeKind[] = ["M", "A", "D"];
const FLASH_LIMIT = 500;

export const changeFile = (change: number) => change >>> 2;
export const changeKind = (change: number) => KINDS[change & 3];
export const baseName = (path: string) => path.slice(path.lastIndexOf("/") + 1);

function buildTree(paths: readonly string[]) {
  const dirs: TravelDir[] = [{ id: 0, name: "", parent: null, dirs: [], files: [], live: 0, heat: 0 }];
  const byPath = new Map<string, TravelDir>([["", dirs[0]]]);
  const dirFor = (path: string): TravelDir => {
    const known = byPath.get(path);
    if (known) return known;
    const slash = path.lastIndexOf("/");
    const parent = dirFor(slash < 0 ? "" : path.slice(0, slash));
    const dir: TravelDir = { id: dirs.length, name: path.slice(slash + 1), parent, dirs: [], files: [], live: 0, heat: 0 };
    dirs.push(dir);
    parent.dirs.push(dir);
    byPath.set(path, dir);
    return dir;
  };
  const dirOf = paths.map((path, file) => {
    const slash = path.lastIndexOf("/");
    const dir = dirFor(slash < 0 ? "" : path.slice(0, slash));
    dir.files.push(file);
    return dir;
  });
  const order = <T>(name: (item: T) => string) => (a: T, b: T) => {
    const left = name(a);
    const right = name(b);
    return left < right ? -1 : left > right ? 1 : 0;
  };
  for (const dir of dirs) {
    dir.dirs.sort(order((child) => child.name));
    dir.files.sort(order((file) => paths[file]));
  }
  return { root: dirs[0], dirs, dirOf };
}

export class TravelModel {
  readonly root: TravelDir;
  readonly dirOf: TravelDir[];
  readonly slotOf: Uint32Array;
  readonly live: Uint8Array;
  readonly heat: Uint32Array;
  readonly lastAuthor: Int32Array;
  readonly authorCommits: Uint32Array;
  index: number;
  private readonly offsets: Uint32Array;
  private readonly previousAuthor: Int32Array;

  constructor(readonly history: TravelHistory) {
    const { paths, commits, files, authors } = history;
    const tree = buildTree(paths);
    this.root = tree.root;
    this.dirOf = tree.dirOf;
    this.slotOf = new Uint32Array(paths.length);
    for (const dir of tree.dirs) {
      dir.files.forEach((file, slot) => {
        this.slotOf[file] = slot;
      });
    }
    this.live = new Uint8Array(paths.length);
    this.heat = new Uint32Array(paths.length);
    this.lastAuthor = new Int32Array(paths.length).fill(-1);
    this.authorCommits = new Uint32Array(authors.length);
    this.offsets = new Uint32Array(commits.length + 1);
    commits.forEach((commit, i) => {
      this.offsets[i + 1] = this.offsets[i] + commit.changes.length;
    });
    this.previousAuthor = new Int32Array(this.offsets[commits.length]);
    for (const file of files) this.live[file] = 1;
    for (let i = commits.length - 1; i >= 0; i--) {
      for (const change of commits[i].changes) {
        if ((change & 3) === 1) this.live[changeFile(change)] = 0;
        else if ((change & 3) === 2) this.live[changeFile(change)] = 1;
      }
    }
    this.live.forEach((alive, file) => {
      if (alive) this.count(file, 1);
    });
    this.index = -1;
    this.seek(commits.length - 1);
  }

  get fileCount() {
    return this.root.live;
  }

  seek(target: number): number[] {
    const touched: number[] = [];
    const goal = Math.max(-1, Math.min(this.history.commits.length - 1, target));
    while (this.index < goal) this.step(++this.index, 1, touched);
    while (this.index > goal) this.step(this.index--, -1, touched);
    return touched;
  }

  hotspots(limit: number): { file: number; count: number }[] {
    const top: { file: number; count: number }[] = [];
    for (let file = 0; file < this.heat.length; file++) {
      const count = this.heat[file];
      if (!count || !this.live[file]) continue;
      if (top.length === limit && count <= top[limit - 1].count) continue;
      let at = top.length;
      while (at > 0 && top[at - 1].count < count) at--;
      top.splice(at, 0, { file, count });
      if (top.length > limit) top.pop();
    }
    return top;
  }

  topAuthors(limit: number): { author: number; commits: number }[] {
    return Array.from(this.authorCommits, (commits, author) => ({ author, commits }))
      .filter((entry) => entry.commits > 0)
      .sort((a, b) => b.commits - a.commits || a.author - b.author)
      .slice(0, limit);
  }

  private count(file: number, delta: number) {
    for (let dir: TravelDir | null = this.dirOf[file]; dir; dir = dir.parent) dir.live += delta;
  }

  private step(index: number, delta: 1 | -1, touched: number[]) {
    const commit = this.history.commits[index];
    this.authorCommits[commit.author] += delta;
    commit.changes.forEach((change, i) => {
      const file = changeFile(change);
      const kind = change & 3;
      if (kind) {
        const alive = (kind === 1) === (delta === 1);
        this.live[file] = alive ? 1 : 0;
        this.count(file, alive ? 1 : -1);
      }
      this.heat[file] += delta;
      for (let dir: TravelDir | null = this.dirOf[file]; dir; dir = dir.parent) dir.heat += delta;
      const slot = this.offsets[index] + i;
      if (delta === 1) {
        this.previousAuthor[slot] = this.lastAuthor[file];
        this.lastAuthor[file] = commit.author;
      } else {
        this.lastAuthor[file] = this.previousAuthor[slot];
      }
      if (touched.length < FLASH_LIMIT) touched.push(file);
    });
  }
}
