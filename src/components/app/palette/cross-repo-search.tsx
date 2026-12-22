import { useLayoutEffect } from "react";

import { sameItems } from "@/lib/command-palette/stable-list";
import { useCrossRepoCommitSearch, type CrossRepoCommitResults } from "@/lib/cross-repo-commit-search";

export const NO_CROSS_REPO_RESULTS: CrossRepoCommitResults = { groups: [], pending: 0, failed: [] };

export function keepSameResults(
  previous: CrossRepoCommitResults,
  next: CrossRepoCommitResults,
): CrossRepoCommitResults {
  return previous.pending === next.pending &&
    sameItems(previous.groups, next.groups) &&
    sameItems(previous.failed, next.failed)
    ? previous
    : next;
}

export function CrossRepoSearch({
  paths,
  query,
  enabled,
  onResults,
}: {
  paths: readonly string[];
  query: string;
  enabled: boolean;
  onResults: (update: (previous: CrossRepoCommitResults) => CrossRepoCommitResults) => void;
}) {
  const results = useCrossRepoCommitSearch(paths, query, enabled);
  useLayoutEffect(() => {
    onResults((previous) => keepSameResults(previous, results));
  }, [onResults, results]);
  return null;
}
