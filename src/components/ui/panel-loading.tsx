import { LoaderCircle } from 'lucide-react';
import { useTranslation } from 'react-i18next';
export function PanelLoading({ label }: { label?: string }) {
  const { t } = useTranslation();
  return <div role="status" aria-busy="true" aria-label={label ?? t('common.loading')} className="flex h-full min-h-32 flex-1 items-center justify-center text-muted-foreground transition-opacity delay-200 duration-75 starting:opacity-0"><LoaderCircle className="size-4 motion-safe:animate-spin" /></div>;
}
