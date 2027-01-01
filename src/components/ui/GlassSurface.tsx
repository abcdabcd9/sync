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
  /** iOS 26 原生 Liquid Glass 是否启用系统交互手势（拖拽/按住手势容器可显式设为 false 避免手势竞争）。 */
  interactive?: boolean;
};

// The dependency can resolve in JS while the running binary lacks its native view.
const nativeGlass = Platform.OS === 'ios' ? requireOptionalNativeModule<{
  isLiquidGlassAvailable: boolean;
  isGlassEffectAPIAvailable: boolean;
}>('ExpoGlassEffect') : null;
const NativeGlassView = nativeGlass?.isLiquidGlassAvailable && nativeGlass.isGlassEffectAPIAvailable
  ? requireNativeView<GlassViewProps>('ExpoGlassEffect', 'GlassView')
  : null;

// 模块级单例无障碍偏好缓存：整个 App 生命周期只注册一次原生监听、发起一次桥接查询，
// 避免页面上每个 GlassSurface 挂载时并发触发数十次 AccessibilityInfo 原生桥接调用。
type BoolListener = (value: boolean) => void;

let cachedReduceMotion = false;
let reduceMotionInitialized = false;
const reduceMotionListeners = new Set<BoolListener>();

function ensureReduceMotionSubscription() {
  if (reduceMotionInitialized) return;
  reduceMotionInitialized = true;
  if (!AccessibilityInfo?.addEventListener) return;
  AccessibilityInfo.addEventListener('reduceMotionChanged', (value) => {
    cachedReduceMotion = value;
    reduceMotionListeners.forEach((fn) => fn(value));
  });
  AccessibilityInfo.isReduceMotionEnabled()
    .then((value) => {
      if (cachedReduceMotion !== value) {
        cachedReduceMotion = value;
        reduceMotionListeners.forEach((fn) => fn(value));
      }
    })
    .catch(() => {});
}

let cachedOpaqueGlass = false;
let opaqueGlassInitialized = false;
const opaqueGlassListeners = new Set<BoolListener>();

function ensureOpaqueGlassSubscription() {
  if (opaqueGlassInitialized) return;
  opaqueGlassInitialized = true;
  if (!AccessibilityInfo?.addEventListener) return;
  if (Platform.OS === 'android') {
    AccessibilityInfo.addEventListener('highTextContrastChanged', (value) => {
      cachedOpaqueGlass = value;
      opaqueGlassListeners.forEach((fn) => fn(value));
    });
    AccessibilityInfo.isHighTextContrastEnabled()
      .then((value) => {
        if (cachedOpaqueGlass !== value) {
          cachedOpaqueGlass = value;
          opaqueGlassListeners.forEach((fn) => fn(value));
        }
      })
      .catch(() => {});
    return;
  }
  if (Platform.OS === 'ios') {
    AccessibilityInfo.addEventListener('reduceTransparencyChanged', (value) => {
      cachedOpaqueGlass = value;
      opaqueGlassListeners.forEach((fn) => fn(value));
    });
    AccessibilityInfo.isReduceTransparencyEnabled()
      .then((value) => {
        if (cachedOpaqueGlass !== value) {
          cachedOpaqueGlass = value;
          opaqueGlassListeners.forEach((fn) => fn(value));
        }
      })
      .catch(() => {});
  }
}

export function useReduceMotionPreference() {
  const [reduced, setReduced] = useState(cachedReduceMotion);
  useEffect(() => {
    reduceMotionListeners.add(setReduced);
    ensureReduceMotionSubscription();
    return () => {
      reduceMotionListeners.delete(setReduced);
    };
  }, []);
  return reduced;
}

export default function GlassSurface({ children, dark, style, radius = 40, blurTarget, androidBlur, interactive = true }: SurfaceProps) {
  // 🧊 §11：初始值必须为 false —— 首帧即按真实能力渲染，仅当用户开启降低透明度/高对比度时降级。
  //    通过模块级单例共享无障碍状态，零重复原生桥接开销。
  const [opaque, setOpaque] = useState(cachedOpaqueGlass);
  useEffect(() => {
    opaqueGlassListeners.add(setOpaque);
    ensureOpaqueGlassSubscription();
    return () => {
      opaqueGlassListeners.delete(setOpaque);
    };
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
  if (NativeGlassView && !opaque) {
    return (
      <NativeGlassView key={dark ? 'glass-dark' : 'glass-light'} style={shell} isInteractive={interactive}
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
  // 🧊 Android 上对无实色底的容器设 elevation 会把黑色投影直接透到 95% 白色材质背后，
  //    白天模式看起来发灰发黑且点击时透出黑影，因此在 Android 层统一归零 elevation。
  const containerStyle = android ? [shell, { elevation: 0 }] : shell;
  return (
    <View style={containerStyle}>
      <View key={dark ? 'glass-mat-dark' : 'glass-mat-light'} pointerEvents="none" style={[styles.material, corners]}>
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
