// --- START OF FILE src/components/ui/GlassOverlay.tsx ---
import type { ReactNode } from 'react';
import {
  Modal,
  Pressable,
  StyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import GlassSurface from './GlassSurface';

export interface GlassOverlayProps {
  visible: boolean;
  children: ReactNode;
  dark?: boolean;
  /** 点击遮罩是否关闭 */
  dismissOnBackdrop?: boolean;
  onDismiss?: () => void;
  /** 内容面板圆角 */
  radius?: number;
  /** 内容面板最大宽度（居中显示） */
  maxWidth?: number;
  /** 内容面板内边距 */
  padding?: number;
  style?: StyleProp<ViewStyle>;
}

/**
 * 统一玻璃弹窗/浮层：用于播放器设置、浏览器菜单、嗅探结果等。
 * 使用 RN Modal 保证层级与原生返回键行为一致。
 */
export default function GlassOverlay({
  visible,
  children,
  dark = false,
  dismissOnBackdrop = true,
  onDismiss,
  radius = 20,
  maxWidth = 420,
  padding = 16,
  style,
}: GlassOverlayProps) {
  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      onRequestClose={onDismiss}
      statusBarTranslucent
      navigationBarTranslucent
      supportedOrientations={['portrait', 'portrait-upside-down', 'landscape', 'landscape-left', 'landscape-right']}
    >
      <View style={styles.backdrop}>
        <Pressable
          style={StyleSheet.absoluteFill}
          onPress={dismissOnBackdrop ? onDismiss : undefined}
          accessibilityRole="button"
          accessibilityLabel="关闭"
        />
        <GlassSurface
          dark={dark}
          radius={radius}
          style={[styles.panel, { maxWidth }, style]}
        >
          <View style={{ padding }}>{children}</View>
        </GlassSurface>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.35)',
    padding: 24,
  },
  panel: {
    width: '100%',
  },
});
// --- END OF FILE src/components/ui/GlassOverlay.tsx ---
