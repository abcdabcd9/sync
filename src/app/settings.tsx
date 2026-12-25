import React, { useRef } from 'react';
import { Alert, Keyboard, Pressable, StyleSheet, Text, View } from 'react-native';
import * as Haptics from 'expo-haptics';
import { useRouter } from 'expo-router';

import { useAppTheme } from '../context/ThemeContext';
import { useAuth } from '../hooks/useAuth';
import SettingsPage, { Group, GroupTitle } from '../components/settings/SettingsPage';
import SemanticIcon from '../components/ui/SemanticIcon';
import { useSharedTypography } from '../components/ui/sharedTypography';
import { profileColors, profileType } from '../components/profile/profileDesign';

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
            borderBottomWidth: StyleSheet.hairlineWidth,
            borderBottomColor: palette.separator,
          },
          pressed && styles.pressed,
        ]}
        onPress={() => {
          Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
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
 * 全部设置页（Figma `407:1070` / `416:5904`）：
 * 分组：账户 / 应用 / 功能 / 其他 + 底部独立「退出登录」卡片。
 * 完整保留 TASK-P0.3 / B1-A 登出失败安全提示与重试逻辑。
 */
export default function SettingsScreen() {
  const { isDark, themeMode } = useAppTheme();
  const palette = isDark ? profileColors.dark : profileColors.light;
  const font = useSharedTypography();
  const router = useRouter();
  const { signOut, isIdentityTransitioning } = useAuth()!;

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
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
          const { error } = await signOut();
          if (error) {
            Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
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

  return (
    <SettingsPage title="全部设置" onBack={handleBack}>
      <GroupTitle style={styles.firstSectionTitle}>账户</GroupTitle>
      <Group>
        <SettingRow title="个人资料" onPress={() => router.push('/account_info')} dark={isDark} />
        <SettingRow title="账户与安全" onPress={() => router.push('/settings/security')} dark={isDark} />
        <SettingRow title="切换账号" onPress={() => router.push('/settings/accounts')} isLast dark={isDark} />
      </Group>

      <GroupTitle>应用</GroupTitle>
      <Group>
        <SettingRow
          title="外观"
          value={currentThemeLabel}
          onPress={() => router.push('/settings/appearance')}
          dark={isDark}
        />
        <SettingRow title="通知" onPress={() => router.push('/settings/notifications')} dark={isDark} />
        <SettingRow title="存储空间" onPress={() => router.push('/settings/storage')} dark={isDark} />
        <SettingRow title="自动下载" onPress={() => router.push('/settings/download')} isLast dark={isDark} />
      </Group>

      <GroupTitle>功能</GroupTitle>
      <Group>
        <SettingRow title="聊天设置" onPress={() => router.push('/settings/chat')} dark={isDark} />
        <SettingRow title="健康设置" onPress={() => router.push('/settings/health')} dark={isDark} />
        <SettingRow title="朋友权限" onPress={() => router.push('/settings/privacy')} isLast dark={isDark} />
      </Group>

      <GroupTitle>其他</GroupTitle>
      <Group>
        <SettingRow
          title="隐私政策与数据使用"
          onPress={() => router.push('/settings/privacy-policy')}
          dark={isDark}
        />
        <SettingRow title="更多" onPress={() => router.push('/settings/more')} isLast dark={isDark} />
      </Group>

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
  disabled: { opacity: 0.5 },
  pressed: { opacity: 0.68 },
});
