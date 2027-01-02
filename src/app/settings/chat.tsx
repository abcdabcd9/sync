import React, { useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useAppTheme } from '../../context/ThemeContext';
import { useAppSettings } from '../../hooks/useAppSettings';
import { CHAT_BACKGROUNDS, labelOf } from '../../constants/settings';
import { haptic } from '../../constants/haptics';
import SettingsPage, { Group, GroupTitle } from '../../components/settings/SettingsPage';
import SwitchRow from '../../components/settings/SwitchRow';
import AppleSpringModal from '../../components/ui/AppleSpringModal';
import SemanticIcon from '../../components/ui/SemanticIcon';
import SpringGlassPressable from '../../components/ui/SpringGlassPressable';
import { useSharedTypography } from '../../components/ui/sharedTypography';
import { profileColors, profileType } from '../../components/profile/profileDesign';

// 聊天设置（Figma `411:1393` + `411:15790` 聊天背景单选卡片）
export default function ChatSettingsScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? profileColors.dark : profileColors.light;
  const font = useSharedTypography();
  const { settings, updateSetting } = useAppSettings();
  const [bgModalVisible, setBgModalVisible] = useState(false);

  const currentBg = labelOf(CHAT_BACKGROUNDS, settings.chatBackground, '跟随主题');

  return (
    <SettingsPage
      title="聊天设置"
      subtitle="管理聊天的显示与使用偏好。"
      footer="聊天背景与输入法键盘发送实时生效，听筒模式与消息预览已保存偏好。"
    >
      <GroupTitle style={styles.firstTitle}>聊天外观</GroupTitle>
      <Group>
        <SpringGlassPressable
          scaleTo={0.97}
          contentStyle={styles.row}
          onPress={() => {
            haptic.light();
            setBgModalVisible(true);
          }}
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
        </SpringGlassPressable>
      </Group>

      <GroupTitle>聊天偏好</GroupTitle>
      <Group>
        <SwitchRow
          title="使用听筒播放语音"
          desc="播放语音消息时使用听筒而非扬声器"
          value={settings.earpieceMode}
          onValueChange={(v) => updateSetting('earpieceMode', v)}
          isFirst
        />
        <SwitchRow
          title="输入法键盘发送消息"
          desc="开启后可使用输入法键盘的发送键发送，同时保留输入框发送按钮"
          value={settings.enterToSend}
          onValueChange={(v) => updateSetting('enterToSend', v)}
        />
        <SwitchRow
          title="消息预览"
          desc="在通知中显示消息内容"
          value={settings.messagePreview}
          onValueChange={(v) => updateSetting('messagePreview', v)}
          isLast
        />
      </Group>

      {/* Figma `411:15790` 聊天背景弹性单选卡片 */}
      <AppleSpringModal
        visible={bgModalVisible}
        variant="dialog"
        onClose={() => setBgModalVisible(false)}
      >
        <View style={[styles.pickerCard, { backgroundColor: palette.cardBg }]}>
          <View style={[styles.pickerHeader, { borderBottomColor: palette.separator }]}>
            <Text style={[styles.pickerTitle, font('700'), { color: palette.primaryText }]}>
              聊天背景
            </Text>
          </View>
          {CHAT_BACKGROUNDS.map((opt, idx) => {
            const selected = opt.key === settings.chatBackground;
            return (
              <Pressable
                key={opt.key}
                onPress={() => {
                  haptic.selection();
                  updateSetting('chatBackground', opt.key);
                  setBgModalVisible(false);
                }}
                style={({ pressed }) => [
                  styles.pickerRow,
                  idx < CHAT_BACKGROUNDS.length - 1 && {
                    borderBottomWidth: 1,
                    borderBottomColor: palette.separator,
                  },
                  pressed && styles.pressed,
                ]}
              >
                <View style={styles.pickerTextCol}>
                  <Text style={[profileType.rowTitle, font('400'), { color: palette.primaryText }]}>
                    {opt.label}
                  </Text>
                  <Text style={[profileType.tileSubtitle, font('400'), { color: palette.secondaryText }]}>
                    {opt.desc}
                  </Text>
                </View>
                {selected ? <SemanticIcon name="check" size={18} color={palette.accent} /> : null}
              </Pressable>
            );
          })}
        </View>
      </AppleSpringModal>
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
  pressed: Platform.OS === 'ios' ? { opacity: 0.68 } : {},
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.42)',
    justifyContent: 'center',
    alignItems: 'center',
    padding: 24,
  },
  pickerCard: {
    width: '100%',
    maxWidth: 400,
    borderRadius: 22,
    overflow: 'hidden',
  },
  pickerHeader: {
    paddingHorizontal: 18,
    paddingVertical: 14,
    borderBottomWidth: 1,
  },
  pickerTitle: { fontSize: 17 },
  pickerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 14,
    gap: 12,
  },
  pickerTextCol: { flex: 1, gap: 2 },
});
