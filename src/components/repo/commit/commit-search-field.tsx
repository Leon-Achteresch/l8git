import { ChevronDown, ChevronUp, Loader2, Search, X } from 'lucide-react';
import { useEffect, useState, type Ref } from 'react';
import { useTranslation } from 'react-i18next';

import { SpinIcon } from '@/components/motion/kit';
import { PopIn } from '@/components/motion/pop-in';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  COMMIT_SEARCH_DEBOUNCE_MS,
  COMMIT_SEARCH_MIN_CHARS,
  useRepoStore,
} from '@/lib/repo-store';
import { useUiStore } from '@/lib/ui-store';
import { cn } from '@/lib/utils';

export function CommitSearchField({
  path,
  className,
  inputRef,
  grow = false,
}: {
  path: string;
  className?: string;
  inputRef?: Ref<HTMLInputElement>;
  grow?: boolean;
}) {
  const { t } = useTranslation();
  const searchCommits = useRepoStore(s => s.searchCommits);
  const clearCommitSearch = useRepoStore(s => s.clearCommitSearch);
  const searchSlice = useRepoStore(s => s.commitSearchByPath[path]);
  const activePath = useRepoStore(s => s.activePath);
  const sidebarTab = useUiStore(s => s.sidebarTab);
  const requestCommitSearchMatchStep = useUiStore(s => s.requestCommitSearchMatchStep);
  const [draftQuery, setDraftQuery] = useState('');

  useEffect(() => {
    setDraftQuery('');
    clearCommitSearch(path);
  }, [path, clearCommitSearch]);

  useEffect(() => {
    const q = draftQuery.trim();
    if (q.length > 0 && q.length < COMMIT_SEARCH_MIN_CHARS) {
      clearCommitSearch(path);
      return;
    }
    const timer = window.setTimeout(() => {
      void searchCommits(path, q);
    }, COMMIT_SEARCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [draftQuery, path, searchCommits, clearCommitSearch]);

  const trimmedQuery = draftQuery.trim();
  const queryTooShort =
    trimmedQuery.length > 0 && trimmedQuery.length < COMMIT_SEARCH_MIN_CHARS;
  const hitCount = searchSlice?.hits?.length ?? 0;
  const searchLoading =
    !queryTooShort && !!searchSlice?.loading && !!searchSlice.query.trim();
  const canStepSearchMatches =
    !!trimmedQuery &&
    hitCount > 0 &&
    (sidebarTab === 'history' || (grow && sidebarTab === 'commit')) &&
    activePath === path;

  return (
    <div
      className={cn(
        'group relative min-w-0 flex-1',
        !grow && 'transition-[width] duration-300 ease-out sm:flex-none',
        !grow && (trimmedQuery ? 'sm:w-72' : 'sm:w-44 sm:focus-within:w-72'),
        className,
      )}
    >
      <Search
        aria-hidden
        className='pointer-events-none absolute left-2 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground/70 transition-colors duration-200 group-focus-within:text-foreground'
      />
      <Input
        ref={inputRef}
        value={draftQuery}
        onChange={(e) => setDraftQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && canStepSearchMatches) {
            e.preventDefault();
            requestCommitSearchMatchStep(path, e.shiftKey ? 'prev' : 'next');
          } else if (e.key === 'Escape' && draftQuery) {
            setDraftQuery('');
          }
        }}
        placeholder={t("toolbar.commitSearchPlaceholder")}
        spellCheck={false}
        autoComplete="off"
        aria-label={t("toolbar.commitSearchAria")}
        className={cn('h-8 pl-7', trimmedQuery ? 'pr-[5.75rem]' : 'pr-2')}
      />
      {trimmedQuery && (
        <div className='absolute inset-y-0 right-1 flex items-center gap-0.5'>
          <PopIn>
            <Button
              type='button'
              variant='ghost'
              size='icon-xs'
              className='h-6 w-5 rounded-md text-muted-foreground hover:text-destructive'
              title={t("toolbar.searchClearAria")}
              aria-label={t("toolbar.searchClearAria")}
              onClick={() => setDraftQuery('')}
            >
              <X className='size-3' />
            </Button>
          </PopIn>
          {queryTooShort ? (
            <span
              title={t("toolbar.searchMinCharsTitle", {
                count: COMMIT_SEARCH_MIN_CHARS,
              })}
              className='flex h-[18px] min-w-[18px] items-center justify-center rounded-md bg-muted/70 px-1 text-[0.625rem] font-semibold tabular-nums text-muted-foreground'
            >
              {`${COMMIT_SEARCH_MIN_CHARS}+`}
            </span>
          ) : searchLoading ? (
            <SpinIcon icon={Loader2} className='mx-1 h-3 w-3 shrink-0 text-muted-foreground' />
          ) : (
            <PopIn key={hitCount} title={t("toolbar.searchHitsTitle", { count: hitCount })}>
              <span
                className={cn(
                  'flex h-[18px] min-w-[18px] items-center justify-center rounded-md px-1 text-[0.625rem] font-semibold tabular-nums',
                  hitCount === 0
                    ? 'bg-destructive/10 text-destructive'
                    : 'bg-muted/70 text-muted-foreground',
                )}
              >
                {hitCount > 99 ? '99+' : hitCount}
              </span>
            </PopIn>
          )}
          <Button
            type='button'
            variant='ghost'
            size='icon-xs'
            className='h-6 w-5 rounded-md text-muted-foreground hover:text-foreground'
            disabled={!canStepSearchMatches}
            title={t("toolbar.searchPrevTitle")}
            aria-label={t("toolbar.searchPrevAria")}
            onClick={() => requestCommitSearchMatchStep(path, 'prev')}
          >
            <ChevronUp className='size-3' strokeWidth={2.25} />
          </Button>
          <Button
            type='button'
            variant='ghost'
            size='icon-xs'
            className='h-6 w-5 rounded-md text-muted-foreground hover:text-foreground'
            disabled={!canStepSearchMatches}
            title={t("toolbar.searchNextTitle")}
            aria-label={t("toolbar.searchNextAria")}
            onClick={() => requestCommitSearchMatchStep(path, 'next')}
          >
            <ChevronDown className='size-3' strokeWidth={2.25} />
          </Button>
        </div>
      )}
    </div>
  );
}
