import React from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { useAppTheme } from '../../context/ThemeContext';
import { useAppSettings } from '../../hooks/useAppSettings';
import { LANGUAGES, labelOf } from '../../constants/settings';
import { haptic } from '../../constants/haptics';
import SettingsPage, { Group, GroupTitle } from '../../components/settings/SettingsPage';
import SwitchRow from '../../components/settings/SwitchRow';
import SemanticIcon from '../../components/ui/SemanticIcon';
import { useSharedTypography } from '../../components/ui/sharedTypography';
import { profileColors, profileType } from '../../components/profile/profileDesign';

// 更多：关怀模式 + 语言 + 恢复默认设置
export default function MoreSettingsScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? profileColors.dark : profileColors.light;
  const font = useSharedTypography();
  const { settings, updateSetting, resetSettings } = useAppSettings();

  const currentLang = labelOf(LANGUAGES, settings.language, '简体中文');

  const handlePickLanguage = () => {
    haptic.light();
    Alert.alert('界面语言', '选择 App 的显示语言', [
      ...LANGUAGES.map((opt) => ({
        text: opt.label + (opt.key === settings.language ? '  ✓' : ''),
        onPress: () => {
          updateSetting('language', opt.key);
          haptic.success();
        },
      })),
      { text: '取消', style: 'cancel' },
    ]);
  };

  const handleResetSettings = () => {
    haptic.warning();
    Alert.alert(
      '恢复默认设置',
      '将把朋友权限、聊天设置、自动下载与更多设置全部恢复为默认值。此操作不影响你的账号与聊天记录。',
      [
        { text: '取消', style: 'cancel' },
        {
          text: '恢复默认',
          style: 'destructive',
          onPress: () => {
            resetSettings();
            haptic.success();
          },
        },
      ],
    );
  };

  return (
    <SettingsPage
      title="更多"
      footer="关怀模式与界面语言将在后续版本接入全局渲染，当前仅保存你的偏好。"
    >
      <GroupTitle style={styles.firstTitle}>无障碍</GroupTitle>
      <Group>
        <SwitchRow
          title="关怀模式"
          desc="放大全局字号与行高，方便长辈使用"
          value={settings.careMode}
          onValueChange={(v) => updateSetting('careMode', v)}
          isFirst
          isLast
        />
      </Group>

      <GroupTitle>语言</GroupTitle>
      <Group>
        <Pressable
          style={({ pressed }) => [styles.row, pressed && styles.pressed]}
          onPress={handlePickLanguage}
          accessibilityRole="button"
          accessibilityLabel={`界面语言，当前${currentLang}`}
        >
          <Text style={[profileType.rowTitle, font('400'), { color: palette.primaryText }]}>
            界面语言
          </Text>
          <View style={styles.right}>
            <Text style={[profileType.rowValue, font('400'), { color: palette.secondaryText }]}>
              {currentLang}
            </Text>
            <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
          </View>
        </Pressable>
      </Group>

      <GroupTitle>重置</GroupTitle>
      <Group>
        <Pressable
          style={({ pressed }) => [styles.resetRow, pressed && styles.pressed]}
          onPress={handleResetSettings}
          accessibilityRole="button"
          accessibilityLabel="恢复默认设置"
        >
          <Text style={[profileType.rowTitle, font('500'), { color: palette.danger }]}>
            恢复默认设置
          </Text>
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
  resetRow: {
    minHeight: 56,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: { opacity: 0.68 },
});
