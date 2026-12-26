import type { TextStyle } from 'react-native';
import type { DeviceLayout } from '../ui/adaptiveLayout';

export const healthColors = {
  light: {
    pageBg: '#f6f6f8',
    cardBg: '#ffffff',
    segmentActiveBg: '#ffffff',
    primaryText: '#17171a',
    secondaryText: '#777780',
    mutedText: '#a3a3ab',
    separator: '#e8e8ec',
    trackBg: '#eceef3',
    accent: '#007aff',
    water: '#007aff',
    waterSoft: 'rgba(0, 122, 255, 0.16)',
    diet: '#c8752b',
    dietSoft: 'rgba(200, 117, 43, 0.18)',
    streak: '#2f9458',
    streakSoft: 'rgba(47, 148, 88, 0.18)',
    partner: '#7066b4',
    partnerSoft: 'rgba(112, 102, 180, 0.18)',
    danger: '#ff3b30',
  },
  dark: {
    pageBg: '#202124',
    cardBg: '#292a2e',
    segmentActiveBg: '#3a3b40',
    primaryText: '#f5f5f7',
    secondaryText: '#a6a6ae',
    mutedText: '#8e8e93',
    separator: '#3a3b40',
    trackBg: '#34353a',
    accent: '#409cff',
    water: '#409cff',
    waterSoft: 'rgba(64, 156, 255, 0.22)',
    diet: '#e9a15c',
    dietSoft: 'rgba(233, 161, 92, 0.24)',
    streak: '#55c47f',
    streakSoft: 'rgba(85, 196, 127, 0.24)',
    partner: '#aca2e8',
    partnerSoft: 'rgba(172, 162, 232, 0.24)',
    danger: '#ff453a',
  },
} as const;

export const healthType = {
  pageTitle: { fontSize: 34, lineHeight: 41, fontWeight: '700' },
  sectionTitle: { fontSize: 20, lineHeight: 26, fontWeight: '700' },
  metricLabel: { fontSize: 16, lineHeight: 22, fontWeight: '500' },
  metricValue: { fontSize: 32, lineHeight: 38, fontWeight: '600' },
  metricValueCompact: { fontSize: 25, lineHeight: 31, fontWeight: '600' },
  metricUnit: { fontSize: 13, lineHeight: 18, fontWeight: '400' },
  body: { fontSize: 15, lineHeight: 21, fontWeight: '400' },
  caption: { fontSize: 13, lineHeight: 18, fontWeight: '400' },
  micro: { fontSize: 12, lineHeight: 16, fontWeight: '400' },
} as const satisfies Record<string, TextStyle>;

export interface HealthLayoutGeometry {
  layout: DeviceLayout;
  tablet: boolean;
  columns: 1 | 2 | 3;
  inset: number;
  maxWidth: number;
  cardGap: number;
}

/**
 * Figma `05 · 健康中心` 三端布局参数：
 * - Phone (`179:440` / `207:1194`)：单列卡片
 * - iPad Portrait (`216:1946`)：双列指标卡片 + 限宽 760
 * - iPad Landscape (`216:2245`)：三列指标卡片 + 限宽 1100
 */
export function getHealthLayoutGeometry(
  layout: DeviceLayout,
  viewportWidth: number,
): HealthLayoutGeometry {
  if (layout === 'tablet-landscape') {
    return {
      layout,
      tablet: true,
      columns: 3,
      inset: 32,
      maxWidth: Math.min(1100, viewportWidth - 64),
      cardGap: 16,
    };
  }
  if (layout === 'tablet-portrait') {
    return {
      layout,
      tablet: true,
      columns: 2,
      inset: 28,
      maxWidth: Math.min(760, viewportWidth - 56),
      cardGap: 14,
    };
  }
  return {
    layout,
    tablet: false,
    columns: 1,
    inset: 20,
    maxWidth: viewportWidth,
    cardGap: 12,
  };
}

const WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'] as const;

export function formatHealthDateLabel(date = new Date()): string {
  const month = date.getMonth() + 1;
  const day = date.getDate();
  const weekday = WEEKDAYS[date.getDay()] ?? '';
  return `${month}月${day}日 ${weekday}`;
}
