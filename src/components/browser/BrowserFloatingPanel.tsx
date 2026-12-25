import { useEffect, type ComponentRef, type ReactNode, type RefObject } from 'react';
import { Animated, BackHandler, Pressable, StyleSheet, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import GlassSurface from '../ui/GlassSurface';
import { usePopupPresence } from '../ui/usePopupPresence';
import { getDeviceLayout } from '../ui/adaptiveLayout';
import { browserChromeMetrics, browserPageGeometry } from './browserDesign';

interface BrowserFloatingPanelProps {
  visible: boolean;
  dark: boolean;
  kind: 'more' | 'sniffer';
  animation?: Animated.Value; // legacy fixture compatibility; panel owns transition
  onClose: () => void;
  blurTarget?: RefObject<ComponentRef<typeof View> | null>;
  children: ReactNode;
}

export default function BrowserFloatingPanel({
  visible, dark, kind, onClose, blurTarget, children,
}: BrowserFloatingPanelProps) {
  const { present, progress: animation, interactive } = usePopupPresence(visible);
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const layout = getDeviceLayout(width, height);
  const geometry = browserPageGeometry(layout, insets);
  const more = kind === 'more';
  const compact = layout === 'compact';
  const metrics = more ? browserChromeMetrics.menuPopover : browserChromeMetrics.snifferPopover;
  const panelWidth = Math.min(metrics.width, width - insets.left - insets.right - 32);
  const bottom = geometry.toolbarBottom + browserChromeMetrics.navToolbar.height + 12;
  const panelHeight = Math.min(metrics.height, height - bottom - insets.top - 8);
  const desiredLeft = more
    ? compact ? width - 20 - panelWidth : width / 2 + 166 - panelWidth
    : (width - panelWidth) / 2 + (compact ? 0 : 41.5);
  const left = Math.max(insets.left + 8, Math.min(desiredLeft, width - insets.right - panelWidth - 8));

  useEffect(() => {
    if (!visible) return;
    const subscription = BackHandler.addEventListener('hardwareBackPress', () => {
      onClose();
      return true;
    });
    return () => subscription.remove();
  }, [visible, onClose]);

  if (!present) return null;

  return (
    <View style={styles.overlay} pointerEvents={interactive ? "box-none" : "none"} accessibilityViewIsModal={interactive} importantForAccessibility={interactive ? "auto" : "no-hide-descendants"}>
      <Pressable
        style={StyleSheet.absoluteFill}
        onPress={onClose}
        accessibilityRole="button"
        accessibilityLabel={more ? '关闭更多菜单' : '关闭视频嗅探'}
      />
      <Animated.View
        testID={`browser-${kind}-popover`}
        style={[
          styles.anchor,
          {
            bottom, left, width: panelWidth, height: panelHeight,
            opacity: animation,
            transform: [
              { translateY: animation.interpolate({ inputRange: [0, 1], outputRange: [8, 0] }) },
              { scale: animation.interpolate({ inputRange: [0, 1], outputRange: [0.96, 1] }) },
            ],
          },
        ]}
      >
        <GlassSurface dark={dark} radius={metrics.radius} blurTarget={blurTarget} style={styles.surface}>
          {children}
        </GlassSurface>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: { ...StyleSheet.absoluteFill, zIndex: 50 },
  anchor: { position: 'absolute' },
  surface: { flex: 1 },
});
