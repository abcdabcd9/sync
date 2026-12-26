// --- START OF FILE src/app/browser/settings.tsx ---
// ⚙️ 浏览器独立设置页（P2.UI R4 · R3-10）
//
// 设计源（Figma 固定版本 2429632016539896001）：
//   - Phone Light `117:1103` / Phone Dark `144:785`
//   - iPad Portrait Light `169:935` / Dark `172:1071`
//   - iPad Landscape Light `173:1207` / Dark `174:1343`
//
// 真实几何（取自 design-tokens/browser__*.tokens.json）：
//   - 画稿圆角：Phone 32 / iPad 24（本页为全屏路由，圆角由系统窗口决定，不绘制画稿外框）
//   - 内容左内边距：Phone 20（1908-1884=24? 实测标题 x=1908，画稿 x=1884 → 24；
//     但设置组 x=1908 与标题一致，故统一取 24 作为内容内边距）
//   - 标题「浏览器设置」34/700；分区标题「网页浏览」13/400 次文本色
//   - 设置组：Phone 354×128 r18 / iPad 754×128 r18
//   - 组内两行：广告过滤 / 桌面网站，标题 16/500；说明 12/400 次文本色
//   - 分隔线：Phone 318×1 / iPad 718×1，居中于组内
//   - 开关：50×30 r15，滑块 26；开启 #007AFF（暗 #409CFF），关闭 #E4E4E9（暗 #3A3B40）
//
// 架构说明（R3-10 缺陷修复）：
//   旧实现 handleOpenSettings 直接 openMenu()，把主菜单当设置页（缺陷）。
//   本页为真实独立路由。真实状态（广告拦截 / 桌面模式）由浏览器页内的
//   useAdBlocker / useBrowserNavigation 持有，是唯一事实来源。本页：
//     1. 从 BrowserSessionContext 读取当前值镜像（currentAdBlockEnabled / currentDesktopMode）渲染开关；
//     2. 用户切换时写入 pendingSettings（期望状态），由浏览器实例消费；
//     3. 浏览器页消费 pendingSettings，仅在期望值与当前值不同时才翻转真实状态。
//   这样既满足「独立设置界面」，又不产生第二份可写状态导致漂移。

import { useCallback, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { router } from 'expo-router';
import { useAppTheme } from '../../context/ThemeContext';
import { useBrowserSettings } from '../../context/BrowserSessionContext';
import BrowserPageFrame, { useBrowserPageScroll } from '../../components/browser/BrowserPageFrame';
import { useSharedTypography } from '../../components/ui/sharedTypography';
import { haptic } from '../../constants/haptics';
import { browserChromeColors, browserChromeMetrics as M, browserChromeType as T } from '../../components/browser/browserDesign';

export default function BrowserSettings() {
  const { isDark } = useAppTheme();
  const {
    currentAdBlockEnabled,
    currentDesktopMode,
    setPendingSettings,
  } = useBrowserSettings();

  // 本地即时反馈：切换后立即反映到 UI（真实状态由浏览器页消费后回写镜像）。
  const [adBlockEnabled, setAdBlockEnabled] = useState(currentAdBlockEnabled);
  const [desktopMode, setDesktopMode] = useState(currentDesktopMode);

  const palette = isDark ? browserChromeColors.dark : browserChromeColors.light;

  const handleBack = useCallback(() => {
    haptic.light();
    router.back();
  }, []);

  const handleToggleAdBlock = useCallback(() => {
    haptic.light();
    const next = !adBlockEnabled;
    setAdBlockEnabled(next);
    setPendingSettings({ adBlockEnabled: next });
  }, [adBlockEnabled, setPendingSettings]);

  const handleToggleDesktop = useCallback(() => {
    haptic.light();
    const next = !desktopMode;
    setDesktopMode(next);
    setPendingSettings({ desktopMode: next });
  }, [desktopMode, setPendingSettings]);

  return (
    <BrowserPageFrame dark={isDark} title="浏览器设置" onBack={handleBack}>
      <BrowserSettingsBody
        palette={palette}
        adBlockEnabled={adBlockEnabled}
        desktopMode={desktopMode}
        onToggleAdBlock={handleToggleAdBlock}
        onToggleDesktop={handleToggleDesktop}
      />
    </BrowserPageFrame>
  );
}

function BrowserSettingsBody({
  palette,
  adBlockEnabled,
  desktopMode,
  onToggleAdBlock,
  onToggleDesktop,
}: {
  palette: (typeof browserChromeColors)[keyof typeof browserChromeColors];
  adBlockEnabled: boolean;
  desktopMode: boolean;
  onToggleAdBlock: () => void;
  onToggleDesktop: () => void;
}) {
  const type = useSharedTypography();
  const pageScroll = useBrowserPageScroll();

  return (
    <ScrollView
      contentContainerStyle={[
        styles.content,
        pageScroll && { paddingTop: pageScroll.topPadding, paddingBottom: pageScroll.bottomPadding },
      ]}
      showsVerticalScrollIndicator={false}
    >
      {pageScroll?.renderTitle()}
      <Text style={[T.groupLabel, type('400'), { color: palette.secondaryText }]}>网页浏览</Text>
      <View testID="browser-settings-card" style={[styles.group, { backgroundColor: palette.card }]}>
        <View style={styles.row}>
          <Text style={[T.settingTitle, type('500'), { color: palette.primaryText }]}>广告过滤</Text>
          <Toggle
            value={adBlockEnabled}
            onToggle={onToggleAdBlock}
            onColor={palette.toggleOn}
            offColor={palette.toggleOff}
            thumbColor={palette.toggleThumb}
            label="广告过滤"
          />
          <View style={[styles.divider, { backgroundColor: palette.divider }]} />
        </View>
        <View style={styles.row}>
          <Text style={[T.settingTitle, type('500'), { color: palette.primaryText }]}>桌面网站</Text>
          <Toggle
            value={desktopMode}
            onToggle={onToggleDesktop}
            onColor={palette.toggleOn}
            offColor={palette.toggleOff}
            thumbColor={palette.toggleThumb}
            label="桌面网站"
          />
        </View>
      </View>
      <View style={styles.captions}>
        <Text style={[T.settingCaption, type('400'), styles.caption, { color: palette.secondaryText }]}>
          过滤网页中的广告内容。
        </Text>
        <Text style={[T.settingCaption, type('400'), styles.caption, { color: palette.secondaryText }]}>
          桌面网站模式会请求网页的桌面版本。
        </Text>
      </View>
    </ScrollView>
  );
}

/** 开关（50×30 r15，滑块 26；取自画稿 118:481 / 118:483）。 */
function Toggle({
  value,
  onToggle,
  onColor,
  offColor,
  thumbColor,
  label,
}: {
  value: boolean;
  onToggle: () => void;
  onColor: string;
  offColor: string;
  thumbColor: string;
  label: string;
}) {
  const { width, height, radius, thumb } = M.toggle;
  const padding = (height - thumb) / 2;
  return (
    <Pressable
      onPress={onToggle}
      accessibilityRole="switch"
      accessibilityState={{ checked: value }}
      accessibilityLabel={label}
      style={[
        {
          width,
          height,
          borderRadius: radius,
          backgroundColor: value ? onColor : offColor,
          padding,
          justifyContent: 'center',
          alignItems: value ? 'flex-end' : 'flex-start',
        },
      ]}
    >
      <View
        style={{
          width: thumb,
          height: thumb,
          borderRadius: thumb / 2,
          backgroundColor: thumbColor,
          ...Platform.select({
            ios: {
              shadowColor: '#000',
              shadowOpacity: 0.15,
              shadowRadius: 1.5,
              shadowOffset: { width: 0, height: 1 },
            },
            default: { elevation: 2 },
          }),
        }}
      />
    </Pressable>
  );
}

const styles = StyleSheet.create({
  content: { paddingTop: 28, paddingBottom: 40 },
  group: { borderRadius: M.settingsGroup.radius, marginTop: 14, overflow: 'hidden' },
  row: {
    height: 64,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
  },
  divider: { height: 1, position: 'absolute', bottom: 0, left: 18, right: 18 },
  captions: { gap: 7, marginTop: 13, paddingHorizontal: 18 },
  caption: { lineHeight: 14 },
});
