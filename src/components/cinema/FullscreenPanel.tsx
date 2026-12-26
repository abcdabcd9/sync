import React, { type ComponentRef, type ReactNode, type RefObject } from 'react';
import {
  Animated,
  Pressable,
  StyleSheet,
  View,
  useWindowDimensions,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import GlassSurface from '../ui/GlassSurface';
import { usePopupPresence } from '../ui/usePopupPresence';
import { fullscreenPanelRect, type FullscreenPanelKind } from './cinemaFullscreenDesign';

export interface FullscreenPanelProps {
  kind: FullscreenPanelKind;
  visible: boolean;
  blurTarget?: RefObject<ComponentRef<typeof View> | null>;
  onClose: () => void;
  closeLabel?: string;
  children: ReactNode;
  contentStyle?: StyleProp<ViewStyle>;
  testID?: string;
}

/**
 * 全屏播放器共享玻璃浮层外壳（倍速 / 更多 / 全部选集 / 邀请好友共用）。
 * 使用 `fullscreenPanelRect` 按手机/平板横屏与小视口安全夹紧定位。
 */
export default function FullscreenPanel({
  kind,
  visible,
  blurTarget,
  onClose,
  closeLabel = '关闭面板',
  children,
  contentStyle,
  testID,
}: FullscreenPanelProps) {
  const presence = usePopupPresence(visible);
  const { width, height } = useWindowDimensions();

  if (!presence.present) return null;

  const rect = fullscreenPanelRect(kind, width, height);

  return (
    <View
      testID={testID ?? `fullscreen-panel-${kind}`}
      style={StyleSheet.absoluteFill}
      pointerEvents={presence.interactive ? 'auto' : 'none'}
      importantForAccessibility={presence.interactive ? 'auto' : 'no-hide-descendants'}
    >
      <Pressable
        style={styles.backdrop}
        onPress={onClose}
        accessibilityRole="button"
        accessibilityLabel={closeLabel}
      />
      <Animated.View
        style={[
          styles.anchor,
          {
            left: rect.left,
            top: rect.top,
            width: rect.width,
            height: rect.height,
            opacity: presence.progress,
            transform: [
              {
                scale: presence.progress.interpolate({
                  inputRange: [0, 1],
                  outputRange: [0.96, 1],
                }),
              },
            ],
          },
        ]}
      >
        <GlassSurface
          dark
          radius={22}
          interactive={false}
          blurTarget={blurTarget}
          style={[styles.glass, contentStyle]}
        >
          {children}
        </GlassSurface>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  backdrop: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(0,0,0,0.22)',
  },
  anchor: {
    position: 'absolute',
    zIndex: 45,
  },
  glass: {
    flex: 1,
    overflow: 'hidden',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.16)',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 14 },
    shadowOpacity: 0.35,
    shadowRadius: 28,
    elevation: 14,
  },
});
