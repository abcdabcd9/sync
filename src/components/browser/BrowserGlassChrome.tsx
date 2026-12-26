import { type ComponentRef, type RefObject } from 'react';
import { StyleSheet, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import GlassSurface from '../ui/GlassSurface';
import SemanticIcon from '../ui/SemanticIcon';
import SpringGlassPressable from '../ui/SpringGlassPressable';
import { getDeviceLayout } from '../ui/adaptiveLayout';
import { useSharedTypography } from '../ui/sharedTypography';
import { browserChromeColors, browserChromeMetrics as metrics, browserChromeType, browserPageGeometry } from './browserDesign';

export interface BrowserGlassChromeProps {
  dark: boolean;
  addressValue: string;
  addressInputRef?: RefObject<ComponentRef<typeof TextInput> | null>;
  addingBookmark?: boolean;
  onCancelBookmark?: () => void;
  onAddressChange: (text: string) => void;
  onAddressSubmit: () => void;
  onReload: () => void;
  onClose: () => void;
  onOpenSettings: () => void;
  onGoBack: () => void;
  canGoBack: boolean;
  onGoForward: () => void;
  canGoForward: boolean;
  onSniff: () => void;
  isSniffing: boolean;
  sniffCount: number;
  onOpenMenu: () => void;
  blurTarget?: RefObject<ComponentRef<typeof View> | null>;
}

export default function BrowserGlassChrome({
  dark, addressValue, addressInputRef, addingBookmark = false, onCancelBookmark, onAddressChange, onAddressSubmit, onReload,
  onClose, onOpenSettings, onGoBack, canGoBack, onGoForward, canGoForward,
  onSniff, isSniffing, sniffCount, onOpenMenu, blurTarget,
}: BrowserGlassChromeProps) {
  const colors = browserChromeColors[dark ? 'dark' : 'light'];
  const type = useSharedTypography();
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const layout = getDeviceLayout(width, height);
  const geometry = browserPageGeometry(layout, insets);
  const left = Math.max(geometry.chromeInset, insets.left);
  const right = Math.max(geometry.chromeInset, insets.right);
  const addressWidth = Math.min(geometry.addressWidth, width - 2 * Math.max(left, right) - 108);
  const toolbarWidth = Math.min(metrics.navToolbar.width, width - left - right);

  // 🌐 §4：固定玻璃工具栏 —— 顶部 3 个控件永远固定在 Figma 位置，
  //    不随网页滚动移动、不收起、不改变尺寸。网页内容在玻璃后方滑动。
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      <View style={[styles.topBar, { top: geometry.top, left, right }]} pointerEvents="box-none">
        <SpringGlassPressable testID="browser-close" onPress={onClose} scaleTo={0.88} accessibilityRole="button" accessibilityLabel="关闭浏览器">
          <GlassSurface dark={dark} radius={metrics.glassCircle.radius} blurTarget={blurTarget} style={styles.glassCircle}>
            <SemanticIcon name="close" size={metrics.topIcon.size} color={colors.primaryText} weight="500" />
          </GlassSurface>
        </SpringGlassPressable>

        <SpringGlassPressable testID="browser-settings" onPress={onOpenSettings} scaleTo={0.88} accessibilityRole="button" accessibilityLabel="浏览器设置">
          <GlassSurface dark={dark} radius={metrics.glassCircle.radius} blurTarget={blurTarget} style={styles.glassCircle}>
            <SemanticIcon name="settings" size={19} color={colors.primaryText} weight="500" />
          </GlassSurface>
        </SpringGlassPressable>
      </View>
      <View
        testID="browser-address"
        style={[styles.addressWrap, { top: geometry.top, width: addressWidth }]}
        pointerEvents="box-none"
      >
        <GlassSurface dark={dark} radius={metrics.addressBar.radius} interactive={false} blurTarget={blurTarget} style={styles.addressBar}>
          {addingBookmark && (
            <SpringGlassPressable onPress={onCancelBookmark} scaleTo={0.84} hitSlop={8} accessibilityRole="button" accessibilityLabel="取消添加书签">
              <SemanticIcon name="close" size={16} color={colors.secondaryText} weight="500" />
            </SpringGlassPressable>
          )}
          <TextInput
            ref={addressInputRef}
            accessibilityLabel="地址栏"
            style={[styles.addressInput, browserChromeType.addressText, type('500'), { color: colors.primaryText }]}
            value={addressValue}
            onChangeText={onAddressChange}
            onSubmitEditing={onAddressSubmit}
            returnKeyType={addingBookmark ? 'done' : 'go'}
            selectTextOnFocus
            autoCapitalize="none"
            autoCorrect={false}
            placeholder={addingBookmark ? '输入要收藏的 HTTPS 网址' : '搜索或输入网址'}
            placeholderTextColor={colors.secondaryText}
          />
          <SpringGlassPressable
            onPress={addingBookmark ? onAddressSubmit : onReload}
            scaleTo={0.84}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={addingBookmark ? '保存书签' : '刷新网页'}
          >
            <SemanticIcon name={addingBookmark ? 'send' : 'refresh'} size={16} color={colors.primaryText} weight="500" />
          </SpringGlassPressable>
        </GlassSurface>
      </View>

      <View
        testID="browser-toolbar"
        style={[styles.bottomBar, { bottom: geometry.toolbarBottom, width: toolbarWidth }]}
        pointerEvents="box-none"
      >
        <View style={styles.navToolbar}>
          <View pointerEvents="none" style={StyleSheet.absoluteFill}>
            <GlassSurface dark={dark} radius={metrics.navToolbar.radius} interactive={false} blurTarget={blurTarget} style={StyleSheet.absoluteFill}>{null}</GlassSurface>
          </View>
          <SpringGlassPressable testID="browser-back" style={styles.navBtnWrap} contentStyle={styles.navBtn} scaleTo={0.85} onPress={onGoBack} disabled={!canGoBack} accessibilityState={{ disabled: !canGoBack }} accessibilityRole="button" accessibilityLabel="后退">
            <SemanticIcon name="chevronLeft" size={22} color={canGoBack ? colors.primaryText : colors.secondaryText} weight="500" />
          </SpringGlassPressable>
          <SpringGlassPressable testID="browser-forward" style={styles.navBtnWrap} contentStyle={styles.navBtn} scaleTo={0.85} onPress={onGoForward} disabled={!canGoForward} accessibilityState={{ disabled: !canGoForward }} accessibilityRole="button" accessibilityLabel="前进">
            <SemanticIcon name="chevronRight" size={22} color={canGoForward ? colors.primaryText : colors.secondaryText} weight="500" />
          </SpringGlassPressable>
          <SpringGlassPressable style={styles.navBtnWrap} contentStyle={styles.navBtn} scaleTo={0.85} onPress={onSniff} accessibilityRole="button" accessibilityLabel="视频嗅探">
            <SemanticIcon name="circlePlay" size={22} color={isSniffing ? colors.accent : colors.primaryText} weight="500" />
            {sniffCount > 0 && (
              <View style={[styles.sniffBadge, { backgroundColor: colors.accent }]}>
                <Text style={styles.sniffBadgeText}>{sniffCount}</Text>
              </View>
            )}
          </SpringGlassPressable>
          <SpringGlassPressable style={styles.navBtnWrap} contentStyle={styles.navBtn} scaleTo={0.85} onPress={onOpenMenu} accessibilityRole="button" accessibilityLabel="更多">
            <SemanticIcon name="ellipsis" size={22} color={colors.primaryText} weight="500" />
          </SpringGlassPressable>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  topBar: { position: 'absolute', flexDirection: 'row', justifyContent: 'space-between' },
  glassCircle: {
    width: metrics.glassCircle.size, height: metrics.glassCircle.size, alignItems: 'center', justifyContent: 'center',
  },
  addressWrap: { position: 'absolute', alignSelf: 'center' },
  addressBar: {
    height: metrics.addressBar.height, flexDirection: 'row', alignItems: 'center', paddingLeft: 17, paddingRight: 13,
  },
  addressInput: { flex: 1, height: '100%', padding: 0, marginRight: 8 },
  bottomBar: { position: 'absolute', alignSelf: 'center' },
  navToolbar: { height: metrics.navToolbar.height, flexDirection: 'row', alignItems: 'stretch' },
  navBtnWrap: { flex: 1 },
  navBtn: { flex: 1, height: '100%', alignItems: 'center', justifyContent: 'center' },
  sniffBadge: {
    position: 'absolute', top: 10, right: 16, minWidth: 16, height: 16,
    borderRadius: 8, paddingHorizontal: 4, alignItems: 'center', justifyContent: 'center',
  },
  sniffBadgeText: { fontSize: 10, fontWeight: '700', color: '#FFFFFF' },
});
