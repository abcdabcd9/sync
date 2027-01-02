import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Alert } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { useQuery } from 'convex/react';
import { api } from '../../../convex/_generated/api';
import { useAuth } from '../../hooks/useAuth';
import { useCinema } from '../../hooks/useCinema';
import { getCachedFriendsListSync } from '../../hooks/chat/useChatList';
import { useOutboxAllFriendMetaOverlay } from '../../services/offlineOutbox';
import { getCachedWebPoster, getCachedWebTitle } from '../../services/cinema/webPosterResolver';
import { sendAgoraChatMessage } from '../../services/agoraChat';
import { sendPushNotification } from '../../services/pushService';
import InviteFriendsContent, { type InviteFriendItem } from './InviteFriendsContent';

export interface CinemaInviteFriendsProps {
  roomId?: string;
  dark: boolean;
  fullscreen?: boolean;
  onClose: () => void;
}

/**
 * 放映厅邀请好友业务容器（Convex 好友列表 + 推送与房间号复制；Phase 4 将同步发出 Agora 互动邀请卡片）。
 */
export default function CinemaInviteFriends({
  roomId,
  dark,
  fullscreen = false,
  onClose,
}: CinemaInviteFriendsProps) {
  const { user, isConvexAuthenticated } = useAuth()!;
  const cinema = useCinema();
  const convexFriends = useQuery(api.friends.listFriends, user && isConvexAuthenticated ? {} : 'skip');
  const friendMetaOverlays = useOutboxAllFriendMetaOverlay(user?.id);

  const [query, setQuery] = useState('');
  const [invitedIds, setInvitedIds] = useState<Set<string>>(() => new Set());
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [cachedFriendsState, setCachedFriendsState] = useState<{
    ownerId: string;
    items: InviteFriendItem[];
  } | null>(() => {
    const uid = user?.id;
    const mem = uid ? getCachedFriendsListSync(uid) : null;
    if (!uid || !mem) return null;
    return {
      ownerId: uid,
      items: mem.map((f) => {
        const displayName = f.remark?.trim() || f.nickname?.trim() || f.username?.trim() || 'Sync 好友';
        return {
          id: f.id,
          name: displayName,
          initial: displayName.slice(0, 1).toUpperCase() || 'S',
          avatarUrl: f.avatar_url ?? null,
          subtitle: f.sync_id ? `Sync ID: ${f.sync_id}` : '',
        };
      }),
    };
  });

  const prevScopeRef = useRef(`${user?.id ?? ''}::${roomId ?? ''}`);
  useEffect(() => {
    const nextScope = `${user?.id ?? ''}::${roomId ?? ''}`;
    if (prevScopeRef.current === nextScope) return;
    prevScopeRef.current = nextScope;
    queueMicrotask(() => {
      setQuery('');
      setInvitedIds(new Set());
      setSendingId(null);
    });
  }, [user?.id, roomId]);

  useEffect(() => {
    const uid = user?.id;
    if (!uid) return undefined;
    let cancelled = false;
    AsyncStorage.getItem(`@friends_list_${uid}`)
      .then((raw) => {
        if (cancelled) return;
        if (!raw) {
          setCachedFriendsState({ ownerId: uid, items: [] });
          return;
        }
        const parsed = JSON.parse(raw) as {
          id?: string;
          remark?: string | null;
          nickname?: string | null;
          username?: string | null;
          avatar_url?: string | null;
          sync_id?: string | null;
        }[];
        if (Array.isArray(parsed)) {
          setCachedFriendsState({
            ownerId: uid,
            items: parsed
              .filter((f): f is typeof f & { id: string } => Boolean(f?.id))
              .map((f) => {
                const displayName =
                  f.remark?.trim() || f.nickname?.trim() || f.username?.trim() || 'Sync 好友';
                return {
                  id: f.id,
                  name: displayName,
                  initial: displayName.slice(0, 1).toUpperCase() || 'S',
                  avatarUrl: f.avatar_url ?? null,
                  subtitle: f.sync_id ? `Sync ID: ${f.sync_id}` : '',
                };
              }),
          });
        }
      })
      .catch(() => {
        if (!cancelled) setCachedFriendsState({ ownerId: uid, items: [] });
      });
    return () => {
      cancelled = true;
    };
  }, [user?.id]);

  const activeCached =
    user?.id && cachedFriendsState?.ownerId === user.id ? cachedFriendsState.items : null;
  const loading = Boolean(user) && convexFriends === undefined && activeCached === null;

  const friends = useMemo<InviteFriendItem[]>(() => {
    if (convexFriends) {
      return convexFriends.map((f) => {
        const overlay = friendMetaOverlays[f.id];
        const effectiveRemark = overlay?.remark !== undefined ? overlay.remark : f.remark;
        const displayName =
          effectiveRemark?.trim() || f.nickname?.trim() || f.username?.trim() || 'Sync 好友';
        return {
          id: f.id,
          name: displayName,
          initial: displayName.slice(0, 1).toUpperCase() || 'S',
          avatarUrl: f.avatarUrl ?? null,
          subtitle: `Sync ID: ${f.syncId}`,
        };
      });
    }
    return (activeCached ?? []).map((item) => {
      const overlay = friendMetaOverlays[item.id];
      if (!overlay?.remark?.trim()) return item;
      const name = overlay.remark.trim();
      return { ...item, name, initial: name.slice(0, 1).toUpperCase() || 'S' };
    });
  }, [convexFriends, activeCached, friendMetaOverlays]);

  const filteredFriends = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return friends;
    return friends.filter((item) => item.name.toLowerCase().includes(keyword));
  }, [friends, query]);

  const handleInvite = useCallback(async (friend: InviteFriendItem) => {
    if (!user?.id) return;
    const validRoomId = typeof roomId === 'string' ? roomId.trim() : '';
    if (!validRoomId) {
      Alert.alert('无法发送邀请', '当前放映厅房间尚未就绪，请稍后再试');
      return;
    }

    setSendingId(friend.id);
    try {
      // 从内存同步读取当前播放影片的片名、集数与封面海报（0 额外加载耗时，不触碰播放引擎）
      const activePageUrl = cinema?.episodePageUrl || cinema?.mediaPageUrl || '';
      const rawTitle = (cinema?.customTitle || getCachedWebTitle(activePageUrl) || '').trim();
      const movieTitle = rawTitle && !/^https?:\/\//i.test(rawTitle) ? rawTitle.slice(0, 60) : '';
      const episodeLabel = (cinema?.currentEpisodeLabel || '').trim().slice(0, 32);
      const rawPoster = getCachedWebPoster(activePageUrl).trim();
      const posterUrl = /^https?:\/\//i.test(rawPoster) ? rawPoster : null;
      const inviteMetaJson =
        movieTitle || episodeLabel
          ? JSON.stringify({
              ...(movieTitle ? { title: movieTitle } : {}),
              ...(episodeLabel ? { episode: episodeLabel } : {}),
            })
          : null;

      const res = await sendAgoraChatMessage(user.id, friend.id, {
        type: 'cinema_invite',
        text: validRoomId,
        mediaUrl: inviteMetaJson,
        thumbnailUrl: posterUrl,
      });
      if (!res.ok) {
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
        Alert.alert('邀请发送失败', res.error || '请检查网络后重试');
        return;
      }

      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      await Clipboard.setStringAsync(validRoomId).catch(() => {});

      const pushBody = movieTitle
        ? `邀请你一起看《${movieTitle}》${episodeLabel ? ` ${episodeLabel}` : ''}，快来！`
        : '邀请你加入同步放映室，快来！';
      void sendPushNotification(friend.id, '', pushBody, {
        type: 'chat',
        roomId: validRoomId,
        targetId: user.id,
      });

      setInvitedIds((prev) => {
        const next = new Set(prev);
        next.add(friend.id);
        return next;
      });

      if (!fullscreen) {
        Alert.alert(
          '邀请已发送',
          `已向 ${friend.name} 发送放映室邀请并复制房间号（${validRoomId}），对方输入房间号即可同步观影。`,
          [{ text: '返回影院', onPress: onClose }],
        );
      }
    } finally {
      setSendingId((curr) => (curr === friend.id ? null : curr));
    }
  }, [user?.id, roomId, fullscreen, onClose, cinema]);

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
