import type { ContactProfileParams } from '../types/navigation';
import React, { useEffect, useState } from 'react';
import { Platform, Pressable, StyleSheet, Text, View } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useQuery } from 'convex/react';

import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { useAppTheme } from '../context/ThemeContext';
import { useAuth } from '../hooks/useAuth';
import { useHealthData } from '../hooks/useHealthData';
import { getCachedFriendSync, patchCachedFriendSync } from '../hooks/chat/useChatList';
import { getChatMessagesMemory, upsertChatMessagesMemory, type LocalChatMessage } from '../hooks/chat/useChatMessages';
import { sendAgoraChatMessage } from '../services/agoraChat';
import { useOutboxFriendMetaOverlay } from '../services/offlineOutbox';
import { haptic } from '../constants/haptics';
import ChatAvatar from '../components/chat/ChatAvatar';
import ChatSubPageFrame from '../components/chat/ChatSubPageFrame';
import ChatCallOverlay, { type CallKind } from '../components/chat/ChatCallOverlay';
import ActionSheetModal from '../components/ui/ActionSheetModal';
import { chatColors, chatType } from '../components/chat/chatDesign';
import GlassSurface from '../components/ui/GlassSurface';
import SemanticIcon from '../components/ui/SemanticIcon';
import { useSharedTypography } from '../components/ui/sharedTypography';

/**
 * 联系人详情页（Figma `308:1339` / `338:3023`）：
 * 居中 96×96 方圆头像 + 26/700 姓名 + 两条 Liquid Glass 主操作胶囊（「发送消息」「语音 / 视频通话」）
 * + 分组圆角卡片（聊天设置、好友动态、搭子关系、朋友设置）。
 */
export default function ContactProfileScreen() {
  const { isDark } = useAppTheme();
  const palette = isDark ? chatColors.dark : chatColors.light;
  const font = useSharedTypography();
  const router = useRouter();
  const { user, isConvexAuthenticated } = useAuth()!;
  const health = useHealthData();

  const { id, nickname, sync_id, username, remark } =
    useLocalSearchParams<Partial<ContactProfileParams>>();

  const liveProfiles = useQuery(
    api.users.getProfilesByIds,
    user && isConvexAuthenticated && id ? { ids: [id as Id<'users'>] } : 'skip',
  );
  const liveFriends = useQuery(
    api.friends.listFriends,
    user && isConvexAuthenticated && id ? {} : 'skip',
  );
  const metaOverlay = useOutboxFriendMetaOverlay(user?.id, id);

  // 本地缓存兜底：第 0 帧直接同步命中内存好友镜像，离线或云端首帧尚未到达时零空白零闪烁
  const [cachedFriend, setCachedFriend] = useState<{
    id: string;
    nickname?: string | null;
    remark?: string | null;
    syncId?: string | null;
    sync_id?: string | null;
    username?: string | null;
    avatarUrl?: string | null;
    avatar_url?: string | null;
    bio?: string | null;
  } | null>(() => getCachedFriendSync(user?.id, id));

  useEffect(() => {
    let cancelled = false;
    if (!user?.id || !id) {
      queueMicrotask(() => setCachedFriend(null));
      return () => { cancelled = true; };
    }
    const syncHit = getCachedFriendSync(user.id, id);
    if (syncHit) {
      queueMicrotask(() => {
        if (!cancelled) setCachedFriend(syncHit);
      });
      return () => { cancelled = true; };
    }
    void AsyncStorage.getItem(`@friends_list_${user.id}`)
      .then((raw) => {
        if (cancelled) return;
        if (!raw) {
          setCachedFriend(null);
          return;
        }
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) {
          setCachedFriend(null);
          return;
        }
        const hit = parsed.find((f: { id?: string }) => String(f?.id) === String(id)) ?? null;
        if (!cancelled) setCachedFriend(hit);
      })
      .catch(() => {
        if (!cancelled) setCachedFriend(null);
      });
    return () => { cancelled = true; };
  }, [user?.id, id]);

  const matchedCachedFriend =
    cachedFriend && id && String(cachedFriend.id) === String(id) ? cachedFriend : null;
  const liveProfile = liveProfiles?.[0] ?? null;
  const liveFriendEntry = liveFriends?.find((f) => f.id === id) ?? null;

  // 云端资料到达时静默回写本地好友缓存，保证离线查看该联系人时 bio / cover / avatar 永远齐全
  useEffect(() => {
    if (!user?.id || !id || !liveProfile) return;
    patchCachedFriendSync(user.id, id, {
      nickname: liveProfile.nickname,
      username: liveProfile.username,
      sync_id: liveProfile.syncId,
      avatar_url: liveProfile.avatarUrl ?? null,
      cover_url: liveProfile.coverUrl ?? null,
      bio: liveProfile.bio ?? null,
    });
  }, [user?.id, id, liveProfile]);

  const liveRemark =
    metaOverlay?.remark !== undefined
      ? metaOverlay.remark
      : liveFriendEntry
        ? liveFriendEntry.remark || ''
        : matchedCachedFriend?.remark || remark || '';
  const liveNickname =
    liveProfile?.nickname ||
    liveFriendEntry?.nickname ||
    matchedCachedFriend?.nickname ||
    nickname ||
    username ||
    '';
  const displayName = liveRemark || liveNickname || '未知用户';
  const displayId =
    liveProfile?.syncId ||
    liveFriendEntry?.syncId ||
    matchedCachedFriend?.syncId ||
    matchedCachedFriend?.sync_id ||
    sync_id ||
    username ||
    '';
  const avatarUrl =
    liveProfile?.avatarUrl ??
    liveFriendEntry?.avatarUrl ??
    matchedCachedFriend?.avatarUrl ??
    matchedCachedFriend?.avatar_url ??
    null;
  const bioText =
    liveProfile?.bio?.trim() ||
    liveFriendEntry?.bio?.trim() ||
    matchedCachedFriend?.bio?.trim() ||
    '';
  const isBoundPartner = Boolean(id && health?.partnerId === id);
  const surfaceBorder = {
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: isDark ? 'rgba(255,255,255,0.12)' : 'rgba(0,0,0,0.06)',
  };

  const handleOpenFriendSettings = () => {
    if (!id) return;
    haptic.light();
    router.push({
      pathname: '/chat/friend_settings',
      params: {
        id,
        nickname: nickname || '',
        username: username || '',
        sync_id: displayId,
        remark: liveRemark,
      },
    });
  };

  const handleOpenChatSettings = () => {
    if (!id) return;
    haptic.light();
    router.push({
      pathname: '/chat/chat_settings',
      params: { targetId: id, targetName: displayName },
    });
  };

  const handleSendMessage = () => {
    if (!id) return;
    haptic.medium();
    router.push({ pathname: '/chat_room', params: { targetId: id, targetName: displayName } });
  };

  const [callPickerVisible, setCallPickerVisible] = useState(false);
  const [callState, setCallState] = useState<{ visible: boolean; kind: CallKind }>({
    visible: false,
    kind: 'audio',
  });

  const handleCall = () => {
    haptic.light();
    setCallPickerVisible(true);
  };

  const launchCall = (kind: CallKind) => {
    setCallPickerVisible(false);
    setCallState({ visible: true, kind });
  };

  const handleOpenMoments = () => {
    if (!id) return;
    haptic.light();
    router.push({ pathname: '/chat/moments', params: { id, nickname: displayName } });
  };

  const handleOpenPartner = () => {
    haptic.light();
    router.push('/bind_partner');
  };

  return (
    <>
    <ChatSubPageFrame
      dark={isDark}
      rightSlot={
        <Pressable
          onPress={handleOpenFriendSettings}
          accessibilityRole="button"
          accessibilityLabel="朋友设置"
          style={({ pressed }) => [pressed && styles.pressed]}
        >
          <GlassSurface dark={isDark} radius={22} style={styles.circleBtn}>
            <SemanticIcon name="ellipsis" size={20} color={palette.primaryText} />
          </GlassSurface>
        </Pressable>
      }
    >
      <View>
      <View style={styles.profileHeader}>
        <ChatAvatar
          seed={id || displayName}
          cacheEntityId={id ?? null}
          name={displayName}
          avatarUrl={avatarUrl}
          size={96}
          radius={24}
          dark={isDark}
        />
        <Text
          numberOfLines={1}
          style={[styles.nameText, font('700'), { color: palette.primaryText }]}
        >
          {displayName}
        </Text>
        {displayId !== '' && (
          <Text style={[chatType.rowSubtitle, font('400'), { color: palette.secondaryText }]}>
            Sync ID {displayId}
          </Text>
        )}
        {liveRemark && liveNickname ? (
          <Text style={[chatType.timestamp, font('400'), { color: palette.mutedText }]}>
            原昵称 {liveNickname}
          </Text>
        ) : null}
        {bioText !== '' && (
          <Text
            numberOfLines={2}
            style={[chatType.timestamp, font('400'), { color: palette.secondaryText, textAlign: 'center', marginTop: 2 }]}
          >
            {bioText}
          </Text>
        )}
      </View>

      <View style={styles.actionStack}>
        <Pressable
          onPress={handleSendMessage}
          accessibilityRole="button"
          accessibilityLabel="发送消息"
          style={({ pressed }) => [pressed && styles.pressed]}
        >
          <GlassSurface dark={isDark} radius={22} style={[styles.actionPill, surfaceBorder]}>
            <Text style={[styles.actionPillText, font('500'), { color: palette.accent }]}>
              发送消息
            </Text>
          </GlassSurface>
        </Pressable>

        <Pressable
          onPress={handleCall}
          accessibilityRole="button"
          accessibilityLabel="语音或视频通话"
          style={({ pressed }) => [pressed && styles.pressed]}
        >
          <GlassSurface dark={isDark} radius={22} style={[styles.actionPill, surfaceBorder]}>
            <Text style={[styles.actionPillText, font('500'), { color: palette.accent }]}>
              语音 / 视频通话
            </Text>
          </GlassSurface>
        </Pressable>
      </View>

      <View style={[styles.card, surfaceBorder, { backgroundColor: palette.cardBg }]}>
        <Pressable
          onPress={handleOpenChatSettings}
          accessibilityRole="button"
          accessibilityLabel="聊天设置"
          style={({ pressed }) => [
            styles.row,
            { borderBottomColor: palette.rowSeparator },
            pressed && styles.pressed,
          ]}
        >
          <Text style={[chatType.rowTitle, font('400'), { color: palette.primaryText }]}>聊天设置</Text>
          <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
        </Pressable>

        <Pressable
          onPress={handleOpenPartner}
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
          onPress={handleOpenMoments}
          accessibilityRole="button"
          accessibilityLabel="好友动态"
          style={({ pressed }) => [
            styles.row,
            { borderBottomColor: palette.rowSeparator },
            pressed && styles.pressed,
          ]}
        >
          <Text style={[chatType.rowTitle, font('400'), { color: palette.primaryText }]}>好友动态</Text>
          <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
        </Pressable>

        <Pressable
          onPress={handleOpenFriendSettings}
          accessibilityRole="button"
          accessibilityLabel="朋友设置与删除好友"
          style={({ pressed }) => [styles.rowLast, pressed && styles.pressed]}
        >
          <Text style={[chatType.rowTitle, font('400'), { color: palette.primaryText }]}>朋友设置</Text>
          <SemanticIcon name="chevronRight" size={13} color={palette.mutedText} />
        </Pressable>
      </View>
      </View>
      <ActionSheetModal
        visible={callPickerVisible}
        title={`呼叫「${displayName}」`}
        onClose={() => setCallPickerVisible(false)}
        actions={[
          { label: '语音通话', tone: 'accent', onPress: () => launchCall('audio') },
          { label: '视频通话', tone: 'accent', onPress: () => launchCall('video') },
        ]}
      />
    </ChatSubPageFrame>

      <ChatCallOverlay
        visible={callState.visible}
        initialKind={callState.kind}
        peerId={id}
        peerName={displayName}
        peerAvatarUrl={avatarUrl}
        onHangup={(summary) => {
          setCallState((prev) => ({ ...prev, visible: false }));
          if (!user?.id || !id) return;
          const uid = user.id;
          const peer = String(id);
          const kindLabel = summary.kind === 'video' ? '视频通话' : '语音通话';
          const label =
            summary.outcome === 'completed' && summary.durationSec > 0
              ? `${kindLabel} ${String(Math.floor(summary.durationSec / 60)).padStart(2, '0')}:${String(summary.durationSec % 60).padStart(2, '0')}`
              : summary.outcome === 'no_answer'
                ? `${kindLabel} 对方未接听`
                : summary.outcome === 'declined'
                  ? `已拒绝${kindLabel}`
                  : `${kindLabel}已取消`;
          const localId = `call_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
          const ts = Date.now();
          const persistLocalCallMsg = async (msg: LocalChatMessage) => {
            const storageKey = `@chatMessages_${uid}_${peer}`;
            try {
              const base =
                getChatMessagesMemory(uid, peer) ??
                (() => null)();
              let list: LocalChatMessage[] = base ? [...base] : [];
              if (!base) {
                const raw = await AsyncStorage.getItem(storageKey);
                if (raw) {
                  const parsed = JSON.parse(raw);
                  if (Array.isArray(parsed)) list = parsed as LocalChatMessage[];
                }
              }
              const idx = list.findIndex((m) => m.id === msg.id || m.id === localId);
              if (idx >= 0) list[idx] = msg;
              else list = [msg, ...list];
              upsertChatMessagesMemory(uid, peer, list);
              await AsyncStorage.setItem(storageKey, JSON.stringify(list));
            } catch {}
          };
          const optimisticMsg: LocalChatMessage = {
            id: localId,
            text: label,
            isMe: true,
            type: 'action',
            duration: summary.durationSec,
            timestamp: ts,
            isRead: false,
            status: 'sending',
          };
          void persistLocalCallMsg(optimisticMsg).then(async () => {
            try {
              const res = await sendAgoraChatMessage(uid, peer, {
                type: 'action',
                text: label,
                duration: summary.durationSec,
                clientMsgId: localId,
              });
              await persistLocalCallMsg({
                ...optimisticMsg,
                id: res?.msgId || localId,
                status: 'sent',
              });
            } catch {
              await persistLocalCallMsg({
                ...optimisticMsg,
                status: 'failed',
              });
            }
          });
        }}
      />
    </>
  );
}

const styles = StyleSheet.create({
  circleBtn: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  profileHeader: {
    alignItems: 'center',
    paddingTop: 18,
    paddingBottom: 24,
    gap: 8,
  },
  nameText: {
    fontSize: 26,
    lineHeight: 33,
    marginTop: 6,
    textAlign: 'center',
  },
  actionStack: {
    gap: 10,
    marginBottom: 24,
  },
  actionPill: {
    height: 46,
    alignItems: 'center',
    justifyContent: 'center',
  },
  actionPillText: {
    fontSize: 16,
    lineHeight: 21,
  },
  card: {
    borderRadius: 18,
    paddingHorizontal: 16,
  },
  row: {
    height: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    borderBottomWidth: StyleSheet.hairlineWidth,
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
  sheetBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.35)',
    justifyContent: 'flex-end',
    padding: 16,
    paddingBottom: 32,
  },
  sheetCard: {
    overflow: 'hidden',
    paddingHorizontal: 16,
  },
  sheetRow: {
    height: 54,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sheetRowText: {
    fontSize: 17,
  },
});
