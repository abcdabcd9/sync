import type { TextStyle } from 'react-native';

/**
 * 🈶 全应用字体规范（恢复重构前原始标准）
 *
 * 重构前的字体基准（Git 首个提交 7f3762b）：
 *   · 不加载任何自定义字体，不使用 fontFamily，全部使用系统默认字体；
 *   · 字重直接使用完整档位：'400' / '500' / '600' / '700' / '800' / '900' / 'bold'；
 *   · 不覆盖 includeFontPadding，保留系统默认文字上下留白；
 *   · 保留系统字体缩放（不写 allowFontScaling={false}）。
 *
 * UI 重构曾引入 SyncSansSC 自定义字体并收窄字重档位（仅 400/500/700），
 * 导致中文/英文/数字混排字重失真、层级不自然。此处完全回到原始标准：
 *   · 移除 SyncSansSC 与 expo-font 加载；
 *   · 恢复 400/500/600/700/800/900 完整字重；
 *   · 两平台统一使用系统默认字体，仅注入 fontWeight。
 */
export type SharedFontWeight = '400' | '500' | '600' | '700' | '800' | '900';

/**
 * 影院模块统一字体入口。
 * 返回仅包含 fontWeight 的 TextStyle，交由系统默认字体渲染，
 * 与重构前 `fontWeight: '600'` 等写法语义一致。
 */
export function useSharedTypography() {
  return (weight: SharedFontWeight): TextStyle => ({ fontWeight: weight });
}
