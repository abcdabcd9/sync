import type { TextStyle } from 'react-native';
import type { DeviceLayout } from '../ui/adaptiveLayout';

export const CINEMA_HOME_ROUTE = 'cinema-home' as const;

export const cinemaHomeColors = {
  light: {
    pageBg: '#f6f6f8',
    cardBg: '#ffffff',
    cardBorder: 'rgba(23,23,26,0.05)',
    primaryText: '#17171a',
    secondaryText: '#6b6b73',
    mutedText: '#8e8e93',
    iconMuted: '#8e8e93',
    accent: '#007aff',
    progressTrack: 'rgba(255,255,255,0.28)',
    progressFill: '#007aff',
    historyButtonBg: '#ffffff',
    dockSelectedPill: 'rgba(0,0,0,0.075)',
    dockSelectedText: '#007aff',
    dockText: '#17171a',
    dockBadge: '#ff3b30',
  },
  dark: {
    pageBg: '#161618',
    cardBg: '#232428',
    cardBorder: 'rgba(255,255,255,0.06)',
    primaryText: '#f5f5f7',
    secondaryText: '#a1a1a6',
    mutedText: '#8e8e93',
    iconMuted: '#8e8e93',
    accent: '#409cff',
    progressTrack: 'rgba(255,255,255,0.24)',
    progressFill: '#409cff',
    historyButtonBg: '#2c2d31',
    dockSelectedPill: 'rgba(255,255,255,0.14)',
    dockSelectedText: '#409cff',
    dockText: '#f5f5f7',
    dockBadge: '#ff453a',
  },
} as const;

export const cinemaHomeType = {
  pageTitle: { fontSize: 34, lineHeight: 41, fontWeight: '700' },
  sectionTitle: { fontSize: 23, lineHeight: 28, fontWeight: '700' },
  sectionAction: { fontSize: 14, lineHeight: 19, fontWeight: '500' },
  hero: { fontSize: 19, lineHeight: 24, fontWeight: '700' },
  heroTablet: { fontSize: 24, lineHeight: 30, fontWeight: '700' },
  cardTitle: { fontSize: 18, lineHeight: 23, fontWeight: '700' },
  cardSubtitle: { fontSize: 12, lineHeight: 16, fontWeight: '400' },
  thumbTitle: { fontSize: 14, lineHeight: 19, fontWeight: '500' },
  thumbMeta: { fontSize: 12, lineHeight: 16, fontWeight: '400' },
} as const satisfies Record<string, TextStyle>;

export interface CinemaHomeGeometry {
  layout: DeviceLayout;
  tablet: boolean;
  landscape: boolean;
  inset: number;
  topPadding: number;
  sectionGap: number;
  cardGap: number;
  heroWidth: number;
  heroHeight: number;
  heroRadius: number;
  playCenter: string;
  actionCardHeight: number;
  historyGap: number;
  historyWidth: number;
  historyThumbHeight: number;
  historyRadius: number;
}

/**
 * 响应 Figma `01 · 影院主页` 三档标准视口几何：
 * - Phone 402×874 (`12:79` / `21:624`)：hero 362×224，历史缩略图 110px
 * - iPad Portrait 834×1194 (`28:148` / `34:280`)：hero 754×424，历史缩略图 238px
 * - iPad Landscape 1194×834 (`28:258` / `34:341`)：左 hero 680×382 + 右双入口卡片，历史缩略图 238px
 */
export function getCinemaHomeGeometry(layout: DeviceLayout, viewportWidth: number): CinemaHomeGeometry {
  if (layout === 'tablet-landscape') {
    const inset = 40;
    const contentWidth = Math.max(600, viewportWidth - inset * 2);
    const cardGap = 24;
    const rightWidth = Math.max(280, Math.round(contentWidth - 680 - cardGap));
    const heroWidth = Math.min(680, Math.max(360, contentWidth - rightWidth - cardGap));
    const heroHeight = Math.round((heroWidth * 382) / 680);
    const historyGap = 20;
    const historyWidth = Math.min(238, Math.floor((contentWidth - historyGap * 2) / 3));
    return {
      layout,
      tablet: true,
      landscape: true,
      inset,
      topPadding: 84,
      sectionGap: 26,
      cardGap,
      heroWidth,
      heroHeight,
      heroRadius: 26,
      playCenter: `${((171 / 382) * 100).toFixed(2)}%`,
      actionCardHeight: Math.floor((heroHeight - 16) / 2),
      historyGap,
      historyWidth,
      historyThumbHeight: Math.round((historyWidth * 134) / 238),
      historyRadius: 18,
    };
  }

  if (layout === 'tablet-portrait') {
    const inset = 40;
    const contentWidth = Math.max(520, viewportWidth - inset * 2);
    const heroWidth = contentWidth;
    const heroHeight = Math.round((heroWidth * 424) / 754);
    const historyGap = 20;
    const historyWidth = Math.floor((contentWidth - historyGap * 2) / 3);
    return {
      layout,
      tablet: true,
      landscape: false,
      inset,
      topPadding: 88,
      sectionGap: 26,
      cardGap: 18,
      heroWidth,
      heroHeight,
      heroRadius: 26,
      playCenter: `${((192 / 424) * 100).toFixed(2)}%`,
      actionCardHeight: 132,
      historyGap,
      historyWidth,
      historyThumbHeight: Math.round((historyWidth * 134) / 238),
      historyRadius: 18,
    };
  }

  // Phone (compact)
  const inset = 20;
  const contentWidth = Math.max(280, viewportWidth - inset * 2);
  const heroWidth = contentWidth;
  const heroHeight = Math.round((heroWidth * 224) / 362);
  const historyGap = 16;
  const historyWidth = Math.floor((contentWidth - historyGap * 2) / 3);
  return {
    layout,
    tablet: false,
    landscape: false,
    inset,
    topPadding: 14,
    sectionGap: 22,
    cardGap: 14,
    heroWidth,
    heroHeight,
    heroRadius: 24,
    playCenter: `${((88 / 224) * 100).toFixed(2)}%`,
    actionCardHeight: 124,
    historyGap,
    historyWidth,
    historyThumbHeight: Math.round((historyWidth * 74) / 110),
    historyRadius: 14,
  };
}
