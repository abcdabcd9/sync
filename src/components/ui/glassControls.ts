// --- START OF FILE src/components/ui/glassControls.ts ---
// 🧊 玻璃控件设计令牌（P2.UI R3 公共复用层）
//
// 依据：Figma REST 原始响应（版本固定 2429632016539896001），
//   令牌文件 `.internal/refactor/tasks/P2/TASK-P2.UI-CINEMA-FULL-R2/figma-source/design-tokens/`。
//   所有数值均来自真实图层，未确证项不写入，避免臆造视觉参数。
//
// 已确证来源：
//   - `37:477` Player / Episode chip：50 × 42，圆角 12，白底，文本 16/500 #17171a
//   - `37:485` Episode chip 选中态：底 #E4EFFD，文本 #007AFF
//   - `44:615` Player / Invite friend row：362 × 72，头像 40 圆角 20 #8894A2，
//     邀请按钮 62 × 32 圆角 16 #E8F1FD / 文本 13/500 #007AFF，分隔线 276 × 1 #E5E5EA
//   - `37:461` Current room 卡片：362 × 118，圆角 22，白底
//   - `37:468` Resync 按钮：90 × 34，圆角 17，#F2F2F7
//   - `44:610` Search field：362 × 42，圆角 12，#E8E8ED

import type { TextStyle } from 'react-native';

/** 已确证的控件尺寸（逻辑单位，与 Figma 图层一致）。 */
export const glassControlMetrics = {
  /** `37:477` Player / Episode chip */
  episodeChip: { width: 50, height: 42, radius: 12 },
  /** `44:615` Player / Invite friend row */
  inviteRow: { width: 362, height: 72 },
  inviteAvatar: { size: 40, radius: 20, initialInsetLeft: 14, initialInsetTop: 10 },
  inviteAction: { width: 62, height: 32, radius: 16, labelInsetLeft: 17, labelInsetTop: 7 },
  /** `44:622` Divider：276 × 1，左内缩 70，右内缩 16（362 - 70 - 276 = 16） */
  inviteDivider: { width: 276, thickness: 1, insetLeft: 70, insetRight: 16 },
  /** `37:461` Current room 卡片 */
  currentRoomCard: { width: 362, height: 118, radius: 22 },
  /** `37:462` / `37:464` 房间头像 */
  roomAvatar: { size: 38, radius: 19 },
  /** `37:468` Resync 按钮 */
  resyncButton: { width: 90, height: 34, radius: 17 },
  /** `37:470` 房间分隔线 */
  roomDivider: { width: 330, thickness: 1 },
  /** `37:471` 在线状态点 */
  statusDot: { size: 7 },
  /** `44:610` Search field */
  searchField: { width: 362, height: 42, radius: 12 },
  /** `37:492` Playback toolbar 玻璃材质 */
  playbackToolbar: { width: 362, height: 64, radius: 1000 },
  /** `37:495` 单个播放动作 */
  playbackAction: { width: 90.5, height: 64 },
  /** `37:450` 普通模式进度轨道：330 × 4，圆角 2 */
  progressTrackOrdinary: { width: 330, height: 4, radius: 2 },
  /** `37:451` 普通模式已观看进度：136 × 4，圆角 2，#007AFF */
  progressWatchedOrdinary: { height: 4, radius: 2 },
  /** `84:452` 全屏进度轨道：778 × 3，圆角 1.5 */
  progressTrackFullscreen: { width: 778, height: 3, radius: 1.5 },
  /** `84:453` 全屏缓冲进度：516 × 3，圆角 1.5 */
  progressBufferedFullscreen: { height: 3, radius: 1.5 },
  /** `84:454` 全屏已观看进度：320 × 3，圆角 1.5 */
  progressWatchedFullscreen: { height: 3, radius: 1.5 },
  /** `84:455` 全屏拖拽手柄：10 × 10 圆形 */
  progressThumbFullscreen: { size: 10, radius: 5 },
  /** `37:444` 普通模式播放按钮：50 × 50 圆形 */
  playControlOrdinary: { size: 50, radius: 25 },
  /** `84:470` 全屏 Home indicator：130 × 4，圆角 2 */
  homeIndicator: { width: 130, height: 4, radius: 2 },
  /** `84:419` 全屏返回按钮：40 × 40 玻璃圆 */
  fullscreenReturn: { size: 40, radius: 1000 },
  /** `84:421` 全屏同步状态点：5 × 5 */
  fullscreenSyncDot: { size: 5 },
  /** `84:427` 全屏工具组玻璃：150 × 40，圆角 1000 */
  fullscreenToolsGroup: { width: 150, height: 40, radius: 1000 },
  /** `84:429` 全屏弹幕输入玻璃：220 × 40，圆角 1000 */
  fullscreenDanmuInput: { width: 220, height: 40, radius: 1000 },
  /** `84:431` 全屏播放共享玻璃：100 × 40，圆角 1000 */
  fullscreenPlaybackShared: { width: 100, height: 40, radius: 1000 },
  /** `84:441` 全屏退出按钮：40 × 40 玻璃圆 */
  fullscreenExit: { size: 40, radius: 1000 },
} as const;

/** 已确证的控件配色（浅色主题取样值）。 */
export const glassControlColors = {
  light: {
    surface: '#ffffff',
    primaryText: '#17171a',
    secondaryText: '#8e8e93',
    tertiaryText: '#6b6b73',
    avatar: '#8894a2',
    avatarText: '#ffffff',
    actionSurface: '#e8f1fd',
    actionText: '#007aff',
    divider: '#e5e5ea',
    roomDivider: '#e8e8ed',
    chipSelectedSurface: '#e4effd',
    chipSelectedText: '#007aff',
    resyncSurface: '#f2f2f7',
    searchSurface: '#e8e8ed',
    statusOnline: '#34c759',
    roomAvatarS: '#697a8a',
    roomAvatarA: '#8c939e',
    /** `37:450` 普通模式进度轨道底（白 27.1%） */
    progressTrack: 'rgba(255,255,255,0.271)',
    /** `37:451` 普通模式已观看进度 */
    progressWatched: '#007aff',
    /** `84:452` 全屏进度轨道底（白 22%） */
    progressTrackFullscreen: 'rgba(255,255,255,0.22)',
    /** `84:453` 全屏缓冲进度（白 38%） */
    progressBufferedFullscreen: 'rgba(255,255,255,0.38)',
    /** `84:454` 全屏已观看进度 */
    progressWatchedFullscreen: '#f5f5f7',
    /** `84:455` 全屏拖拽手柄 */
    progressThumbFullscreen: '#ffffff',
    /** `84:470` Home indicator */
    homeIndicator: '#b9b9be',
  },
  dark: {
    // 深色取样来自 `46:572` 等 Dark 画稿，保持同一材质语义。
    surface: '#292a2e',
    primaryText: '#f5f5f7',
    secondaryText: '#a1a1a6',
    tertiaryText: '#8e8e93',
    avatar: '#5a6472',
    avatarText: '#ffffff',
    actionSurface: '#1c3a5e',
    actionText: '#409cff',
    divider: '#3a3b40',
    roomDivider: '#3a3b40',
    chipSelectedSurface: '#1c3a5e',
    chipSelectedText: '#409cff',
    resyncSurface: '#3a3b40',
    searchSurface: '#3a3b40',
    statusOnline: '#34c759',
    roomAvatarS: '#5a6472',
    roomAvatarA: '#6b7480',
    progressTrack: 'rgba(255,255,255,0.24)',
    progressWatched: '#409cff',
    progressTrackFullscreen: 'rgba(255,255,255,0.22)',
    progressBufferedFullscreen: 'rgba(255,255,255,0.38)',
    progressWatchedFullscreen: '#f5f5f7',
    progressThumbFullscreen: '#ffffff',
    homeIndicator: '#b9b9be',
  },
} as const;

/**
 * 已确证的字号/字重（恢复重构前原始标准：系统默认字体 + 完整字重档位）。
 *
 * 重构前（Git 首个提交 7f3762b）不使用任何自定义字体，字重直接写在样式里。
 * 这里同样把 fontWeight 直接声明在令牌中，`typeStyle()` 会一并输出，
 * 无需再叠加 `useSharedTypography()`；`type('500')` 等调用保留为幂等覆盖。
 */
export const glassControlType = {
  chipLabel: { fontSize: 16, fontWeight: '500' },
  rowTitle: { fontSize: 16, fontWeight: '500' },
  rowSubtitle: { fontSize: 12, fontWeight: '400' },
  actionLabel: { fontSize: 13, fontWeight: '500' },
  avatarInitial: { fontSize: 16, fontWeight: '500' },
  /** `37:430` 放映厅标题 */
  headerTitle: { fontSize: 20, fontWeight: '700' },
  /** `37:453` 影片名称 */
  mediaTitle: { fontSize: 24, fontWeight: '700' },
  /** `37:454` 集数 */
  mediaEpisode: { fontSize: 14, fontWeight: '400' },
  /** `37:466` 双人观影 */
  roomTitle: { fontSize: 17, fontWeight: '700' },
  /** `37:467` 播放已同步 */
  roomSubtitle: { fontSize: 13, fontWeight: '400' },
  /** `37:469` 重新同步 */
  resyncLabel: { fontSize: 13, fontWeight: '500' },
  /** `37:472` 连接正常 / `37:473` 2 人在线 */
  roomMeta: { fontSize: 12, fontWeight: '400' },
  /** `37:475` 选集 */
  sectionTitle: { fontSize: 22, fontWeight: '700' },
  /** `37:476` 全部选集 */
  sectionLink: { fontSize: 13, fontWeight: '500' },
  /** `37:497` 播放动作标签 */
  playbackActionLabel: { fontSize: 11, fontWeight: '500' },
  /** `44:608` 邀请好友标题 */
  inviteTitle: { fontSize: 20, fontWeight: '700' },
  /** `44:609` 邀请副标题 */
  inviteSubtitle: { fontSize: 14, fontWeight: '400' },
  /** `44:611` 搜索占位 */
  searchPlaceholder: { fontSize: 15, fontWeight: '400' },
  /** `44:612` 我的好友 */
  friendSectionTitle: { fontSize: 21, fontWeight: '700' },
  /** `84:420` 全屏影片名称 */
  fullscreenMediaTitle: { fontSize: 17, fontWeight: '700' },
  /** `84:422` 全屏同步状态文案 */
  fullscreenSyncLabel: { fontSize: 11, fontWeight: '400' },
  /** `84:425` 全屏时间 */
  fullscreenTime: { fontSize: 11, fontWeight: '400' },
  /** `84:471` 全屏集数标签 */
  fullscreenEpisodeLabel: { fontSize: 17, fontWeight: '700' },
  /** `84:472` 全屏弹幕占位 */
  fullscreenDanmuPlaceholder: { fontSize: 13, fontWeight: '400' },
} as const satisfies Record<string, TextStyle>;

/**
 * 把设计令牌展开为 TextStyle（字号 / 行高 / 字重）。
 * 恢复重构前语义：字重随令牌一起输出，与 `type('500')` 叠加时结果一致。
 * 用法：
 *   <Text style={[typeStyle(glassControlType.rowTitle), type('500')]} />
 */
export function typeStyle(token: {
  fontSize: number;
  lineHeight?: number;
  fontWeight?: TextStyle['fontWeight'];
}): TextStyle {
  return {
    fontSize: token.fontSize,
    ...(token.lineHeight === undefined ? null : { lineHeight: token.lineHeight }),
    ...(token.fontWeight === undefined ? null : { fontWeight: token.fontWeight }),
  };
}

export type GlassControlTheme = keyof typeof glassControlColors;
// --- END OF FILE src/components/ui/glassControls.ts ---
