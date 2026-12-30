import { Button } from '@/components/ui/button';
import { usePickRepo } from '@/lib/use-pick-repo';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { RepoSourceDialogs } from '@/components/repo/tabs/repo-source-dialogs';
import { useRecentRepos } from '@/lib/recent-repos';
import { useRepoStore } from '@/lib/repo-store';

export function EmptyState() {
  const { t } = useTranslation();
  const pickRepo = usePickRepo();
  const [cloneOpen, setCloneOpen] = useState(false);
  const [initOpen, setInitOpen] = useState(false);
  const recent = useRecentRepos(s => s.paths);
  const addRepo = useRepoStore(s => s.addRepo);
  return <div className="flex min-h-full w-full overflow-y-auto bg-background px-6 py-10">
    <div className="m-auto w-full max-w-md">
      <h1 className="text-xl font-semibold tracking-tight text-foreground">{t('audit.welcome')}</h1>
      <p className="mt-1 text-sm text-muted-foreground">{t('audit.dropHint')}</p>
      <div className="mt-5 flex flex-wrap items-center gap-2">
        <Button onClick={() => void pickRepo()}>{t('emptyState.ctaOpen')}</Button>
        <Button variant="outline" onClick={() => setCloneOpen(true)}>{t('emptyState.ctaClone')}</Button>
        <Button variant="outline" onClick={() => setInitOpen(true)}>{t('emptyState.ctaInit')}</Button>
      </div>
      {recent.length > 0 && <section className="mt-8" aria-label={t('audit.recentRepos')}>
        <h2 className="mb-1 px-2 text-xs font-medium text-muted-foreground">{t('audit.recentRepos')}</h2>
        {recent.map(path => <button key={path} type="button" className="block w-full rounded-md px-2 py-1.5 text-left hover:bg-muted" onClick={() => void addRepo(path)}>
          <span className="block truncate text-sm font-medium">{path.split(/[\\/]/).pop()}</span>
          <span className="block truncate text-xs text-muted-foreground">{path}</span>
        </button>)}
      </section>}
    </div>
    <RepoSourceDialogs cloneOpen={cloneOpen} initOpen={initOpen} onCloseClone={() => setCloneOpen(false)} onCloseInit={() => setInitOpen(false)} />
  </div>;
}
