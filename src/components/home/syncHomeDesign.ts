import type { TextStyle } from 'react-native';
import type { DeviceLayout } from '../ui/adaptiveLayout';

export const syncHomeColors = {
  light: {
    pageBg: '#f2f2f7',
    cardBg: '#ffffff',
    primaryText: '#17171a',
    secondaryText: '#77777f',
    chevron: '#8e8e93',
    link: '#007aff',
    avatarMe: '#dde5ee',
    avatarPartner: '#e8e8ef',
    avatarText: '#4b5563',
    accentCinema: '#007aff',
    accentChat: '#34a853',
    accentHealth: '#d66c8b',
    accentBrowser: '#007aff',
  },
  dark: {
    pageBg: '#202124',
    cardBg: '#28292d',
    primaryText: '#f4f4f5',
    secondaryText: '#a1a1aa',
    chevron: '#a1a1aa',
    link: '#409cff',
    avatarMe: '#394652',
    avatarPartner: '#45454e',
    avatarText: '#e4e4e7',
    accentCinema: '#409cff',
    accentChat: '#68c39c',
    accentHealth: '#d992a8',
    accentBrowser: '#409cff',
  },
} as const;

export const syncHomeType = {
  brandTitle: { fontSize: 34, lineHeight: 41, fontWeight: '700' },
  brandSubtitle: { fontSize: 14, lineHeight: 20, fontWeight: '400' },
  sectionTitle: { fontSize: 22, lineHeight: 28, fontWeight: '700' },
  cardTitle: { fontSize: 17, lineHeight: 23, fontWeight: '500' },
  cardSubtitle: { fontSize: 13, lineHeight: 18, fontWeight: '400' },
  entryDesc: { fontSize: 12, lineHeight: 17, fontWeight: '400' },
  entryAction: { fontSize: 13, lineHeight: 18, fontWeight: '500' },
  recentTitle: { fontSize: 16, lineHeight: 21, fontWeight: '500' },
  recentSubtitle: { fontSize: 12, lineHeight: 16, fontWeight: '400' },
} as const satisfies Record<string, TextStyle>;

export interface SyncHomeGeometry {
  layout: DeviceLayout;
  tablet: boolean;
  landscape: boolean;
  inset: number;
  topPadding: number;
  sectionGap: number;
  gridGap: number;
  entryHeight: number;
  rightColumnWidth: number;
  splitGap: number;
}

/**
 * Figma `06 · Sync 主界面` 三档标准视口几何：
 * - Phone `247:403` / `251:452` (402×874)：24dp 边距，2×2 快捷入口紧凑高 118（与影院入口卡片比例协调）
 * - iPad Portrait `252:491` / `252:658` (834×1194)：40dp 边距，顶部居中胶囊，快捷入口高 124
 * - iPad Landscape `252:574` / `252:741` (1194×834)：左右双栏（左 2×2 快捷入口，右 410dp 我的搭子 + 最近活动）
 */
export function getSyncHomeGeometry(layout: DeviceLayout, viewportWidth: number): SyncHomeGeometry {
  if (layout === 'tablet-landscape') {
    const inset = 40;
    const contentWidth = Math.max(640, viewportWidth - inset * 2);
    const rightColumnWidth = Math.min(410, Math.max(300, Math.round(contentWidth * 0.368)));
    return {
      layout,
      tablet: true,
      landscape: true,
      inset,
      topPadding: 92,
      sectionGap: 24,
      gridGap: 16,
      entryHeight: 124,
      rightColumnWidth,
      splitGap: 28,
    };
  }

  if (layout === 'tablet-portrait') {
    return {
      layout,
      tablet: true,
      landscape: false,
      inset: 40,
      topPadding: 92,
      sectionGap: 26,
      gridGap: 18,
      entryHeight: 124,
      rightColumnWidth: 0,
      splitGap: 0,
    };
  }

  return {
    layout,
    tablet: false,
    landscape: false,
    inset: 24,
    topPadding: 20,
    sectionGap: 24,
    gridGap: 10,
    entryHeight: 118,
    rightColumnWidth: 0,
    splitGap: 0,
  };
}
