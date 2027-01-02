import React, { useCallback, useEffect, useState } from 'react';
import { Platform, Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Image } from 'expo-image';
import { useAppTheme } from '../../context/ThemeContext';
import { useAuth } from '../../hooks/useAuth';
import { clearMediaCacheForOwner, getMediaCacheSize } from '../../services/mediaCache';
import { getAvatarCacheSize } from '../../services/avatarDiskCache';
import { clearSignedUrlCache } from '../../hooks/chat/useSignedMediaUrl';
import { clearColdStartHydrationForUser } from '../../services/coldStartHydration';
import { clearVoiceTranscriptsMemoryForUser } from '../../services/voiceTranscribe';
import { haptic } from '../../constants/haptics';
import SettingsPage, { Group, GroupTitle } from '../../components/settings/SettingsPage';
import Skeleton from '../../components/ui/Skeleton';
import { useSharedTypography } from '../../components/ui/sharedTypography';
import { profileColors, profileType } from '../../components/profile/profileDesign';

interface StorageCategory {
  key: string;
  label: string;
  match: (key: string) => boolean;
}

interface StorageRow {
  key: string;
  label: string;
  bytes: number;
  count: number;
}

let lastStorageSnapshot: { rows: StorageRow[]; total: number } | null = null;

const PRESERVED_SYSTEM_KEYS = new Set([
  '@app_known_accounts',
  '@sync_device_id',
  '@app_theme_mode',
  '@app_settings',
]);

const CATEGORIES: StorageCategory[] = [
  {
    key: 'health',
    label: '健康与打卡数据',
    match: (k) =>
      k.startsWith('@water') ||
      k.startsWith('@meals') ||
      k.startsWith('@maxWater') ||
      k.startsWith('@motto') ||
      k.startsWith('@mealGuides') ||
      k.startsWith('@streak') ||
      k.startsWith('@lastCheckIn') ||
      k.startsWith('@lastActive') ||
      k.startsWith('@sync_health_v2_') ||
      k.startsWith('@health_v2_') ||
      k.startsWith('@partner_health_'),
  },
  { key: 'theme', label: '外观与主题', match: (k) => k === '@app_theme_mode' },
  { key: 'settings', label: '应用设置', match: (k) => k === '@app_settings' },
  { key: 'other', label: '其他缓存', match: () => true },
];

function formatBytes(bytes: number) {
  if (!bytes || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let value = bytes;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i += 1;
  }
  return `${value.toFixed(value >= 100 || i === 0 ? 0 : 1)} ${units[i]}`;
}

function byteLength(str: string | null) {
  if (!str) return 0;
  let bytes = 0;
  for (let i = 0; i < str.length; i += 1) {
    const code = str.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else bytes += 3;
  }
  return bytes;
}

export default function StorageSettingsScreen() {
  const { isDark } = useAppTheme();
  const { user } = useAuth()!;
  const palette = isDark ? profileColors.dark : profileColors.light;
  const font = useSharedTypography();
  const [loading, setLoading] = useState(() => lastStorageSnapshot === null);
  const [rows, setRows] = useState<StorageRow[]>(() => lastStorageSnapshot?.rows ?? []);
  const [total, setTotal] = useState(() => lastStorageSnapshot?.total ?? 0);

  const measure = useCallback(async () => {
    try {
      const [keys, mediaMeasure, avatarBytes] = await Promise.all([
        AsyncStorage.getAllKeys(),
        getMediaCacheSize().catch(() => ({ totalBytes: 0, fileCount: 0 })),
        getAvatarCacheSize().catch(() => 0),
      ]);
      const buckets: StorageRow[] = CATEGORIES.map((c) => ({
        key: c.key,
        label: c.label,
        bytes: 0,
        count: 0,
      }));
      let sum = 0;

      if (keys && keys.length > 0) {
        const pairs = await AsyncStorage.multiGet(keys);
        pairs.forEach(([key, value]) => {
          const size = byteLength(key) + byteLength(value);
          sum += size;
          const catIdx = CATEGORIES.findIndex((b) => b.match(key));
          const bucket = catIdx >= 0 ? buckets[catIdx] : undefined;
          if (bucket) {
            bucket.bytes += size;
            bucket.count += 1;
          }
        });
      }

      if (mediaMeasure.totalBytes > 0 || mediaMeasure.fileCount > 0) {
        buckets.unshift({
          key: 'chat_media_disk',
          label: '聊天图片与音视频缓存',
          bytes: mediaMeasure.totalBytes,
          count: mediaMeasure.fileCount,
        });
        sum += mediaMeasure.totalBytes;
      }

      if (avatarBytes > 0) {
        buckets.splice(mediaMeasure.totalBytes > 0 ? 1 : 0, 0, {
          key: 'avatar_disk',
          label: '头像与封面持久化缓存',
          bytes: avatarBytes,
          count: 1,
        });
        sum += avatarBytes;
      }

      lastStorageSnapshot = { rows: buckets, total: sum };
      setRows(buckets);
      setTotal(sum);
    } catch (e) {
      console.warn('⚠️ 统计存储占用失败:', (e as { message?: unknown } | null)?.message ?? e);
      setRows(CATEGORIES.map((c) => ({ key: c.key, label: c.label, bytes: 0, count: 0 })));
      setTotal(0);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      await measure();
      if (cancelled) return;
    })();
    return () => {
      cancelled = true;
    };
  }, [measure]);

  const handleClear = () => {
    haptic.warning();
    Alert.alert(
      '清除本地缓存',
      '将清除当前账号可重建的本地缓存与离线媒体文件（保留账号切换列表、设备标识及未上传的健康打卡队列），云端数据不受影响。',
      [
        { text: '取消', style: 'cancel' },
        {
          text: '清除',
          style: 'destructive',
          onPress: async () => {
            try {
              setLoading(true);
              const uid = user?.id ?? null;
              const allKeys = await AsyncStorage.getAllKeys();
              // 仅清理明确可重建的缓存键，绝不误删本地收藏、聊天偏好、浏览器书签/历史、私密空间、离线队列或其他账号数据
              const removable = allKeys.filter((k) => {
                if (PRESERVED_SYSTEM_KEYS.has(k)) return false;
                if (k.startsWith('@sync_health_pending_') || k.startsWith('@sync_offline_outbox_')) {
                  return false;
                }
                if (uid) {
                  return (
                    k.startsWith(`@chatMessages_${uid}_`) ||
                    k.startsWith(`@deletedMsgIds_${uid}_`) ||
                    k.startsWith(`@sync_voice_transcripts_v1_${uid}_`) ||
                    k === `@signed_url_cache_v1_${uid}` ||
                    k.startsWith(`@friend_moments_v1_${uid}_`) ||
                    k === `@home_partner_card_v2_${uid}` ||
                    k === `@partner_page_data_${uid}` ||
                    k === `@user_profile_cache_v2_${uid}` ||
                    k === `@friends_list_${uid}` ||
                    k === `@chatList_${uid}` ||
                    k === `@sync_moments_remote_v1_${uid}` ||
                    k === `@sync_private_cloud_notes_v1_${uid}` ||
                    k.startsWith(`@partner_health_v2_${uid}_`) ||
                    k.startsWith(`@partner_health_detail_v1_${uid}_`) ||
                    k.startsWith(`@partner_health_auth_v1_${uid}_`) ||
                    k.startsWith('@cinema_web_media_')
                  );
                }
                return k.startsWith('@cinema_web_media_');
              });
              if (removable.length > 0) {
                await AsyncStorage.multiRemove(removable);
              }
              await clearMediaCacheForOwner(uid);
              clearSignedUrlCache(uid);
              clearVoiceTranscriptsMemoryForUser(uid);
              clearColdStartHydrationForUser(uid);
              await Image.clearDiskCache().catch(() => {});
              haptic.success();
              await measure();
              Alert.alert('已清除', '本地可重建缓存已清理，收藏、书签、偏好、待同步队列与其他账号数据均已保留。');
            } catch {
              setLoading(false);
              haptic.error();
              Alert.alert('清除失败', '请稍后重试。');
            }
          },
        },
      ],
    );
  };

  return (
    <SettingsPage
      title="存储空间"
      footer="已包含本机数据缓存、聊天离线媒体与头像持久化缓存，清除后不会影响云端数据。"
    >
      <GroupTitle style={styles.firstTitle}>占用概览</GroupTitle>
      <Group>
        <View style={styles.totalRow}>
          <Text style={[profileType.rowTitle, font('400'), { color: palette.primaryText }]}>
            本地缓存总计
          </Text>
          {loading ? (
            <Skeleton width={76} height={18} radius={7} dark={isDark} />
          ) : (
            <Text style={[styles.totalValue, font('700'), { color: palette.accent }]}>
              {formatBytes(total)}
            </Text>
          )}
        </View>
      </Group>

      <GroupTitle>分类明细</GroupTitle>
      <Group>
        {rows.map((row, index) => (
          <View key={row.key} style={styles.rowWrap}>
            <View
              style={[
                styles.row,
                index < rows.length - 1 && {
                  borderBottomWidth: 1,
                  borderBottomColor: palette.separator,
                },
              ]}
            >
              <View style={styles.rowLeft}>
                <Text style={[profileType.rowTitle, font('400'), { color: palette.primaryText }]}>
                  {row.label}
                </Text>
                <Text
                  style={[
                    profileType.tileSubtitle,
                    font('400'),
                    styles.rowCount,
                    { color: palette.secondaryText },
                  ]}
                >
                  {row.count} 项
                </Text>
              </View>
              <Text style={[profileType.rowValue, font('400'), { color: palette.secondaryText }]}>
                {formatBytes(row.bytes)}
              </Text>
            </View>
          </View>
        ))}
      </Group>

      <GroupTitle>清理</GroupTitle>
      <Group>
        <Pressable
          style={({ pressed }) => [styles.clearRow, pressed && styles.pressed]}
          onPress={handleClear}
          accessibilityRole="button"
          accessibilityLabel="清除本地缓存"
        >
          <Text style={[profileType.rowTitle, font('500'), { color: palette.danger }]}>
            清除本地缓存
          </Text>
        </Pressable>
      </Group>
    </SettingsPage>
  );
}

const styles = StyleSheet.create({
  firstTitle: { marginTop: 4 },
  totalRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 60,
    paddingHorizontal: 16,
  },
  totalValue: { fontSize: 20, letterSpacing: -0.3 },
  rowWrap: { paddingHorizontal: 16 },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 58,
    paddingVertical: 10,
    gap: 12,
  },
  rowLeft: { flex: 1 },
  rowCount: { marginTop: 2 },
  clearRow: {
    minHeight: 56,
    paddingHorizontal: 16,
    justifyContent: 'center',
    alignItems: 'center',
  },
  pressed: Platform.OS === 'ios' ? { opacity: 0.68 } : {},
});
