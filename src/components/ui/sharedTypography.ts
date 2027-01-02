import type { TextStyle } from 'react-native';
import { useAppSettings } from '../../hooks/useAppSettings';

/**
 * 🈶 全应用字体规范（恢复重构前原始标准 + 关怀模式字号缩放）
 *
 * · 两平台统一使用系统默认字体，仅注入 fontWeight；
 * · 开启「关怀模式」（careMode）时，通过 `useCareFontScale()` / `scaleTextStyle()`
 *   提供 1.18× 的全局字号与行高缩放，保留系统字体无障碍缩放能力。
 */
export type SharedFontWeight = '400' | '500' | '600' | '700' | '800' | '900';

/** 按关怀模式比例等比缩放 fontSize 与 lineHeight */
export function scaleTextStyle<T extends { fontSize?: number; lineHeight?: number }>(
  style: T,
  scale: number,
): T {
  if (scale === 1) return style;
  return {
    ...style,
    ...(typeof style.fontSize === 'number'
      ? { fontSize: Math.round(style.fontSize * scale) }
      : {}),
    ...(typeof style.lineHeight === 'number'
      ? { lineHeight: Math.round(style.lineHeight * scale) }
      : {}),
  };
}

/** 响应式读取当前关怀模式缩放倍率（普通 1，关怀模式 1.18） */
export function useCareFontScale(): number {
  const { settings } = useAppSettings();
  return settings.careMode ? 1.18 : 1;
}

/**
 * 全应用统一字体入口。
 * 返回仅包含 fontWeight（及可选按关怀模式缩放后的字号/行高）的 TextStyle。
 */
export function useSharedTypography() {
  const scale = useCareFontScale();
  return (weight: SharedFontWeight, baseSize?: number, baseLineHeight?: number): TextStyle => ({
    fontWeight: weight,
    ...(typeof baseSize === 'number' ? { fontSize: Math.round(baseSize * scale) } : {}),
    ...(typeof baseLineHeight === 'number' ? { lineHeight: Math.round(baseLineHeight * scale) } : {}),
  });
}
