import {
  ArrowUp,
  Paperclip,
  Settings2,
  Square,
  Sparkles,
} from 'lucide-react-native';
import * as React from 'react';
import { Pressable, ScrollView, TextInput, View } from 'react-native';
import Animated, { FadeIn, FadeOut, LinearTransition } from 'react-native-reanimated';

import { Spinner } from '~/components/shared/spinner';
import { useBottomInset } from '~/components/shared/use-bottom-inset';
import { Button } from '~/components/ui/button';
import { Glass, GlassCircle } from '~/components/ui/glass';
import { Icon } from '~/components/ui/icon';
import { Text } from '~/components/ui/text';
import { pushAgentNotice } from '~/lib/agents/attention';
import type { NativeAgentProvider } from '~/lib/agents/stores';
import { palette } from '~/lib/theme';
import { cn } from '~/lib/utils';

import {
  loadAgentComposerDraft,
  saveAgentComposerDraft,
} from '@desktop/lib/agents/composer-drafts';

import {
  approvalPolicyLabel,
  providerCapabilities,
  providerLabel,
  reasoningEffortLabel,
  sandboxModeLabel,
} from './capabilities';
import type { AgentSettingsSummary } from './settings-sheet';

const MIN_HEIGHT = 40;
const MAX_HEIGHT = 148;

function Chip({
  label,
  onPress,
  disabled,
}: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      className={cn(
        'bg-card/80 active:opacity-70 rounded-full px-3 py-1.5',
        disabled && 'opacity-50'
      )}>
      <Text numberOfLines={1} className="text-muted-foreground max-w-44 text-2xs font-medium">
        {label}
      </Text>
    </Pressable>
  );
}

export interface AgentComposerHandle {
  setDraft: (text: string) => void;
}

export function AgentComposer({
  ref,
  provider,
  path,
  threadId,
  onSend,
  onInterrupt,
  onOpenSettings,
  settings,
  busy,
  disabled,
  sending,
  repoLabel,
}: {
  ref?: React.Ref<AgentComposerHandle>;
  provider: NativeAgentProvider;
  path: string;
  threadId: string | null;
  onSend: (text: string) => void;
  onInterrupt: () => void;
  onOpenSettings: () => void;
  settings: AgentSettingsSummary;
  busy: boolean;
  disabled: boolean;
  sending: boolean;
  repoLabel: string;
}) {
  const [draft, setDraft] = React.useState(
    () => loadAgentComposerDraft(provider, path, threadId).text
  );
  const [height, setHeight] = React.useState(MIN_HEIGHT);
  const bottomInset = useBottomInset(8);
  const capabilities = providerCapabilities(provider);
  const trimmed = draft.trim();
  const canSend = trimmed.length > 0 && !disabled && !sending;

  React.useImperativeHandle(ref, () => ({ setDraft }), []);

  React.useEffect(() => {
    const timer = setTimeout(
      () => saveAgentComposerDraft(provider, path, threadId, { text: draft, attachments: [] }),
      300
    );
    return () => clearTimeout(timer);
  }, [draft, path, provider, threadId]);

  return (
    <Animated.View
      layout={LinearTransition.duration(180)}
      style={{ paddingBottom: bottomInset }}
      className="px-4 pt-2">
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ gap: 6, paddingBottom: 8, paddingRight: 8 }}>
        {capabilities.models ? (
          <Chip label={settings.modelLabel} onPress={onOpenSettings} disabled={disabled} />
        ) : null}
        {capabilities.reasoning && settings.efforts.length > 0 ? (
          <Chip
            label={reasoningEffortLabel(settings.reasoningEffort)}
            onPress={onOpenSettings}
            disabled={disabled}
          />
        ) : null}
        {capabilities.approvalPolicy ? (
          <Chip
            label={approvalPolicyLabel(settings.approvalPolicy)}
            onPress={onOpenSettings}
            disabled={disabled}
          />
        ) : null}
        {capabilities.sandbox ? (
          <Chip
            label={sandboxModeLabel(settings.sandboxMode)}
            onPress={onOpenSettings}
            disabled={disabled}
          />
        ) : null}
      </ScrollView>

      <View className="flex-row items-end gap-2">
        <GlassCircle icon={Settings2} size={44} label="Composer settings" onPress={onOpenSettings} />

        <Glass
          intensity={40}
          style={{ flex: 1, minWidth: 0, borderRadius: 24, paddingHorizontal: 16, paddingVertical: 4, opacity: disabled ? 0.6 : 1 }}>
          <TextInput
            value={draft}
            editable={!disabled}
            multiline
            onChangeText={setDraft}
            onContentSizeChange={(event) =>
              setHeight(
                Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, event.nativeEvent.contentSize.height + 16))
              )
            }
            placeholder={busy ? 'Steer the running turn…' : 'Type a message…'}
            placeholderTextColor={palette.mutedForeground}
            style={{ height, textAlignVertical: 'top' }}
            className="text-foreground py-2 text-sm leading-5"
          />
        </Glass>

        {busy && capabilities.interrupt ? (
          <Animated.View entering={FadeIn.duration(140)} exiting={FadeOut.duration(120)}>
            <Button
              size="icon"
              variant="outline"
              accessibilityLabel="Interrupt the running turn"
              onPress={onInterrupt}
              className="border-destructive/45 h-11 w-11 rounded-full">
              <Icon as={Square} size={13} className="text-destructive" />
            </Button>
          </Animated.View>
        ) : null}

        <Button
          size="icon"
          accessibilityLabel={busy ? 'Steer the agent' : 'Send message'}
          disabled={!canSend}
          onPress={() => onSend(trimmed)}
          className="h-11 w-11 rounded-full">
          {sending ? (
            <Spinner size={15} className="text-primary-foreground" />
          ) : (
            <Icon
              as={busy ? Sparkles : ArrowUp}
              size={16}
              className="text-primary-foreground"
            />
          )}
        </Button>
      </View>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel="Attachments are not available yet"
        onPress={() =>
          pushAgentNotice('File attachments are coming to l8git Remote in a later release.', {
            tone: 'info',
          })
        }
        className="mt-1.5 flex-row items-center gap-1.5 self-start px-2 py-0.5">
        <Icon as={Paperclip} size={10} className="text-muted-foreground/60" />
        <Text className="text-muted-foreground/60 text-2xs">{repoLabel} · attachments coming soon</Text>
      </Pressable>
    </Animated.View>
  );
}
