// --- START OF FILE src/components/ui/GlassToolbar.tsx ---
import type { ReactNode } from 'react';
import { StyleSheet, View, type StyleProp, type ViewStyle } from 'react-native';
import GlassSurface from './GlassSurface';

export interface GlassToolbarProps {
  children: ReactNode;
  dark?: boolean;
  /** 圆角，默认胶囊形 */
  radius?: number;
  /** 内边距，默认水平 12 / 垂直 8 */
  paddingHorizontal?: number;
  paddingVertical?: number;
  /** 是否横向排列子元素 */
  horizontal?: boolean;
  style?: StyleProp<ViewStyle>;
}

/**
 * 统一玻璃工具栏容器：用于播放器顶部/底部控制条、浏览器地址栏等。
 * 仅负责玻璃材质与布局，不约束内部控件。
 */
export default function GlassToolbar({
  children,
  dark = false,
  radius = 24,
  paddingHorizontal = 12,
  paddingVertical = 8,
  horizontal = true,
  style,
}: GlassToolbarProps) {
  return (
    <GlassSurface dark={dark} radius={radius} style={style}>
      <View
        style={[
          styles.inner,
          {
            paddingHorizontal,
            paddingVertical,
            flexDirection: horizontal ? 'row' : 'column',
          },
        ]}
      >
        {children}
      </View>
    </GlassSurface>
  );
}

const styles = StyleSheet.create({
  inner: {
    alignItems: 'center',
  },
});
// --- END OF FILE src/components/ui/GlassToolbar.tsx ---
