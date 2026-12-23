import { matchQuery, useIsFetching } from '@tanstack/react-query';
import { RotateCw } from 'lucide-react-native';
import type { ComponentProps } from 'react';
import { RefreshControl, type RefreshControlProps } from 'react-native';

import { GlassCircle } from '~/components/ui/glass';
import type { HostQueryKey } from '~/lib/query';
import { palette } from '~/lib/theme';

export function CiReloadButton({
  queryKey,
  ...props
}: { queryKey: HostQueryKey } & Omit<ComponentProps<typeof GlassCircle>, 'icon' | 'color'>) {
  const fetching = useIsFetching({ queryKey }) > 0;
  return (
    <GlassCircle
      icon={RotateCw}
      color={fetching ? palette.foreground : palette.mutedForeground}
      {...props}
    />
  );
}

export function CiRefreshControl({
  queryKeys,
  ...props
}: { queryKeys: readonly HostQueryKey[] } & Omit<RefreshControlProps, 'refreshing' | 'tintColor'>) {
  const refetching = useIsFetching({
    predicate: (query) =>
      query.state.status !== 'pending' &&
      queryKeys.some((queryKey) => matchQuery({ queryKey }, query)),
  });
  return (
    <RefreshControl refreshing={refetching > 0} tintColor={palette.mutedForeground} {...props} />
  );
}
