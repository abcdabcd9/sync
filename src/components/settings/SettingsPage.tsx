import type { ReactNode } from 'react';
import type { StyleProp, TextStyle, ViewStyle } from 'react-native';
import React, { createContext, useContext } from 'react';
import {
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { router } from 'expo-router';
import { StatusBar } from 'expo-status-bar';

import { useAppTheme } from '../../context/ThemeContext';
import { haptic } from '../../constants/haptics';
import GlassSurface from '../ui/GlassSurface';
import SemanticIcon from '../ui/SemanticIcon';
import SpringGlassPressable from '../ui/SpringGlassPressable';
import { getDeviceLayout } from '../ui/adaptiveLayout';
import { scaleTextStyle, useSharedTypography } from '../ui/sharedTypography';
import {
  getProfileLayoutGeometry,
  profileColors,
  profileType,
} from '../profile/profileDesign';

export type SettingsDetailRoute =
  | '/account_info'
  | '/settings/security'
  | '/settings/accounts'
  | '/settings/appearance'
  | '/settings/notifications'
  | '/settings/storage'
  | '/settings/download'
  | '/settings/chat'
  | '/settings/health'
  | '/settings/privacy'
  | '/settings/privacy-policy'
  | '/settings/more';

export interface SettingsSplitContextValue {
  embedded: boolean;
  selectRoute?: (route: SettingsDetailRoute) => void;
}

export const SettingsSplitContext = createContext<SettingsSplitContextValue>({
  embedded: false,
});

export function useSettingsSplit(): SettingsSplitContextValue {
  return useContext(SettingsSplitContext);
}

/**
 * 设置与个人中心子页通用壳层（Figma `08 · 个人中心` P2.7–P2.11）：
 * - 顶部左上 Liquid Glass 返回圆钮 + 可选右侧槽位；
 * - 34/700 大标题或居中标题；
 * - 圆角 18 实色分组卡片，自动适配 Phone / iPad Portrait / iPad Landscape 与 SafeArea；
 * - 平板双栏嵌入模式（`SettingsSplitContext.embedded = true`）下隐藏重复返回按钮，直接贴合右侧详情栏。
 */
interface SettingsPageProps {
  title: string;
  subtitle?: string;
  children?: ReactNode;
  footer?: ReactNode;
  onBack?: () => void;
  rightSlot?: ReactNode;
  centeredNavTitle?: boolean;
  pageBgOverride?: string;
}

export default function SettingsPage({
  title,
  subtitle,
  children,
  footer,
  onBack,
  rightSlot,
  centeredNavTitle = false,
  pageBgOverride,
}: SettingsPageProps) {
  const { isDark, fontScale = 1 } = useAppTheme();
  const palette = isDark ? profileColors.dark : profileColors.light;
  const font = useSharedTypography();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const { embedded } = useSettingsSplit();
  const layout = getDeviceLayout(width, height);
  const geo = getProfileLayoutGeometry(layout, width);
  const horizontalInset = embedded
    ? Math.max(28, insets.right + 20)
    : Math.max(geo.tablet ? 28 : 20, insets.left + 12, insets.right + 12);
  const bg = embedded ? palette.settingsBg : (pageBgOverride ?? palette.settingsBg);

  const handleBack = () => {
    haptic.light();
    if (onBack) {
      onBack();
      return;
    }
    if (router.canGoBack()) router.back();
    else router.replace('/settings');
  };

  const headerTop = Math.max(insets.top + 8, 16);
  const contentTopOffset = headerTop + 54;

  return (
    <View style={[styles.container, { backgroundColor: bg }]}>
      {!embedded ? <StatusBar style={isDark ? 'light' : 'dark'} /> : null}

      <ScrollView
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingTop: embedded ? Math.max(insets.top + 28, 36) : contentTopOffset,
          paddingBottom: Math.max(insets.bottom + 36, 48),
        }}
      >
        <View
          style={[
            styles.inner,
            geo.tablet && {
              maxWidth: geo.maxSubPageWidth,
              alignSelf: 'center',
              width: '100%',
            },
            { paddingHorizontal: horizontalInset },
          ]}
        >
          {embedded ? (
            <View style={styles.embeddedHeaderBlock}>
              <View style={styles.embeddedHeaderRow}>
                <Text
                  style={[
                    scaleTextStyle(profileType.subPageTitle, fontScale),
                    font('700'),
                    styles.embeddedTitle,
                    { color: palette.primaryText },
                  ]}
                >
                  {title}
                </Text>
                {rightSlot ? <View style={styles.rightWrap}>{rightSlot}</View> : null}
              </View>
              {subtitle ? (
                <Text style={[styles.subtitleText, font('400'), { color: palette.secondaryText }]}>
                  {subtitle}
                </Text>
              ) : null}
            </View>
          ) : !centeredNavTitle ? (
            <View style={styles.titleBlock}>
              <Text
                style={[
                  scaleTextStyle(profileType.subPageTitle, fontScale),
                  font('700'),
                  styles.largeTitle,
                  { color: palette.primaryText },
                ]}
              >
                {title}
              </Text>
              {subtitle ? (
                <Text style={[styles.subtitleText, font('400'), { color: palette.secondaryText }]}>
                  {subtitle}
                </Text>
              ) : null}
            </View>
          ) : null}

          {children}

          {footer ? (
            <Text style={[styles.footer, font('400'), { color: palette.secondaryText }]}>
              {footer}
            </Text>
          ) : null}
        </View>
      </ScrollView>

      {!embedded ? (
        <View
          pointerEvents="box-none"
          style={[
            styles.topBar,
            {
              top: headerTop,
              paddingHorizontal: horizontalInset,
            },
          ]}
        >
          <SpringGlassPressable
            onPress={handleBack}
            accessibilityLabel="返回"
          >
            <GlassSurface dark={isDark} radius={22} style={styles.circleBtn}>
              <SemanticIcon name="chevronBack" size={20} color={palette.primaryText} />
            </GlassSurface>
          </SpringGlassPressable>

          {centeredNavTitle ? (
            <GlassSurface dark={isDark} radius={22} style={styles.centeredTitlePill}>
              <Text
                numberOfLines={1}
                style={[profileType.navTitle, font('500'), { color: palette.primaryText }]}
              >
                {title}
              </Text>
            </GlassSurface>
          ) : (
            <View style={styles.flexSpacer} pointerEvents="none" />
          )}

          <View style={styles.rightWrap} pointerEvents="box-none">{rightSlot}</View>
        </View>
      ) : null}
    </View>
  );
}

/**
 * 分组容器：Figma 圆角 18 实色卡片。
 */
export function Group({ children, style }: { children?: ReactNode; style?: StyleProp<ViewStyle> }) {
  const { isDark } = useAppTheme();
  const palette = isDark ? profileColors.dark : profileColors.light;
  return (
    <View style={[styles.group, { backgroundColor: palette.cardBg }, style]}>
      {children}
    </View>
  );
}

/**
 * 分组标题（Figma `08 · 个人中心` 20/700 分区标题）。
 */
export function GroupTitle({
  children,
  style,
}: {
  children?: ReactNode;
  style?: StyleProp<TextStyle>;
}) {
  const { isDark, fontScale = 1 } = useAppTheme();
  const palette = isDark ? profileColors.dark : profileColors.light;
  const font = useSharedTypography();
  return (
    <Text
      style={[
        scaleTextStyle(profileType.sectionTitle, fontScale),
        font('700'),
        styles.groupTitle,
        { color: palette.primaryText },
        style,
      ]}
    >
      {children}
    </Text>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, position: 'relative' },
  topBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    zIndex: 20,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  circleBtn: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  centeredTitlePill: {
    height: 44,
    paddingHorizontal: 22,
    maxWidth: 220,
    alignItems: 'center',
    justifyContent: 'center',
  },
  flexSpacer: { flex: 1 },
  rightWrap: {
    minWidth: 44,
    minHeight: 44,
    alignItems: 'flex-end',
    justifyContent: 'center',
  },
  inner: {
    width: '100%',
  },
  titleBlock: {
    marginTop: 6,
    marginBottom: 18,
  },
  largeTitle: {
    marginBottom: 0,
  },
  embeddedHeaderBlock: {
    marginBottom: 20,
  },
  embeddedHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  embeddedTitle: {
    flex: 1,
  },
  subtitleText: {
    fontSize: 13,
    lineHeight: 19,
    marginTop: 6,
  },
  group: {
    borderRadius: 18,
    overflow: 'hidden',
  },
  groupTitle: {
    marginTop: 22,
    marginBottom: 10,
  },
  footer: {
    fontSize: 13,
    lineHeight: 19,
    textAlign: 'center',
    marginTop: 20,
    paddingHorizontal: 8,
  },
});
