import React, { useMemo, useRef, useState } from 'react';
import {
  Alert,
  Keyboard,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useRouter } from 'expo-router';
import { StatusBar } from 'expo-status-bar';

import { useAppTheme } from '../context/ThemeContext';
import { useAuth } from '../hooks/useAuth';
import { haptic } from '../constants/haptics';
import SettingsPage, {
  Group,
  GroupTitle,
  SettingsSplitContext,
  type SettingsDetailRoute,
} from '../components/settings/SettingsPage';
import GlassSurface from '../components/ui/GlassSurface';
import SemanticIcon from '../components/ui/SemanticIcon';
import { getDeviceLayout } from '../components/ui/adaptiveLayout';
import { useSharedTypography } from '../components/ui/sharedTypography';
import { profileColors, profileType } from '../components/profile/profileDesign';
import AccountInfoScreen from './account_info';
import SecuritySettingsScreen from './settings/security';
import AccountsSettingsScreen from './settings/accounts';
import AppearanceSettingsScreen from './settings/appearance';
import NotificationsSettingsScreen from './settings/notifications';
import StorageSettingsScreen from './settings/storage';
import DownloadSettingsScreen from './settings/download';
import ChatSettingsScreen from './settings/chat';
import HealthSettingsScreen from './settings/health';
import PrivacySettingsScreen from './settings/privacy';
import PrivacyPolicyScreen from './settings/privacy-policy';
import MoreSettingsScreen from './settings/more';

const DETAIL_SCREEN_MAP: Record<SettingsDetailRoute, React.ComponentType> = {
  '/account_info': AccountInfoScreen,
  '/settings/security': SecuritySettingsScreen,
  '/settings/accounts': AccountsSettingsScreen,
  '/settings/appearance': AppearanceSettingsScreen,
  '/settings/notifications': NotificationsSettingsScreen,
  '/settings/storage': StorageSettingsScreen,
  '/settings/download': DownloadSettingsScreen,
  '/settings/chat': ChatSettingsScreen,
  '/settings/health': HealthSettingsScreen,
  '/settings/privacy': PrivacySettingsScreen,
  '/settings/privacy-policy': PrivacyPolicyScreen,
  '/settings/more': MoreSettingsScreen,
};

const THEME_LABELS: Record<string, string> = {
  system: '跟随系统',
  light: '浅色',
  dark: '深色',
};

interface SettingRowProps {
  title: string;
  value?: string;
  onPress?: () => void;
  isLast?: boolean;
  dark: boolean;
}

function SettingRow({ title, value, onPress, isLast = false, dark }: SettingRowProps) {
  const palette = dark ? profileColors.dark : profileColors.light;
  const font = useSharedTypography();
  return (
    <View style={styles.rowWrap}>
      <Pressable
        style={({ pressed }) => [
          styles.row,
          !isLast && {
            borderBottomWidth: 1,
            borderBottomColor: palette.separator,
          },
          pressed && styles.pressed,
        ]}
        onPress={() => {
          haptic.light();
          onPress?.();
        }}
        accessibilityRole="button"
        accessibilityLabel={value ? `${title}，${value}` : title}
      >
        <Text style={[profileType.rowTitle, font('400'), { color: palette.primaryText }]}>
          {title}
        </Text>
        <View style={styles.rowRight}>
          {value ? (
            <Text style={[profileType.rowValue, font('400'), { color: palette.secondaryText }]}>
              {value}
            </Text>
          ) : null}
          <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
        </View>
      </Pressable>
    </View>
  );
}

/**
 * 全部设置页（Figma `407:1070` / `416:5904` Phone + `421:6891` / `421:7025` Tablet 双栏）：
 * - Phone：4 组圆角 18 卡片（账户 / 应用 / 功能 / 其他）+ 底部独立「退出登录」卡片；
 * - Tablet：左侧 364dp 紧凑侧栏 + 竖分隔线 + 右侧详情提示区，点击任意设置直达对应页面；
 * - 完整保留 TASK-P0.3 / B1-A 登出失败安全提示与重试逻辑。
 */
export default function SettingsScreen() {
  const { isDark, themeMode } = useAppTheme();
  const palette = isDark ? profileColors.dark : profileColors.light;
  const font = useSharedTypography();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const layout = getDeviceLayout(width, height);
  const isTabletSplit = layout !== 'compact' && width >= 768;

  const router = useRouter();
  const { signOut, isIdentityTransitioning } = useAuth()!;
  const [selectedRoute, setSelectedRoute] = useState<SettingsDetailRoute | null>(null);
  const splitContextValue = useMemo(
    () => ({ embedded: true, selectRoute: setSelectedRoute }),
    [],
  );

  const isGoingBack = useRef(false);

  const handleBack = () => {
    if (isGoingBack.current) return;
    isGoingBack.current = true;
    Keyboard.dismiss();
    if (router.canGoBack()) router.back();
    else router.replace('/profile');
    setTimeout(() => {
      isGoingBack.current = false;
    }, 500);
  };

  // TASK-P0.3 / B1-A 登出失败安全：仅 signOut 返回 { error: null } 才跳转登录页
  const handleSignOut = () => {
    Alert.alert('退出登录', '确定要断开云端连接吗？', [
      { text: '取消', style: 'cancel' },
      {
        text: '退出',
        style: 'destructive',
        onPress: async () => {
          haptic.success();
          const { error } = await signOut();
          if (error) {
            haptic.error();
            Alert.alert(
              '退出登录失败',
              `未能安全断开云端连接（${error.code || 'UNKNOWN'}）。\n请检查网络或设备安全存储后重试。`,
              [
                { text: '稍后再试', style: 'cancel' },
                { text: '重试', onPress: () => handleSignOut() },
              ],
            );
            return;
          }
          router.replace('/auth');
        },
      },
    ]);
  };

  const currentThemeLabel = THEME_LABELS[themeMode] || '跟随系统';

  const sections: {
    title: string;
    items: {
      title: string;
      value?: string;
      route: SettingsDetailRoute;
    }[];
  }[] = [
    {
      title: '账户',
      items: [
        { title: '个人资料', route: '/account_info' as const },
        { title: '账户与安全', route: '/settings/security' as const },
        { title: '切换账号', route: '/settings/accounts' as const },
      ],
    },
    {
      title: '应用',
      items: [
        { title: '外观', value: currentThemeLabel, route: '/settings/appearance' as const },
        { title: '通知', route: '/settings/notifications' as const },
        { title: '存储空间', route: '/settings/storage' as const },
        { title: '自动下载', route: '/settings/download' as const },
      ],
    },
    {
      title: '功能',
      items: [
        { title: '聊天设置', route: '/settings/chat' as const },
        { title: '健康设置', route: '/settings/health' as const },
        { title: '朋友权限', route: '/settings/privacy' as const },
      ],
    },
    {
      title: '其他',
      items: [
        { title: '隐私政策与数据使用', route: '/settings/privacy-policy' as const },
        { title: '更多', route: '/settings/more' as const },
      ],
    },
  ];

  // 平板双栏布局（完全还原 Figma `421:6891` / `421:7025`，右侧同页嵌入具体设置详情）
  if (isTabletSplit) {
    const sidebarWidth = layout === 'tablet-landscape' ? 364 : 318;
    const topInset = Math.max(insets.top + 12, 24);
    const leftInset = Math.max(24, insets.left + 16);
    const ActiveDetailScreen = selectedRoute ? DETAIL_SCREEN_MAP[selectedRoute] : null;
    const activeRowBg = isDark ? 'rgba(64,156,255,0.22)' : '#e1e9f5';

    return (
      <View style={[styles.tabletRoot, { backgroundColor: palette.settingsBg }]}>
        <StatusBar style={isDark ? 'light' : 'dark'} />
        <View
          style={[
            styles.tabletSidebar,
            {
              width: sidebarWidth,
              borderRightColor: palette.separator,
            },
          ]}
        >
          <View style={[styles.tabletTopBar, { paddingTop: topInset, paddingLeft: leftInset }]}>
            <Pressable
              onPress={handleBack}
              accessibilityRole="button"
              accessibilityLabel="返回"
              style={({ pressed }) => [pressed && styles.pressed]}
            >
              <GlassSurface dark={isDark} radius={22} style={styles.backCircle}>
                <SemanticIcon name="chevronBack" size={20} color={palette.primaryText} />
              </GlassSurface>
            </Pressable>
          </View>

          <ScrollView
            showsVerticalScrollIndicator={false}
            contentContainerStyle={{
              paddingHorizontal: leftInset,
              paddingBottom: Math.max(insets.bottom + 28, 36),
            }}
          >
            <Text
              style={[
                profileType.subPageTitle,
                font('700'),
                styles.tabletTitle,
                { color: palette.primaryText },
              ]}
            >
              全部设置
            </Text>

            {sections.map((sec) => (
              <View key={sec.title} style={styles.tabletGroup}>
                <Text
                  style={[
                    styles.tabletSectionLabel,
                    font('500'),
                    { color: palette.secondaryText },
                  ]}
                >
                  {sec.title}
                </Text>
                <View style={[styles.tabletGroupCard, { backgroundColor: palette.cardBg }]}>
                  {sec.items.map((item, idx) => {
                    const isSelected = selectedRoute === item.route;
                    const isLast = idx === sec.items.length - 1;
                    return (
                      <View key={item.title} style={styles.tabletRowWrap}>
                        <Pressable
                          onPress={() => {
                            haptic.light();
                            setSelectedRoute(item.route);
                          }}
                          accessibilityRole="button"
                          accessibilityState={{ selected: isSelected }}
                          accessibilityLabel={item.value ? `${item.title}，${item.value}` : item.title}
                          style={({ pressed }) => [
                            styles.tabletItemRow,
                            isSelected && { backgroundColor: activeRowBg },
                            pressed && styles.pressed,
                          ]}
                        >
                          <Text
                            style={[
                              profileType.rowTitle,
                              font(isSelected ? '600' : '400'),
                              { color: isSelected ? palette.accent : palette.primaryText },
                            ]}
                          >
                            {item.title}
                          </Text>
                          <View style={styles.rowRight}>
                            {item.value ? (
                              <Text
                                style={[
                                  profileType.rowValue,
                                  font('400'),
                                  { color: isSelected ? palette.accent : palette.secondaryText },
                                ]}
                              >
                                {item.value}
                              </Text>
                            ) : null}
                            <SemanticIcon
                              name="chevronRight"
                              size={12}
                              color={isSelected ? palette.accent : palette.mutedText}
                            />
                          </View>
                        </Pressable>
                        {!isLast && !isSelected ? (
                          <View
                            style={[styles.tabletRowDivider, { backgroundColor: palette.separator }]}
                          />
                        ) : null}
                      </View>
                    );
                  })}
                </View>
              </View>
            ))}

            <View style={[styles.tabletGroupCard, styles.tabletLogoutCard, { backgroundColor: palette.cardBg }]}>
              <Pressable
                style={({ pressed }) => [
                  styles.tabletLogoutRow,
                  isIdentityTransitioning && styles.disabled,
                  pressed && styles.pressed,
                ]}
                disabled={isIdentityTransitioning}
                onPress={isIdentityTransitioning ? undefined : handleSignOut}
                accessibilityRole="button"
                accessibilityLabel={isIdentityTransitioning ? '正在退出' : '退出登录'}
              >
                <Text style={[profileType.rowTitle, font('500'), { color: palette.danger }]}>
                  {isIdentityTransitioning ? '正在退出…' : '退出登录'}
                </Text>
              </Pressable>
            </View>
          </ScrollView>
        </View>

        <View style={styles.tabletDetailHost}>
          {ActiveDetailScreen ? (
            <SettingsSplitContext.Provider value={splitContextValue}>
              <ActiveDetailScreen key={selectedRoute} />
            </SettingsSplitContext.Provider>
          ) : (
            <View style={styles.tabletDetailPane}>
              <Text style={[styles.tabletEmptyHint, font('500'), { color: palette.secondaryText }]}>
                选择一项设置
              </Text>
            </View>
          )}
        </View>
      </View>
    );
  }

  return (
    <SettingsPage title="全部设置" onBack={handleBack}>
      {sections.map((sec, secIdx) => (
        <React.Fragment key={sec.title}>
          <GroupTitle style={secIdx === 0 ? styles.firstSectionTitle : undefined}>
            {sec.title}
          </GroupTitle>
          <Group>
            {sec.items.map((item, idx) => (
              <SettingRow
                key={item.title}
                title={item.title}
                value={item.value}
                onPress={() => router.push(item.route)}
                isLast={idx === sec.items.length - 1}
                dark={isDark}
              />
            ))}
          </Group>
        </React.Fragment>
      ))}

      <Group style={styles.logoutGroup}>
        <Pressable
          style={({ pressed }) => [
            styles.logoutRow,
            isIdentityTransitioning && styles.disabled,
            pressed && styles.pressed,
          ]}
          disabled={isIdentityTransitioning}
          onPress={isIdentityTransitioning ? undefined : handleSignOut}
          accessibilityRole="button"
          accessibilityLabel={isIdentityTransitioning ? '正在退出' : '退出登录'}
        >
          <Text style={[profileType.rowTitle, font('500'), { color: palette.danger }]}>
            {isIdentityTransitioning ? '正在退出…' : '退出登录'}
          </Text>
        </Pressable>
      </Group>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  firstSectionTitle: { marginTop: 4 },
  rowWrap: { paddingHorizontal: 16 },
  row: {
    height: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  rowRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  logoutGroup: {
    marginTop: 24,
  },
  logoutRow: {
    height: 56,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabletRoot: {
    flex: 1,
    flexDirection: 'row',
  },
  tabletSidebar: {
    borderRightWidth: 1,
  },
  tabletTopBar: {
    paddingBottom: 14,
  },
  backCircle: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabletTitle: {
    marginBottom: 16,
  },
  tabletGroup: {
    marginBottom: 18,
  },
  tabletGroupCard: {
    borderRadius: 16,
    overflow: 'hidden',
  },
  tabletSectionLabel: {
    fontSize: 13,
    lineHeight: 20,
    marginBottom: 6,
    paddingHorizontal: 4,
  },
  tabletRowWrap: {
    paddingHorizontal: 4,
  },
  tabletItemRow: {
    height: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 12,
    marginVertical: 2,
    borderRadius: 12,
  },
  tabletRowDivider: {
    height: 1,
    marginLeft: 12,
    marginRight: 12,
  },
  tabletLogoutCard: {
    marginTop: 6,
  },
  tabletLogoutRow: {
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 12,
  },
  tabletDetailHost: {
    flex: 1,
  },
  tabletDetailPane: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    padding: 32,
  },
  tabletEmptyHint: {
    fontSize: 20,
    lineHeight: 28,
  },
  disabled: { opacity: 0.5 },
  pressed: { opacity: 0.68 },
});
