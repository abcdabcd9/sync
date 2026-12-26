import React from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { useAppTheme } from '../../context/ThemeContext';
import { useAppSettings } from '../../hooks/useAppSettings';
import { MOMENTS_VISIBILITY, labelOf } from '../../constants/settings';
import { haptic } from '../../constants/haptics';
import SettingsPage, { Group, GroupTitle } from '../../components/settings/SettingsPage';
import SwitchRow from '../../components/settings/SwitchRow';
import SemanticIcon from '../../components/ui/SemanticIcon';
import { useSharedTypography } from '../../components/ui/sharedTypography';
import { profileColors, profileType } from '../../components/profile/profileDesign';

// 朋友权限：朋友圈可见范围 + 加好友 + 被搜索
export default function PrivacySettingsScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? profileColors.dark : profileColors.light;
  const font = useSharedTypography();
  const { settings, updateSetting } = useAppSettings();

  const currentVisibility = labelOf(MOMENTS_VISIBILITY, settings.momentsVisibility, '仅好友');

  const handlePickVisibility = () => {
    haptic.light();
    Alert.alert('朋友圈可见范围', '选择谁可以看到你发布的朋友圈', [
      ...MOMENTS_VISIBILITY.map((opt) => ({
        text: opt.label + (opt.key === settings.momentsVisibility ? '  ✓' : ''),
        onPress: () => {
          updateSetting('momentsVisibility', opt.key);
          haptic.success();
        },
      })),
      { text: '取消', style: 'cancel' },
    ]);
  };

  return (
    <SettingsPage
      title="朋友权限"
      subtitle="管理好友请求、搜索与动态可见偏好。"
      footer="动态功能尚未开放。"
    >
      <GroupTitle style={styles.firstTitle}>好友与搜索</GroupTitle>
      <Group>
        <SwitchRow
          title="允许好友请求"
          desc="关闭后，别人无法向你发送好友请求"
          value={settings.allowFriendRequest}
          onValueChange={(v) => updateSetting('allowFriendRequest', v)}
          isFirst
        />
        <SwitchRow
          title="允许通过 Sync ID 搜索"
          desc="关闭后，你只能被已有好友看到"
          value={settings.allowSearch}
          onValueChange={(v) => updateSetting('allowSearch', v)}
          isLast
        />
      </Group>

      <GroupTitle>动态隐私</GroupTitle>
      <Group>
        <Pressable
          style={({ pressed }) => [styles.row, pressed && styles.pressed]}
          onPress={handlePickVisibility}
          accessibilityRole="button"
          accessibilityLabel={`动态可见范围，当前${currentVisibility}`}
        >
          <Text style={[profileType.rowTitle, font('400'), { color: palette.primaryText }]}>
            动态可见范围
          </Text>
          <View style={styles.right}>
            <Text style={[profileType.rowValue, font('400'), { color: palette.secondaryText }]}>
              {currentVisibility}
            </Text>
            <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
          </View>
        </Pressable>
      </Group>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  firstTitle: { marginTop: 4 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 56,
    paddingHorizontal: 16,
    gap: 12,
  },
  right: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  pressed: { opacity: 0.68 },
});
