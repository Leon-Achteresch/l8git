import * as Haptics from 'expo-haptics';
import * as React from 'react';
import {
  Animated,
  Easing,
  Platform,
  Pressable,
  StyleSheet,
  View,
  type ViewStyle,
} from 'react-native';
import { useReducedMotion } from 'react-native-reanimated';

import { palette } from '~/lib/theme';
import { cn } from '~/lib/utils';

const PRESS_IN_MS = 90;
const PRESS_OUT_MS = 180;
const PRESS_EASING = Easing.inOut(Easing.quad);
const PRESS_SCALE = { inputRange: [0, 1], outputRange: [1, 0.988] };

const styles = StyleSheet.create({
  clip: { overflow: 'hidden' },
  highlight: { backgroundColor: palette.accent },
});

export type PressableRowProps = {
  children: React.ReactNode;
  onPress?: () => void;
  onLongPress?: () => void;
  disabled?: boolean;
  selected?: boolean;
  first?: boolean;
  last?: boolean;
  flat?: boolean;
  haptic?: boolean;
  accessibilityLabel?: string;
  className?: string;
  style?: ViewStyle;
};

export function PressableRow({
  children,
  onPress,
  onLongPress,
  disabled = false,
  selected = false,
  first = false,
  last = false,
  flat = false,
  haptic = true,
  accessibilityLabel,
  className,
  style,
}: PressableRowProps) {
  const [pressed] = React.useState(() => new Animated.Value(0));
  const scale = React.useMemo(() => pressed.interpolate(PRESS_SCALE), [pressed]);
  const reducedMotion = useReducedMotion();
  const interactive = Boolean(onPress || onLongPress) && !disabled;

  const animatePress = (toValue: number, duration: number) => {
    Animated.timing(pressed, {
      toValue,
      duration: reducedMotion ? 0 : duration,
      easing: PRESS_EASING,
      useNativeDriver: Platform.OS !== 'web',
    }).start();
  };

  const handleLongPress = React.useCallback(() => {
    if (!onLongPress) {
      return;
    }
    if (haptic && Platform.OS !== 'web') {
      void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    }
    onLongPress();
  }, [haptic, onLongPress]);

  return (
    <Animated.View style={[!flat && styles.clip, { transform: [{ scale }] }, style]}>
      <Pressable
        accessibilityRole={interactive ? 'button' : undefined}
        accessibilityLabel={accessibilityLabel}
        disabled={!interactive}
        onPress={onPress}
        onLongPress={onLongPress ? handleLongPress : undefined}
        delayLongPress={280}
        onPressIn={() => animatePress(1, PRESS_IN_MS)}
        onPressOut={() => animatePress(0, PRESS_OUT_MS)}
        className={cn(
          'relative',
          !flat && 'bg-card',
          !flat && !last && 'border-white/5 border-b',
          !flat && first && 'rounded-t-3xl',
          !flat && last && 'rounded-b-3xl',
          selected && 'bg-accent/60',
          disabled && 'opacity-45',
          className
        )}>
        {interactive ? (
          <Animated.View
            pointerEvents="none"
            style={[StyleSheet.absoluteFill, styles.highlight, { opacity: pressed }]}
          />
        ) : null}
        {children}
      </Pressable>
    </Animated.View>
  );
}

export function RowGroup({
  children,
  className,
}: {
  children: React.ReactNode;
  className?: string;
}) {
  const items = React.Children.toArray(children).filter(React.isValidElement);
  return (
    <View className={cn('overflow-hidden', className)}>
      {items.map((child, index) =>
        React.cloneElement(child as React.ReactElement<{ first?: boolean; last?: boolean }>, {
          first: index === 0,
          last: index === items.length - 1,
        })
      )}
    </View>
  );
}
