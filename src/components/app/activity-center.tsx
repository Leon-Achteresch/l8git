import { useState } from 'react';
import { Activity } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { deferredDialog } from '@/components/ui/deferred-dialog';
import { useSpinnerDelay } from '@/components/repo/remote/remote-options';
import { useRemoteOps } from '@/lib/remote-ops';
import { useInboxStore } from '@/lib/inbox-store';

const ActivityDialog = deferredDialog(() => import('@/components/app/activity-dialog').then(m => m.ActivityDialog));

export function ActivityCenter({ quiet = false }: { quiet?: boolean } = {}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const activeCount = useRemoteOps(s => s.ops.length);
  const running = useSpinnerDelay(activeCount > 0);
  const history = useRemoteOps(s => s.history);
  const errors = useInboxStore(s => s.errors);
  const count = activeCount + history.filter(op => op.status === 'failed').length + errors.length;
  const unresolved = history.some((op, i) =>
    op.status === 'failed' && !history.slice(0, i).some(later => later.repoPath === op.repoPath && later.op === op.op && later.status !== 'failed'),
  );
  return <>
    {(!quiet || running || unresolved || errors.length > 0) && <Button variant="ghost" size="icon" className="relative size-7" aria-label={t('audit.activity')} title={t('audit.activity')} onClick={() => setOpen(true)}>
      <Activity className="size-4" />
      {count > 0 && <span className="absolute right-0 top-0 size-1.5 rounded-full bg-primary" />}
    </Button>}
    <ActivityDialog open={open} onOpenChange={setOpen} />
  </>;
}
