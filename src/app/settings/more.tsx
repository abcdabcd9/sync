import React, { useState } from 'react';
import { Platform, Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { useAppTheme } from '../../context/ThemeContext';
import { useAuth } from '../../hooks/useAuth';
import { useAppSettings } from '../../hooks/useAppSettings';
import { enqueueOutboxOp } from '../../services/offlineOutbox';
import { LANGUAGES, labelOf } from '../../constants/settings';
import { haptic } from '../../constants/haptics';
import SettingsPage, { Group, GroupTitle } from '../../components/settings/SettingsPage';
import SwitchRow from '../../components/settings/SwitchRow';
import AppleSpringModal from '../../components/ui/AppleSpringModal';
import SemanticIcon from '../../components/ui/SemanticIcon';
import { useSharedTypography } from '../../components/ui/sharedTypography';
import { profileColors, profileType } from '../../components/profile/profileDesign';

// 更多（Figma `411:15872` + `411:15908` 语言单选卡片）
export default function MoreSettingsScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? profileColors.dark : profileColors.light;
  const font = useSharedTypography();
  const { user } = useAuth()!;
  const { settings, updateSetting, resetSettings } = useAppSettings();
  const [langModalVisible, setLangModalVisible] = useState(false);

  const currentLang = labelOf(LANGUAGES, settings.language, '简体中文');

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
            if (user?.id) {
              enqueueOutboxOp(user.id, {
                kind: 'profile.update',
                payload: { allowFriendRequest: true, allowSearch: true },
              });
            }
            haptic.success();
          },
        },
      ],
    );
  };

  return (
    <SettingsPage
      title="更多"
      footer="恢复默认设置将重置应用偏好。"
    >
      <GroupTitle style={styles.firstTitle}>偏好设置</GroupTitle>
      <Group>
        <SwitchRow
          title="关怀"
          desc="放大全局字号与行高，方便长辈使用"
          value={settings.careMode}
          onValueChange={(v) => updateSetting('careMode', v)}
          isFirst
        />
        <Pressable
          style={({ pressed }) => [styles.row, pressed && styles.pressed]}
          onPress={() => {
            haptic.light();
            setLangModalVisible(true);
          }}
          accessibilityRole="button"
          accessibilityLabel={`语言，当前${currentLang}`}
        >
          <Text style={[profileType.rowTitle, font('400'), { color: palette.primaryText }]}>
            语言
          </Text>
          <View style={styles.right}>
            <Text style={[profileType.rowValue, font('400'), { color: palette.secondaryText }]}>
              {currentLang}
            </Text>
            <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
          </View>
        </Pressable>
      </Group>

      <GroupTitle>恢复设置</GroupTitle>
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

      {/* Figma `411:15908` 语言弹性单选卡片 */}
      <AppleSpringModal
        visible={langModalVisible}
        variant="dialog"
        onClose={() => setLangModalVisible(false)}
      >
        <View style={[styles.pickerCard, { backgroundColor: palette.cardBg }]}>
          <View style={[styles.pickerHeader, { borderBottomColor: palette.separator }]}>
            <Text style={[styles.pickerTitle, font('700'), { color: palette.primaryText }]}>
              语言
            </Text>
            <Text style={[profileType.tileSubtitle, font('400'), { color: palette.secondaryText, marginTop: 4 }]}>
              当前版本界面仅提供简体中文，多语言包将在后续版本开放。
            </Text>
          </View>
          {LANGUAGES.map((opt, idx) => {
            const selected = opt.key === settings.language;
            const isSupported = opt.key === 'zh';
            return (
              <Pressable
                key={opt.key}
                disabled={!isSupported}
                onPress={() => {
                  haptic.selection();
                  updateSetting('language', opt.key);
                  setLangModalVisible(false);
                }}
                style={({ pressed }) => [
                  styles.pickerRow,
                  !isSupported && { opacity: 0.45 },
                  idx < LANGUAGES.length - 1 && {
                    borderBottomWidth: 1,
                    borderBottomColor: palette.separator,
                  },
                  pressed && styles.pressed,
                ]}
              >
                <View style={styles.pickerTextCol}>
                  <Text style={[profileType.rowTitle, font('400'), { color: palette.primaryText }]}>
                    {opt.label}{!isSupported ? '（即将支持）' : ''}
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
  resetRow: {
    minHeight: 56,
    alignItems: 'center',
    justifyContent: 'center',
  },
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
