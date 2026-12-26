import React, { useEffect, useState } from 'react';
import { Animated, Pressable, StyleSheet } from 'react-native';

export interface FigmaSwitchProps {
  value: boolean;
  onValueChange: (next: boolean) => void;
  disabled?: boolean;
  activeColor?: string;
  inactiveColor?: string;
  accessibilityLabel?: string;
}

const TRACK_W = 50;
const TRACK_H = 30;
const THUMB_SIZE = 26;
const PAD = (TRACK_H - THUMB_SIZE) / 2;
const TRAVEL = TRACK_W - THUMB_SIZE - PAD * 2;

/**
 * 统一开关组件（50×30 r15，26dp 白色圆形滑块，严格对齐 Figma 设计稿）：
 * - 解决 React Native 0.88 Fabric 在 iOS 26（63×28 胶囊 UISwitch）与 Android 上
 *   原生 Switch 固有尺寸与 Yoga 布局盒不一致导致的右侧溢出/错位问题；
 * - 弹簧平滑滑动，跨平台像素级对齐。
 */
export default function FigmaSwitch({
  value,
  onValueChange,
  disabled = false,
  activeColor = '#34c759',
  inactiveColor = '#e5e5ea',
  accessibilityLabel,
}: FigmaSwitchProps) {
  const [anim] = useState(() => new Animated.Value(value ? 1 : 0));

  useEffect(() => {
    Animated.spring(anim, {
      toValue: value ? 1 : 0,
      speed: 28,
      bounciness: 4,
      useNativeDriver: true,
    }).start();
  }, [value, anim]);

  const translateX = anim.interpolate({
    inputRange: [0, 1],
    outputRange: [0, TRAVEL],
  });

  return (
    <Pressable
      onPress={disabled ? undefined : () => onValueChange(!value)}
      disabled={disabled}
      hitSlop={6}
      accessibilityRole="switch"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ checked: value, disabled }}
      style={[
        styles.track,
        { backgroundColor: value ? activeColor : inactiveColor },
        disabled && styles.disabled,
      ]}
    >
      <Animated.View style={[styles.thumb, { transform: [{ translateX }] }]} />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  track: {
    width: TRACK_W,
    height: TRACK_H,
    borderRadius: TRACK_H / 2,
    padding: PAD,
    justifyContent: 'center',
    flexShrink: 0,
  },
  thumb: {
    width: THUMB_SIZE,
    height: THUMB_SIZE,
    borderRadius: THUMB_SIZE / 2,
    backgroundColor: '#ffffff',
    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.18,
    shadowRadius: 2.5,
    elevation: 2,
  },
  disabled: {
    opacity: 0.45,
  },
});
