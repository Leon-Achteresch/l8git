import { Cloud, GitBranch, MoreVertical, Plus, Tag as TagIcon } from 'lucide-react-native';
import * as React from 'react';
import { FlatList, Pressable, RefreshControl, View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';

import { EmptyState } from '~/components/empty-state';
import {
  BranchActionSheet,
  CreateBranchSheet,
  TagActionSheet,
} from '~/components/repo/branches/branch-sheets';
import {
  useBranchActivity,
  useRepoOverview,
  useRepoRefresh,
  useRepoScope,
  useUpstreamSync,
} from '~/components/repo/git-queries';
import { GitToast, useGitToast } from '~/components/repo/git-toast';
import type { Branch, TagRef } from '~/components/repo/git-types';
import { SearchField } from '~/components/repo/history/search-field';
import { OfflineState, QueryErrorState } from '~/components/repo/repo-states';
import { useRepoRoute } from '~/lib/repo/route';
import { middleTruncate, shortHash } from '~/components/shared/format';
import { BranchRow } from '~/components/shared/branch-row';
import { PressableRow } from '~/components/shared/pressable-row';
import { StatusPill } from '~/components/shared/status-pill';
import { SkeletonList } from '~/components/skeleton-list';
import { Glass, GlassCircle } from '~/components/ui/glass';
import { Icon } from '~/components/ui/icon';
import { Text } from '~/components/ui/text';
import { palette } from '~/lib/theme';
import { cn } from '~/lib/utils';

type Segment = 'local' | 'remote' | 'tags';

const SEGMENT_LABEL: Record<Segment, string> = {
  local: 'Local',
  remote: 'Remote',
  tags: 'Tags',
};

const TAG_TONE = {
  lightweight: 'neutral',
  annotated: 'branch',
  signed: 'success',
} as const;

function SegmentChip({
  segment,
  active,
  count,
  onPress,
}: {
  segment: Segment;
  active: boolean;
  count: number;
  onPress: () => void;
}) {
  const inner = (
    <>
      <Text
        className={
          active
            ? 'text-primary-foreground text-sm font-semibold'
            : 'text-foreground text-sm font-medium'
        }>
        {SEGMENT_LABEL[segment]}
      </Text>
      <Text
        style={{ fontVariant: ['tabular-nums'] }}
        className={cn('text-xs', active ? 'text-primary-foreground/60' : 'text-muted-foreground')}>
        {count}
      </Text>
    </>
  );
  const shape = {
    height: 36,
    borderRadius: 18,
    paddingHorizontal: 14,
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 6,
  };
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityState={{ selected: active }}
      accessibilityLabel={SEGMENT_LABEL[segment]}
      onPress={onPress}
      className="active:opacity-70">
      {active ? (
        <View style={[shape, { backgroundColor: palette.primary }]}>{inner}</View>
      ) : (
        <Glass style={shape}>{inner}</Glass>
      )}
    </Pressable>
  );
}

function SegmentBar({
  value,
  counts,
  onChange,
}: {
  value: Segment;
  counts: Record<Segment, number>;
  onChange: (next: Segment) => void;
}) {
  return (
    <View className="flex-row items-center gap-2">
      {(Object.keys(SEGMENT_LABEL) as Segment[]).map((segment) => (
        <SegmentChip
          key={segment}
          segment={segment}
          active={segment === value}
          count={counts[segment]}
          onPress={() => onChange(segment)}
        />
      ))}
    </View>
  );
}

function TagRowItem({
  tag,
  first,
  last,
  onPress,
}: {
  tag: TagRef;
  first: boolean;
  last: boolean;
  onPress: () => void;
}) {
  return (
    <PressableRow first={first} last={last} onPress={onPress} onLongPress={onPress}>
      <View className="flex-row items-center gap-3 py-3.5 pl-4 pr-3">
        <View
          style={{ backgroundColor: `${palette.git.tag}26` }}
          className="h-11 w-11 items-center justify-center rounded-full">
          <Icon as={TagIcon} size={17} color={palette.git.tag} />
        </View>
        <View className="min-w-0 flex-1 gap-0.5">
          <Text numberOfLines={1} className="text-foreground text-base font-semibold">
            {middleTruncate(tag.name, 38)}
          </Text>
          <View className="flex-row items-center gap-1.5">
            <Text
              style={{ fontVariant: ['tabular-nums'] }}
              className="text-muted-foreground font-mono text-xs">
              {shortHash(tag.commit)}
            </Text>
            <Text numberOfLines={1} className="text-muted-foreground flex-1 text-xs">
              {[tag.message?.trim(), tag.tagger].filter(Boolean).join(' · ')}
            </Text>
          </View>
        </View>
        <StatusPill label={tag.kind} tone={TAG_TONE[tag.kind] ?? 'neutral'} size="xs" />
        <Icon as={MoreVertical} size={15} color={palette.mutedForeground} />
      </View>
    </PressableRow>
  );
}

export default function RepoBranchesScreen() {
  const { hostId, repoPath } = useRepoRoute();
  const scope = useRepoScope(hostId, repoPath);
  const toast = useGitToast();
  const refreshRepo = useRepoRefresh(scope);

  const overview = useRepoOverview(scope);
  const olderHost = overview.data !== undefined && !overview.data.upstream_sync;
  const activity = useBranchActivity(scope, olderHost);
  const upstreamCounts = useUpstreamSync(scope, olderHost);
  const upstream = overview.data?.upstream_sync ?? upstreamCounts.data;

  const [segment, setSegment] = React.useState<Segment>('local');
  const [filter, setFilter] = React.useState('');
  const [branchTarget, setBranchTarget] = React.useState<Branch | null>(null);
  const [tagTarget, setTagTarget] = React.useState<TagRef | null>(null);
  const [creating, setCreating] = React.useState(false);

  const currentBranch = overview.data?.branch ?? '';

  const dates = React.useMemo(() => {
    const map = new Map<string, string>();
    for (const entry of activity.data ?? []) {
      map.set(`${entry.is_remote ? 'r' : 'l'}:${entry.name}`, entry.last_commit_at);
    }
    return map;
  }, [activity.data]);

  const branches = overview.data?.branches ?? [];
  const tags = overview.data?.tags ?? [];

  const counts = React.useMemo<Record<Segment, number>>(
    () => ({
      local: branches.filter((branch) => !branch.is_remote).length,
      remote: branches.filter((branch) => branch.is_remote).length,
      tags: tags.length,
    }),
    [branches, tags]
  );

  const needle = filter.trim().toLowerCase();

  const sortedBranches = React.useMemo(() => {
    const wantRemote = segment === 'remote';
    return branches
      .filter((branch) => branch.is_remote === wantRemote)
      .sort((a, b) => {
        if (a.is_current !== b.is_current) {
          return a.is_current ? -1 : 1;
        }
        return a.name.localeCompare(b.name);
      });
  }, [branches, segment]);

  const sortedTags = React.useMemo(
    () => [...tags].sort((a, b) => b.name.localeCompare(a.name)),
    [tags]
  );

  const visibleBranches = React.useMemo(
    () =>
      needle
        ? sortedBranches.filter((branch) => branch.name.toLowerCase().includes(needle))
        : sortedBranches,
    [needle, sortedBranches]
  );

  const visibleTags = React.useMemo(
    () => (needle ? sortedTags.filter((tag) => tag.name.toLowerCase().includes(needle)) : sortedTags),
    [needle, sortedTags]
  );

  const currentAhead = upstream?.ahead ?? null;
  const branchCount = visibleBranches.length;
  const tagCount = visibleTags.length;

  const renderBranch = React.useCallback(
    ({ item, index }: { item: Branch; index: number }) => (
      <BranchRow
        name={item.name}
        current={item.is_current}
        remote={item.is_remote}
        tip={item.tip}
        behind={item.behind ?? null}
        ahead={item.is_current ? currentAhead : null}
        date={item.committed_at ?? dates.get(`${item.is_remote ? 'r' : 'l'}:${item.name}`) ?? null}
        first={index === 0}
        last={index === branchCount - 1}
        onPress={() => setBranchTarget(item)}
        onLongPress={() => setBranchTarget(item)}
        trailing={<Icon as={MoreVertical} size={15} color={palette.mutedForeground} />}
      />
    ),
    [branchCount, currentAhead, dates]
  );

  const renderTag = React.useCallback(
    ({ item, index }: { item: TagRef; index: number }) => (
      <TagRowItem
        tag={item}
        first={index === 0}
        last={index === tagCount - 1}
        onPress={() => setTagTarget(item)}
      />
    ),
    [tagCount]
  );

  if (!scope.online) {
    return (
      <View className="bg-background flex-1">
        <OfflineState hostId={hostId} />
      </View>
    );
  }

  const listEmpty =
    segment === 'tags' ? (
      <EmptyState
        icon={TagIcon}
        title={needle ? 'No matching tags' : 'No tags yet'}
        description={
          needle ? 'Try another name.' : 'Tag a commit from the history screen to mark a release.'
        }
      />
    ) : (
      <EmptyState
        icon={segment === 'remote' ? Cloud : GitBranch}
        title={
          needle
            ? 'No matching branches'
            : segment === 'remote'
              ? 'No remote branches'
              : 'No local branches'
        }
        description={
          needle
            ? 'Try another name.'
            : segment === 'remote'
              ? 'Fetch the repository to see remote-tracking branches.'
              : 'Create a branch to start working on something new.'
        }
      />
    );

  return (
    <View className="bg-background flex-1">
      <View className="gap-2.5 px-5 pb-3 pt-1">
        <View className="flex-row items-center gap-2.5">
          <SearchField
            value={filter}
            onChangeText={setFilter}
            placeholder={segment === 'tags' ? 'Filter tags' : 'Filter branches'}
            className="flex-1"
          />
          <GlassCircle icon={Plus} label="New branch" size={46} onPress={() => setCreating(true)} />
        </View>
        <SegmentBar value={segment} counts={counts} onChange={setSegment} />
        {currentBranch ? (
          <View className="flex-row items-center gap-2 px-1">
            <Icon as={GitBranch} size={12} color={palette.foreground} />
            <Text numberOfLines={1} className="text-muted-foreground flex-1 text-xs">
              on <Text className="text-foreground text-xs font-medium">{currentBranch}</Text>
            </Text>
            {upstream && (upstream.ahead > 0 || upstream.behind > 0) ? (
              <View className="flex-row gap-1">
                {upstream.ahead > 0 ? (
                  <StatusPill label={`↑${upstream.ahead}`} tone="added" size="xs" mono />
                ) : null}
                {upstream.behind > 0 ? (
                  <StatusPill label={`↓${upstream.behind}`} tone="removed" size="xs" mono />
                ) : null}
              </View>
            ) : null}
          </View>
        ) : null}
      </View>

      {overview.isError ? (
        <View className="px-5">
          <QueryErrorState
            title="Could not load branches"
            error={overview.error}
            onRetry={() => void overview.refetch()}
          />
        </View>
      ) : overview.isPending ? (
        <View className="px-5 pt-1">
          <SkeletonList rows={7} />
        </View>
      ) : segment === 'tags' ? (
        <Animated.View key="tags" entering={FadeIn.duration(160)} className="flex-1">
          <FlatList
            strictMode
            data={visibleTags}
            windowSize={9}
            keyExtractor={(tag) => tag.name}
            contentContainerClassName="px-5 pb-24"
            showsVerticalScrollIndicator={false}
            ListEmptyComponent={listEmpty}
            refreshControl={
              <RefreshControl
                refreshing={overview.isRefetching}
                onRefresh={refreshRepo}
                tintColor={palette.mutedForeground}
              />
            }
            renderItem={renderTag}
          />
        </Animated.View>
      ) : (
        <Animated.View key={segment} entering={FadeIn.duration(160)} className="flex-1">
          <FlatList
            strictMode
            data={visibleBranches}
            windowSize={9}
            keyExtractor={(branch) => `${branch.is_remote ? 'r' : 'l'}:${branch.name}`}
            contentContainerClassName="px-5 pb-24"
            showsVerticalScrollIndicator={false}
            ListEmptyComponent={listEmpty}
            refreshControl={
              <RefreshControl
                refreshing={overview.isRefetching}
                onRefresh={refreshRepo}
                tintColor={palette.mutedForeground}
              />
            }
            renderItem={renderBranch}
          />
        </Animated.View>
      )}

      <BranchActionSheet
        scope={scope}
        branch={branchTarget}
        currentBranch={currentBranch}
        toast={toast}
        onClose={() => setBranchTarget(null)}
      />
      <TagActionSheet
        scope={scope}
        tag={tagTarget}
        toast={toast}
        onClose={() => setTagTarget(null)}
      />
      <CreateBranchSheet
        scope={scope}
        visible={creating}
        baseRef={currentBranch}
        toast={toast}
        onClose={() => setCreating(false)}
      />
      <GitToast notice={toast.notice} onDismiss={toast.dismiss} />
    </View>
  );
}
