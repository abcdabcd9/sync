// --- START OF FILE src/hooks/chat/useChatList.ts ---
import { useCallback, useEffect, useRef, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { api } from '../../../convex/_generated/api';
import { convexClient } from '../../services/convex';
import {
  ensureAgoraChatConnected,
  fetchAgoraConversationSummaries,
  formatAgoraPreview,
  getActiveChatPeer,
  registerPeerDirectory,
  subscribeAgoraChatEvents,
  toAgoraUserId,
} from '../../services/agoraChat';
import { useOutboxAllFriendMetaOverlay } from '../../services/offlineOutbox';
import { useOwnerKey } from '../useOwnerKey';
import type { MessageRow } from '../../types/chat';

const chatListCacheKey = (userId: string): string => `@chatList_${userId}`;
const friendsListCacheKey = (userId: string): string => `@friends_list_${userId}`;

interface ChatListCachePayload {
  friends?: FriendProfile[];
  friendsMap?: Record<string, FriendRelation>;
  requests?: FriendRequestWithProfile[];
  latestMessages?: Record<string, string>;
  lastMsgTimes?: Record<string, number>;
  unreadCounts?: Record<string, number>;
  cachedAt?: number;
}

const readChatListCache = async (
  userId: string | null | undefined,
): Promise<ChatListCachePayload | null> => {
  if (!userId) return null;
  try {
    const raw = await AsyncStorage.getItem(chatListCacheKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed as ChatListCachePayload;
  } catch {
    return null;
  }
};

const writeChatListCache = async (
  userId: string | null | undefined,
  payload: ChatListCachePayload,
): Promise<void> => {
  if (!userId) return;
  try {
    await AsyncStorage.setItem(chatListCacheKey(userId), JSON.stringify(payload));
  } catch {}
};

const readFriendsListCache = async (
  userId: string | null | undefined,
): Promise<FriendProfile[] | null> => {
  if (!userId) return null;
  try {
    const raw = await AsyncStorage.getItem(friendsListCacheKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return parsed as FriendProfile[];
  } catch {
    return null;
  }
};

const writeFriendsListCache = async (
  userId: string | null | undefined,
  payload: FriendProfile[],
): Promise<void> => {
  if (!userId) return;
  try {
    await AsyncStorage.setItem(friendsListCacheKey(userId), JSON.stringify(payload));
  } catch {}
};

export interface FriendProfile {
  id: string;
  username?: string | null;
  nickname?: string | null;
  sync_id?: string | null;
  avatar_url?: string | null;
  remark?: string | null;
  is_starred?: boolean;
}

export interface FriendRelation {
  id?: string;
  user_id?: string;
  friend_id?: string;
  remark?: string | null;
  is_muted?: boolean;
  [key: string]: unknown;
}

export interface FriendRequestWithProfile {
  id?: string;
  sender_id?: string;
  receiver_id?: string;
  status?: string;
  sender_profile?: FriendProfile | undefined;
  [key: string]: unknown;
}

export interface ChatListUser {
  id: string;
}

export interface ChatListApi {
  friends: FriendProfile[];
  requests: FriendRequestWithProfile[];
  unreadCounts: Record<string, number>;
  friendsMap: Record<string, FriendRelation>;
  latestMessages: Record<string, string>;
  lastMsgTimes: Record<string, number>;
  conversations: FriendProfile[];
  loading: boolean;
  refresh: () => Promise<void>;
  getDisplayName: (item: FriendProfile | null | undefined) => string | null | undefined;
  ownerKey: string;
}

export const formatPreview = (msg: MessageRow | null | undefined): string => {
  if (!msg) return '点击进入会话...';
  if (msg.type === 'image') return '[图片]';
  if (msg.type === 'video') return '[视频]';
  if (msg.type === 'audio') return '[语音]';
  if (msg.type === 'location') return '[位置]';
  if (msg.type === 'cinema_invite') return '[邀请同步观影]';
  if (msg.subtype === 'SYNC_CINEMA_ENDED') return '[本次同步放映已结束]';
  if (msg.subtype === 'SYNC_PARTNER_INVITE') return '[健康搭子邀请]';
  if (msg.subtype === 'SYNC_PARTNER_ACCEPTED') return '你们已成为健康搭子！';
  if (msg.subtype === 'SYNC_PARTNER_REJECTED') return '已拒绝健康搭子邀请';
  if (msg.subtype === 'SYNC_PARTNER_UNBOUND') return '已解除健康守护伴侣关系';
  if (msg.subtype === 'SYNC_SYSTEM') return msg.text || '暂无新消息';
  return msg.text || '暂无新消息';
};

/**
 * 会话列表数据层（Convex 好友关系 + Agora Chat 实时会话摘要与未读数）
 */
export function useChatList(user: ChatListUser | null | undefined): ChatListApi {
  const [friends, setFriends] = useState<FriendProfile[]>([]);
  const [requests, setRequests] = useState<FriendRequestWithProfile[]>([]);
  const [unreadCounts, setUnreadCounts] = useState<Record<string, number>>({});
  const [friendsMap, setFriendsMap] = useState<Record<string, FriendRelation>>({});
  const [latestMessages, setLatestMessages] = useState<Record<string, string>>({});
  const [lastMsgTimes, setLastMsgTimes] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);

  const { ownerKey, isOwnerKeyCurrent } = useOwnerKey();
  const [dataOwnerKey, setDataOwnerKey] = useState<string>(ownerKey);

  // 维护 agoraUserId -> convexUserId 反查表，便于 Agora 实时回调精准定位会话
  const agoraToConvexRef = useRef<Map<string, string>>(new Map());
  // 仅在首次挂载 / 切号时读一次本地缓存，避免后续实时刷新被旧缓存回弹覆盖（杜绝删好友后鬼影闪现）
  const cacheHydratedOwnerRef = useRef<string | null>(null);

  const prevOwnerKeyRef = useRef<string>(ownerKey);
  useEffect(() => {
    if (prevOwnerKeyRef.current === ownerKey) return;
    prevOwnerKeyRef.current = ownerKey;
    cacheHydratedOwnerRef.current = null;
    agoraToConvexRef.current.clear();
    setFriends([]);
    setRequests([]);
    setUnreadCounts({});
    setFriendsMap({});
    setLatestMessages({});
    setLastMsgTimes({});
    setLoading(Boolean(user?.id));
    setDataOwnerKey(ownerKey);
  }, [ownerKey, user?.id]);

  const fetchAll = useCallback(async (skipCacheHydration = false): Promise<void> => {
    const currentUserId = user?.id ?? null;
    if (!currentUserId) {
      setLoading(false);
      return;
    }

    const ownerKeySnapshot = ownerKey;
    const isStale = (): boolean => !isOwnerKeyCurrent(ownerKeySnapshot);

    // 1️⃣ 仅首屏 / 切号后读一次本地缓存秒开，实时更新阶段不再用旧缓存回写状态
    if (!skipCacheHydration && cacheHydratedOwnerRef.current !== ownerKeySnapshot) {
      cacheHydratedOwnerRef.current = ownerKeySnapshot;
      const cached = await readChatListCache(currentUserId);
      if (isStale()) return;
      if (cached) {
        if (Array.isArray(cached.friends)) setFriends(cached.friends);
        if (cached.friendsMap && typeof cached.friendsMap === 'object') setFriendsMap(cached.friendsMap);
        if (Array.isArray(cached.requests)) setRequests(cached.requests);
        if (cached.latestMessages && typeof cached.latestMessages === 'object') setLatestMessages(cached.latestMessages);
        if (cached.lastMsgTimes && typeof cached.lastMsgTimes === 'object') setLastMsgTimes(cached.lastMsgTimes);
        if (cached.unreadCounts && typeof cached.unreadCounts === 'object') setUnreadCounts(cached.unreadCounts);
        setLoading(false);
      }

      const cachedFriends = await readFriendsListCache(currentUserId);
      if (isStale()) return;
      if (cachedFriends) {
        setFriends(cachedFriends);
        setLoading(false);
      }
    }

    if (!convexClient || !convexClient.connectionState().isWebSocketConnected) {
      if (!isStale()) setLoading(false);
      return;
    }

    try {
      const [convexFriends, convexReqs, agoraSummaries] = await Promise.race([
        Promise.all([
          convexClient.query(api.friends.listFriends, {}),
          convexClient.query(api.friends.listPendingRequests, {}),
          fetchAgoraConversationSummaries(currentUserId),
        ]),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('CHAT_LIST_TIMEOUT')), 7000),
        ),
      ]);
      if (isStale()) return;

      const nextFriends: FriendProfile[] = [];
      const fMap: Record<string, FriendRelation> = {};
      const peerDirectory: { id: string; displayName: string }[] = [];
      const revMap = new Map<string, string>();

      for (const f of convexFriends ?? []) {
        nextFriends.push({
          id: f.id,
          username: f.username,
          nickname: f.nickname,
          sync_id: f.syncId,
          avatar_url: f.avatarUrl,
          remark: f.remark ?? null,
          is_starred: Boolean(f.isStarred),
        });
        fMap[f.id] = {
          user_id: currentUserId,
          friend_id: f.id,
          remark: f.remark,
          is_muted: f.isMuted,
        };
        const dName = f.remark?.trim() || f.nickname?.trim() || f.username?.trim() || 'Sync 好友';
        peerDirectory.push({ id: f.id, displayName: dName });
        revMap.set(toAgoraUserId(f.id), f.id);
      }

      agoraToConvexRef.current = revMap;
      registerPeerDirectory(peerDirectory);

      const nextRequests: FriendRequestWithProfile[] = (convexReqs ?? []).map((r) => ({
        id: r.id,
        sender_id: r.fromUserId,
        receiver_id: currentUserId,
        status: 'pending',
        sender_profile: {
          id: r.fromUserId,
          nickname: r.fromNickname,
          sync_id: r.fromSyncId,
          avatar_url: r.fromAvatarUrl,
        },
      }));

      const latestMap: Record<string, string> = {};
      const timeMap: Record<string, number> = {};
      const nextUnread: Record<string, number> = {};

      for (const f of nextFriends) {
        const aid = toAgoraUserId(f.id);
        const summary = agoraSummaries[aid];
        if (summary) {
          if (summary.preview) latestMap[f.id] = summary.preview;
          if (summary.lastTimestamp > 0) timeMap[f.id] = summary.lastTimestamp;
          if (summary.unreadCount > 0) nextUnread[f.id] = summary.unreadCount;
        }
      }

      if (isStale()) return;
      setFriends(nextFriends);
      setFriendsMap(fMap);
      setRequests(nextRequests);
      setLatestMessages(latestMap);
      setLastMsgTimes(timeMap);
      setUnreadCounts(nextUnread);

      writeChatListCache(currentUserId, {
        friends: nextFriends,
        friendsMap: fMap,
        requests: nextRequests,
        latestMessages: latestMap,
        lastMsgTimes: timeMap,
        unreadCounts: nextUnread,
        cachedAt: Date.now(),
      });
      writeFriendsListCache(currentUserId, nextFriends);
    } catch (e) {
      console.warn('离线状态，继续使用本地缓存会话列表', (e as { message?: unknown } | null)?.message ?? e);
    } finally {
      if (!isStale()) setLoading(false);
    }
  }, [user?.id, ownerKey, isOwnerKeyCurrent]);

  useFocusEffect(
    useCallback(() => {
      void fetchAll();
    }, [fetchAll]),
  );

  // 订阅 Agora Chat 实时消息与已读回执，并增量回写 @chatList_<uid> 保证离线冷启动完全同步
  useEffect(() => {
    if (!user?.id) return undefined;
    const uid = user.id;
    const ownerKeySnapshot = ownerKey;
    void ensureAgoraChatConnected(uid);

    const patchChatListCache = (mutator: (prev: ChatListCachePayload) => ChatListCachePayload) => {
      void readChatListCache(uid).then((prev) => {
        if (!isOwnerKeyCurrent(ownerKeySnapshot)) return;
        const base: ChatListCachePayload = prev ?? {};
        void writeChatListCache(uid, { ...mutator(base), cachedAt: Date.now() });
      });
    };

    return subscribeAgoraChatEvents({
      onMessagesReceived(incoming, peerAgoraId) {
        if (!isOwnerKeyCurrent(ownerKeySnapshot) || !incoming.length) return;
        let latest = incoming[0]!;
        for (const m of incoming) {
          if ((m.timestamp || 0) >= (latest.timestamp || 0)) latest = m;
        }
        const partnerId = agoraToConvexRef.current.get(peerAgoraId) ?? peerAgoraId;
        const preview = formatAgoraPreview(latest);
        const ts = latest.timestamp || Date.now();
        const incUnread = !latest.isMe && peerAgoraId !== getActiveChatPeer()
          ? incoming.filter((m) => !m.isMe).length
          : 0;
        setLatestMessages((prev) => ({ ...prev, [partnerId]: preview }));
        setLastMsgTimes((prev) => ({ ...prev, [partnerId]: ts }));
        if (incUnread > 0) {
          setUnreadCounts((prev) => ({
            ...prev,
            [partnerId]: (prev[partnerId] || 0) + incUnread,
          }));
        }
        patchChatListCache((base) => ({
          ...base,
          latestMessages: { ...(base.latestMessages ?? {}), [partnerId]: preview },
          lastMsgTimes: { ...(base.lastMsgTimes ?? {}), [partnerId]: ts },
          ...(incUnread > 0
            ? {
                unreadCounts: {
                  ...(base.unreadCounts ?? {}),
                  [partnerId]: ((base.unreadCounts ?? {})[partnerId] || 0) + incUnread,
                },
              }
            : {}),
        }));
      },
      onMessagesRecalled() {
        if (!isOwnerKeyCurrent(ownerKeySnapshot)) return;
        void fetchAll(true);
      },
      onMessageDeleted() {
        if (!isOwnerKeyCurrent(ownerKeySnapshot)) return;
        void fetchAll(true);
      },
      onSelfReadConversation(targetConvexId) {
        if (!isOwnerKeyCurrent(ownerKeySnapshot)) return;
        setUnreadCounts((prev) => ({ ...prev, [targetConvexId]: 0 }));
        patchChatListCache((base) => ({
          ...base,
          unreadCounts: { ...(base.unreadCounts ?? {}), [targetConvexId]: 0 },
        }));
      },
      onConversationCleared(targetConvexId) {
        if (!isOwnerKeyCurrent(ownerKeySnapshot)) return;
        setLatestMessages((prev) => {
          const next = { ...prev };
          delete next[targetConvexId];
          return next;
        });
        setLastMsgTimes((prev) => {
          const next = { ...prev };
          delete next[targetConvexId];
          return next;
        });
        setUnreadCounts((prev) => ({ ...prev, [targetConvexId]: 0 }));
        patchChatListCache((base) => {
          const nextLatest = { ...(base.latestMessages ?? {}) };
          delete nextLatest[targetConvexId];
          const nextTimes = { ...(base.lastMsgTimes ?? {}) };
          delete nextTimes[targetConvexId];
          return {
            ...base,
            latestMessages: nextLatest,
            lastMsgTimes: nextTimes,
            unreadCounts: { ...(base.unreadCounts ?? {}), [targetConvexId]: 0 },
          };
        });
      },
      onMessageSent(sentMsg, targetConvexId) {
        if (!isOwnerKeyCurrent(ownerKeySnapshot)) return;
        const preview = formatAgoraPreview(sentMsg);
        const ts = sentMsg.timestamp || Date.now();
        setLatestMessages((prev) => ({ ...prev, [targetConvexId]: preview }));
        setLastMsgTimes((prev) => ({ ...prev, [targetConvexId]: ts }));
        patchChatListCache((base) => ({
          ...base,
          latestMessages: { ...(base.latestMessages ?? {}), [targetConvexId]: preview },
          lastMsgTimes: { ...(base.lastMsgTimes ?? {}), [targetConvexId]: ts },
        }));
      },
    });
  }, [user?.id, ownerKey, isOwnerKeyCurrent, fetchAll]);

  // 订阅 Convex 好友关系 + 好友申请实时变更（watchQuery 零轮询，删除/通过/收到申请毫秒级同步）
  useEffect(() => {
    if (!user?.id || !convexClient) return undefined;
    const ownerKeySnapshot = ownerKey;
    const watchFriends = convexClient.watchQuery(api.friends.listFriends, {});
    const watchRequests = convexClient.watchQuery(api.friends.listPendingRequests, {});
    const onLiveChange = () => {
      if (!isOwnerKeyCurrent(ownerKeySnapshot)) return;
      void fetchAll(true);
    };
    const unsubFriends = watchFriends.onUpdate(onLiveChange);
    const unsubRequests = watchRequests.onUpdate(onLiveChange);
    return () => {
      unsubFriends();
      unsubRequests();
    };
  }, [user?.id, ownerKey, isOwnerKeyCurrent, fetchAll]);

  // 叠加离线队列中的好友元信息修改（备注/免打扰/星标/拉黑），保证离线改完原地立刻生效且联网零闪回
  const pendingMetaOverlay = useOutboxAllFriendMetaOverlay(user?.id);
  const effectiveFriendsMap = (() => {
    const keys = Object.keys(pendingMetaOverlay);
    if (keys.length === 0) return friendsMap;
    const merged: typeof friendsMap = { ...friendsMap };
    for (const fid of keys) {
      const ov = pendingMetaOverlay[fid]!;
      const base = merged[fid] ?? ({ friend_id: fid } as (typeof friendsMap)[string]);
      merged[fid] = {
        ...base,
        ...(ov.remark !== undefined ? { remark: ov.remark } : {}),
        ...(ov.isMuted !== undefined ? { is_muted: ov.isMuted } : {}),
        ...(ov.isStarred !== undefined ? { is_starred: ov.isStarred } : {}),
        ...(ov.isBlocked !== undefined ? { is_blocked: ov.isBlocked } : {}),
      };
    }
    return merged;
  })();

  const conversations = [...friends].sort((a, b) => {
    const timeA = lastMsgTimes[a.id] || 0;
    const timeB = lastMsgTimes[b.id] || 0;
    return timeB - timeA;
  });

  const getDisplayName = useCallback(
    (item: FriendProfile | null | undefined): string | null | undefined => {
      if (!item) return '未知';
      const rel = effectiveFriendsMap[item.id];
      return rel?.remark || item.nickname || item.username;
    },
    [effectiveFriendsMap],
  );

  return {
    friends,
    requests,
    unreadCounts,
    friendsMap: effectiveFriendsMap,
    latestMessages,
    lastMsgTimes,
    conversations,
    loading,
    refresh: fetchAll,
    getDisplayName,
    ownerKey: dataOwnerKey,
  };
}
// --- END OF FILE src/hooks/chat/useChatList.ts ---
