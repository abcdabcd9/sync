import type { ChatSettingsParams } from '../../types/navigation';
import React, { useEffect, useState } from 'react';
import { Platform, Alert, Pressable, StyleSheet, Text, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQuery } from 'convex/react';

import { api } from '../../../convex/_generated/api';
import type { Id } from '../../../convex/_generated/dataModel';
import { convexClient } from '../../services/convex';
import { deleteAgoraConversation } from '../../services/agoraChat';
import { enqueueOutboxOp, useOutboxFriendMetaOverlay } from '../../services/offlineOutbox';
import { useAppTheme } from '../../context/ThemeContext';
import { useAuth } from '../../hooks/useAuth';
import { useHealthData } from '../../hooks/useHealthData';
import { haptic } from '../../constants/haptics';
import { useChatPrefs } from '../../hooks/chat/useChatPrefs';
import { getCachedFriendSync } from '../../hooks/chat/useChatList';
import { CHAT_BACKGROUNDS, labelOf } from '../../constants/settings';
import ChatAvatar from '../../components/chat/ChatAvatar';
import ChatSubPageFrame from '../../components/chat/ChatSubPageFrame';
import { chatColors, chatType } from '../../components/chat/chatDesign';
import FigmaSwitch from '../../components/ui/FigmaSwitch';
import SemanticIcon from '../../components/ui/SemanticIcon';
import { useSharedTypography } from '../../components/ui/sharedTypography';

/**
 * 单聊设置页（Figma `308:1395` / `338:3051`）：
 * 完整保留单边软删 RPC `delete_conversation`、免打扰/置顶偏好、背景切换、记录搜索、收藏与投诉入口。
 */
export default function ChatSettingsScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? chatColors.dark : chatColors.light;
  const font = useSharedTypography();
  const router = useRouter();
  const { user, isConvexAuthenticated } = useAuth()!;
  const health = useHealthData();
  const { targetId, targetName } = useLocalSearchParams<{
    [Key in keyof ChatSettingsParams]: ChatSettingsParams[Key];
  }>();

  const prefs = useChatPrefs(user);
  const liveFriends = useQuery(
    api.friends.listFriends,
    user && isConvexAuthenticated && targetId ? {} : 'skip',
  );
  const liveFriend = liveFriends?.find((f) => f.id === targetId) ?? null;
  const cachedFriend = getCachedFriendSync(user?.id, targetId);
  const metaOverlay = useOutboxFriendMetaOverlay(user?.id, targetId);

  const profileScopeKey = `${user?.id ?? 'guest'}::${targetId ?? ''}`;
  const [profileState, setProfileState] = useState<{
    scope: string;
    data: {
      id: string;
      nickname: string | null;
      username: string | null;
      sync_id: string | null;
      avatar_url: string | null;
    } | null;
  }>({ scope: profileScopeKey, data: null });
  const profile = profileState.scope === profileScopeKey ? profileState.data : null;

  useEffect(() => {
    let cancelled = false;
    if (!user?.id || !targetId || !convexClient || !convexClient.connectionState().isWebSocketConnected) {
      return () => { cancelled = true; };
    }
    const scopeSnap = profileScopeKey;
    (async () => {
      let timer: ReturnType<typeof setTimeout> | null = null;
      try {
        const rows = await Promise.race([
          convexClient.query(api.users.getProfilesByIds, {
            ids: [targetId as Id<'users'>],
          }),
          new Promise<never>((_, reject) => {
            timer = setTimeout(() => reject(new Error('PROFILE_QUERY_TIMEOUT')), 6000);
          }),
        ]);
        const hit = rows?.[0];
        if (!cancelled) {
          setProfileState({
            scope: scopeSnap,
            data: hit
              ? {
                  id: hit.id,
                  nickname: hit.nickname,
                  username: hit.username,
                  sync_id: hit.syncId,
                  avatar_url: hit.avatarUrl,
                }
              : null,
          });
        }
      } catch {
        if (!cancelled) setProfileState({ scope: scopeSnap, data: null });
      } finally {
        if (timer) clearTimeout(timer);
      }
    })();
    return () => { cancelled = true; };
  }, [user?.id, targetId, profileScopeKey]);

  const liveRemark =
    metaOverlay?.remark !== undefined
      ? metaOverlay.remark
      : (liveFriend?.remark || cachedFriend?.remark || '');
  const displayName =
    liveRemark ||
    profile?.nickname ||
    liveFriend?.nickname ||
    cachedFriend?.nickname ||
    profile?.username ||
    cachedFriend?.username ||
    targetName ||
    '好友';
  const displayId =
    profile?.sync_id ||
    liveFriend?.syncId ||
    cachedFriend?.sync_id ||
    profile?.username ||
    cachedFriend?.username ||
    '';
  const resolvedAvatarUrl =
    profile?.avatar_url ?? liveFriend?.avatarUrl ?? cachedFriend?.avatar_url ?? null;
  const isMutedEffective =
    metaOverlay?.isMuted !== undefined
      ? Boolean(metaOverlay.isMuted)
      : liveFriend
        ? Boolean(liveFriend.isMuted)
        : prefs.isMuted(targetId);
  const currentBgKey = prefs.getBackground(targetId);
  const currentBg = currentBgKey.startsWith('photo:')
    ? '自定义照片'
    : currentBgKey === 'mist'
      ? '雾蓝'
      : currentBgKey === 'warm'
        ? '暖米'
        : labelOf(CHAT_BACKGROUNDS, currentBgKey, '跟随主题');
  const isBoundPartner = Boolean(targetId && health?.partnerId === targetId);

  const handleOpenFriendSettings = () => {
    if (!targetId) return;
    haptic.light();
    router.push({
      pathname: '/chat/friend_settings',
      params: {
        id: targetId,
        nickname: profile?.nickname || liveFriend?.nickname || '',
        username: profile?.username || liveFriend?.username || '',
        sync_id: displayId,
        remark: liveRemark,
      },
    });
  };

  const handleOpenContactProfile = () => {
    if (!targetId) return;
    haptic.light();
    router.push({
      pathname: '/contact_profile',
      params: {
        id: targetId,
        nickname: profile?.nickname || liveFriend?.nickname || '',
        username: profile?.username || liveFriend?.username || '',
        sync_id: displayId,
        remark: liveRemark,
      },
    });
  };

  const handleClearHistory = () => {
    haptic.warning();
    Alert.alert(
      '清空聊天记录',
      `确定要清空与「${displayName}」的全部聊天记录吗？\n\n仅从你的设备上删除，对方仍可看到这些消息。此操作不可恢复。`,
      [
        { text: '取消', style: 'cancel' },
        {
          text: '清空',
          style: 'destructive',
          onPress: async () => {
            if (!user || !targetId) return;
            try {
              await deleteAgoraConversation(targetId, user.id);

              await AsyncStorage.multiRemove([
                `@chatMessages_${user.id}_${targetId}`,
                `@deletedMsgIds_${user.id}_${targetId}`,
              ]);
              prefs.clearChat(targetId);
              haptic.success();
              Alert.alert('已清空', '聊天记录已从你的设备删除，对方不受影响。');
            } catch (e) {
              haptic.error();
              Alert.alert('清空失败', (e as { message?: string } | null)?.message || '请稍后重试。');
            }
          },
        },
      ],
    );
  };

  return (
    <ChatSubPageFrame dark={isDark} title="聊天设置">
      {/* 联系人快捷卡 */}
      <Pressable
        onPress={handleOpenContactProfile}
        accessibilityRole="button"
        accessibilityLabel={`${displayName} 联系人详情`}
        style={({ pressed }) => [
          styles.profileCard,
          { backgroundColor: palette.cardBg },
          pressed && styles.pressed,
        ]}
      >
        <ChatAvatar
          seed={targetId || displayName}
          name={displayName}
          avatarUrl={resolvedAvatarUrl}
          size={48}
          radius={14}
          dark={isDark}
        />
        <View style={styles.profileTextCol}>
          <Text numberOfLines={1} style={[chatType.rowTitle, font('600'), { color: palette.primaryText }]}>
            {displayName}
          </Text>
          {displayId !== '' && (
            <Text numberOfLines={1} style={[chatType.rowSubtitle, font('400'), { color: palette.secondaryText }]}>
              Sync ID {displayId}
            </Text>
          )}
        </View>
        <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
      </Pressable>

      <Text style={[chatType.sectionTitle, font('700'), styles.sectionHeading, { color: palette.primaryText }]}>
        聊天管理
      </Text>
      <View style={[styles.groupCard, { backgroundColor: palette.cardBg }]}>
        <View style={[styles.row, { borderBottomColor: palette.rowSeparator }]}>
          <Text style={[chatType.rowTitle, font('400'), styles.rowLabel, { color: palette.primaryText }]}>
            置顶聊天
          </Text>
          <FigmaSwitch
            value={prefs.isPinned(targetId)}
            onValueChange={() => {
              haptic.light();
              prefs.togglePin(targetId);
            }}
            activeColor={palette.success}
            inactiveColor={isDark ? '#3a3b40' : '#e4e4e9'}
            accessibilityLabel="置顶聊天"
          />
        </View>

        <View style={[styles.row, { borderBottomColor: palette.rowSeparator }]}>
          <Text style={[chatType.rowTitle, font('400'), styles.rowLabel, { color: palette.primaryText }]}>
            消息免打扰
          </Text>
          <FigmaSwitch
            value={isMutedEffective}
            onValueChange={() => {
              haptic.light();
              const nextMuted = !isMutedEffective;
              if (prefs.isMuted(targetId) !== nextMuted) prefs.toggleMute(targetId);
              if (!targetId || !user?.id) return;
              enqueueOutboxOp(user.id, {
                kind: 'friend.updateMeta',
                payload: { friendId: targetId, isMuted: nextMuted },
              });
            }}
            activeColor={palette.success}
            inactiveColor={isDark ? '#3a3b40' : '#e4e4e9'}
            accessibilityLabel="消息免打扰"
          />
        </View>

        <Pressable
          onPress={() => {
            haptic.light();
            router.push({
              pathname: '/chat/chat_search',
              params: { targetId, targetName: displayName },
            });
          }}
          accessibilityRole="button"
          accessibilityLabel="搜索聊天记录"
          style={({ pressed }) => [
            styles.row,
            { borderBottomColor: palette.rowSeparator },
            pressed && styles.pressed,
          ]}
        >
          <Text style={[chatType.rowTitle, font('400'), { color: palette.primaryText }]}>搜索聊天记录</Text>
          <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
        </Pressable>

        <Pressable
          onPress={() => {
            haptic.light();
            router.push('/chat/favorites');
          }}
          accessibilityRole="button"
          accessibilityLabel="消息收藏"
          style={({ pressed }) => [
            styles.row,
            { borderBottomColor: palette.rowSeparator },
            pressed && styles.pressed,
          ]}
        >
          <Text style={[chatType.rowTitle, font('400'), { color: palette.primaryText }]}>消息收藏</Text>
          <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
        </Pressable>

        <Pressable
          onPress={() => {
            haptic.light();
            router.push({
              pathname: '/chat/chat_background',
              params: { targetId, targetName: displayName },
            });
          }}
          accessibilityRole="button"
          accessibilityLabel={`聊天背景，当前 ${currentBg}`}
          style={({ pressed }) => [styles.rowLast, pressed && styles.pressed]}
        >
          <Text style={[chatType.rowTitle, font('400'), { color: palette.primaryText }]}>聊天背景</Text>
          <View style={styles.trailing}>
            <Text style={[chatType.rowSubtitle, font('400'), { color: palette.secondaryText }]}>
              {currentBg}
            </Text>
            <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
          </View>
        </Pressable>
      </View>

      <Text style={[chatType.sectionTitle, font('700'), styles.sectionHeading, { color: palette.primaryText }]}>
        好友与记录
      </Text>
      <View style={[styles.groupCard, { backgroundColor: palette.cardBg }]}>
        <Pressable
          onPress={handleOpenFriendSettings}
          accessibilityRole="button"
          accessibilityLabel="朋友设置"
          style={({ pressed }) => [
            styles.row,
            { borderBottomColor: palette.rowSeparator },
            pressed && styles.pressed,
          ]}
        >
          <Text style={[chatType.rowTitle, font('400'), { color: palette.primaryText }]}>朋友设置</Text>
          <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
        </Pressable>

        <Pressable
          onPress={() => {
            haptic.light();
            router.push('/bind_partner');
          }}
          accessibilityRole="button"
          accessibilityLabel="搭子关系"
          style={({ pressed }) => [
            styles.row,
            { borderBottomColor: palette.rowSeparator },
            pressed && styles.pressed,
          ]}
        >
          <Text style={[chatType.rowTitle, font('400'), { color: palette.primaryText }]}>搭子关系</Text>
          <View style={styles.trailing}>
            <Text style={[chatType.rowSubtitle, font('400'), { color: palette.secondaryText }]}>
              {isBoundPartner ? '已绑定' : '未绑定'}
            </Text>
            <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
          </View>
        </Pressable>

        <Pressable
          onPress={() => {
            haptic.light();
            router.push({
              pathname: '/chat/complaint',
              params: { targetId, targetName: displayName, scope: 'chat' },
            });
          }}
          accessibilityRole="button"
          accessibilityLabel="投诉"
          style={({ pressed }) => [
            styles.row,
            { borderBottomColor: palette.rowSeparator },
            pressed && styles.pressed,
          ]}
        >
          <Text style={[chatType.rowTitle, font('400'), { color: palette.primaryText }]}>投诉</Text>
          <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
        </Pressable>

        <Pressable
          onPress={handleClearHistory}
          accessibilityRole="button"
          accessibilityLabel="清空聊天记录"
          style={({ pressed }) => [styles.rowLast, pressed && styles.pressed]}
        >
          <Text style={[chatType.rowTitle, font('500'), { color: palette.danger }]}>清空聊天记录</Text>
        </Pressable>
      </View>
    </ChatSubPageFrame>
  );
}

const styles = StyleSheet.create({
  profileCard: {
    borderRadius: 18,
    paddingHorizontal: 16,
    paddingVertical: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginBottom: 8,
  },
  profileTextCol: { flex: 1, minWidth: 0, gap: 3 },
  sectionHeading: {
    marginTop: 20,
    marginBottom: 10,
  },
  groupCard: {
    borderRadius: 18,
    paddingHorizontal: 16,
  },
  row: {
    height: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
    borderBottomWidth: 1,
  },
  rowLabel: {
    flex: 1,
  },
  rowLast: {
    height: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  trailing: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  pressed: Platform.OS === 'ios' ? { opacity: 0.68 } : {},
});
