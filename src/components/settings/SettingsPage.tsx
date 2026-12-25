import type { ReactNode } from 'react';
import type { StyleProp, TextStyle, ViewStyle } from 'react-native';
import React from 'react';
import {
  Pressable,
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
import { getDeviceLayout } from '../ui/adaptiveLayout';
import { useSharedTypography } from '../ui/sharedTypography';
import {
  getProfileLayoutGeometry,
  profileColors,
  profileType,
} from '../profile/profileDesign';

/**
 * 设置与个人中心子页通用壳层（Figma `08 · 个人中心` P2.7–P2.11）：
 * - 顶部左上 Liquid Glass 返回圆钮 + 可选右侧槽位；
 * - 34/700 大标题或居中标题；
 * - 圆角 18 实色分组卡片，自动适配 Phone / iPad Portrait / iPad Landscape 与 SafeArea。
 */
interface SettingsPageProps {
  title: string;
  children?: ReactNode;
  footer?: ReactNode;
  onBack?: () => void;
  rightSlot?: ReactNode;
  centeredNavTitle?: boolean;
  pageBgOverride?: string;
}

export default function SettingsPage({
  title,
  children,
  footer,
  onBack,
  rightSlot,
  centeredNavTitle = false,
  pageBgOverride,
}: SettingsPageProps) {
  const { isDark } = useAppTheme();
  const palette = isDark ? profileColors.dark : profileColors.light;
  const font = useSharedTypography();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const layout = getDeviceLayout(width, height);
  const geo = getProfileLayoutGeometry(layout, width);
  const horizontalInset = Math.max(geo.tablet ? 28 : 20, insets.left + 12, insets.right + 12);
  const bg = pageBgOverride ?? palette.settingsBg;

  const handleBack = () => {
    haptic.light();
    if (onBack) {
      onBack();
      return;
    }
    if (router.canGoBack()) router.back();
    else router.replace('/settings');
  };

  return (
    <View style={[styles.container, { backgroundColor: bg }]}>
      <StatusBar style={isDark ? 'light' : 'dark'} />
      <View
        style={[
          styles.topBar,
          {
            paddingTop: Math.max(insets.top + 8, 16),
            paddingHorizontal: horizontalInset,
          },
        ]}
      >
        <Pressable
          onPress={handleBack}
          accessibilityRole="button"
          accessibilityLabel="返回"
          style={({ pressed }) => [pressed && styles.pressed]}
        >
          <GlassSurface dark={isDark} radius={22} style={styles.circleBtn}>
            <SemanticIcon name="chevronBack" size={20} color={palette.primaryText} />
          </GlassSurface>
        </Pressable>

        {centeredNavTitle ? (
          <Text
            numberOfLines={1}
            style={[profileType.navTitle, font('700'), styles.centeredTitle, { color: palette.primaryText }]}
          >
            {title}
          </Text>
        ) : (
          <View style={styles.flexSpacer} />
        )}

        <View style={styles.rightWrap}>{rightSlot}</View>
      </View>

      <ScrollView
        showsVerticalScrollIndicator={false}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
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
          {!centeredNavTitle ? (
            <Text
              style={[
                profileType.subPageTitle,
                font('700'),
                styles.largeTitle,
                { color: palette.primaryText },
              ]}
            >
              {title}
            </Text>
          ) : null}

          {children}

          {footer ? (
            <Text style={[styles.footer, font('400'), { color: palette.secondaryText }]}>
              {footer}
            </Text>
          ) : null}
        </View>
      </ScrollView>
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
  const { isDark } = useAppTheme();
  const palette = isDark ? profileColors.dark : profileColors.light;
  const font = useSharedTypography();
  return (
    <Text
      style={[
        profileType.sectionTitle,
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
  container: { flex: 1 },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBottom: 10,
  },
  circleBtn: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  centeredTitle: {
    flex: 1,
    textAlign: 'center',
    marginHorizontal: 12,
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
  largeTitle: {
    marginTop: 6,
    marginBottom: 18,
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
  pressed: { opacity: 0.68 },
});
