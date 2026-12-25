// --- START OF FILE src/components/browser/browserDesign.ts ---
// 🌐 内置浏览器设计令牌（P2.UI R3 · F 模块）
//
// 依据：Figma REST 原始响应（版本固定 2429632016539896001），
//   令牌文件 `.internal/refactor/tasks/P2/TASK-P2.UI-CINEMA-FULL-R2/figma-source/design-tokens/browser__*.tokens.json`。
//   48 张画稿 = 8 种界面 × (Phone Light/Dark, iPad Portrait Light/Dark, iPad Landscape Light/Dark)。
//
// 已确证来源（Phone Light 取样，iPad 仅宽度自适应，高度/圆角差异见下）：
//   - `117:402` 网页浏览：Close 44×44 玻璃圆 / Settings 44×44 玻璃圆 / Address 254×44 玻璃圆 /
//     Navigation toolbar 332×58 玻璃圆；图标 Lucide x/settings/refresh-cw/chevron-left/
//     chevron-right/circle-play/ellipsis；地址文本 11/500；Home indicator 130×4 r2。
//   - `114:405` 起始页：标题 34/700；分区标题 23/700；书签 tile 78×72 r16；最近浏览卡片 354×192 r18。
//   - `117:508` 更多菜单：popover 256×192 r20，玻璃填充 #986798679867@0.17，描边 #000000@0.09/1，
//     菜单项 16/500，分隔线 220×1 #16e916e919e6@0.10。
//   - `117:1103` 浏览器设置：标题 34/700；设置组 354×128 r18；开关 50×30 r15。
//   - `160:566` 浏览历史 / `160:618` 书签 / `160:658` 观看历史：标题 34/700；列表组 354×N r18；
//     记录行 354×64（观看历史 354×78）；分隔线 318×1。
//   - `164:662` 视频嗅探：popover 338×252 r20；标题 18/700；条目 16/500；元数据 12/400。
//
// iPad 差异（`169:796` / `173:1068`）：
//   - 画稿圆角 24（Phone 32）；Address 宽度自适应（Portrait 490 / Landscape 690）；
//   - Navigation toolbar 仍为 332×58 居中；其余控件尺寸一致。

import type { TextStyle } from 'react-native';

import type { EdgeInsets } from 'react-native-safe-area-context';
import type { DeviceLayout } from '../ui/adaptiveLayout';

/** Geometry shared by browser chrome and auxiliary routes in the frozen frames. */
export function browserPageGeometry(layout: DeviceLayout, insets: EdgeInsets) {
  const tablet = layout !== 'compact';
  const chromeInset = tablet ? 40 : 20;
  const top = Math.max(tablet ? 48 : 69, insets.top + (tablet ? 16 : 7));
  return {
    chromeInset,
    contentInset: Math.max(tablet ? 40 : 24, insets.left, insets.right),
    columnWidth: tablet ? 754 : 354,
    top,
    titleY: top + (tablet ? 84 : 76),
    toolbarBottom: Math.max(tablet ? 28 : 26, insets.bottom + 8),
    addressWidth: layout === 'tablet-landscape' ? 690 : tablet ? 490 : 254,
  };
}

/** 浏览器玻璃控件尺寸（逻辑单位，与 Figma 图层一致）。 */
export const browserChromeMetrics = {
  /** `117:402` Close / Settings 玻璃圆按钮 */
  glassCircle: { size: 44, radius: 1000 },
  /** `117:402` Address 玻璃胶囊（Phone 254 宽；iPad 自适应） */
  addressBar: { width: 254, height: 44, radius: 1000 },
  /** `117:402` Navigation toolbar 玻璃胶囊 */
  navToolbar: { width: 332, height: 58, radius: 1000 },
  /** `117:402` 顶栏图标尺寸 */
  topIcon: { size: 20 },
  /** `117:402` 底栏图标尺寸 */
  navIcon: { size: 22 },
  /** `117:402` Home indicator */
  homeIndicator: { width: 130, height: 4, radius: 2 },
  /** `114:405` 起始页书签 tile */
  bookmarkTile: { width: 78, height: 72, radius: 16 },
  /** `114:405` 书签头像 */
  bookmarkAvatar: { size: 36, radius: 18 },
  /** `114:405` 最近浏览卡片 */
  recentCard: { width: 354, height: 192, radius: 18 },
  /** `114:405` 历史 favicon */
  historyFavicon: { size: 32, radius: 16 },
  /** `117:508` 更多菜单 popover */
  menuPopover: { width: 256, height: 192, radius: 20 },
  /** `117:508` 菜单分隔线 */
  menuDivider: { width: 220, thickness: 1 },
  /** `117:1103` 设置组 */
  settingsGroup: { width: 354, radius: 18 },
  /** `117:1103` 开关 */
  toggle: { width: 50, height: 30, radius: 15, thumb: 26 },
  /** `160:566` 列表组 */
  listGroup: { width: 354, radius: 18 },
  /** `160:566` 浏览历史记录行 */
  historyRow: { width: 354, height: 64 },
  /** `160:658` 观看历史记录行 */
  watchRow: { width: 354, height: 78 },
  /** `160:566` 列表分隔线 */
  listDivider: { width: 318, thickness: 1 },
  /** `164:662` 视频嗅探 popover */
  snifferPopover: { width: 338, height: 252, radius: 20 },
  /** `164:662` 嗅探条目图标 */
  snifferIcon: { size: 22 },
} as const;

/** 浏览器玻璃控件配色（浅色取样值；深色取自对应 Dark 画稿）。 */
export const browserChromeColors = {
  light: {
    /** 画稿底色 `#f50af50af708` ≈ #F5F5F7 */
    canvas: '#f5f5f7',
    /** 主文本 `#16e916e919e6` ≈ #17171A */
    primaryText: '#17171a',
    /** 次文本 `#6a956a95728d` ≈ #6B6B73 */
    secondaryText: '#6b6b73',
    /** 强调色 `#007986fe01` ≈ #007AFF */
    accent: '#007aff',
    /** 玻璃填充（更多菜单/嗅探 popover）`#986798679867@0.17` */
    glassFill: 'rgba(152,103,152,0.17)',
    /** 玻璃描边 `#000000@0.09` */
    glassStroke: 'rgba(0,0,0,0.09)',
    /** 浅色玻璃对比背板 `#fe01fe01fe01@0.94` ≈ #FFFFFF@0.94 */
    glassBacking: 'rgba(255,255,255,0.94)',
    /** 卡片/列表组底色 `#fe01fe01fe01` ≈ #FFFFFF */
    card: '#ffffff',
    /** 分隔线 `#ec13ec13ef10` ≈ #E5E5EA */
    divider: '#ededf0',
    /** 菜单分隔线 `#16e916e919e6@0.10` */
    menuDivider: 'rgba(23,23,26,0.10)',
    /** 书签头像底色 `#e41be41be916` ≈ #E4E4E9 */
    avatar: '#e4e4e9',
    /** 开关开启 `#007986fe01` ≈ #007AFF */
    toggleOn: '#007aff',
    /** 开关关闭 `#e41be41be916` ≈ #E4E4E9 */
    toggleOff: '#e4e4e9',
    /** 开关滑块 `#fe01fe01fe01` ≈ #FFFFFF */
    toggleThumb: '#ffffff',
    /** Home indicator `#16e916e919e6` ≈ #17171A */
    homeIndicator: '#17171a',
  },
  dark: {
    canvas: '#202124',
    primaryText: '#f5f5f7',
    secondaryText: '#a1a1a6',
    accent: '#409cff',
    glassFill: 'rgba(152,103,152,0.17)',
    glassStroke: 'rgba(255,255,255,0.12)',
    glassBacking: 'rgba(28,28,30,0.94)',
    card: '#292a2e',
    divider: '#3b3c42',
    menuDivider: 'rgba(245,245,247,0.10)',
    avatar: '#35363b',
    toggleOn: '#409cff',
    toggleOff: '#3b3c42',
    toggleThumb: '#ffffff',
    homeIndicator: '#f5f5f7',
  },
} as const;

/**
 * 浏览器字号/字重（恢复重构前原始标准：系统默认字体 + 完整字重档位）。
 * 不再覆盖 includeFontPadding，保留系统默认文字上下留白。
 */
export const browserChromeType = {
  /** `114:405` 起始页大标题 */
  pageTitle: { fontSize: 34, fontWeight: '700', lineHeight: 41 },
  /** `114:405` 分区标题 */
  sectionTitle: { fontSize: 23, fontWeight: '700', lineHeight: 28 },
  /** `114:405` 分区「全部 ›」链接 */
  sectionLink: { fontSize: 14, fontWeight: '500', lineHeight: 17 },
  /** `117:402` 地址栏文本 */
  addressText: { fontSize: 11, fontWeight: '500' },
  /** `114:405` 书签 tile 标签 */
  tileLabel: { fontSize: 12, fontWeight: '400', lineHeight: 14 },
  /** `114:405` 书签头像首字母 */
  avatarInitial: { fontSize: 16, fontWeight: '500' },
  /** `114:405` 最近浏览标题 */
  recentTitle: { fontSize: 16, fontWeight: '500' },
  /** `114:405` 最近浏览域名 */
  recentDomain: { fontSize: 11, fontWeight: '500' },
  /** `117:508` 菜单项 */
  menuItem: { fontSize: 16, fontWeight: '500' },
  /** `117:1103` 设置项标题 */
  settingTitle: { fontSize: 16, fontWeight: '500' },
  /** `117:1103` 设置项说明 */
  settingCaption: { fontSize: 12, fontWeight: '400' },
  /** `160:566` 列表分组标题（今天/昨天） */
  groupLabel: { fontSize: 13, fontWeight: '400', lineHeight: 16 },
  /** `160:566` 列表记录标题 */
  recordTitle: { fontSize: 16, fontWeight: '500' },
  /** `160:566` 列表记录副标题 */
  recordSubtitle: { fontSize: 11, fontWeight: '500' },
  /** `160:566` 清空按钮 */
  clearAction: { fontSize: 14, fontWeight: '500', lineHeight: 17 },
  /** `164:662` 嗅探 popover 标题 */
  snifferTitle: { fontSize: 18, fontWeight: '700' },
  /** `164:662` 嗅探重新检测 */
  snifferAction: { fontSize: 13, fontWeight: '500' },
  /** `164:662` 嗅探条目标题 */
  snifferItem: { fontSize: 16, fontWeight: '500' },
  /** `164:662` 嗅探元数据 */
  snifferMeta: { fontSize: 12, fontWeight: '400' },
} as const satisfies Record<string, TextStyle>;

export type BrowserChromeTheme = keyof typeof browserChromeColors;
// --- END OF FILE src/components/browser/browserDesign.ts ---
