import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { commitFullMessage } from '@/lib/reflog-store';
import type { RebaseTodoAction } from '@/lib/repo-store';
import { useRepoStore } from '@/lib/repo-store';
import { cn } from '@/lib/utils';
import {
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragStartEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
  AlertTriangle,
  ArrowDown,
  ArrowUp,
  CornerDownRight,
  GripVertical,
  ListOrdered,
  Loader2,
  X,
} from 'lucide-react';
import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { describeRebaseError, isLocalChangesBlock } from './rebase-errors';
import { notifyRebaseResult } from './rebase-feedback';
import {
  REBASE_ACTIONS,
  actionForKey,
  entriesFromCommits,
  isAttached,
  moveEntry,
  summarizeEntries,
  toTodoItems,
  usesMessage,
  validateEntries,
  withFullMessage,
  type RebaseEntry,
} from './rebase-todo';
import { SpinIcon } from "@/components/motion/kit";

const ACTION_TEXT: Record<RebaseTodoAction, string> = {
  pick: 'text-muted-foreground',
  reword: 'text-git-branch',
  squash: 'text-git-modified',
  fixup: 'text-git-modified',
  edit: 'text-git-added',
  drop: 'text-destructive',
};

const ACTION_BORDER: Record<RebaseTodoAction, string> = {
  pick: 'border-border',
  reword: 'border-git-branch/50',
  squash: 'border-git-modified/50',
  fixup: 'border-git-modified/50',
  edit: 'border-git-added/50',
  drop: 'border-destructive/50',
};

const POINTER_SENSOR_OPTIONS = { activationConstraint: { distance: 5 } };
const KEYBOARD_SENSOR_OPTIONS = { coordinateGetter: sortableKeyboardCoordinates };

type EntryRowProps = {
  entry: RebaseEntry;
  index: number;
  count: number;
  disabled: boolean;
  messageLoading?: boolean;
  onAction: (index: number, action: RebaseTodoAction) => void;
  onMessage: (index: number, message: string) => void;
  onMove: (index: number, target: number) => void;
  overlay?: boolean;
};

const EntryRow = memo(function EntryRow({
  registerRef,
  onFocusIndex,
  ...props
}: EntryRowProps & {
  registerRef?: (hash: string, el: HTMLDivElement | null) => void;
  onFocusIndex: (index: number) => void;
}) {
  const { entry, index, disabled, onAction, onMove, overlay = false } = props;
  const {
    attributes,
    listeners,
    setNodeRef,
    transform,
    transition,
    isDragging,
  } = useSortable({ id: entry.hash, disabled });

  const attached = isAttached(entry.action);
  const dropped = entry.action === 'drop';

  function handleKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    const tag = (e.target as HTMLElement).tagName;
    if (
      tag === 'TEXTAREA' ||
      tag === 'INPUT' ||
      tag === 'SELECT' ||
      tag === 'BUTTON'
    )
      return;
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      const delta = e.key === 'ArrowUp' ? -1 : 1;
      if (e.altKey || e.metaKey || e.ctrlKey) onMove(index, index + delta);
      else onFocusIndex(index + delta);
      return;
    }
    const next = actionForKey(e.key);
    if (!next) return;
    e.preventDefault();
    onAction(index, next);
  }

  return (
    <div
      ref={el => {
        setNodeRef(el);
        registerRef?.(entry.hash, el);
      }}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      tabIndex={overlay ? -1 : 0}
      role='listitem'
      onKeyDown={handleKeyDown}
      aria-label={`${entry.shortHash} ${entry.subject}`}
      className={cn(
        'flex flex-col gap-1.5 rounded-lg border border-border/60 bg-card px-2 py-1.5 outline-none transition-colors select-none',
        'focus-visible:border-primary/60 focus-visible:ring-2 focus-visible:ring-primary/20',
        attached && 'ml-6 border-dashed bg-muted/30',
        dropped && 'opacity-60',
        isDragging && !overlay && 'opacity-30',
        overlay && 'shadow-xl ring-2 ring-primary/30'
      )}
    >
      <EntryRowContent {...props} attributes={attributes} listeners={listeners} />
    </div>
  );
});

const EntryRowContent = memo(function EntryRowContent({
  entry,
  index,
  count,
  disabled,
  messageLoading = false,
  onAction,
  onMessage,
  onMove,
  overlay = false,
  attributes,
  listeners,
}: EntryRowProps & Pick<ReturnType<typeof useSortable>, 'attributes' | 'listeners'>) {
  const { t } = useTranslation();
  const [actionsUsed, setActionsUsed] = useState(false);
  const dropped = entry.action === 'drop';

  return (
    <>
      <div className='flex items-center gap-2'>
        <Button
          type='button'
          variant='ghost'
          size='icon-xs'
          className='cursor-grab touch-none text-muted-foreground active:cursor-grabbing'
          aria-label={t('rebaseEditor.dragHandleAria')}
          disabled={disabled}
          {...listeners}
          {...attributes}
        >
          <GripVertical />
        </Button>
        {isAttached(entry.action) ? (
          <CornerDownRight className='h-3.5 w-3.5 shrink-0 text-git-modified' />
        ) : null}
        <span className='shrink-0 font-mono text-[0.6875rem] text-muted-foreground'>
          {entry.shortHash}
        </span>
        <span
          className={cn(
            'min-w-0 flex-1 truncate text-sm',
            dropped && 'line-through decoration-destructive/60'
          )}
          title={entry.subject}
        >
          {entry.subject}
        </span>
        <Select
          value={entry.action}
          onValueChange={value => onAction(index, value as RebaseTodoAction)}
          onOpenChange={open => {
            if (open) setActionsUsed(true);
          }}
          disabled={disabled}
        >
          <SelectTrigger
            size='sm'
            aria-label={t('rebaseEditor.actionAria')}
            className={cn('w-44 shrink-0', ACTION_TEXT[entry.action])}
            onFocus={() => setActionsUsed(true)}
          >
            <SelectValue>{t(`rebaseEditor.action_${entry.action}`)}</SelectValue>
          </SelectTrigger>
          {actionsUsed ? (
            <SelectContent>
              {REBASE_ACTIONS.map(a => (
                <SelectItem key={a} value={a}>
                  {t(`rebaseEditor.action_${a}`)}
                </SelectItem>
              ))}
            </SelectContent>
          ) : null}
        </Select>
        <div className='flex shrink-0 items-center'>
          <Button
            type='button'
            variant='ghost'
            size='icon-xs'
            disabled={disabled || index === 0}
            onClick={() => onMove(index, index - 1)}
            aria-label={t('rebaseEditor.moveUp')}
          >
            <ArrowUp />
          </Button>
          <Button
            type='button'
            variant='ghost'
            size='icon-xs'
            disabled={disabled || index === count - 1}
            onClick={() => onMove(index, index + 1)}
            aria-label={t('rebaseEditor.moveDown')}
          >
            <ArrowDown />
          </Button>
        </div>
      </div>
      {usesMessage(entry.action) && !overlay ? (
        <Textarea
          value={messageLoading ? '' : entry.message}
          onChange={e => onMessage(index, e.target.value)}
          placeholder={
            messageLoading
              ? t('rebaseEditor.messageLoading')
              : t('rebaseEditor.messagePlaceholder')
          }
          disabled={disabled || messageLoading}
          spellCheck={false}
          rows={3}
          className='min-h-14 font-mono text-xs'
        />
      ) : null}
    </>
  );
});

export function RebaseInteractiveEditor({
  open,
  onClose,
  path,
  base,
  preset,
}: {
  open: boolean;
  onClose: () => void;
  path: string;
  base?: string | null;
  preset?: { hash: string; action: RebaseTodoAction } | null;
}) {
  const { t } = useTranslation();
  const rebaseTodoPreview = useRepoStore(s => s.rebaseTodoPreview);
  const rebaseInteractive = useRepoStore(s => s.rebaseInteractive);
  const commitCount = useRepoStore(s => s.repos[path]?.commits.length ?? 0);
  const currentBranch = useRepoStore(s => s.repos[path]?.branch ?? '');
  const rebaseInProgress = useRepoStore(
    s => s.rebaseState[path]?.in_progress ?? false
  );

  const fallbackBase = `HEAD~${Math.max(1, Math.min(10, commitCount - 1))}`;
  const fallbackRef = useRef(fallbackBase);
  fallbackRef.current = fallbackBase;
  const [baseRef, setBaseRef] = useState(base?.trim() || fallbackBase);
  const [entries, setEntries] = useState<RebaseEntry[]>([]);
  const [order, setOrder] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [autostash, setAutostash] = useState(true);
  const [busy, setBusy] = useState(false);
  const [armed, setArmed] = useState(false);
  const [dragId, setDragId] = useState<string | null>(null);
  const [messageLoading, setMessageLoading] = useState<Record<string, boolean>>(
    {}
  );

  const presetHash = preset?.hash ?? null;
  const presetAction = preset?.action ?? null;
  const presetRef = useRef(preset ?? null);
  const previewToken = useRef(0);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());
  const pendingFocus = useRef<number | null>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, POINTER_SENSOR_OPTIONS),
    useSensor(KeyboardSensor, KEYBOARD_SENSOR_OPTIONS)
  );

  useEffect(() => {
    if (!open) return;
    presetRef.current =
      presetHash && presetAction
        ? { hash: presetHash, action: presetAction }
        : null;
    setBaseRef(base?.trim() || fallbackRef.current);
    setEntries([]);
    setOrder([]);
    setError(null);
    setLoadError(null);
    setArmed(false);
    setBusy(false);
    setAutostash(true);
  }, [open, base, presetHash, presetAction]);

  useEffect(() => {
    const token = ++previewToken.current;
    if (!open) return;
    const target = baseRef.trim();
    if (!target) {
      setEntries([]);
      setOrder([]);
      setLoadError(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setArmed(false);
    setEntries([]);
    setOrder([]);
    setLoadError(null);
    const handle = window.setTimeout(() => {
      rebaseTodoPreview(path, target)
        .then(list => {
          if (previewToken.current !== token) return;
          setEntries(entriesFromCommits(list, presetRef.current));
          setOrder(list.map(c => c.hash));
          presetRef.current = null;
          setLoading(false);
        })
        .catch(err => {
          if (previewToken.current !== token) return;
          setEntries([]);
          setOrder([]);
          setLoadError(describeRebaseError(err));
          setLoading(false);
        });
    }, 250);
    return () => {
      window.clearTimeout(handle);
      if (previewToken.current === token) ++previewToken.current;
    };
  }, [open, path, baseRef, rebaseTodoPreview]);

  useEffect(() => {
    if (!open) return;
    const pending = entries.filter(
      e => usesMessage(e.action) && !e.messageLoaded && !messageLoading[e.hash]
    );
    if (pending.length === 0) return;
    setMessageLoading(prev => {
      const next = { ...prev };
      for (const e of pending) next[e.hash] = true;
      return next;
    });
    for (const target of pending) {
      void commitFullMessage(path, target.hash)
        .then(full => {
          setEntries(prev => withFullMessage(prev, target.hash, full));
        })
        .catch(err => {
          setError(describeRebaseError(err));
          setEntries(prev =>
            prev.map(e =>
              e.hash === target.hash ? { ...e, messageLoaded: true, messageFailed: true } : e
            )
          );
        })
        .finally(() => {
          setMessageLoading(prev => {
            const { [target.hash]: _removed, ...rest } = prev;
            return rest;
          });
        });
    }
  }, [open, path, entries, messageLoading]);

  useEffect(() => {
    if (pendingFocus.current == null) return;
    const target = entries[pendingFocus.current];
    pendingFocus.current = null;
    if (target) rowRefs.current.get(target.hash)?.focus();
  }, [entries]);

  const dismiss = useCallback(() => {
    if (busy) return;
    onClose();
  }, [busy, onClose]);

  useEffect(() => {
    if (!open) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape' && !e.defaultPrevented) dismiss();
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, dismiss]);

  const issue = useMemo(() => validateEntries(entries), [entries]);
  const incompleteMessages = entries.some(
    entry => usesMessage(entry.action) && (!entry.messageLoaded || entry.messageFailed)
  );
  const failedMessages = entries.some(
    entry => usesMessage(entry.action) && entry.messageFailed
  );
  const summary = useMemo(
    () => summarizeEntries(entries, order),
    [entries, order]
  );

  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const orderKey = entries.map(e => e.hash).join(' ');
  const sortableIds = useMemo(() => orderKey.split(' '), [orderKey]);

  const registerRef = useCallback((hash: string, el: HTMLDivElement | null) => {
    if (el) rowRefs.current.set(hash, el);
    else rowRefs.current.delete(hash);
  }, []);

  const setAction = useCallback((index: number, action: RebaseTodoAction) => {
    setArmed(false);
    setEntries(prev =>
      prev.map((e, i) => (i === index ? { ...e, action } : e))
    );
  }, []);

  const setMessage = useCallback((index: number, message: string) => {
    setEntries(prev =>
      prev.map((e, i) => (i === index ? { ...e, message } : e))
    );
  }, []);

  const move = useCallback((index: number, target: number) => {
    if (target < 0 || target >= entriesRef.current.length) return;
    setArmed(false);
    pendingFocus.current = target;
    setEntries(prev => moveEntry(prev, index, target));
  }, []);

  const focusIndex = useCallback((index: number) => {
    const list = entriesRef.current;
    const target = list[Math.max(0, Math.min(list.length - 1, index))];
    if (target) rowRefs.current.get(target.hash)?.focus();
  }, []);

  function handleDragStart(event: DragStartEvent) {
    setDragId(String(event.active.id));
  }

  function handleDragEnd(event: DragEndEvent) {
    setDragId(null);
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    setArmed(false);
    setEntries(prev => {
      const from = prev.findIndex(e => e.hash === active.id);
      const to = prev.findIndex(e => e.hash === over.id);
      if (from < 0 || to < 0) return prev;
      return arrayMove(prev, from, to);
    });
  }

  async function start() {
    if (issue || busy || loading || loadError || rebaseInProgress || incompleteMessages) return;
    if (summary.dropped > 0 && !armed) {
      setArmed(true);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const res = await rebaseInteractive(
        path,
        baseRef.trim(),
        toTodoItems(entries),
        autostash
      );
      notifyRebaseResult(path, res);
      onClose();
    } catch (err) {
      setError(describeRebaseError(err));
      if (isLocalChangesBlock(err)) setAutostash(true);
    } finally {
      setBusy(false);
      setArmed(false);
    }
  }

  if (!open) return null;

  const dragEntry = dragId
    ? (entries.find(e => e.hash === dragId) ?? null)
    : null;
  const issueText =
    issue === 'firstSquash'
      ? t('rebase.errors.firstSquash')
      : issue === 'allDropped'
        ? t('rebase.errors.allDropped')
        : null;

  return createPortal(
    <div
      role='dialog'
      aria-modal='true'
      aria-label={t('rebaseEditor.dialogAria')}
      className='fixed inset-0 z-[100] grid place-items-center bg-black/20 p-4 dark:bg-black/45'
      onClick={dismiss}
    >
      <div
        className='flex max-h-[88vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-border bg-card shadow-xl'
        onClick={e => e.stopPropagation()}
      >
        <header className='flex items-center justify-between gap-2 border-b border-border/60 px-4 py-3'>
          <div className='min-w-0'>
            <h2 className='flex items-center gap-2 font-heading text-base font-medium'>
              <ListOrdered className='h-4 w-4' />
              {t('rebaseEditor.title')}
            </h2>
            <p className='truncate text-xs text-muted-foreground'>
              {t('rebaseEditor.subtitle', {
                branch: currentBranch || t('rebase.headFallback'),
              })}
            </p>
          </div>
          <Button
            type='button'
            variant='ghost'
            size='icon-sm'
            onClick={dismiss}
            disabled={busy}
            aria-label={t('dialogs.closeAria')}
          >
            <X className='h-4 w-4' />
          </Button>
        </header>

        <div className='grid gap-2 border-b border-border/60 px-4 py-3'>
          <div className='grid gap-1'>
            <Label htmlFor='rebase-editor-base'>
              {t('rebaseEditor.baseLabel')}
            </Label>
            <Input
              id='rebase-editor-base'
              value={baseRef}
              onChange={e => setBaseRef(e.target.value)}
              placeholder={t('rebaseEditor.basePlaceholder')}
              spellCheck={false}
              disabled={busy}
              className='font-mono text-xs'
            />
            <p className='text-[0.6875rem] text-muted-foreground'>
              {t('rebaseEditor.baseHint')}
            </p>
          </div>
          {rebaseInProgress ? (
            <p className='flex items-start gap-2 rounded-md border border-git-modified/40 bg-git-modified/10 p-2 text-xs'>
              <AlertTriangle className='mt-0.5 h-3.5 w-3.5 shrink-0 text-git-modified' />
              {t('rebase.errors.alreadyInProgress')}
            </p>
          ) : null}
        </div>

        <div className='min-h-0 flex-1 overflow-y-auto px-4 py-3'>
          {loading ? (
            <p className='flex items-center gap-2 py-6 text-xs text-muted-foreground'>
              <SpinIcon icon={Loader2} className='h-3.5 w-3.5 ' />
              {t('rebaseEditor.loading')}
            </p>
          ) : loadError ? (
            <p className='flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-2 text-xs text-destructive'>
              <AlertTriangle className='mt-0.5 h-3.5 w-3.5 shrink-0' />
              {loadError}
            </p>
          ) : entries.length === 0 ? (
            <p className='py-6 text-center text-xs text-muted-foreground'>
              {t('rebaseEditor.empty')}
            </p>
          ) : (
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              onDragStart={handleDragStart}
              onDragEnd={handleDragEnd}
            >
              <SortableContext
                items={sortableIds}
                strategy={verticalListSortingStrategy}
              >
                <div role='list' className='grid gap-1.5'>
                  {entries.map((entry, index) => (
                    <EntryRow
                      key={entry.hash}
                      entry={entry}
                      index={index}
                      count={entries.length}
                      disabled={busy}
                      messageLoading={!!messageLoading[entry.hash]}
                      registerRef={registerRef}
                      onAction={setAction}
                      onMessage={setMessage}
                      onMove={move}
                      onFocusIndex={focusIndex}
                    />
                  ))}
                </div>
              </SortableContext>
              <DragOverlay dropAnimation={{ duration: 150 }}>
                {dragEntry ? (
                  <EntryRow
                    entry={dragEntry}
                    index={0}
                    count={entries.length}
                    disabled
                    onAction={() => {}}
                    onMessage={() => {}}
                    onMove={() => {}}
                    onFocusIndex={() => {}}
                    overlay
                  />
                ) : null}
              </DragOverlay>
            </DndContext>
          )}
        </div>

        <footer className='grid gap-2 border-t border-border/60 px-4 py-3'>
          <p className='text-[0.6875rem] text-muted-foreground'>
            {t('rebaseEditor.shortcuts')}
          </p>
          <div className='flex flex-wrap items-center gap-1.5 text-[0.6875rem]'>
            <span className='text-muted-foreground'>
              {t('rebaseEditor.summaryLabel')}
            </span>
            {REBASE_ACTIONS.filter(a => summary.counts[a] > 0).map(a => (
              <span
                key={a}
                className={cn(
                  'rounded border px-1.5 py-0.5 font-mono',
                  ACTION_TEXT[a],
                  ACTION_BORDER[a]
                )}
              >
                {summary.counts[a]}× {t(`rebaseBanner.action_${a}`)}
              </span>
            ))}
            {summary.reordered ? (
              <span className='rounded border border-git-branch/50 px-1.5 py-0.5 text-git-branch'>
                {t('rebaseEditor.summaryReordered')}
              </span>
            ) : null}
            {!summary.changed && entries.length > 0 ? (
              <span className='text-muted-foreground'>
                {t('rebaseEditor.summaryUnchanged')}
              </span>
            ) : null}
          </div>

          <label className='flex items-center gap-2 text-xs'>
            <Checkbox
              checked={autostash}
              onCheckedChange={checked => setAutostash(checked === true)}
              disabled={busy}
            />
            {t('rebase.autostashLabel')}
          </label>

          {issueText ? (
            <p className='flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-2 text-xs text-destructive'>
              <AlertTriangle className='mt-0.5 h-3.5 w-3.5 shrink-0' />
              {issueText}
            </p>
          ) : null}
          {error ? (
            <p className='flex items-start gap-2 rounded-md border border-destructive/40 bg-destructive/10 p-2 text-xs text-destructive'>
              <AlertTriangle className='mt-0.5 h-3.5 w-3.5 shrink-0' />
              {error}
            </p>
          ) : null}
          {failedMessages ? (
            <Button type='button' size='sm' variant='outline' disabled={busy} onClick={() => {
              setError(null);
              setEntries(previous => previous.map(entry => entry.messageFailed
                ? { ...entry, messageLoaded: false, messageFailed: false }
                : entry));
            }}>
              {t('common.retry')}
            </Button>
          ) : null}
          {armed ? (
            <p className='rounded-md border border-git-modified/40 bg-git-modified/10 p-2 text-xs'>
              {t('rebaseEditor.dropConfirm', { count: summary.dropped })}
            </p>
          ) : null}

          <div className='flex justify-end gap-2'>
            <Button
              type='button'
              variant='ghost'
              size='sm'
              onClick={dismiss}
              disabled={busy}
            >
              {t('common.cancel')}
            </Button>
            <Button
              type='button'
              size='sm'
              variant={armed ? 'destructive' : 'default'}
              onClick={() => void start()}
              disabled={busy || loading || !!loadError || rebaseInProgress || incompleteMessages || !!issue || entries.length === 0}
            >
              {busy
                ? t('rebase.submitBusy')
                : armed
                  ? t('rebaseEditor.startConfirm')
                  : t('rebaseEditor.start')}
            </Button>
          </div>
        </footer>
      </div>
    </div>,
    document.body
  );
}
