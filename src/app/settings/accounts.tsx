import type { KnownAccount } from '../../hooks/useAccountSwitcher';
import React, { useState } from 'react';
import { Platform, ActivityIndicator, Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import { useRouter } from 'expo-router';

import { useAppTheme } from '../../context/ThemeContext';
import { useAuth } from '../../hooks/useAuth';
import { useAccountSwitcher } from '../../hooks/useAccountSwitcher';
import { haptic } from '../../constants/haptics';
import SettingsPage, { Group, GroupTitle } from '../../components/settings/SettingsPage';
import SemanticIcon from '../../components/ui/SemanticIcon';
import { useSharedTypography } from '../../components/ui/sharedTypography';
import { getInitialChar, profileColors, profileType } from '../../components/profile/profileDesign';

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
  const { user, signOut } = useAuth()!;
  const { accounts, isLoading, forgetAccount } = useAccountSwitcher();

  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [mountedAt] = useState(() => Date.now());

  const handleSwitch = (account: KnownAccount) => {
    if (switchingId) return;
    if (account.id === user?.id) {
      haptic.light();
      Alert.alert('当前账号', '这已经是当前登录的账号了。');
      return;
    }

    haptic.medium();
    Alert.alert(
      '切换账号',
      `将退出当前账号，并切换到「${displayNameOf(account)}」。\n\n出于安全考虑，需要重新输入该账号的邮箱与密码。`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '继续切换',
          onPress: async () => {
            setSwitchingId(account.id);
            try {
              const { error } = await signOut();
              if (error) {
                haptic.error();
                Alert.alert(
                  '切换失败',
                  `未能安全退出当前账号（${error.code || 'UNKNOWN'}），已取消切换。\n请检查网络或设备安全存储后重试。`,
                );
                return;
              }
              haptic.success();
              router.replace('/auth');
            } catch (e) {
              console.warn('⚠️ 切换账号失败:', (e as { message?: string } | null)?.message ?? e);
              haptic.error();
              Alert.alert('切换失败', '退出当前账号时出错，请稍后重试。');
            } finally {
              setSwitchingId(null);
            }
          },
        },
      ],
    );
  };

  const handleForget = (account: KnownAccount) => {
    haptic.warning();
    Alert.alert(
      '从本机移除',
      `将从本机账号列表中移除「${displayNameOf(account)}」。\n\n这不会删除云端账号，你仍可以用邮箱密码重新登录。`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '移除',
          style: 'destructive',
          onPress: async () => {
            await forgetAccount(account.id);
            haptic.success();
          },
        },
      ],
    );
  };

  const handleAddAccount = () => {
    haptic.light();
    Alert.alert(
      '添加账号',
      '将退出当前账号并前往登录页，登录成功后新账号会自动加入本机列表。',
      [
        { text: '取消', style: 'cancel' },
        {
          text: '去登录',
          onPress: async () => {
            try {
              const { error } = await signOut();
              if (error) {
                Alert.alert(
                  '操作失败',
                  `未能安全退出当前账号（${error.code || 'UNKNOWN'}）。\n请检查网络或设备安全存储后重试。`,
                );
                return;
              }
              router.replace('/auth');
            } catch (e) {
              console.warn('⚠️ 前往登录失败:', (e as { message?: string } | null)?.message ?? e);
              Alert.alert('操作失败', '请稍后重试。');
            }
          },
        },
      ],
    );
  };

  return (
    <SettingsPage
      title="切换账号"
      footer="本机最多保留 5 个账号档案，仅保存昵称、ID 与脱敏邮箱，不保存明文邮箱、密码或登录凭证。移除档案不会删除云端账号。"
    >
      <GroupTitle style={styles.firstTitle}>本机账号</GroupTitle>

      {isLoading ? (
        <Group>
          <View style={styles.loadingRow}>
            <ActivityIndicator color={palette.accent} />
            <Text style={[profileType.body, font('400'), { color: palette.secondaryText }]}>
              正在读取本机账号…
            </Text>
          </View>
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
              登录过的账号会自动出现在这里，方便下次快速切换。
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
                    onPress={() => handleSwitch(account)}
                    accessibilityRole="button"
                    accessibilityLabel={`切换到 ${displayNameOf(account)}`}
                  >
                    <View
                      style={[
                        styles.avatar,
                        { backgroundColor: isCurrent ? palette.avatarBg : palette.pageBg },
                      ]}
                    >
                      {isBusy ? (
                        <ActivityIndicator color={palette.accent} size="small" />
                      ) : (
                        <Text
                          style={[
                            styles.avatarText,
                            font('700'),
                            { color: isCurrent ? palette.avatarText : palette.primaryText },
                          ]}
                        >
                          {getInitialChar(account.nickname || account.syncId || account.emailMasked, '?')}
                        </Text>
                      )}
                    </View>

                    <View style={styles.rowBody}>
                      <View style={styles.nameLine}>
                        <Text
                          style={[profileType.rowTitle, font('500'), styles.name, { color: palette.primaryText }]}
                          numberOfLines={1}
                        >
                          {account.nickname || account.syncId || '未命名账号'}
                        </Text>
                        {isCurrent ? (
                          <View style={[styles.badge, { backgroundColor: palette.accentSoft }]}>
                            <Text style={[styles.badgeText, font('600'), { color: palette.accent }]}>
                              当前
                            </Text>
                          </View>
                        ) : null}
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
              退出当前账号并前往登录页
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
    minHeight: 70,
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
  avatar: {
    width: 42,
    height: 42,
    borderRadius: 21,
    justifyContent: 'center',
    alignItems: 'center',
  },
  avatarText: { fontSize: 16 },
  badge: { paddingHorizontal: 7, paddingVertical: 2, borderRadius: 8 },
  badgeText: { fontSize: 11 },
  removeBtn: { padding: 8, marginLeft: 4 },
  loadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
    minHeight: 68,
    paddingHorizontal: 16,
  },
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
