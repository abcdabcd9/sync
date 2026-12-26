import type { TextStyle } from 'react-native';
import type { DeviceLayout } from '../ui/adaptiveLayout';

export const profileColors = {
  light: {
    pageBg: '#f2f2f7',
    settingsBg: '#f6f6f8',
    cardBg: '#ffffff',
    primaryText: '#17171a',
    secondaryText: '#77777f',
    mutedText: '#a3a3ab',
    separator: '#e8e8ec',
    accent: '#007aff',
    accentSoft: '#e1e9f5',
    danger: '#ff3b30',
    success: '#34c759',
    avatarBg: '#e1e9f5',
    avatarText: '#365e91',
    partnerMeBg: '#e3eee7',
    partnerMeText: '#39754e',
    partnerOtherBg: '#e1e9f5',
    partnerOtherText: '#365e91',
    coverGradient: ['#a6b6cc', '#758aa4', '#44576d'] as const,
    coverFallback: '#758aa4',
  },
  dark: {
    pageBg: '#202124',
    settingsBg: '#202124',
    cardBg: '#292a2e',
    primaryText: '#f5f5f7',
    secondaryText: '#a6a6ae',
    mutedText: '#8e8e93',
    separator: '#3a3b40',
    accent: '#409cff',
    accentSoft: '#243447',
    danger: '#ff453a',
    success: '#30d158',
    avatarBg: '#394652',
    avatarText: '#a8c8f2',
    partnerMeBg: '#344b40',
    partnerMeText: '#a1d5b0',
    partnerOtherBg: '#394652',
    partnerOtherText: '#a8c8f2',
    coverGradient: ['#a6b6cc', '#758aa4', '#44576d'] as const,
    coverFallback: '#758aa4',
  },
} as const;

export const profileType = {
  // 与全站所有一级主页面（首页 / 影院 / 聊天 / 健康 / 浏览器 / 设置）统一为 34px Bold
  pageTitle: { fontSize: 34, lineHeight: 41, fontWeight: '700' },
  subPageTitle: { fontSize: 34, lineHeight: 41, fontWeight: '700' },
  // 与单聊顶部玻璃胶囊标题统一为 17px Medium
  navTitle: { fontSize: 17, lineHeight: 22, fontWeight: '500' },
  nickname: { fontSize: 24, lineHeight: 32, fontWeight: '700' },
  statValue: { fontSize: 24, lineHeight: 31, fontWeight: '700' },
  statLabel: { fontSize: 13, lineHeight: 18, fontWeight: '400' },
  sectionTitle: { fontSize: 20, lineHeight: 26, fontWeight: '700' },
  tileTitle: { fontSize: 17, lineHeight: 23, fontWeight: '500' },
  tileSubtitle: { fontSize: 12, lineHeight: 17, fontWeight: '400' },
  rowTitle: { fontSize: 16, lineHeight: 22, fontWeight: '400' },
  rowValue: { fontSize: 13, lineHeight: 18, fontWeight: '400' },
  body: { fontSize: 14, lineHeight: 20, fontWeight: '400' },
  caption: { fontSize: 13, lineHeight: 18, fontWeight: '400' },
} as const satisfies Record<string, TextStyle>;

export interface ProfileLayoutGeometry {
  layout: DeviceLayout;
  tablet: boolean;
  twoColumn: boolean;
  inset: number;
  maxWidth: number;
  leftColumnWidth: number;
  columnGap: number;
  coverHeight: number;
  topPadding: number;
  maxSubPageWidth: number;
}

/**
 * Figma `08 · 个人中心` 三端响应布局参数：
 * - Phone (`385:19076` / `416:5802`)：单列 20dp 水平边距，封面高 136dp
 * - iPad Portrait (`427:3921`)：居中单列 maxWidth 580dp，封面高 168dp，顶部避让 Liquid Glass Dock
 * - iPad Landscape (`427:4099`)：双栏布局（左侧个人资料/统计/搭子，右侧空间/账户与应用）
 */
export function getProfileLayoutGeometry(
  layout: DeviceLayout,
  viewportWidth: number,
): ProfileLayoutGeometry {
  if (layout === 'tablet-landscape') {
    const inset = 36;
    const contentWidth = Math.min(1120, Math.max(820, viewportWidth - inset * 2));
    const columnGap = 28;
    const leftColumnWidth = Math.round((contentWidth - columnGap) * 0.48);
    return {
      layout,
      tablet: true,
      twoColumn: true,
      inset,
      maxWidth: contentWidth,
      leftColumnWidth,
      columnGap,
      coverHeight: 158,
      topPadding: 84,
      maxSubPageWidth: 720,
    };
  }
  if (layout === 'tablet-portrait') {
    return {
      layout,
      tablet: true,
      twoColumn: false,
      inset: 32,
      maxWidth: Math.min(600, viewportWidth - 64),
      leftColumnWidth: Math.min(600, viewportWidth - 64),
      columnGap: 0,
      coverHeight: 168,
      topPadding: 84,
      maxSubPageWidth: 640,
    };
  }
  return {
    layout,
    tablet: false,
    twoColumn: false,
    inset: 20,
    maxWidth: viewportWidth,
    leftColumnWidth: viewportWidth - 40,
    columnGap: 0,
    coverHeight: 136,
    topPadding: 14,
    maxSubPageWidth: viewportWidth,
  };
}

export function getInitialChar(name?: string | null, fallback = 'S'): string {
  const clean = (name || '').trim();
  if (!clean) return fallback;
  return Array.from(clean)[0]!.toUpperCase();
}
