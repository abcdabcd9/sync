import type { FriendPermissionParams } from '../../types/navigation';
import React, { useEffect, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useLocalSearchParams } from 'expo-router';
import { useQuery } from 'convex/react';

import { api } from '../../../convex/_generated/api';
import { enqueueOutboxOp, useOutboxFriendMetaOverlay } from '../../services/offlineOutbox';
import { getCachedFriendSync } from '../../hooks/chat/useChatList';
import { useAppTheme } from '../../context/ThemeContext';
import { useAuth } from '../../hooks/useAuth';
import { haptic } from '../../constants/haptics';
import ChatSubPageFrame from '../../components/chat/ChatSubPageFrame';
import { chatColors, chatType } from '../../components/chat/chatDesign';
import SemanticIcon from '../../components/ui/SemanticIcon';
import { useSharedTypography } from '../../components/ui/sharedTypography';

// params: id, nickname
// 朋友权限（L3 独立页，按当前账号 + 好友 ID 持久化到 AsyncStorage）
const PERMISSIONS = [
  {
    key: 'all',
    label: '聊天、动态、健康数据等',
    desc: '对方可以看到你的动态与已授权的健康状态',
  },
  {
    key: 'chat',
    label: '仅聊天',
    desc: '对方只能与你聊天，看不到动态与健康数据',
  },
] as const;

export default function FriendPermissionScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? chatColors.dark : chatColors.light;
  const font = useSharedTypography();
  const { user, isConvexAuthenticated } = useAuth()!;
  const { id, nickname } = useLocalSearchParams<Partial<FriendPermissionParams> & { id?: string }>();

  const storageKey = `@friend_permission_${user?.id || 'guest'}_${id || 'default'}`;
  const liveFriends = useQuery(api.friends.listFriends, user && isConvexAuthenticated && id ? {} : 'skip');
  const liveFriend = liveFriends?.find((f) => f.id === id) ?? null;
  const cachedMemFriend = getCachedFriendSync(user?.id, id);
  const metaOverlay = useOutboxFriendMetaOverlay(user?.id, id);
  const [localOverride, setLocalOverride] = useState<{ key: string; value: string } | null>(null);
  const [diskVal, setDiskVal] = useState<{ key: string; value: string } | null>(() => {
    if (cachedMemFriend && (cachedMemFriend.hideMyMoments !== undefined || cachedMemFriend.hideTheirMoments !== undefined)) {
      return {
        key: storageKey,
        value: cachedMemFriend.hideMyMoments || cachedMemFriend.hideTheirMoments ? 'chat' : 'all',
      };
    }
    return null;
  });

  useEffect(() => {
    let cancelled = false;
    AsyncStorage.getItem(storageKey)
      .then((val) => {
        if (!cancelled) {
          setDiskVal({ key: storageKey, value: val === 'chat' ? 'chat' : 'all' });
        }
      })
      .catch(() => {
        if (!cancelled) setDiskVal({ key: storageKey, value: 'all' });
      });
    return () => {
      cancelled = true;
    };
  }, [storageKey]);

  const outboxVal =
    metaOverlay &&
    (metaOverlay.hideMyMoments !== undefined || metaOverlay.hideTheirMoments !== undefined)
      ? metaOverlay.hideMyMoments || metaOverlay.hideTheirMoments
        ? 'chat'
        : 'all'
      : null;
  const cloudVal = liveFriend
    ? liveFriend.hideMyMoments || liveFriend.hideTheirMoments
      ? 'chat'
      : 'all'
    : null;
  const selected =
    outboxVal ??
    (localOverride && localOverride.key === storageKey ? localOverride.value : null) ??
    cloudVal ??
    (diskVal && diskVal.key === storageKey ? diskVal.value : 'all');

  const handlePick = (key: string) => {
    haptic.selection();
    setLocalOverride({ key: storageKey, value: key });
    AsyncStorage.setItem(storageKey, key).catch(() => {});
    if (user?.id && id) {
      const chatOnly = key === 'chat';
      enqueueOutboxOp(user.id, {
        kind: 'friend.updateMeta',
        payload: {
          friendId: id,
          hideMyMoments: chatOnly,
          hideTheirMoments: chatOnly,
        },
      });
    }
    haptic.success();
  };

  return (
    <ChatSubPageFrame dark={isDark} title="朋友权限">
      <Text style={[chatType.sectionTitle, font('700'), styles.sectionHeading, { color: palette.primaryText }]}>
        {nickname ? `对「${nickname}」的权限` : '权限范围'}
      </Text>
      <View style={[styles.groupCard, { backgroundColor: palette.cardBg }]}>
        {PERMISSIONS.map((opt, index) => {
          const active = opt.key === selected;
          const isLast = index === PERMISSIONS.length - 1;
          return (
            <Pressable
              key={opt.key}
              style={({ pressed }) => [
                styles.row,
                !isLast && { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: palette.rowSeparator },
                pressed && styles.pressed,
              ]}
              onPress={() => handlePick(opt.key)}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              accessibilityLabel={opt.label}
            >
              <View style={styles.textCol}>
                <Text style={[chatType.rowTitle, font('500'), { color: palette.primaryText }]}>
                  {opt.label}
                </Text>
                <Text style={[chatType.rowSubtitle, font('400'), { color: palette.secondaryText }]}>
                  {opt.desc}
                </Text>
              </View>
              {active ? <SemanticIcon name="check" size={18} color={palette.accent} /> : null}
            </Pressable>
          );
        })}
      </View>
      <Text style={[chatType.rowSubtitle, font('400'), styles.footerText, { color: palette.secondaryText }]}>
        修改权限已自动保存，不会通知对方。
      </Text>
    </ChatSubPageFrame>
  );
}

const styles = StyleSheet.create({
  sectionHeading: {
    marginTop: 4,
    marginBottom: 10,
  },
  groupCard: {
    borderRadius: 18,
    paddingHorizontal: 16,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 66,
    paddingVertical: 12,
    gap: 12,
  },
  textCol: { flex: 1, gap: 3 },
  footerText: {
    marginTop: 12,
    paddingHorizontal: 4,
    lineHeight: 19,
  },
  pressed: Platform.OS === 'ios' ? { opacity: 0.68 } : {},
});
