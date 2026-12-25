import { useRef, type ComponentRef, type ReactNode } from 'react';
import { Platform, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { BlurTargetView } from 'expo-blur';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import GlassSurface from '../ui/GlassSurface';
import SemanticIcon from '../ui/SemanticIcon';
import { getDeviceLayout } from '../ui/adaptiveLayout';
import { useSharedTypography } from '../ui/sharedTypography';
import { browserChromeColors, browserChromeType, browserPageGeometry } from './browserDesign';

interface BrowserPageFrameProps {
  dark: boolean;
  title: string;
  onBack: () => void;
  onClear?: () => void;
  clearDisabled?: boolean;
  children: ReactNode;
}

export default function BrowserPageFrame({
  dark, title, onBack, onClear, clearDisabled, children,
}: BrowserPageFrameProps) {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const layout = getDeviceLayout(width, height);
  const geometry = browserPageGeometry(layout, insets);
  const colors = browserChromeColors[dark ? 'dark' : 'light'];
  const type = useSharedTypography();
  const blurTarget = useRef<ComponentRef<typeof View> | null>(null);

  // 🚨 P0 Android 原生闪退隔离：Android 不使用 BlurTargetView 采样（见 GlassSurface）。
  const ContentContainer = Platform.OS === 'android' ? View : BlurTargetView;
  return (
    <View style={[styles.root, { backgroundColor: colors.canvas }]}>
      <ContentContainer ref={Platform.OS === 'android' ? undefined : blurTarget} style={styles.root}>
        <View
          style={[styles.body, { marginTop: geometry.titleY, paddingBottom: insets.bottom }]}
        >
          <View style={[styles.column, { maxWidth: geometry.columnWidth, width: width - 2 * geometry.contentInset }]}>
            <Text
              accessibilityRole="header"
              testID="browser-page-title"
              style={[browserChromeType.pageTitle, type('700'), { color: colors.primaryText }]}
            >
              {title}
            </Text>
            {children}
          </View>
        </View>
      </ContentContainer>
      <View
        pointerEvents="box-none"
        style={[styles.navBar, {
          top: geometry.top,
          left: Math.max(geometry.chromeInset, insets.left),
          right: Math.max(geometry.chromeInset, insets.right),
        }]}
      >
        <Pressable testID="browser-subpage-back" onPress={onBack} accessibilityRole="button" accessibilityLabel="返回">
          <GlassSurface dark={dark} blurTarget={blurTarget} radius={22} style={styles.back}>
            <SemanticIcon name="chevronBack" size={22} color={colors.primaryText} />
          </GlassSurface>
        </Pressable>
        {onClear && (
          <Pressable
            onPress={onClear}
            disabled={clearDisabled}
            hitSlop={8}
            accessibilityRole="button"
            testID="browser-clear"
            style={[styles.clear, layout === 'compact' && styles.compactClear]}
          >
            <Text
              style={[browserChromeType.clearAction, type('500'), {
                color: clearDisabled ? colors.secondaryText : colors.accent,
              }]}
            >
              清空
            </Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  body: { flex: 1, alignItems: 'center' },
  column: { flex: 1 },
  navBar: {
    position: 'absolute',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  back: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  clear: { paddingVertical: 8 },
  compactClear: { paddingHorizontal: 10 },
});
