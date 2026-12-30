import { invoke } from '@tauri-apps/api/core';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';

import {
  DropdownMenuCheckboxItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import { defaultPushRemote, useRepoActions, type GitRemote } from '@/lib/repo-actions';
import { useRepoStore } from '@/lib/repo-store';
import {
  useWorkspacePrefs,
  type PullStrategy,
  type PushForceMode,
  type PushTagsMode,
} from '@/lib/workspace-prefs';

const SPINNER_DELAY_MS = 200;

const keepOpen = (event: Event) => event.preventDefault();

export function useSpinnerDelay(active: boolean) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!active) return;
    const id = window.setTimeout(() => setShown(true), SPINNER_DELAY_MS);
    return () => {
      window.clearTimeout(id);
      setShown(false);
    };
  }, [active]);
  return shown;
}

export function usePushRemotes(path: string, enabled = true) {
  const lackUpstream = useRepoStore(s => s.hasUpstream[path] === false);
  const chosen = useRepoActions(s => s.pushRemote[path]);
  const [remotes, setRemotes] = useState<GitRemote[]>([]);
  const [fallback, setFallback] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    setRemotes(current => (current.length ? [] : current));
    setFallback(null);
    void (async () => {
      try {
        const list = await invoke<GitRemote[]>('list_git_remotes', { path });
        const preferred = list.length > 1 ? await defaultPushRemote(path, list) : (list[0]?.name ?? null);
        if (!alive) return;
        setRemotes(list);
        setFallback(preferred);
      } catch {
        if (alive) {
          setRemotes([]);
          setFallback(null);
        }
      }
    })();
    return () => {
      alive = false;
    };
  }, [path, lackUpstream, enabled]);

  return { remotes, remote: remotes.some(r => r.name === chosen) ? chosen : fallback };
}

export function usePushWarning() {
  return useWorkspacePrefs(s => s.pushForceMode !== 'none' || s.pushNoVerify || s.pushDryRun);
}

export function usePushTitle(count: number, remote?: string | null) {
  const { t } = useTranslation();
  const force = useWorkspacePrefs(s => s.pushForceMode);
  const tags = useWorkspacePrefs(s => s.pushTagsMode);
  const dryRun = useWorkspacePrefs(s => s.pushDryRun);
  const parts: string[] = [];
  if (remote) parts.push(t('pushRemote.pushTo', { remote }));
  if (count > 0) parts.push(t('toolbar.pendingSuffix', { count }));
  if (force === 'lease') parts.push(t('toolbar.forceWithLease'));
  else if (force === 'force') parts.push(t('toolbar.force'));
  if (tags === 'follow') parts.push(t('toolbar.followTags'));
  else if (tags === 'all') parts.push(t('toolbar.allTags'));
  if (dryRun) parts.push(t('toolbar.dryRun'));
  return parts.length > 0
    ? t('toolbar.pushWithOptions', { parts: parts.join(', ') })
    : t('toolbar.pushNormal');
}

export function FetchOptions() {
  const { t } = useTranslation();
  const pruneBranches = useWorkspacePrefs(s => s.fetchPruneBranches);
  const setPruneBranches = useWorkspacePrefs(s => s.setFetchPruneBranches);
  const pruneTags = useWorkspacePrefs(s => s.fetchPruneTags);
  const setPruneTags = useWorkspacePrefs(s => s.setFetchPruneTags);
  return (
    <>
      <DropdownMenuLabel>{t('toolbar.fetchPruneSection')}</DropdownMenuLabel>
      <DropdownMenuCheckboxItem checked={pruneBranches} onCheckedChange={v => setPruneBranches(!!v)} onSelect={keepOpen}>
        {t('toolbar.fetchPruneBranches')}
      </DropdownMenuCheckboxItem>
      <DropdownMenuCheckboxItem checked={pruneTags} onCheckedChange={v => setPruneTags(!!v)} onSelect={keepOpen}>
        {t('toolbar.fetchPruneTags')}
      </DropdownMenuCheckboxItem>
    </>
  );
}

export function PullOptions() {
  const { t } = useTranslation();
  const strategy = useWorkspacePrefs(s => s.pullStrategy);
  const setStrategy = useWorkspacePrefs(s => s.setPullStrategy);
  return (
    <>
      <DropdownMenuLabel>{t('toolbar.pullStrategySection')}</DropdownMenuLabel>
      <DropdownMenuRadioGroup value={strategy} onValueChange={v => setStrategy(v as PullStrategy)}>
        <DropdownMenuRadioItem value='merge' onSelect={keepOpen}>
          {t('toolbar.pullStrategyMerge')}
        </DropdownMenuRadioItem>
        <DropdownMenuRadioItem value='rebase' onSelect={keepOpen}>
          {t('toolbar.pullStrategyRebase')}
        </DropdownMenuRadioItem>
        <DropdownMenuRadioItem value='ff-only' onSelect={keepOpen}>
          {t('toolbar.pullStrategyFfOnly')}
        </DropdownMenuRadioItem>
        <DropdownMenuRadioItem value='autostash' onSelect={keepOpen}>
          {t('toolbar.pullStrategyAutostash')}
        </DropdownMenuRadioItem>
      </DropdownMenuRadioGroup>
    </>
  );
}

export function PushOptions({
  path,
  remotes,
  remote,
}: {
  path: string;
  remotes: readonly GitRemote[];
  remote: string | null | undefined;
}) {
  const { t } = useTranslation();
  const setPushRemote = useRepoActions(s => s.setPushRemote);
  const force = useWorkspacePrefs(s => s.pushForceMode);
  const setForce = useWorkspacePrefs(s => s.setPushForceMode);
  const tags = useWorkspacePrefs(s => s.pushTagsMode);
  const setTags = useWorkspacePrefs(s => s.setPushTagsMode);
  const atomic = useWorkspacePrefs(s => s.pushAtomic);
  const setAtomic = useWorkspacePrefs(s => s.setPushAtomic);
  const noVerify = useWorkspacePrefs(s => s.pushNoVerify);
  const setNoVerify = useWorkspacePrefs(s => s.setPushNoVerify);
  const dryRun = useWorkspacePrefs(s => s.pushDryRun);
  const setDryRun = useWorkspacePrefs(s => s.setPushDryRun);
  return (
    <>
      {remotes.length > 1 && (
        <>
          <DropdownMenuLabel>{t('pushRemote.menuLabel')}</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={remote ?? ''} onValueChange={v => setPushRemote(path, v)}>
            {remotes.map(r => (
              <DropdownMenuRadioItem key={r.name} value={r.name} onSelect={keepOpen}>
                {r.name}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
        </>
      )}
      <DropdownMenuLabel>{t('toolbar.pushForceSection')}</DropdownMenuLabel>
      <DropdownMenuRadioGroup value={force} onValueChange={v => setForce(v as PushForceMode)}>
        <DropdownMenuRadioItem value='none' onSelect={keepOpen}>
          {t('toolbar.noForcePush')}
        </DropdownMenuRadioItem>
        <DropdownMenuRadioItem value='lease' onSelect={keepOpen}>
          {t('toolbar.forceLeaseOption')}
        </DropdownMenuRadioItem>
        <DropdownMenuRadioItem value='force' onSelect={keepOpen}>
          {t('toolbar.forceHardOption')}
        </DropdownMenuRadioItem>
      </DropdownMenuRadioGroup>
      <DropdownMenuSeparator />
      <DropdownMenuLabel>{t('toolbar.pushTagsSection')}</DropdownMenuLabel>
      <DropdownMenuRadioGroup value={tags} onValueChange={v => setTags(v as PushTagsMode)}>
        <DropdownMenuRadioItem value='none' onSelect={keepOpen}>
          {t('toolbar.noTagsPush')}
        </DropdownMenuRadioItem>
        <DropdownMenuRadioItem value='follow' onSelect={keepOpen}>
          {t('toolbar.pushTagsReachable')}
        </DropdownMenuRadioItem>
        <DropdownMenuRadioItem value='all' onSelect={keepOpen}>
          {t('toolbar.pushTagsAllOption')}
        </DropdownMenuRadioItem>
      </DropdownMenuRadioGroup>
      <DropdownMenuSeparator />
      <DropdownMenuLabel>{t('toolbar.pushOptionsSection')}</DropdownMenuLabel>
      <DropdownMenuCheckboxItem checked={atomic} onCheckedChange={v => setAtomic(!!v)} onSelect={keepOpen}>
        {t('toolbar.atomicOption')}
      </DropdownMenuCheckboxItem>
      <DropdownMenuCheckboxItem checked={noVerify} onCheckedChange={v => setNoVerify(!!v)} onSelect={keepOpen}>
        {t('toolbar.skipPrePushHooks')}
      </DropdownMenuCheckboxItem>
      <DropdownMenuCheckboxItem checked={dryRun} onCheckedChange={v => setDryRun(!!v)} onSelect={keepOpen}>
        {t('toolbar.dryRunOption')}
      </DropdownMenuCheckboxItem>
    </>
  );
}
