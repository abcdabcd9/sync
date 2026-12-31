import React, { useCallback, useEffect, useState } from 'react';
import { Alert, AppState, Linking, Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import { useAppTheme } from '../../context/ThemeContext';
import { haptic } from '../../constants/haptics';
import { useAppSettings } from '../../hooks/useAppSettings';
import SettingsPage, { Group, GroupTitle } from '../../components/settings/SettingsPage';
import SwitchRow from '../../components/settings/SwitchRow';
import SemanticIcon from '../../components/ui/SemanticIcon';
import { useSharedTypography } from '../../components/ui/sharedTypography';
import { profileColors, profileType } from '../../components/profile/profileDesign';

const VIBRATE_PREF_KEY = '@app_settings_notify_vibrate';

export default function NotificationSettingsScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? profileColors.dark : profileColors.light;
  const font = useSharedTypography();
  const { settings, updateSetting } = useAppSettings();

  const [permission, setPermission] = useState('undetermined');
  const [notifyVibrate, setNotifyVibrate] = useState(true);

  const refreshPermission = useCallback(async () => {
    try {
      const res = await Notifications.getPermissionsAsync();
      setPermission(res.status);
    } catch (e) {
      console.warn('⚠️ 读取通知权限失败:', (e as { message?: string } | null)?.message ?? e);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      await refreshPermission();
      try {
        const saved = await AsyncStorage.getItem(VIBRATE_PREF_KEY);
        if (!cancelled && saved !== null) {
          setNotifyVibrate(saved !== 'false');
        }
      } catch {
        // 忽略本地读取异常
      }
    })();
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refreshPermission();
    });
    return () => {
      cancelled = true;
      sub.remove();
    };
  }, [refreshPermission]);

  const handleToggleVibrate = (next: boolean) => {
    setNotifyVibrate(next);
    AsyncStorage.setItem(VIBRATE_PREF_KEY, next ? 'true' : 'false').catch(() => {});
  };

  const handleRequestPermission = async () => {
    haptic.light();
    try {
      const res = await Notifications.requestPermissionsAsync();
      setPermission(res.status);
      if (res.status === 'granted') {
        haptic.success();
        Alert.alert('已开启', '系统通知权限已开启。');
      } else {
        haptic.warning();
        Alert.alert('未开启', '你可以在系统设置中手动开启通知权限。', [
          { text: '取消', style: 'cancel' },
          { text: '去设置', onPress: () => Linking.openSettings() },
        ]);
      }
    } catch (e) {
      console.warn('⚠️ 请求通知权限失败:', (e as { message?: string } | null)?.message ?? e);
      Alert.alert('请求失败', '请稍后重试，或前往系统设置手动开启。');
    }
  };

  const permissionLabel =
    permission === 'granted' ? '已开启' : permission === 'denied' ? '已关闭' : '未开启';
  const permissionColor =
    permission === 'granted'
      ? palette.accent
      : permission === 'denied'
        ? palette.danger
        : palette.secondaryText;

  return (
    <SettingsPage
      title="通知"
      subtitle="管理应用通知与提醒偏好。"
      footer="通知显示取决于系统授权。"
    >
      <GroupTitle style={styles.firstTitle}>系统权限</GroupTitle>
      <Group>
        <View style={styles.rowWrap}>
          <Pressable
            style={({ pressed }) => [
              styles.row,
              { borderBottomWidth: 1, borderBottomColor: palette.separator },
              pressed && styles.pressed,
            ]}
            onPress={permission === 'granted' ? () => Linking.openSettings() : handleRequestPermission}
            accessibilityRole="button"
            accessibilityLabel={`通知权限，${permissionLabel}`}
          >
            <Text style={[profileType.rowTitle, font('400'), styles.textWrap, { color: palette.primaryText }]}>
              通知权限
            </Text>
            <Text style={[profileType.rowValue, font('500'), { color: permissionColor }]}>
              {permissionLabel}
            </Text>
          </Pressable>
        </View>
        <View style={styles.rowWrap}>
          <Pressable
            style={({ pressed }) => [styles.row, pressed && styles.pressed]}
            onPress={() => {
              haptic.light();
              Linking.openSettings();
            }}
            accessibilityRole="button"
            accessibilityLabel="打开系统设置"
          >
            <Text style={[profileType.rowTitle, font('400'), styles.textWrap, { color: palette.accent }]}>
              打开系统设置
            </Text>
            <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
          </Pressable>
        </View>
      </Group>

      <GroupTitle>通知类别</GroupTitle>
      <Group>
        <SwitchRow
          title="新消息通知"
          desc="收到好友消息时提醒"
          value={settings.notifyMessage}
          onValueChange={(v) => updateSetting('notifyMessage', v)}
          isFirst
        />
        <SwitchRow
          title="搭子通知"
          desc="搭子完成打卡或互动时提醒"
          value={settings.notifyPartner}
          onValueChange={(v) => updateSetting('notifyPartner', v)}
        />
        <SwitchRow
          title="声音"
          desc="提醒时播放提示音"
          value={settings.notifySound}
          onValueChange={(v) => updateSetting('notifySound', v)}
        />
        <SwitchRow
          title="振动"
          desc="提醒时触发设备振动"
          value={notifyVibrate}
          onValueChange={handleToggleVibrate}
          isLast
        />
      </Group>

      {Platform.OS === 'android' && (
        <Text style={[styles.hint, font('400'), { color: palette.secondaryText }]}>
          Android 上通知渠道由系统管理，如需调整请前往系统设置。
        </Text>
      )}
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  firstTitle: { marginTop: 4 },
  rowWrap: { paddingHorizontal: 16 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 56,
    paddingVertical: 10,
    gap: 10,
  },
  textWrap: { flex: 1 },
  hint: { fontSize: 12, lineHeight: 18, marginTop: 14, paddingHorizontal: 8 },
  pressed: Platform.OS === 'ios' ? { opacity: 0.68 } : {},
});
