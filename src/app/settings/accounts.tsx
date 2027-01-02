import type { KnownAccount } from '../../hooks/useAccountSwitcher';
import React, { useEffect, useState, useSyncExternalStore } from 'react';
import { Platform, ActivityIndicator, Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';

import { useAppTheme } from '../../context/ThemeContext';
import { useAuth } from '../../hooks/useAuth';
import { useAccountSwitcher } from '../../hooks/useAccountSwitcher';
import { convexDeploymentUrl } from '../../services/convex';
import { isRtcCallActive } from '../../services/agoraRtc';
import { useOutboxProfileOverlay } from '../../services/offlineOutbox';
import { clearRemotePushBoundForUser } from '../../hooks/usePushNotifications';
import {
  getVaultPresenceSnapshot,
  hasAccountSession,
  revokeAndRemoveAccountSession,
  subscribeAccountVault,
} from '../../services/accountSessionVault';
import {
  getSecondaryUnreadSnapshot,
  pauseSecondaryWatcher,
  subscribeSecondaryUnread,
} from '../../services/multiAccountWatcher';
import { haptic } from '../../constants/haptics';
import SettingsPage, { Group, GroupTitle } from '../../components/settings/SettingsPage';
import ChatAvatar from '../../components/chat/ChatAvatar';
import SemanticIcon from '../../components/ui/SemanticIcon';
import { SettingsGroupSkeleton } from '../../components/ui/SkeletonPresets';
import { useSharedTypography } from '../../components/ui/sharedTypography';
import { profileColors, profileType } from '../../components/profile/profileDesign';

function formatLastUsed(ts: number, now: number) {
  if (!ts) return '';
  const diff = Math.max(0, now - ts);
  const minute = 60 * 1000;
  const hour = 60 * minute;
  const day = 24 * hour;
  if (diff < minute) return '刚刚使用';
  if (diff < hour) return `${Math.floor(diff / minute)} 分钟前使用`;
  if (diff < day) return `${Math.floor(diff / hour)} 小时前使用`;
  if (diff < 30 * day) return `${Math.floor(diff / day)} 天前使用`;
  return '很久以前使用';
}

function displayNameOf(account: KnownAccount) {
  return account.nickname || account.syncId || account.emailMasked || '未命名账号';
}

export default function AccountsSettingsScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? profileColors.dark : profileColors.light;
  const font = useSharedTypography();
  const router = useRouter();
  const { user, switchAccount } = useAuth()!;
  const { accounts, isLoading, forgetAccount } = useAccountSwitcher();
  const pendingSelfProfile = useOutboxProfileOverlay(user?.id);

  const secondaryUnread = useSyncExternalStore(
    subscribeSecondaryUnread,
    getSecondaryUnreadSnapshot,
    getSecondaryUnreadSnapshot,
  );

  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [vaultStatus, setVaultStatus] = useState<Record<string, boolean>>(() =>
    getVaultPresenceSnapshot(),
  );
  const [mountedAt] = useState(() => Date.now());

  // 实时检查每个本机账号是否拥有有效的免密保险箱会话
  useEffect(() => {
    let cancelled = false;
    const checkAll = async () => {
      const entries = await Promise.all(
        accounts.map(async (acc) => [acc.id, await hasAccountSession(acc.id)] as const),
      );
      if (cancelled) return;
      const map: Record<string, boolean> = {};
      for (const [id, ok] of entries) map[id] = ok;
      setVaultStatus(map);
    };
    void checkAll();
    const unsub = subscribeAccountVault(() => {
      void checkAll();
    });
    return () => {
      cancelled = true;
      unsub();
    };
  }, [accounts]);

  const executeSwitch = async (account: KnownAccount) => {
    haptic.medium();
    setSwitchingId(account.id);
    try {
      const res = await switchAccount(account.id, { waitForOnlineMs: 3000 });
      if (res.ok) {
        haptic.success();
        if (router.canDismiss()) router.dismissAll();
        router.replace('/(tabs)');
        return;
      }

      if (res.error?.code === 'SESSION_EXPIRED') {
        haptic.warning();
        Alert.alert(
          '需要重新验证',
          `「${displayNameOf(account)}」的免密登录凭据尚未保存或已过期，请验证一次密码后即可恢复一键免密切换。`,
          [
            { text: '取消', style: 'cancel' },
            {
              text: '去验证',
              onPress: () => {
                router.push({
                  pathname: '/settings/add-account',
                  params: {
                    hintName: displayNameOf(account),
                    hintEmailMasked: account.emailMasked || '',
                  },
                });
              },
            },
          ],
        );
        return;
      }

      haptic.error();
      Alert.alert('切换失败', res.error?.message || '请检查网络后重试。');
    } catch {
      haptic.error();
      Alert.alert('切换失败', '切换账号时出错，请稍后重试。');
    } finally {
      setSwitchingId(null);
    }
  };

  const handleSwitch = async (account: KnownAccount) => {
    if (switchingId || removingId) return;
    if (account.id === user?.id) {
      haptic.light();
      return;
    }
    if (isRtcCallActive()) {
      haptic.warning();
      Alert.alert(
        '当前正在通话中',
        `切换到「${displayNameOf(account)}」将会挂断当前音视频通话，确定继续吗？`,
        [
          { text: '取消', style: 'cancel' },
          {
            text: '继续切换',
            style: 'destructive',
            onPress: () => {
              void executeSwitch(account);
            },
          },
        ],
      );
      return;
    }
    await executeSwitch(account);
  };

  const handleForget = (account: KnownAccount) => {
    if (switchingId || removingId) return;
    haptic.warning();
    Alert.alert(
      '从本机移除',
      `将从本机移除「${displayNameOf(account)}」并退出该账号在本机的免密会话。\n\n这不会删除云端账号，你仍可以用邮箱密码重新添加。`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '移除',
          style: 'destructive',
          onPress: async () => {
            setRemovingId(account.id);
            try {
              pauseSecondaryWatcher(account.id);
              clearRemotePushBoundForUser(account.id);
              await forgetAccount(account.id);
              await revokeAndRemoveAccountSession(account.id, convexDeploymentUrl);
              haptic.success();
            } finally {
              setRemovingId(null);
            }
          },
        },
      ],
    );
  };

  const handleAddAccount = () => {
    haptic.light();
    router.push('/settings/add-account');
  };

  return (
    <SettingsPage
      title="切换账号"
      footer="本机最多支持 5 个账号同时保持登录，会话凭据存于系统硬件加密保险箱（Keychain / Keystore），点击即可免密无缝切换；未激活账号收到新消息也会标注接收账号弹出提醒。"
    >
      <GroupTitle style={styles.firstTitle}>本机账号</GroupTitle>

      {isLoading ? (
        <Group>
          <SettingsGroupSkeleton
            rows={2}
            withAvatar
            dividerColor={palette.separator}
            dark={isDark}
          />
        </Group>
      ) : accounts.length === 0 ? (
        <Group>
          <View style={styles.emptyBox}>
            <SemanticIcon name="room" size={32} color={palette.mutedText} />
            <Text style={[profileType.rowTitle, font('600'), { color: palette.primaryText }]}>
              还没有其他账号
            </Text>
            <Text
              style={[
                profileType.caption,
                font('400'),
                styles.emptyDesc,
                { color: palette.secondaryText },
              ]}
            >
              添加多个账号后，可一键免密无缝切换并实时接收所有账号的消息提醒。
            </Text>
          </View>
        </Group>
      ) : (
        <Group>
          {accounts.map((account, index) => {
            const isCurrent = account.id === user?.id;
            const isBusy = switchingId === account.id;
            const isLast = index === accounts.length - 1;
            const lastUsed = formatLastUsed(account.lastUsedAt, mountedAt);
            const hasSession = isCurrent || Boolean(vaultStatus[account.id]);
            const unread = isCurrent ? 0 : (secondaryUnread[account.id] ?? 0);
            const effectiveNickname =
              (isCurrent && pendingSelfProfile?.nickname?.trim()) ||
              account.nickname ||
              account.syncId ||
              '未命名账号';
            const effectiveAvatarUrl =
              (isCurrent && pendingSelfProfile?.avatarLocalUri) || (account.avatarUrl ?? null);

            return (
              <View key={account.id} style={styles.rowWrap}>
                <View
                  style={[
                    styles.row,
                    !isLast && {
                      borderBottomWidth: 1,
                      borderBottomColor: palette.separator,
                    },
                  ]}
                >
                  <Pressable
                    style={({ pressed }) => [styles.rowMain, pressed && styles.pressed]}
                    onPress={() => {
                      void handleSwitch(account);
                    }}
                    disabled={switchingId !== null || removingId !== null}
                    accessibilityRole="button"
                    accessibilityLabel={`切换到 ${effectiveNickname}`}
                  >
                    <View style={styles.avatarWrap}>
                      {isBusy ? (
                        <View style={[styles.avatar, { backgroundColor: palette.pageBg }]}>
                          <ActivityIndicator color={palette.accent} size="small" />
                        </View>
                      ) : (
                        <ChatAvatar
                          seed={account.id}
                          cacheEntityId={account.id}
                          name={effectiveNickname}
                          avatarUrl={effectiveAvatarUrl}
                          size={44}
                          radius={14}
                          dark={isDark}
                        />
                      )}
                      {unread > 0 ? (
                        <View style={styles.unreadDot}>
                          <Text style={styles.unreadDotText}>
                            {unread > 99 ? '99+' : String(unread)}
                          </Text>
                        </View>
                      ) : null}
                    </View>

                    <View style={styles.rowBody}>
                      <View style={styles.nameLine}>
                        <Text
                          style={[profileType.rowTitle, font('500'), styles.name, { color: palette.primaryText }]}
                          numberOfLines={1}
                        >
                          {effectiveNickname}
                        </Text>
                        {isCurrent ? (
                          <View style={[styles.badge, { backgroundColor: palette.accentSoft }]}>
                            <Text style={[styles.badgeText, font('600'), { color: palette.accent }]}>
                              当前
                            </Text>
                          </View>
                        ) : hasSession ? (
                          <View style={[styles.badge, { backgroundColor: isDark ? 'rgba(48,209,88,0.16)' : 'rgba(52,199,89,0.14)' }]}>
                            <Text style={[styles.badgeText, font('600'), { color: isDark ? '#30D158' : '#248A3D' }]}>
                              免密切换
                            </Text>
                          </View>
                        ) : (
                          <View style={[styles.badge, { backgroundColor: palette.pageBg }]}>
                            <Text style={[styles.badgeText, font('500'), { color: palette.mutedText }]}>
                              需验证
                            </Text>
                          </View>
                        )}
                      </View>
                      <Text
                        style={[profileType.caption, font('400'), { color: palette.secondaryText }]}
                        numberOfLines={1}
                      >
                        {account.syncId ? `Sync ID: ${account.syncId}` : account.emailMasked || '—'}
                      </Text>
                      {lastUsed ? (
                        <Text style={[profileType.tileSubtitle, font('400'), { color: palette.mutedText }]}>
                          {lastUsed}
                        </Text>
                      ) : null}
                    </View>

                    {isCurrent ? (
                      <SemanticIcon name="check" size={18} color={palette.accent} />
                    ) : (
                      <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
                    )}
                  </Pressable>

                  {!isCurrent ? (
                    <Pressable
                      style={({ pressed }) => [styles.removeBtn, pressed && styles.pressed]}
                      onPress={() => handleForget(account)}
                      disabled={switchingId !== null || removingId !== null}
                      accessibilityRole="button"
                      accessibilityLabel={`从本机移除 ${displayNameOf(account)}`}
                    >
                      <SemanticIcon name="close" size={16} color={palette.mutedText} />
                    </Pressable>
                  ) : null}
                </View>
              </View>
            );
          })}
        </Group>
      )}

      <GroupTitle>添加</GroupTitle>
      <Group>
        <Pressable
          style={({ pressed }) => [styles.addRow, pressed && styles.pressed]}
          onPress={handleAddAccount}
          disabled={switchingId !== null}
          accessibilityRole="button"
          accessibilityLabel="添加账号"
        >
          <View style={[styles.avatar, { backgroundColor: palette.accentSoft }]}>
            <SemanticIcon name="add" size={20} color={palette.accent} />
          </View>
          <View style={styles.rowBody}>
            <Text style={[profileType.rowTitle, font('500'), { color: palette.accent }]}>
              添加账号
            </Text>
            <Text style={[profileType.caption, font('400'), { color: palette.secondaryText }]}>
              保留当前账号并添加新账号，支持免密秒切
            </Text>
          </View>
          <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
        </Pressable>
      </Group>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  firstTitle: { marginTop: 4 },
  rowWrap: { paddingHorizontal: 16 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    minHeight: 72,
  },
  rowMain: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    gap: 12,
  },
  rowBody: { flex: 1, gap: 2 },
  nameLine: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  name: { flexShrink: 1 },
  avatarWrap: {
    position: 'relative',
  },
  avatar: {
    width: 44,
    height: 44,
    borderRadius: 14,
    justifyContent: 'center',
    alignItems: 'center',
  },
  unreadDot: {
    position: 'absolute',
    top: -4,
    right: -4,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    paddingHorizontal: 5,
    backgroundColor: '#FF3B30',
    alignItems: 'center',
    justifyContent: 'center',
  },
  unreadDotText: {
    color: '#FFFFFF',
    fontSize: 10,
    fontWeight: '700',
  },
  badge: { paddingHorizontal: 7, paddingVertical: 2, borderRadius: 8 },
  badgeText: { fontSize: 11 },
  removeBtn: { padding: 8, marginLeft: 4 },
  emptyBox: { alignItems: 'center', paddingVertical: 32, paddingHorizontal: 24, gap: 8 },
  emptyDesc: { textAlign: 'center', lineHeight: 19 },
  addRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 12,
    gap: 12,
  },
  pressed: Platform.OS === 'ios' ? { opacity: 0.68 } : {},
});
