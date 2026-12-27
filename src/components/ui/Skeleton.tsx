import type { ReactNode } from 'react';
import type { DimensionValue, StyleProp, ViewStyle } from 'react-native';
import { useEffect, useState } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';
import { useAppTheme } from '../../context/ThemeContext';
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
 * 全局共享单实例原生呼吸驱动（ref-counted）：
 * 无论页面上同时渲染 4 块还是 40 块骨架，整个 App 永远只有 1 条 native Animated.loop，
 * 零 LinearGradient 着色器编译开销，挂载与卸载瞬间完全不掉帧、不卡顿，且所有色块节奏 100% 同步。
 */
const sharedPulse = new Animated.Value(0.46);
let activePulseCount = 0;
let pulseLoop: Animated.CompositeAnimation | null = null;

function retainSharedPulse() {
  activePulseCount += 1;
  if (activePulseCount === 1 && !pulseLoop) {
    sharedPulse.setValue(0.46);
    pulseLoop = Animated.loop(
      Animated.sequence([
        Animated.timing(sharedPulse, {
          toValue: 0.94,
          duration: 780,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
        Animated.timing(sharedPulse, {
          toValue: 0.46,
          duration: 780,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
      ]),
    );
    pulseLoop.start();
  }
}

function releaseSharedPulse() {
  activePulseCount = Math.max(0, activePulseCount - 1);
  if (activePulseCount === 0 && pulseLoop) {
    pulseLoop.stop();
    pulseLoop = null;
  }
}

/**
 * 全局苹果风骨架屏基元（对齐 SwiftUI `.redacted` 原生呼吸质感）：
 * - 全局单实例原生线程驱动，零 LinearGradient / 零多层裁剪，切换瞬间 0 卡顿；
 * - 自动适配浅色 / 深色模式，无 Android 阴影黑边；
 * - 遵循系统「减弱动态效果」无障碍设置，开启后降级为静态柔和占位。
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

  useEffect(() => {
    if (reduceMotion) return undefined;
    retainSharedPulse();
    return () => releaseSharedPulse();
  }, [reduceMotion]);

  const fill = effectiveDark ? 'rgba(255,255,255,0.12)' : 'rgba(23,23,26,0.085)';

  return (
    <Animated.View
      accessible={false}
      importantForAccessibility="no-hide-descendants"
      style={[
        {
          width,
          height,
          borderRadius: radius,
          backgroundColor: fill,
          opacity: reduceMotion ? 0.72 : sharedPulse,
        },
        style,
      ]}
    />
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

export interface SkeletonCrossfadeProps {
  loading: boolean;
  skeleton: ReactNode;
  children: ReactNode;
  /**
   * 延迟展示骨架屏阈值（默认 90ms）：
   * 本地缓存/极快请求在阈值内完成时直接展示真实内容，避免骨架屏「一闪而过」造成生硬跳动。
   * 设为 0 可立即展示骨架屏。
   */
  delayMs?: number;
  /** 骨架屏切换到真实内容的原生柔和淡入时长（默认 180ms） */
  fadeMs?: number;
  style?: StyleProp<ViewStyle>;
}

/**
 * 骨架屏 → 真实内容平滑衔接容器：
 * - 短于 delayMs 的本地缓存直出不闪骨架；
 * - 真正展示过骨架后，真实内容通过纯原生 opacity（180ms cubic ease-out）柔和淡入，消除生硬硬切感。
 */
export function SkeletonCrossfade({
  loading,
  skeleton,
  children,
  delayMs = 90,
  fadeMs = 180,
  style,
}: SkeletonCrossfadeProps) {
  const reduceMotion = useReduceMotionPreference();
  const [showSkeleton, setShowSkeleton] = useState(loading && delayMs <= 0);
  const [hadSkeleton, setHadSkeleton] = useState(loading && delayMs <= 0);
  const [prevLoading, setPrevLoading] = useState(loading);
  const [contentOpacity] = useState(() => new Animated.Value(loading ? 0 : 1));

  if (loading !== prevLoading) {
    setPrevLoading(loading);
    if (loading) {
      if (delayMs <= 0) {
        setShowSkeleton(true);
        setHadSkeleton(true);
      } else {
        setShowSkeleton(false);
      }
    } else {
      setShowSkeleton(false);
    }
  }

  useEffect(() => {
    if (!loading || delayMs <= 0) return undefined;
    const t = setTimeout(() => {
      setShowSkeleton(true);
      setHadSkeleton(true);
    }, delayMs);
    return () => clearTimeout(t);
  }, [loading, delayMs]);

  useEffect(() => {
    if (loading) {
      contentOpacity.stopAnimation();
      contentOpacity.setValue(0);
      return undefined;
    }
    if (!hadSkeleton || reduceMotion || fadeMs <= 0) {
      contentOpacity.setValue(1);
      return undefined;
    }
    contentOpacity.setValue(0);
    const anim = Animated.timing(contentOpacity, {
      toValue: 1,
      duration: fadeMs,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: true,
    });
    anim.start();
    return () => anim.stop();
  }, [loading, hadSkeleton, reduceMotion, fadeMs, contentOpacity]);

  if (loading) {
    return (
      <View style={[styles.host, style]}>
        {showSkeleton ? skeleton : null}
      </View>
    );
  }

  return (
    <Animated.View style={[styles.host, style, { opacity: contentOpacity }]}>
      {children}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  host: {
    flexShrink: 1,
  },
});
