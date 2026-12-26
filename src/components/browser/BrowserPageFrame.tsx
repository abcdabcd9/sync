import { createContext, useContext, useMemo, useRef, type ComponentRef, type ReactNode } from 'react';
import { Platform, Pressable, StyleSheet, Text, View, useWindowDimensions } from 'react-native';
import { BlurTargetView } from 'expo-blur';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import GlassSurface from '../ui/GlassSurface';
import SemanticIcon from '../ui/SemanticIcon';
import { getDeviceLayout } from '../ui/adaptiveLayout';
import { useSharedTypography } from '../ui/sharedTypography';
import { browserChromeColors, browserChromeType, browserPageGeometry } from './browserDesign';

export interface BrowserPageScrollContextValue {
  topPadding: number;
  bottomPadding: number;
  renderTitle: () => ReactNode;
}

const BrowserPageScrollContext = createContext<BrowserPageScrollContextValue | null>(null);

export function useBrowserPageScroll(): BrowserPageScrollContextValue | null {
  return useContext(BrowserPageScrollContext);
}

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

  const scrollCtx = useMemo<BrowserPageScrollContextValue>(
    () => ({
      topPadding: geometry.titleY,
      bottomPadding: Math.max(insets.bottom + 24, 32),
      renderTitle: () => (
        <Text
          accessibilityRole="header"
          testID="browser-page-title"
          style={[browserChromeType.pageTitle, type('700'), { color: colors.primaryText }]}
        >
          {title}
        </Text>
      ),
    }),
    [geometry.titleY, insets.bottom, colors.primaryText, title, type],
  );

  // 🚨 P0 Android 原生闪退隔离：Android 不使用 BlurTargetView 采样（见 GlassSurface）。
  const ContentContainer = Platform.OS === 'android' ? View : BlurTargetView;
  return (
    <View style={[styles.root, { backgroundColor: colors.canvas }]}>
      <ContentContainer ref={Platform.OS === 'android' ? undefined : blurTarget} style={styles.root}>
        <View style={styles.body}>
          <View style={[styles.column, { maxWidth: geometry.columnWidth, width: width - 2 * geometry.contentInset }]}>
            <BrowserPageScrollContext.Provider value={scrollCtx}>
              {children}
            </BrowserPageScrollContext.Provider>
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
            accessibilityRole="button"
            accessibilityLabel="清空"
            testID="browser-clear"
            style={({ pressed }) => [
              clearDisabled && styles.disabled,
              pressed && !clearDisabled && styles.pressed,
            ]}
          >
            <GlassSurface dark={dark} blurTarget={blurTarget} radius={22} style={styles.back}>
              <SemanticIcon
                name="trash"
                size={20}
                color={clearDisabled ? colors.secondaryText : colors.primaryText}
              />
            </GlassSurface>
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
    zIndex: 20,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  back: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  pressed: { opacity: 0.7 },
  disabled: { opacity: 0.45 },
});
