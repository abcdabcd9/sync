import React, { useState, type ReactNode } from 'react';
import {
  Animated,
  Platform,
  Pressable,
  type AccessibilityActionEvent,
  type AccessibilityActionInfo,
  type AccessibilityRole,
  type AccessibilityState,
  type GestureResponderEvent,
  type Insets,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { useReduceMotionPreference } from './GlassSurface';

export interface SpringGlassPressableProps {
  children: ReactNode;
  onPress?: (event: GestureResponderEvent) => void;
  onLongPress?: (event: GestureResponderEvent) => void;
  onPressIn?: (event: GestureResponderEvent) => void;
  onPressOut?: (event: GestureResponderEvent) => void;
  delayLongPress?: number;
  disabled?: boolean;
  /** 按下缩放目标：小按钮/图标推荐 0.88~0.90，卡片/宽行推荐 0.96 */
  scaleTo?: number;
  /** 按下时轻微降低不透明度，设为 1 可禁用透明变化 */
  activeOpacity?: number;
  style?: StyleProp<ViewStyle>;
  contentStyle?: StyleProp<ViewStyle>;
  testID?: string;
  hitSlop?: number | Insets;
  accessibilityRole?: AccessibilityRole;
  accessibilityLabel?: string;
  accessibilityHint?: string;
  accessibilityState?: AccessibilityState;
  accessibilityActions?: readonly AccessibilityActionInfo[];
  onAccessibilityAction?: (event: AccessibilityActionEvent) => void;
}

/**
 * 全局统一弹簧按压反馈容器（对齐 FloatingPlayer 同款苹果弹簧手感）：
 * - 按下时顺滑压缩（damping 16 / stiffness 280），松手时带轻快过冲回弹（damping 13 / stiffness 240）；
 * - 纯 useNativeDriver 原生线程驱动，iOS/Android 全平台 60/120fps 零掉帧；
 * - 遵循系统「减弱动态效果」无障碍偏好，开启后自动降级为纯透明度反馈。
 */
export default function SpringGlassPressable({
  children,
  onPress,
  onLongPress,
  onPressIn,
  onPressOut,
  delayLongPress,
  disabled = false,
  scaleTo = 0.9,
  activeOpacity = 0.88,
  style,
  contentStyle,
  testID,
  hitSlop,
  accessibilityRole = 'button',
  accessibilityLabel,
  accessibilityHint,
  accessibilityState,
  accessibilityActions,
  onAccessibilityAction,
}: SpringGlassPressableProps) {
  const reduceMotion = useReduceMotionPreference();
  const [scaleAnim] = useState(() => new Animated.Value(1));

  const animateIn = () => {
    if (reduceMotion) return;
    Animated.spring(scaleAnim, {
      toValue: scaleTo,
      damping: 15,
      stiffness: 300,
      mass: 0.72,
      useNativeDriver: true,
    }).start();
  };

  const animateOut = () => {
    if (reduceMotion) return;
    Animated.spring(scaleAnim, {
      toValue: 1,
      damping: 12,
      stiffness: 250,
      mass: 0.75,
      useNativeDriver: true,
    }).start();
  };

  return (
    <Pressable
      testID={testID}
      disabled={disabled}
      hitSlop={hitSlop}
      delayLongPress={delayLongPress}
      onPress={disabled ? undefined : onPress}
      onLongPress={disabled ? undefined : onLongPress}
      onPressIn={(event) => {
        if (!disabled) animateIn();
        onPressIn?.(event);
      }}
      onPressOut={(event) => {
        animateOut();
        onPressOut?.(event);
      }}
      accessibilityRole={accessibilityRole}
      accessibilityLabel={accessibilityLabel}
      accessibilityHint={accessibilityHint}
      accessibilityState={accessibilityState ?? { disabled }}
      accessibilityActions={accessibilityActions}
      onAccessibilityAction={onAccessibilityAction}
      style={({ pressed }) => [
        disabled
          ? { opacity: 0.42 }
          : pressed && activeOpacity < 1 && Platform.OS !== 'android'
            ? { opacity: activeOpacity }
            : undefined,
        style,
      ]}
    >
      <Animated.View
        style={[
          contentStyle,
          reduceMotion ? undefined : { transform: [{ scale: scaleAnim }] },
        ]}
      >
        {children}
      </Animated.View>
    </Pressable>
  );
}
