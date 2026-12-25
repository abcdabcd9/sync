import type { DeviceLayout } from '../ui/adaptiveLayout';

export interface OrdinaryLayoutGeometry {
  layout: DeviceLayout;
  split: boolean;
  inset: number;
  headerTop: number;
  gap: {
    headerToVideo: number;
    videoToMeta: number;
    metaToRoom: number;
    roomToEpisodes: number;
  };
  videoAspect: number;
  videoRadius: number;
  videoMaxHeight?: number;
  rightColumnWidth: number;
  splitGap: number;
  splitEndInset: number;
  toolbarWidth?: number;
  toolbarHeight: number;
  toolbarBottom: number;
  chip: {
    width: number;
    height: number;
    gap: number;
    columns: number;
    maxVisible: number;
  };
  more: {
    width: number;
    height: number;
    toolbarGap: number;
  };
  sheet: {
    width?: number;
    height: number;
    bottom: number;
    columns: number;
    radius: number;
  };
}

export const ordinaryDarkChipSelection = {
  surface: '#5a5c62',
  text: '#f5f5f7',
} as const;

export const ordinarySurfaceColors = {
  light: {
    pageBg: '#f6f6f8',
    cardBg: '#ffffff',
    chipBg: '#ffffff',
    chipSelectedBg: '#e4effd',
    chipSelectedText: '#007aff',
    resyncBg: '#f2f2f7',
    divider: '#e8e8ed',
    sheetBg: 'rgba(255,255,255,0.92)',
    grabber: '#c7c7cc',
  },
  dark: {
    pageBg: '#161618',
    cardBg: '#232428',
    chipBg: '#25262a',
    chipSelectedBg: ordinaryDarkChipSelection.surface,
    chipSelectedText: ordinaryDarkChipSelection.text,
    resyncBg: '#36373c',
    divider: '#323338',
    sheetBg: 'rgba(35,36,40,0.94)',
    grabber: '#636366',
  },
} as const;

/**
 * Figma `02 · 普通模式播放器` 三档标准视口几何：
 * - Phone `37:404` / `46:572` (402×874)：video 362×204，toolbar 362×64@bottom 20，sheet 362×366@bottom 20 (6列)
 * - iPad Portrait `58:739` / `80:779` (834×1194)：video 754×424，toolbar 362×64@bottom 100，sheet 754×320@bottom 26 (8列)
 * - iPad Landscape `58:799` / `80:921` (1194×834)：左 video 704×396 + 右栏 382，toolbar 362×64@bottom 120，sheet 402×410@bottom 194 (5列)
 */
export function getOrdinaryLayoutGeometry(layout: DeviceLayout): OrdinaryLayoutGeometry {
  if (layout === 'tablet-landscape') {
    return {
      layout,
      split: true,
      inset: 40,
      headerTop: 60,
      gap: {
        headerToVideo: 20,
        videoToMeta: 18,
        metaToRoom: 0,
        roomToEpisodes: 24,
      },
      videoAspect: 704 / 396,
      videoRadius: 22,
      videoMaxHeight: 430,
      rightColumnWidth: 382,
      splitGap: 28,
      splitEndInset: 0,
      toolbarWidth: 362,
      toolbarHeight: 64,
      toolbarBottom: 120,
      chip: { width: 66, height: 48, gap: 13, columns: 5, maxVisible: 15 },
      more: { width: 240, height: 224, toolbarGap: 14 },
      sheet: { width: 402, height: 410, bottom: 194, columns: 5, radius: 26 },
    };
  }

  if (layout === 'tablet-portrait') {
    return {
      layout,
      split: false,
      inset: 40,
      headerTop: 60,
      gap: {
        headerToVideo: 20,
        videoToMeta: 20,
        metaToRoom: 20,
        roomToEpisodes: 24,
      },
      videoAspect: 754 / 424,
      videoRadius: 24,
      videoMaxHeight: 460,
      rightColumnWidth: 0,
      splitGap: 0,
      splitEndInset: 0,
      toolbarWidth: 362,
      toolbarHeight: 64,
      toolbarBottom: 100,
      chip: { width: 82, height: 48, gap: 14, columns: 8, maxVisible: 16 },
      more: { width: 240, height: 224, toolbarGap: 14 },
      sheet: { height: 320, bottom: 26, columns: 8, radius: 26 },
    };
  }

  return {
    layout,
    split: false,
    inset: 20,
    headerTop: 62,
    gap: {
      headerToVideo: 20,
      videoToMeta: 16,
      metaToRoom: 18,
      roomToEpisodes: 22,
    },
    videoAspect: 362 / 204,
    videoRadius: 22,
    videoMaxHeight: 240,
    rightColumnWidth: 0,
    splitGap: 0,
    splitEndInset: 0,
    toolbarHeight: 64,
    toolbarBottom: 20,
    chip: { width: 50, height: 42, gap: 12, columns: 6, maxVisible: 12 },
    more: { width: 236, height: 224, toolbarGap: 12 },
    sheet: { height: 366, bottom: 20, columns: 6, radius: 26 },
  };
}
