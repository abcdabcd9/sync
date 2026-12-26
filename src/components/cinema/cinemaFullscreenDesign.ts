import { getDeviceLayout } from '../ui/adaptiveLayout';

export type FullscreenPanelKind = 'speed' | 'more' | 'episodes' | 'invite';

export interface FullscreenGeometry {
  tablet: boolean;
  headerTop: number;
  actionsBottom: number;
  trackBottom: number;
  edge: number;
  danmakuWidth: number;
}

export interface FullscreenPanelRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * Figma `03 · 全屏播放器` 控制栏几何（`84:418` Phone 874×402 / `111:966` Tablet 1194×834）
 */
export function fullscreenGeometry(width: number, height: number): FullscreenGeometry {
  const tablet = getDeviceLayout(width, height) !== 'compact';
  if (tablet) {
    return {
      tablet: true,
      headerTop: 28,
      actionsBottom: 44,
      trackBottom: 109,
      edge: 40,
      danmakuWidth: 260,
    };
  }
  const narrowPortrait = width < 580;
  if (narrowPortrait) {
    return {
      tablet: false,
      headerTop: 14,
      actionsBottom: 16,
      trackBottom: 132,
      edge: 16,
      danmakuWidth: Math.max(160, width - 32),
    };
  }
  return {
    tablet: false,
    headerTop: 22,
    actionsBottom: 32,
    trackBottom: 95,
    edge: 48,
    danmakuWidth: 220,
  };
}

/**
 * Figma `03 · 全屏播放器` 四类浮层定位（`105:*` Phone Landscape / `111:*` Tablet Landscape），
 * 并在竖屏窄视口或小横屏视口下自动夹紧到安全边距（≥12dp）内，确保始终完整可达。
 */
export function fullscreenPanelRect(
  panel: FullscreenPanelKind,
  width: number,
  height: number,
): FullscreenPanelRect {
  const tablet = getDeviceLayout(width, height) !== 'compact';
  const narrowPortrait = !tablet && width < 580;
  const margin = 12;

  let raw: FullscreenPanelRect;
  if (tablet) {
    switch (panel) {
      case 'speed':
        raw = { left: width - 308, top: height - 342, width: 184, height: 246 };
        break;
      case 'more':
        raw = { left: width - 331, top: height - 296, width: 240, height: 200 };
        break;
      case 'episodes':
        raw = { left: width - 380, top: Math.round((height - 460) / 2), width: 340, height: 460 };
        break;
      case 'invite':
        raw = { left: Math.round((width - 424) / 2), top: Math.round((height - 440) / 2), width: 424, height: 440 };
        break;
    }
  } else if (narrowPortrait) {
    switch (panel) {
      case 'speed':
        raw = { left: width - 196, top: height - 418, width: 180, height: 246 };
        break;
      case 'more':
        raw = { left: width - 252, top: height - 372, width: 236, height: 200 };
        break;
      case 'episodes':
        raw = { left: Math.round((width - 336) / 2), top: Math.round((height - 380) / 2), width: 336, height: 380 };
        break;
      case 'invite':
        raw = { left: Math.round((width - 348) / 2), top: Math.round((height - 400) / 2), width: 348, height: 400 };
        break;
    }
  } else {
    switch (panel) {
      case 'speed':
        raw = { left: width - 316, top: height - 330, width: 184, height: 246 };
        break;
      case 'more':
        raw = { left: width - 339, top: height - 284, width: 240, height: 200 };
        break;
      case 'episodes':
        raw = { left: width - 372, top: Math.round((height - 366) / 2), width: 324, height: 366 };
        break;
      case 'invite':
        raw = { left: Math.round((width - 424) / 2), top: Math.round((height - 366) / 2), width: 424, height: 366 };
        break;
    }
  }

  const clampedWidth = Math.min(raw.width, Math.max(120, width - margin * 2));
  const clampedHeight = Math.min(raw.height, Math.max(120, height - margin * 2));
  const left = Math.max(margin, Math.min(raw.left, width - margin - clampedWidth));
  const top = Math.max(margin, Math.min(raw.top, height - margin - clampedHeight));

  return { left, top, width: clampedWidth, height: clampedHeight };
}
