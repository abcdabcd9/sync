import React, { useEffect, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import { useQuery } from 'convex/react';
import { api } from '../../../convex/_generated/api';
import { enqueueOutboxOp, useOutboxProfileOverlay } from '../../services/offlineOutbox';
import { useAuth } from '../../hooks/useAuth';
import { useAppTheme } from '../../context/ThemeContext';
import { useAppSettings } from '../../hooks/useAppSettings';
import { MOMENTS_VISIBILITY, labelOf } from '../../constants/settings';
import { haptic } from '../../constants/haptics';
import SettingsPage, { Group, GroupTitle } from '../../components/settings/SettingsPage';
import SwitchRow from '../../components/settings/SwitchRow';
import AppleSpringModal from '../../components/ui/AppleSpringModal';
import SemanticIcon from '../../components/ui/SemanticIcon';
import { useSharedTypography } from '../../components/ui/sharedTypography';
import { profileColors, profileType } from '../../components/profile/profileDesign';

// 朋友权限（Figma `411:1459` + `411:15818` 动态可见范围单选卡片）
export default function PrivacySettingsScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? profileColors.dark : profileColors.light;
  const font = useSharedTypography();
  const { user, isConvexAuthenticated } = useAuth()!;
  const { settings, updateSetting } = useAppSettings();
  const liveMe = useQuery(api.users.getMe, user && isConvexAuthenticated ? {} : 'skip');
  const profileOverlay = useOutboxProfileOverlay(user?.id);
  const [visModalVisible, setVisModalVisible] = useState(false);

  // 将云端多端变更静默回写本地设置（仅在未被本地离线队列覆盖时），保证后续离线打开与多端一致
  useEffect(() => {
    if (!liveMe) return;
    if (
      profileOverlay?.allowFriendRequest === undefined &&
      liveMe.allowFriendRequest !== undefined &&
      liveMe.allowFriendRequest !== settings.allowFriendRequest
    ) {
      updateSetting('allowFriendRequest', liveMe.allowFriendRequest);
    }
    if (
      profileOverlay?.allowSearch === undefined &&
      liveMe.allowSearch !== undefined &&
      liveMe.allowSearch !== settings.allowSearch
    ) {
      updateSetting('allowSearch', liveMe.allowSearch);
    }
  }, [
    liveMe,
    profileOverlay?.allowFriendRequest,
    profileOverlay?.allowSearch,
    settings.allowFriendRequest,
    settings.allowSearch,
    updateSetting,
  ]);

  // 本地优先：离线队列有待同步变更时严格覆盖云端旧值，联网自动回放零闪回
  const allowFriendRequestVal =
    profileOverlay?.allowFriendRequest !== undefined
      ? profileOverlay.allowFriendRequest
      : liveMe?.allowFriendRequest !== undefined
        ? liveMe.allowFriendRequest
        : settings.allowFriendRequest;
  const allowSearchVal =
    profileOverlay?.allowSearch !== undefined
      ? profileOverlay.allowSearch
      : liveMe?.allowSearch !== undefined
        ? liveMe.allowSearch
        : settings.allowSearch;

  const handleToggleCloudPrivacy = (key: 'allowFriendRequest' | 'allowSearch', nextVal: boolean) => {
    updateSetting(key, nextVal);
    if (user?.id) {
      enqueueOutboxOp(user.id, {
        kind: 'profile.update',
        payload: { [key]: nextVal },
      });
    }
  };

  const currentVisibility = labelOf(MOMENTS_VISIBILITY, settings.momentsVisibility, '仅好友');

  return (
    <SettingsPage
      title="朋友权限"
      subtitle="管理好友请求、搜索与动态可见偏好。"
      footer="该设置将用于控制你的动态对谁可见。"
    >
      <GroupTitle style={styles.firstTitle}>好友与搜索</GroupTitle>
      <Group>
        <SwitchRow
          title="允许好友请求"
          desc="关闭后，别人无法向你发送好友请求"
          value={allowFriendRequestVal}
          onValueChange={(v) => handleToggleCloudPrivacy('allowFriendRequest', v)}
          isFirst
        />
        <SwitchRow
          title="允许通过 Sync ID 搜索"
          desc="关闭后，你只能被已有好友看到"
          value={allowSearchVal}
          onValueChange={(v) => handleToggleCloudPrivacy('allowSearch', v)}
          isLast
        />
      </Group>

      <GroupTitle>动态隐私</GroupTitle>
      <Group>
        <Pressable
          style={({ pressed }) => [styles.row, pressed && styles.pressed]}
          onPress={() => {
            haptic.light();
            setVisModalVisible(true);
          }}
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

      {/* Figma `411:15818` 动态可见范围弹性单选卡片 */}
      <AppleSpringModal
        visible={visModalVisible}
        variant="dialog"
        onClose={() => setVisModalVisible(false)}
      >
        <View style={[styles.pickerCard, { backgroundColor: palette.cardBg }]}>
          <View style={[styles.pickerHeader, { borderBottomColor: palette.separator }]}>
            <Text style={[styles.pickerTitle, font('700'), { color: palette.primaryText }]}>
              动态可见范围
            </Text>
          </View>
          {MOMENTS_VISIBILITY.map((opt, idx) => {
            const selected = opt.key === settings.momentsVisibility;
            return (
              <Pressable
                key={opt.key}
                onPress={() => {
                  haptic.selection();
                  updateSetting('momentsVisibility', opt.key);
                  setVisModalVisible(false);
                }}
                style={({ pressed }) => [
                  styles.pickerRow,
                  idx < MOMENTS_VISIBILITY.length - 1 && {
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
