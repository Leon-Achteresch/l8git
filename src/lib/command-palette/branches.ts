const DEFAULT_BRANCHES = ["main", "master", "develop", "development", "trunk"];

type BranchLike = { name: string; is_current: boolean; is_remote: boolean };

function defaultRank(branch: BranchLike): number {
  const short = branch.is_remote ? localNameForRemote(branch.name) : branch.name;
  const index = DEFAULT_BRANCHES.indexOf(short);
  return index < 0 ? DEFAULT_BRANCHES.length : index;
}

export function orderBranchesForPick<T extends BranchLike>(branches: readonly T[]): T[] {
  return branches
    .filter(branch => !branch.is_remote || !branch.name.endsWith("/HEAD"))
    .map((branch, index) => ({ branch, index }))
    .sort((a, b) =>
      Number(a.branch.is_remote) - Number(b.branch.is_remote) ||
      defaultRank(a.branch) - defaultRank(b.branch) ||
      a.index - b.index)
    .map(entry => entry.branch);
}

export function localNameForRemote(name: string): string {
  return name.slice(name.indexOf("/") + 1) || name;
}

export function checkoutCandidates<T extends BranchLike>(branches: readonly T[]): T[] {
  const locals = new Set(branches.filter(branch => !branch.is_remote).map(branch => branch.name));
  return orderBranchesForPick(branches).filter(branch =>
    !branch.is_current && (!branch.is_remote || !locals.has(localNameForRemote(branch.name))));
}
