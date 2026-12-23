import { useSyncExternalStore } from 'react';

import { relativeTime } from '~/components/shared/format';
import { getNow, subscribeNow } from '~/components/shared/use-now';

export function useRelativeTime(value: Parameters<typeof relativeTime>[0]): string {
  const label = () => relativeTime(value, getNow());
  return useSyncExternalStore(subscribeNow, label, label);
}
