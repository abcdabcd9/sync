import type { ImageSource } from 'expo-image';

/**
 * 影院主页缺省剧照占位 SVG（直接来源于 Figma `01 · 影院主页` `12:79`）
 * 运行时若历史记录无真实缩略图，则展示对应配色层次的矢量山景占位。
 */
export const cinemaHomePlaceholderAssets: {
  hero: ImageSource;
  thumbs: readonly [ImageSource, ImageSource, ImageSource];
} = {
  hero: require('../../../assets/cinema-home/hero-phone.svg'),
  thumbs: [
    require('../../../assets/cinema-home/thumb-1.svg'),
    require('../../../assets/cinema-home/thumb-2.svg'),
    require('../../../assets/cinema-home/thumb-3.svg'),
  ],
};
