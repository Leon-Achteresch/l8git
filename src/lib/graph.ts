import type { Branch, Commit } from './repo-store';

// 16 visually distinct colors that work on both light and dark backgrounds.
// Ordered so sequential assignment (index 0, 1, 2 …) gives the most
// "natural" mapping: main → blue, dev → green, and so on.
const PALETTE = [
  '#3b82f6', // blue-500    → main / master / trunk
  '#22c55e', // green-500   → dev / develop
  '#f97316', // orange-500
  '#a855f7', // purple-500
  '#ef4444', // red-500
  '#06b6d4', // cyan-500
  '#ec4899', // pink-500
  '#65a30d', // lime-600
  '#f59e0b', // amber-500
  '#6366f1', // indigo-500
  '#14b8a6', // teal-500
  '#ca8a04', // yellow-600
  '#8b5cf6', // violet-500
  '#10b981', // emerald-500
  '#f43f5e', // rose-500
  '#0ea5e9', // sky-500
];

// Default / long-lived branch names – in left-to-right priority order for
// lane pre-seeding. The first matching branch in a repo gets lane 0.
export const DEFAULT_BRANCH_PRIORITY = [
  'main',
  'master',
  'trunk',
  'dev',
  'develop',
  'development',
  'staging',
  'production',
  'release',
] as const;

function fnv1a32(s: string): number {
  let h = 2166136261 >>> 0;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return h >>> 0;
}

// ── Normalise git object IDs ──────────────────────────────────────────────
export function normalizeGitOid(oid: string | null | undefined): string {
  if (!oid) return '';
  const len = oid.length;
  // Fast path: already trimmed lowercase ASCII (the 99.9% case for git SHA-1/SHA-256).
  if (oid.charCodeAt(0) > 32 && oid.charCodeAt(len - 1) > 32) {
    let needsLower = false;
    for (let i = 0; i < len; i++) {
      const c = oid.charCodeAt(i);
      if (c >= 65 && c <= 90) {
        needsLower = true;
        break;
      }
    }
    if (!needsLower) return oid;
    return oid.toLowerCase();
  }
  return oid.trim().toLowerCase();
}

const EMPTY_NUMBERS: number[] = [];
const EMPTY_STRINGS: (string | null)[] = [];

// ── Sidebar / badge colour (deterministic, name-based) ───────────────────
// Used outside the graph build (branch sidebar, tag rows, commit badges).
// Still deterministic so the same branch name always shows the same colour.
export function laneColor(origin: string | null | undefined): string {
  return origin ? PALETTE[fnv1a32(origin) % PALETTE.length] : '#888';
}

// ── GraphRow ─────────────────────────────────────────────────────────────
export type GraphRow = {
  commit: Commit;
  lane: number;
  color: string;
  lanesBefore: (string | null)[];
  lanesAfter: (string | null)[];
  mergedLanes: number[];
  laneOriginsBefore: (string | null)[];
  laneOriginsAfter: (string | null)[];
};

// ── buildGraph ───────────────────────────────────────────────────────────
//
// Builds a swimlane graph from a chronologically-ordered (newest-first)
// commit list.
//
// When `branches` is supplied the algorithm:
//   1. Pre-seeds lanes 0, 1, … with default-branch tips (main → lane 0,
//      master/trunk → lane 1 if a second one exists, etc.).  This ensures
//      long-lived branches always appear on the left.
//   2. Uses a *greedy* palette assignment so no two simultaneously-active
//      lanes ever share the same colour.
//
// Returns the row array, the peak lane count, and an `originColors` Map
// (origin-key → hex colour) that callers should use for rendering so that
// every visual element uses the same colour lookup.
export function buildGraph(
  commits: Commit[],
  branches?: Branch[],
): {
  rows: GraphRow[];
  maxLanes: number;
  originColors: Map<string, string>;
} {
  const lanes: (string | null)[] = [];
  const origins: (string | null)[] = [];
  const rows: GraphRow[] = new Array(commits.length);
  let maxLanes = 0;

  // origin-key → palette index (assigned greedily; no active-lane collision)
  const originPaletteIdx = new Map<string, number>();

  /**
   * Assigns a palette colour to `originKey`, choosing the first index not
   * already used by any *currently active* (non-null) lane.  Stores the
   * assignment so the same key always gets the same colour.
   */
  function assignColor(originKey: string): string {
    const existing = originPaletteIdx.get(originKey);
    if (existing !== undefined) {
      return PALETTE[existing];
    }
    // Bitmask of palette indices (16 colours fit in a 32-bit int) currently active.
    let usedMask = 0;
    for (let i = 0; i < origins.length; i++) {
      const o = origins[i];
      if (o) {
        const pi = originPaletteIdx.get(o);
        if (pi !== undefined) usedMask |= 1 << pi;
      }
    }
    // First free palette index
    let idx = 0;
    while (idx < PALETTE.length && (usedMask & (1 << idx)) !== 0) idx++;
    if (idx >= PALETTE.length) {
      // All 16 colours are active – wrap around using total assignment count
      idx = originPaletteIdx.size % PALETTE.length;
    }
    originPaletteIdx.set(originKey, idx);
    return PALETTE[idx];
  }

  // ── Pre-seed default branches (left-to-right priority) ─────────────────
  if (branches && branches.length > 0) {
    const defaultBranches = branches
      .filter((b) => {
        if (b.is_remote || !b.tip) return false;
        const name = b.name.toLowerCase();
        return DEFAULT_BRANCH_PRIORITY.some((p) => p === name);
      })
      .sort((a, b) => {
        const ai = DEFAULT_BRANCH_PRIORITY.indexOf(
          a.name.toLowerCase() as (typeof DEFAULT_BRANCH_PRIORITY)[number],
        );
        const bi = DEFAULT_BRANCH_PRIORITY.indexOf(
          b.name.toLowerCase() as (typeof DEFAULT_BRANCH_PRIORITY)[number],
        );
        return ai - bi;
      });

    // Only default branch tips can seed lanes. A match near HEAD need not index
    // the rest of a long history. Keep the commit's original hash for lane matching.
    const pendingTips = new Set(defaultBranches.map(branch => normalizeGitOid(branch.tip)));
    const rawHashByNorm = new Map<string, string>();
    for (const commit of commits) {
      if (pendingTips.size === 0) break;
      const normalized = normalizeGitOid(commit.hash);
      if (pendingTips.delete(normalized)) rawHashByNorm.set(normalized, commit.hash);
    }

    for (const branch of defaultBranches) {
      const normTip = normalizeGitOid(branch.tip!);
      const rawTip = rawHashByNorm.get(normTip);
      if (!rawTip) continue; // tip not yet loaded into the commit window
      if (lanes.some((l) => l === rawTip)) continue; // already seeded
      lanes.push(rawTip);
      origins.push(branch.name); // use branch name as origin key
      assignColor(branch.name); // reserve a palette slot now (in priority order)
    }
  }

  // Snapshot the pre-seeded initial state once; subsequent rows share the
  // previous row's immutable lanesAfter / laneOriginsAfter arrays directly.
  let prevLanesAfter: (string | null)[] = lanes.length === 0 ? EMPTY_STRINGS : lanes.slice();
  let prevOriginsAfter: (string | null)[] = origins.length === 0 ? EMPTY_STRINGS : origins.slice();

  // ── Main loop ───────────────────────────────────────────────────────────
  for (let rowIdx = 0; rowIdx < commits.length; rowIdx++) {
    const c = commits[rowIdx];
    const hash = c.hash;
    const lanesBefore = prevLanesAfter;
    const laneOriginsBefore = prevOriginsAfter;

    let myLane = -1;
    let mergedLanes: number[] = EMPTY_NUMBERS;
    for (let i = 0; i < lanes.length; i++) {
      if (lanes[i] === hash) {
        if (myLane === -1) {
          myLane = i;
        } else {
          if (mergedLanes === EMPTY_NUMBERS) mergedLanes = [i];
          else mergedLanes.push(i);
        }
      }
    }

    let myOrigin: string;
    if (myLane !== -1) {
      myOrigin = origins[myLane] ?? hash;
    } else {
      const empty = lanes.indexOf(null);
      if (empty === -1) {
        myLane = lanes.length;
        lanes.push(null);
        origins.push(null);
      } else {
        myLane = empty;
      }
      myOrigin = hash;
    }

    // Collapse duplicate-matching lanes
    for (let m = 0; m < mergedLanes.length; m++) {
      const idx = mergedLanes[m];
      lanes[idx] = null;
      origins[idx] = null;
    }

    const parents = c.parents;
    if (parents.length > 0) {
      lanes[myLane] = parents[0];
      origins[myLane] = myOrigin;
    } else {
      lanes[myLane] = null;
      origins[myLane] = null;
    }

    // Open new lanes for additional parents (merge commits)
    for (let p = 1; p < parents.length; p++) {
      const parent = parents[p];
      if (lanes.indexOf(parent) !== -1) continue;
      let idx = lanes.indexOf(null);
      if (idx === -1) {
        idx = lanes.length;
        lanes.push(parent);
        origins.push(parent);
      } else {
        lanes[idx] = parent;
        origins[idx] = parent;
      }
    }

    // Trim trailing nulls
    while (lanes.length > 0 && lanes[lanes.length - 1] === null) {
      lanes.pop();
      origins.pop();
    }

    const lanesAfter = lanes.length === 0 ? EMPTY_STRINGS : lanes.slice();
    const laneOriginsAfter = origins.length === 0 ? EMPTY_STRINGS : origins.slice();
    prevLanesAfter = lanesAfter;
    prevOriginsAfter = laneOriginsAfter;

    if (lanesBefore.length > maxLanes) maxLanes = lanesBefore.length;
    if (lanesAfter.length > maxLanes) maxLanes = lanesAfter.length;

    rows[rowIdx] = {
      commit: c,
      lane: myLane,
      color: assignColor(myOrigin),
      lanesBefore,
      lanesAfter,
      mergedLanes,
      laneOriginsBefore,
      laneOriginsAfter,
    };
  }

  // Build a plain Map<origin, colour> for the renderers
  const originColors = new Map<string, string>();
  for (const [key, idx] of originPaletteIdx) {
    originColors.set(key, PALETTE[idx]);
  }

  return { rows, maxLanes, originColors };
}

// ── Helpers ───────────────────────────────────────────────────────────────

// Tab switches unmount the history list. Retain one graph per live commit snapshot,
// and replace it as soon as the store publishes different branch data.
const historyGraphs = new WeakMap<Commit[], { branches: Branch[]; graph: ReturnType<typeof buildGraph> }>();

export function historyGraph(commits: Commit[], branches: Branch[]) {
  const cached = historyGraphs.get(commits);
  if (cached && cached.branches === branches) return cached.graph;
  const graph = buildGraph(commits, branches);
  historyGraphs.set(commits, { branches, graph });
  return graph;
}

export function compareBranchesDisplay(a: Branch, b: Branch): number {
  if (a.is_current !== b.is_current) return a.is_current ? -1 : 1;
  if (a.is_remote !== b.is_remote) return a.is_remote ? 1 : -1;
  return a.name.localeCompare(b.name);
}

export function computeReachableHashes(
  commits: Commit[],
  startHashes: string[],
): Set<string> {
  const commitMap = new Map<string, Commit>();
  for (let i = 0; i < commits.length; i++) {
    const c = commits[i];
    commitMap.set(normalizeGitOid(c.hash), c);
  }
  const visited = new Set<string>();
  const queue: string[] = new Array(startHashes.length);
  for (let i = 0; i < startHashes.length; i++) {
    queue[i] = normalizeGitOid(startHashes[i]);
  }
  while (queue.length > 0) {
    const hash = queue.pop()!;
    if (visited.has(hash)) continue;
    visited.add(hash);
    const commit = commitMap.get(hash);
    if (commit) {
      const parents = commit.parents;
      for (let i = 0; i < parents.length; i++) {
        const p = normalizeGitOid(parents[i]);
        if (!visited.has(p)) queue.push(p);
      }
    }
  }
  return visited;
}

export function branchLaneColorAtTip(
  branches: Branch[],
  oid: string | null | undefined,
): string | null {
  const t = normalizeGitOid(oid);
  if (!t) return null;
  const matches = branches.filter((b) => normalizeGitOid(b.tip) === t);
  if (matches.length === 0) return null;
  matches.sort(compareBranchesDisplay);
  return laneColor(matches[0].name);
}
