import { Copy, GitCompareArrows, LoaderCircle, SearchX, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { Button } from '@/components/ui/button';
import { toastError } from '@/lib/error-toast';
import type { Commit } from '@/lib/repo-store';
import type { useHistoryQuery } from '@/lib/use-history-query';

export function HistoryNoResults({ onClear }: { onClear: () => void }) {
  const { t } = useTranslation();
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 py-10 text-center">
      <SearchX aria-hidden="true" className="size-9 text-muted-foreground/60" />
      <div>
        <p className="text-sm font-medium">{t('historyFilters.noResultsTitle')}</p>
        <p className="mt-1 max-w-sm text-xs leading-relaxed text-muted-foreground">{t('historyFilters.noResultsHint')}</p>
      </div>
      <Button size="sm" variant="outline" onClick={onClear}>{t('historyFilters.clearAll')}</Button>
    </div>
  );
}

export function HistoryFilterStatus({ history }: { history: ReturnType<typeof useHistoryQuery> }) {
  const { t } = useTranslation();
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 px-4 py-2 text-xs text-muted-foreground" role="status" aria-live="polite">
      {history.loading && <LoaderCircle aria-hidden="true" className="size-3.5 animate-spin" />}
      {history.loading ? t('common.loading') : history.error || (history.commits.length === 0 ? t('audit.noResults') : t('audit.filteredHistory', { count: history.commits.length }))}
      {!history.loading && history.exhausted && !history.error && history.commits.length > 0 && <span className="text-muted-foreground/70">· {t('historyFilters.allLoaded')}</span>}
      {history.error && <Button size="sm" variant="outline" onClick={history.retry}>{t('common.retry')}</Button>}
      {!history.loading && !history.exhausted && !history.error && <Button size="sm" variant="ghost" onClick={history.loadMore}>{t('audit.loadMore')}</Button>}
    </div>
  );
}

export function HistorySelectionToolbar({
  commits,
  onCompare,
  onClear,
}: {
  commits: readonly Commit[];
  onCompare: () => void;
  onClear: () => void;
}) {
  const { t } = useTranslation();
  if (commits.length < 2) return null;
  return (
    <div role="toolbar" aria-label={t('historyFilters.selectionCount', { count: commits.length })} className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border bg-primary/5 px-3 py-1.5 text-xs">
      <span className="mr-auto font-medium">{t('historyFilters.selectionCount', { count: commits.length })}</span>
      {commits.length === 2 && <Button size="xs" variant="outline" onClick={onCompare}><GitCompareArrows aria-hidden="true" />{t('compare.compareSelected')}</Button>}
      <Button size="xs" variant="ghost" onClick={() => {
        void Promise.resolve().then(() => navigator.clipboard.writeText(commits.map(commit => commit.hash).join('\n')))
          .then(() => toast.success(t('historyFilters.hashesCopied', { count: commits.length })))
          .catch(error => toastError(String(error)));
      }}><Copy aria-hidden="true" />{t('historyFilters.copyHashes')}</Button>
      <Button size="xs" variant="ghost" onClick={onClear}><X aria-hidden="true" />{t('historyFilters.clearSelection')}</Button>
    </div>
  );
}
