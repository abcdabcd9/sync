// --- START OF FILE src/components/ui/androidBlur.ts ---

/**
 * 🧊 Android 玻璃材质策略 —— 恢复 UI 重构前的原版实现
 *
 * 背景：Android 曾因真实原生模糊采样（BlurView + blurTarget）触发高频原生崩溃
 * （SIGTRAP libwebviewchromium / SIGSEGV libhwui RenderThread）。根因是采样链把
 * 被采样 RenderNode 的祖先容器、原生 WebView、视频 Surface 一并纳入 Skia/Vulkan
 * 合成，形成循环 RenderNode 引用。
 *
 * 项目所有者已正式决定：**取消 Android 新玻璃模糊恢复计划**，Android 所有玻璃
 * Dock 栏及相关玻璃控件恢复为 UI 重构前的原版材质实现（半透明纯色材质，不做真实
 * 模糊）。iOS / iPadOS 继续使用最新原生 Liquid Glass，不受影响。
 *
 * 原版实现（重构前实际源码，见归档 CustomTabBar.js / colors.js）：
 *   · Dock 容器：Platform.OS === 'ios' ? BlurView : View
 *   · Android 容器背景：isDark ? 'rgba(28,28,30,0.95)' : 'rgba(250,250,250,0.95)'
 *   · 玻璃裁剪层背景：palette.dockBackground
 *       （浅色 rgba(255,255,255,0.85) / 深色 rgba(28,28,30,0.85)）
 *   · 无 BlurTargetView、无 BlurView、无真实模糊采样。
 *
 * 安全约束：本文件保留 API 形状（供既有 import 不破坏），但真实模糊永久关闭，
 * 从而彻底杜绝 BlurTargetView 循环采样导致的 Android 原生崩溃。
 */

/** Android 真实模糊总开关。所有者决定恢复原版材质，故永久关闭。 */
export const ANDROID_BLUR_ENABLED = false;

/**
 * 允许在 Android 上使用真实模糊的玻璃组件白名单。
 * 恢复原版材质后该白名单不再生效（ANDROID_BLUR_ENABLED=false），
 * 仅保留类型与常量以兼容既有调用方。
 */
export type AndroidBlurSurface = 'tabDock' | 'cinemaHomeDock';

export const ANDROID_BLUR_SAFE_SURFACES: readonly AndroidBlurSurface[] = [];

/** 此前确认的模糊强度（iOS 与 Android 共用基准）。 */
export const GLASS_BLUR_INTENSITY = 34;

/** 浅色染色：9% 白，避免与模糊叠加后发灰。 */
export const GLASS_TINT_LIGHT = 'rgba(255,255,255,0.09)';

/** 深色染色：17% 黑，避免与模糊叠加后发白。 */
export const GLASS_TINT_DARK = 'rgba(0,0,0,0.17)';

/**
 * 原版 Android 玻璃材质（重构前 Dock 容器背景）。
 * 与重构前 CustomTabBar.js 中 `isDark ? 'rgba(28,28,30,0.95)' : 'rgba(250,250,250,0.95)'` 一致。
 */
export const ANDROID_GLASS_MATERIAL_DARK = 'rgba(28,28,30,0.95)';
export const ANDROID_GLASS_MATERIAL_LIGHT = 'rgba(250,250,250,0.95)';

/** 判断某个玻璃组件是否允许在 Android 上启用真实模糊。恢复原版材质后恒为 false。 */
export function isAndroidBlurAllowed(surface: AndroidBlurSurface | undefined): boolean {
  if (!ANDROID_BLUR_ENABLED) return false;
  if (!surface) return false;
  return ANDROID_BLUR_SAFE_SURFACES.includes(surface);
}

// --- END OF FILE src/components/ui/androidBlur.ts ---
