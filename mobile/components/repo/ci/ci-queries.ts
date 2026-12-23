import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import * as React from 'react';

import {
  ciState,
  isCiActive,
  type RemoteCiCheck,
  type RepoCommitChecks,
  type WorkflowJob,
  type WorkflowRun,
} from '~/components/repo/ci/ci-types';
import { useRepoMutation, type RepoScope } from '~/components/repo/git-queries';
import { hostQueryKey, loadTagged, taggedData } from '~/lib/query';

export const CI_DOMAIN = 'ci';

const ACTIVE_POLL_MS = 15_000;

export const workflowRunsKey = ({ hostId, repoPath }: RepoScope) =>
  hostQueryKey(hostId, repoPath, CI_DOMAIN, 'runs');

export const workflowJobsKey = ({ hostId, repoPath }: RepoScope, runId: number) =>
  hostQueryKey(hostId, repoPath, CI_DOMAIN, 'run', runId, 'jobs');

export const commitChecksKey = ({ hostId, repoPath }: RepoScope) =>
  hostQueryKey(hostId, repoPath, CI_DOMAIN, 'commit-checks');

function anyActive(
  entries: readonly { status?: string; conclusion?: string | null }[] | undefined
): boolean {
  return (entries ?? []).some((entry) => isCiActive(ciState(entry.status, entry.conclusion)));
}

export function useWorkflowRuns(scope: RepoScope, supported: boolean) {
  const { repoPath, invoke, enabled } = scope;
  return useQuery({
    queryKey: workflowRunsKey(scope),
    enabled: enabled && supported,
    staleTime: 20_000,
    refetchInterval: (query) => (anyActive(query.state.data?.data) ? ACTIVE_POLL_MS : false),
    queryFn: (context) =>
      loadTagged<WorkflowRun[]>(invoke, context, 'list_workflow_runs', { path: repoPath }),
    select: taggedData<WorkflowRun[]>,
  });
}

export function useWorkflowRun(scope: RepoScope, runId: number, supported: boolean) {
  const runs = useWorkflowRuns(scope, supported);
  const run = React.useMemo(
    () => (runs.data ?? []).find((entry) => entry.id === runId) ?? null,
    [runId, runs.data]
  );
  return { run, query: runs };
}

export function useWorkflowJobs(scope: RepoScope, runId: number, supported: boolean) {
  const { repoPath, invoke, enabled } = scope;
  return useQuery({
    queryKey: workflowJobsKey(scope, runId),
    enabled: enabled && supported && Number.isFinite(runId) && runId > 0,
    staleTime: 10_000,
    refetchInterval: (query) => (anyActive(query.state.data?.data) ? ACTIVE_POLL_MS : false),
    queryFn: (context) =>
      loadTagged<WorkflowJob[]>(invoke, context, 'get_workflow_jobs', { path: repoPath, runId }),
    select: taggedData<WorkflowJob[]>,
  });
}

export function useRepoCommitChecks(scope: RepoScope) {
  const { repoPath, invoke, enabled } = scope;
  return useQuery({
    queryKey: commitChecksKey(scope),
    enabled,
    staleTime: 20_000,
    queryFn: (context) =>
      loadTagged<RepoCommitChecks>(invoke, context, 'repo_commit_checks', { path: repoPath }),
    select: taggedData<RepoCommitChecks>,
  });
}

export function useCheckSummary(scope: RepoScope, check: RemoteCiCheck) {
  const { hostId, repoPath, invoke, enabled } = scope;
  const { check_run_id: checkRunId, output_summary_tag: tag } = check;
  return useQuery({
    queryKey: hostQueryKey(hostId, repoPath, CI_DOMAIN, 'check-summary', checkRunId, tag),
    enabled,
    staleTime: Infinity,
    placeholderData: keepPreviousData,
    queryFn: () =>
      invoke<string | null>('pr_check_annotations', {
        path: repoPath,
        checkRunId,
        view: 'summary',
      }),
  });
}

export function useRerunWorkflowMutation(scope: RepoScope) {
  const { repoPath } = scope;
  return useRepoMutation<number, void>(scope, (invoke, runId) =>
    invoke<void>('rerun_workflow', { path: repoPath, runId })
  );
}

export function useCancelWorkflowMutation(scope: RepoScope) {
  const { repoPath } = scope;
  return useRepoMutation<number, void>(scope, (invoke, runId) =>
    invoke<void>('cancel_workflow', { path: repoPath, runId })
  );
}

export function useCiRefresh(scope: RepoScope): () => void {
  const { hostId, repoPath } = scope;
  const queryClient = useQueryClient();
  return React.useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: hostQueryKey(hostId, repoPath, CI_DOMAIN) });
  }, [hostId, queryClient, repoPath]);
}
