import type { TextStyle } from 'react-native';
import type { DeviceLayout } from '../ui/adaptiveLayout';

export interface AvatarSwatch {
  bg: string;
  text: string;
}

export const chatColors = {
  light: {
    pageBg: '#f2f2f7',
    cardBg: '#ffffff',
    pinnedBg: '#e8e8ee',
    selectedBg: '#e4e6ec',
    primaryText: '#17171a',
    secondaryText: '#77777f',
    mutedText: '#8e8e93',
    divider: '#dadae1',
    rowSeparator: '#e5e5ea',
    accent: '#007aff',
    accentSoft: '#e8f1fd',
    danger: '#ff3b30',
    success: '#34c759',
    bubbleInBg: '#ffffff',
    bubbleInText: '#17171a',
    bubbleOutBg: '#007aff',
    bubbleOutText: '#ffffff',
    unreadBadgeBg: '#007aff',
    unreadMutedDot: '#8e8e93',
    inputSurface: '#ffffff',
    swatches: [
      { bg: '#e1e9f5', text: '#365e91' },
      { bg: '#e3eee7', text: '#39754e' },
      { bg: '#ede6f4', text: '#77579a' },
      { bg: '#f0e7df', text: '#92613d' },
    ] as readonly AvatarSwatch[],
  },
  dark: {
    pageBg: '#121316',
    cardBg: '#25272e',
    pinnedBg: '#1c1e24',
    selectedBg: '#262933',
    primaryText: '#f5f5f7',
    secondaryText: '#b0b0b8',
    mutedText: '#8e8e98',
    divider: '#383b45',
    rowSeparator: '#2c2e36',
    accent: '#409cff',
    accentSoft: '#1c3a5e',
    danger: '#ff453a',
    success: '#30d158',
    bubbleInBg: '#2a2c34',
    bubbleInText: '#f5f5f7',
    bubbleOutBg: '#0a84ff',
    bubbleOutText: '#ffffff',
    unreadBadgeBg: '#0a84ff',
    unreadMutedDot: '#8e8e98',
    inputSurface: '#262830',
    swatches: [
      { bg: '#34475e', text: '#b2c9ea' },
      { bg: '#344b3b', text: '#a9d8b7' },
      { bg: '#483b59', text: '#cbb6e8' },
      { bg: '#514235', text: '#e6c1a0' },
    ] as readonly AvatarSwatch[],
  },
} as const;

export const chatType = {
  pageTitle: { fontSize: 34, lineHeight: 41, fontWeight: '700' },
  sectionTitle: { fontSize: 20, lineHeight: 26, fontWeight: '700' },
  rowTitle: { fontSize: 17, lineHeight: 22, fontWeight: '500' },
  rowSubtitle: { fontSize: 14, lineHeight: 19, fontWeight: '400' },
  timestamp: { fontSize: 12, lineHeight: 16, fontWeight: '400' },
  bubble: { fontSize: 16, lineHeight: 22, fontWeight: '400' },
  actionPill: { fontSize: 15, lineHeight: 20, fontWeight: '500' },
} as const satisfies Record<string, TextStyle>;

/**
 * 基于稳定标识分配 Figma `07 · 聊天与联系人` 四色柔和方圆头像配色。
 */
export function pickAvatarSwatch(seed: string, dark: boolean): AvatarSwatch {
  const swatches = dark ? chatColors.dark.swatches : chatColors.light.swatches;
  let hash = 0;
  for (let i = 0; i < seed.length; i += 1) {
    hash = (hash * 31 + seed.charCodeAt(i)) >>> 0;
  }
  return swatches[hash % swatches.length]!;
}

/**
 * 聊天时间格式（今日 HH:mm / 昨日 昨天 / 其余 MM/DD）。
 */
export function formatConversationTime(timestamp?: number): string {
  if (!timestamp || !Number.isFinite(timestamp) || timestamp <= 0) return '';
  const date = new Date(timestamp);
  const now = new Date();
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  if (sameDay) {
    return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const isYesterday =
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate();
  if (isYesterday) return '昨天';
  return `${date.getMonth() + 1}/${date.getDate()}`;
}

export interface ChatLayoutGeometry {
  layout: DeviceLayout;
  tablet: boolean;
  split: boolean;
  sidebarWidth: number;
  inset: number;
  topPadding: number;
  maxSubPageWidth: number;
}

/**
 * Figma `07 · 聊天与联系人` 手机 / 平板竖屏 / 平板横屏多端布局参数：
 * - Phone (`257:505`)：单页推栈，24dp 水平留白
 * - Tablet Portrait / Landscape (`343:4233`)：顶部居中 Liquid Glass 导航 + 左侧会话栏 + 右侧聊天详情双栏
 */
export function getChatLayoutGeometry(
  layout: DeviceLayout,
  viewportWidth: number,
): ChatLayoutGeometry {
  if (layout === 'tablet-landscape') {
    const sidebarWidth = Math.min(364, Math.max(300, Math.round(viewportWidth * 0.305)));
    return {
      layout,
      tablet: true,
      split: true,
      sidebarWidth,
      inset: 24,
      topPadding: 84,
      maxSubPageWidth: 680,
    };
  }
  if (layout === 'tablet-portrait') {
    const split = viewportWidth >= 768;
    return {
      layout,
      tablet: true,
      split,
      sidebarWidth: split ? 310 : viewportWidth,
      inset: 24,
      topPadding: 84,
      maxSubPageWidth: 640,
    };
  }
  return {
    layout,
    tablet: false,
    split: false,
    sidebarWidth: viewportWidth,
    inset: 20,
    topPadding: 14,
    maxSubPageWidth: viewportWidth,
  };
}
