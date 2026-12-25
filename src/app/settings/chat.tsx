import React from 'react';
import { Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { useAppTheme } from '../../context/ThemeContext';
import { useAppSettings } from '../../hooks/useAppSettings';
import { CHAT_BACKGROUNDS, labelOf } from '../../constants/settings';
import { haptic } from '../../constants/haptics';
import SettingsPage, { Group, GroupTitle } from '../../components/settings/SettingsPage';
import SwitchRow from '../../components/settings/SwitchRow';
import SemanticIcon from '../../components/ui/SemanticIcon';
import { useSharedTypography } from '../../components/ui/sharedTypography';
import { profileColors, profileType } from '../../components/profile/profileDesign';

// 聊天设置：聊天背景 + 听筒模式 + 消息预览
export default function ChatSettingsScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? profileColors.dark : profileColors.light;
  const font = useSharedTypography();
  const { settings, updateSetting } = useAppSettings();

  const currentBg = labelOf(CHAT_BACKGROUNDS, settings.chatBackground, '跟随主题');

  const handlePickBackground = () => {
    haptic.light();
    Alert.alert('聊天背景', '选择聊天页面的背景风格', [
      ...CHAT_BACKGROUNDS.map((opt) => ({
        text: opt.label + (opt.key === settings.chatBackground ? '  ✓' : ''),
        onPress: () => {
          updateSetting('chatBackground', opt.key);
          haptic.success();
        },
      })),
      { text: '取消', style: 'cancel' },
    ]);
  };

  return (
    <SettingsPage
      title="聊天设置"
      footer="听筒模式与消息预览将在后续版本接入聊天页，当前仅保存你的偏好。"
    >
      <GroupTitle style={styles.firstTitle}>外观</GroupTitle>
      <Group>
        <Pressable
          style={({ pressed }) => [styles.row, pressed && styles.pressed]}
          onPress={handlePickBackground}
          accessibilityRole="button"
          accessibilityLabel={`聊天背景，当前${currentBg}`}
        >
          <Text style={[profileType.rowTitle, font('400'), { color: palette.primaryText }]}>
            聊天背景
          </Text>
          <View style={styles.right}>
            <Text style={[profileType.rowValue, font('400'), { color: palette.secondaryText }]}>
              {currentBg}
            </Text>
            <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
          </View>
        </Pressable>
      </Group>

      <GroupTitle>播放与提醒</GroupTitle>
      <Group>
        <SwitchRow
          title="听筒模式"
          desc="播放语音消息时使用听筒而非扬声器"
          value={settings.earpieceMode}
          onValueChange={(v) => updateSetting('earpieceMode', v)}
          isFirst
        />
        <SwitchRow
          title="消息预览"
          desc="在通知中显示消息内容"
          value={settings.messagePreview}
          onValueChange={(v) => updateSetting('messagePreview', v)}
          isLast
        />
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
