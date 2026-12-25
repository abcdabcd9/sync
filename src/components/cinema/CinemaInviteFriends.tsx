import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Alert } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Crypto from 'expo-crypto';
import * as Haptics from 'expo-haptics';
import { useAuth } from '../../hooks/useAuth';
import { useOwnerKey } from '../../hooks/useOwnerKey';
import { sendPushNotification } from '../../services/pushService';
import { supabase } from '../../services/supabase';
import type { ChatMessage } from '../../types/chat';
import type { ProfilesRow } from '../../types/database';
import InviteFriendsContent, { type InviteFriendItem } from './InviteFriendsContent';

export interface CinemaInviteFriendsProps {
  roomId?: string;
  dark: boolean;
  fullscreen?: boolean;
  onClose: () => void;
}

type FriendProfile = Pick<ProfilesRow, 'id' | 'username' | 'nickname' | 'avatar_url'>;

function toInviteItem(profile: FriendProfile): InviteFriendItem {
  const displayName = profile.nickname?.trim() || profile.username?.trim() || 'Sync 好友';
  return {
    id: profile.id,
    name: displayName,
    initial: displayName.slice(0, 1).toUpperCase() || 'S',
    avatarUrl: profile.avatar_url ?? null,
    subtitle: 'Sync 好友',
  };
}

/**
 * 放映厅邀请好友业务容器（承接全部原有 friends / friend_requests / messages / pushService 契约与 owner 隔离）。
 */
export default function CinemaInviteFriends({
  roomId,
  dark,
  fullscreen = false,
  onClose,
}: CinemaInviteFriendsProps) {
  const { user } = useAuth()!;
  const { ownerKey, isOwnerKeyCurrent } = useOwnerKey();

  const [friends, setFriends] = useState<InviteFriendItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const [invitedIds, setInvitedIds] = useState<Set<string>>(() => new Set());
  const [sendingId, setSendingId] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const ownerSnapshot = ownerKey;
    const currentUserId = user?.id ?? null;

    (async () => {
      if (!currentUserId || !supabase) {
        if (!cancelled && isOwnerKeyCurrent(ownerSnapshot)) {
          setFriends([]);
          setLoading(false);
        }
        return;
      }
      setLoading(true);
      try {
        const ids = new Set<string>();
        const [{ data: fData }, { data: reqData }] = await Promise.all([
          supabase!
            .from('friends')
            .select('user_id, friend_id')
            .or(`user_id.eq.${currentUserId},friend_id.eq.${currentUserId}`),
          supabase!
            .from('friend_requests')
            .select('sender_id, receiver_id')
            .eq('status', 'accepted')
            .or(`sender_id.eq.${currentUserId},receiver_id.eq.${currentUserId}`),
        ]);
        if (fData) {
          for (const row of fData) {
            ids.add(row.user_id === currentUserId ? row.friend_id : row.user_id);
          }
        }
        if (reqData) {
          for (const row of reqData) {
            ids.add(row.sender_id === currentUserId ? row.receiver_id : row.sender_id);
          }
        }

        const uniqueIds = [...ids];
        if (uniqueIds.length === 0) {
          if (!cancelled && isOwnerKeyCurrent(ownerSnapshot)) {
            setFriends([]);
          }
          return;
        }

        const { data: profilesData } = await supabase!
          .from('profiles')
          .select('id, username, nickname, avatar_url')
          .in('id', uniqueIds);

        if (!cancelled && isOwnerKeyCurrent(ownerSnapshot)) {
          setFriends(((profilesData || []) as FriendProfile[]).map(toInviteItem));
        }
      } finally {
        if (!cancelled && isOwnerKeyCurrent(ownerSnapshot)) {
          setLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [user?.id, ownerKey, isOwnerKeyCurrent]);

  const filteredFriends = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return friends;
    return friends.filter((item) => item.name.toLowerCase().includes(keyword));
  }, [friends, query]);

  const handleInvite = useCallback(async (friend: InviteFriendItem) => {
    if (!user?.id || !supabase) return;
    const validRoomId = typeof roomId === 'string' ? roomId.trim() : '';
    if (!validRoomId) {
      Alert.alert('无法发送邀请', '当前放映厅房间尚未就绪，请稍后再试');
      return;
    }

    const ownerSnapshot = ownerKey;
    setSendingId(friend.id);
    try {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      const msgId = Crypto.randomUUID();
      const newMsg = {
        id: msgId,
        type: 'cinema_invite',
        subtype: null,
        text: validRoomId,
        mediaUrl: null,
        thumbnailUrl: null,
        duration: 0,
        isMe: true,
        timestamp: Date.now(),
      };

      const { error } = await supabase.from('messages').insert({
        id: msgId,
        user_id: user.id,
        receiver_id: friend.id,
        type: 'cinema_invite',
        text: validRoomId,
      });

      if (error) {
        console.error('发送影院卡片失败:', error);
        Alert.alert('发送失败', '请检查网络后重试');
        return;
      }

      if (!isOwnerKeyCurrent(ownerSnapshot)) return;

      // 保持与 useChatMessages 完全一致的本地缓存合并策略（单边删除黑名单 + 降序 + 300 条上限）
      const cacheKey = `@chatMessages_${user.id}_${friend.id}`;
      const delKey = `@deletedMsgIds_${user.id}_${friend.id}`;
      const [cached, deletedStr] = await Promise.all([
        AsyncStorage.getItem(cacheKey),
        AsyncStorage.getItem(delKey),
      ]);
      if (!isOwnerKeyCurrent(ownerSnapshot)) return;
      const msgs: ChatMessage[] = cached ? JSON.parse(cached) : [];
      const deletedIds: string[] = deletedStr ? JSON.parse(deletedStr) : [];
      const deletedSet = new Set(deletedIds);
      const merged = [newMsg, ...msgs]
        .filter((m) => !deletedSet.has(m.id))
        .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0))
        .slice(0, 300);
      await AsyncStorage.setItem(cacheKey, JSON.stringify(merged));

      sendPushNotification(friend.id, '', '邀请你加入同步放映室，快来！', {
        type: 'chat',
        targetId: user.id,
      });

      setInvitedIds((prev) => {
        const next = new Set(prev);
        next.add(friend.id);
        return next;
      });

      if (!fullscreen) {
        Alert.alert('邀请已发送', `邀请卡片已发送至与 ${friend.name} 的聊天界面`, [
          { text: '返回影院', onPress: onClose },
        ]);
      }
    } finally {
      if (isOwnerKeyCurrent(ownerSnapshot)) {
        setSendingId((curr) => (curr === friend.id ? null : curr));
      }
    }
  }, [user?.id, roomId, ownerKey, isOwnerKeyCurrent, fullscreen, onClose]);

  return (
    <InviteFriendsContent
      dark={dark}
      fullscreen={fullscreen}
      loading={loading}
      query={query}
      onQueryChange={setQuery}
      friends={filteredFriends}
      invitedIds={invitedIds}
      sendingId={sendingId}
      onInvite={handleInvite}
      onClose={onClose}
    />
  );
}
