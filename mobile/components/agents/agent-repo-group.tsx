import { ChevronRight, FolderGit2 } from 'lucide-react-native';
import * as React from 'react';
import { Pressable, View } from 'react-native';

import type { AgentRepoGroup } from '~/components/agents/overview-model';
import { Glyph } from '~/components/glyph';
import { middleTruncate } from '~/components/shared/format';
import { HostBadge } from '~/components/shared/host-badge';
import { StatusPill } from '~/components/shared/status-pill';
import { Icon } from '~/components/ui/icon';
import { Text } from '~/components/ui/text';

export function AgentRepoGroupHeader({
  group,
  showHost,
  onNewThread,
}: {
  group: AgentRepoGroup;
  showHost: boolean;
  onNewThread: (group: AgentRepoGroup) => void;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={`Start a new thread in ${group.repoName}`}
      onPress={() => onNewThread(group)}
      className="active:opacity-70 mb-1.5 flex-row items-center gap-2 px-1">
      <Glyph icon={FolderGit2} size={32} />
      <Text numberOfLines={1} className="text-foreground max-w-40 text-sm font-semibold">
        {group.repoName}
      </Text>
      {showHost ? <HostBadge hostId={group.hostId} name={group.hostName} size="xs" /> : null}
      <View className="flex-1" />
      {group.counts.awaitingApproval > 0 ? (
        <StatusPill
          size="xs"
          tone="warning"
          dot
          label={`${group.counts.awaitingApproval} approval${group.counts.awaitingApproval === 1 ? '' : 's'}`}
        />
      ) : group.counts.running > 0 ? (
        <StatusPill size="xs" tone="branch" dot label={`${group.counts.running} running`} />
      ) : null}
      <Text
        style={{ fontVariant: ['tabular-nums'] }}
        className="text-muted-foreground/70 font-mono text-2xs">
        {group.entries.length}
      </Text>
      <Icon as={ChevronRight} size={12} className="text-muted-foreground/60" />
    </Pressable>
  );
}

export function AgentRepoGroupPath({ path }: { path: string }) {
  return (
    <Text
      numberOfLines={1}
      className="text-muted-foreground/50 mb-4 mt-1.5 px-1 font-mono text-2xs">
      {middleTruncate(path, 52)}
    </Text>
  );
}
