import React, { useState, type ReactNode } from 'react';
import {
  Animated,
  Pressable,
  type AccessibilityRole,
  type AccessibilityState,
  type Insets,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { useReduceMotionPreference } from './GlassSurface';

export interface SpringGlassPressableProps {
  children: ReactNode;
  onPress?: () => void;
  disabled?: boolean;
  scaleTo?: number;
  style?: StyleProp<ViewStyle>;
  testID?: string;
  hitSlop?: number | Insets;
  accessibilityRole?: AccessibilityRole;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  accessibilityState?: AccessibilityState;
}

/**
 * 悬浮玻璃按钮统一弹簧按压反馈：
 * - 按下时轻量缩放回弹（scale 0.88 → 1.0）+ 微压低透明度，iOS/Android 全平台一致有感；
 * - 遵循系统「减弱动态效果」无障碍偏好，开启后自动降级为纯透明度反馈。
 */
export default function SpringGlassPressable({
  children,
  onPress,
  disabled = false,
  scaleTo = 0.88,
  style,
  testID,
  hitSlop,
  accessibilityRole = 'button',
  accessibilityLabel,
  accessibilityHint,
  accessibilityState,
}: SpringGlassPressableProps) {
  const reduceMotion = useReduceMotionPreference();
  const [scaleAnim] = useState(() => new Animated.Value(1));

  const animateTo = (toValue: number) => {
    if (reduceMotion) return;
    Animated.spring(scaleAnim, {
      toValue,
      speed: 32,
      bounciness: toValue === 1 ? 8 : 0,
      useNativeDriver: true,
    }).start();
  };

  return (
    <Pressable
      testID={testID}
      disabled={disabled}
      hitSlop={hitSlop}
      onPress={disabled ? undefined : onPress}
      onPressIn={() => {
        if (!disabled) animateTo(scaleTo);
      }}
      onPressOut={() => {
        animateTo(1);
      }}
      accessibilityRole={accessibilityRole}
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      accessibilityState={accessibilityState ?? { disabled }}
      style={({ pressed }) => [
        disabled ? { opacity: 0.42 } : pressed ? { opacity: 0.84 } : undefined,
        style,
      ]}
    >
      <Animated.View style={reduceMotion ? undefined : { transform: [{ scale: scaleAnim }] }}>
        {children}
      </Animated.View>
    </Pressable>
  );
}
