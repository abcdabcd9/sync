import { useEffect, useState, type ComponentRef, type ReactNode, type RefObject } from 'react';
import { AccessibilityInfo, Platform, StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import { requireNativeView, requireOptionalNativeModule } from 'expo';
import type { GlassViewProps } from 'expo-glass-effect';
import { BlurView } from 'expo-blur';
import { LinearGradient } from 'expo-linear-gradient';
import {
  ANDROID_GLASS_MATERIAL_DARK, ANDROID_GLASS_MATERIAL_LIGHT,
  type AndroidBlurSurface,
} from './androidBlur';

type SurfaceProps = {
  children: ReactNode;
  dark: boolean;
  style?: StyleProp<ViewStyle>;
  radius?: number;
  blurTarget?: RefObject<ComponentRef<typeof View> | null>;
  /**
   * 🧊 Android 安全模糊白名单标识。
   * 仅当该组件已通过真机验证、且调用方提供了「纯背景层」blurTarget 时，
   * Android 才会启用真实模糊；否则一律半透明材质兜底。
   */
  androidBlur?: AndroidBlurSurface;
};

// The dependency can resolve in JS while the running binary lacks its native view.
const nativeGlass = Platform.OS === 'ios' ? requireOptionalNativeModule<{
  isLiquidGlassAvailable: boolean;
  isGlassEffectAPIAvailable: boolean;
}>('ExpoGlassEffect') : null;
const NativeGlassView = nativeGlass?.isLiquidGlassAvailable && nativeGlass.isGlassEffectAPIAvailable
  ? requireNativeView<GlassViewProps>('ExpoGlassEffect', 'GlassView')
  : null;

export function useReduceMotionPreference() {
  const [reduced, setReduced] = useState(true);
  useEffect(() => {
    let current = true;
    const subscription = AccessibilityInfo.addEventListener('reduceMotionChanged', (value) => {
      current = false;
      setReduced(value);
    });
    AccessibilityInfo.isReduceMotionEnabled().then((value) => {
      if (current) setReduced(value);
    }).catch(() => {});
    return () => { current = false; subscription.remove(); };
  }, []);
  return reduced;
}

export default function GlassSurface({ children, dark, style, radius = 40, blurTarget, androidBlur }: SurfaceProps) {
  // 🧊 §11：初始值必须为 false —— 旧实现 iOS 初始为 true，首帧会先渲染「不透明兜底」，
  //    随后异步读到 reduceTransparency=false 才切到原生 Liquid Glass，
  //    造成玻璃控件首帧闪白/闪灰（真机上表现为「玻璃基本不透明」）。
  //    现在首帧即按真实能力渲染，异步结果只用于「用户确实开启降低透明度」时降级。
  const [reduceTransparency, setReduceTransparency] = useState(false);
  const [highContrast, setHighContrast] = useState(false);
  useEffect(() => {
    let current = true;
    if (Platform.OS === 'android') {
      const contrast = AccessibilityInfo.addEventListener('highTextContrastChanged', (value) => {
        current = false;
        setHighContrast(value);
      });
      AccessibilityInfo.isHighTextContrastEnabled().then((value) => {
        if (current) setHighContrast(value);
      }).catch(() => {});
      return () => { current = false; contrast.remove(); };
    }
    if (Platform.OS !== 'ios') return;
    const transparency = AccessibilityInfo.addEventListener('reduceTransparencyChanged', (value) => {
      current = false;
      setReduceTransparency(value);
    });
    AccessibilityInfo.isReduceTransparencyEnabled().then((value) => {
      if (current) setReduceTransparency(value);
    }).catch(() => {});
    return () => { current = false; transparency.remove(); };
  }, []);

  const shell = [{ borderRadius: radius }, style];
  const {
    borderRadius, borderTopLeftRadius, borderTopRightRadius, borderBottomLeftRadius,
    borderBottomRightRadius, borderTopStartRadius, borderTopEndRadius,
    borderBottomStartRadius, borderBottomEndRadius, borderStartStartRadius,
    borderStartEndRadius, borderEndStartRadius, borderEndEndRadius, borderCurve,
  } = StyleSheet.flatten(shell) ?? {};
  const corners = {
    borderRadius, borderTopLeftRadius, borderTopRightRadius, borderBottomLeftRadius,
    borderBottomRightRadius, borderTopStartRadius, borderTopEndRadius,
    borderBottomStartRadius, borderBottomEndRadius, borderStartStartRadius,
    borderStartEndRadius, borderEndStartRadius, borderEndEndRadius, borderCurve,
  };
  const opaque = reduceTransparency || highContrast;
  if (NativeGlassView && !opaque) {
    return (
      <NativeGlassView style={shell} isInteractive
        glassEffectStyle="regular" colorScheme={dark ? 'dark' : 'light'}>
        {children}
      </NativeGlassView>
    );
  }

  const android = Platform.OS === 'android';
  // 🧊 Android 玻璃材质：恢复 UI 重构前的原版实现（见 ./androidBlur.ts）。
  //    所有者已取消 Android 真实模糊恢复计划，Android 一律使用「半透明纯色材质」，
  //    不再启用 BlurView + blurTarget 真实模糊采样，彻底杜绝循环 RenderNode 原生崩溃。
  //    iOS Liquid Glass 路径完全不受影响（见上方 NativeGlassView 分支）。
  //    注意：这里刻意不读取 androidBlur / blurTarget / isAndroidBlurAllowed ——
  //    Android 分支只输出「单层半透明纯色材质」，从结构上保证不可能再挂载 BlurView。
  // 原版材质：与重构前 CustomTabBar.js 的 Dock 容器背景一致（95% 不透明纯色）。
  const androidTint = dark ? ANDROID_GLASS_MATERIAL_DARK : ANDROID_GLASS_MATERIAL_LIGHT;
  return (
    <View style={shell}>
      <View pointerEvents="none" style={[styles.material, corners]}>
        {opaque ? (
          <View style={[StyleSheet.absoluteFill, { backgroundColor: dark ? '#343537' : '#f1f1f3' }]} />
        ) : android ? (
          // 🛟 原版材质：半透明纯色（无真实模糊），与 UI 重构前实现一致。
          <View style={[StyleSheet.absoluteFill, { backgroundColor: androidTint }]} />
        ) : (
          <>
            {/* 🧊 §11.1：iOS 走到这里说明「原生 Liquid Glass 不可用」（旧系统 / 二进制未含原生模块 /
                用户开启降低透明度）。此时用系统材质 BlurView 做兼容降级，而不是伪造半透明 View。
                注意：这里不叠加白色描边，避免出现设计稿之外的白色描边。 */}
            {Platform.OS === 'ios' && <BlurView style={StyleSheet.absoluteFill} intensity={65}
              tint={dark ? 'systemThinMaterialDark' : 'systemThinMaterialLight'} />}
            <LinearGradient style={StyleSheet.absoluteFill}
              colors={dark ? ['#2b2c2d8c', '#52535575'] : ['#dcdde18a', '#ffffffa8']} />
          </>
        )}
      </View>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  edge: { borderWidth: StyleSheet.hairlineWidth },
  material: { ...StyleSheet.absoluteFill, overflow: 'hidden' },
});
