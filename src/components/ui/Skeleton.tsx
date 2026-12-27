import type { DimensionValue, StyleProp, ViewStyle } from 'react-native';
import { useEffect, useState } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import { useAppTheme } from '../../context/ThemeContext';
import { DURATION } from '../../constants/motion';
import { useReduceMotionPreference } from './GlassSurface';

export interface SkeletonProps {
  width?: DimensionValue;
  height?: DimensionValue;
  radius?: number;
  /** 可选覆盖主题明暗（如全屏深色播放器浮层在浅色系统下仍需深色骨架） */
  dark?: boolean;
  style?: StyleProp<ViewStyle>;
}

/**
 * 全局苹果风骨架屏基元：
 * - 纯原生线程 useNativeDriver 微光扫过动画（60/120fps 零卡顿）；
 * - 自动适配浅色 / 深色模式（支持 dark 显式覆盖），无 Android 阴影黑边；
 * - 遵循系统「减弱动态效果」无障碍设置，开启后自动降级为柔和静态占位块。
 */
export default function Skeleton({
  width = '100%',
  height = 16,
  radius = 8,
  dark,
  style,
}: SkeletonProps) {
  const { isDark } = useAppTheme();
  const effectiveDark = typeof dark === 'boolean' ? dark : isDark;
  const reduceMotion = useReduceMotionPreference();
  // useState 惰性初始化：实例只创建一次，且不是 ref，渲染期可安全读取
  const [shimmer] = useState(() => new Animated.Value(0));

  useEffect(() => {
    if (reduceMotion) {
      shimmer.setValue(0.5);
      return undefined;
    }
    shimmer.setValue(0);
    const loop = Animated.loop(
      Animated.timing(shimmer, {
        toValue: 1,
        duration: DURATION.skeleton,
        easing: Easing.inOut(Easing.ease),
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [shimmer, reduceMotion]);

  const translateX = shimmer.interpolate({
    inputRange: [0, 1],
    outputRange: [-220, 220],
  });

  const base = effectiveDark ? 'rgba(255,255,255,0.08)' : 'rgba(23,23,26,0.065)';
  const highlight = effectiveDark ? 'rgba(255,255,255,0.16)' : 'rgba(255,255,255,0.72)';

  return (
    <View
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      style={[
        {
          width,
          height,
          borderRadius: radius,
          backgroundColor: base,
          overflow: 'hidden',
        },
        style,
      ]}
    >
      {!reduceMotion && (
        <Animated.View
          pointerEvents="none"
          style={[StyleSheet.absoluteFill, { transform: [{ translateX }] }]}
        >
          <LinearGradient
            colors={['transparent', highlight, 'transparent']}
            start={{ x: 0, y: 0.5 }}
            end={{ x: 1, y: 0.5 }}
            style={StyleSheet.absoluteFill}
          />
        </Animated.View>
      )}
    </View>
  );
}

export function SkeletonCircle({
  size,
  dark,
  style,
}: {
  size: number;
  dark?: boolean;
  style?: StyleProp<ViewStyle>;
}) {
  return <Skeleton width={size} height={size} radius={size / 2} dark={dark} style={style} />;
}
