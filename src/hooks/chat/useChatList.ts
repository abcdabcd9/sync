// --- START OF FILE src/hooks/chat/useChatList.ts ---
import { useCallback, useEffect, useRef, useState } from 'react';
import { DeviceEventEmitter } from 'react-native';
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
import type { MessageRow, MessageSubtype, MessageType } from '../../types/chat';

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
  bio?: string | null;
  cover_url?: string | null;
  remark?: string | null;
  is_starred?: boolean;
  isMuted?: boolean;
  isBlocked?: boolean;
  hideMyMoments?: boolean;
  hideTheirMoments?: boolean;
}

// ⚡ 模块级同步内存镜像（按 userId 隔离）：冷启动 Splash 期间由 prefetchChatList 预热，
//    保证聊天列表 / 联系人 / 详情页 / 聊天设置 / 聊天室第 0 帧零网络、零骨架屏秒开。
const chatListMemoryStore = new Map<string, ChatListCachePayload>();
const friendsListMemoryStore = new Map<string, FriendProfile[]>();

export function getCachedChatListSync(userId: string | null | undefined): ChatListCachePayload | null {
  if (!userId) return null;
  return chatListMemoryStore.get(userId) ?? null;
}

export function getCachedFriendsListSync(userId: string | null | undefined): FriendProfile[] | null {
  if (!userId) return null;
  return friendsListMemoryStore.get(userId) ?? chatListMemoryStore.get(userId)?.friends ?? null;
}

export function getCachedFriendSync(
  userId: string | null | undefined,
  friendId: string | null | undefined,
): FriendProfile | null {
  if (!userId || !friendId) return null;
  const list = getCachedFriendsListSync(userId);
  if (!list) return null;
  return list.find((f) => String(f.id) === String(friendId)) ?? null;
}

export function patchCachedFriendSync(
  userId: string | null | undefined,
  friendId: string | null | undefined,
  patch: Partial<FriendProfile>,
): void {
  if (!userId || !friendId) return;
  const list = getCachedFriendsListSync(userId);
  if (!list) return;
  let changed = false;
  const next = list.map((f) => {
    if (String(f.id) !== String(friendId)) return f;
    changed = true;
    return { ...f, ...patch };
  });
  if (!changed) return;
  friendsListMemoryStore.set(userId, next);
  const prevChat = chatListMemoryStore.get(userId);
  if (prevChat) {
    chatListMemoryStore.set(userId, { ...prevChat, friends: next });
  }
  void writeFriendsListCache(userId, next);
}

export function removeCachedFriendSync(
  userId: string | null | undefined,
  friendId: string | null | undefined,
): void {
  if (!userId || !friendId) return;
  const prevFriends = friendsListMemoryStore.get(userId);
  if (prevFriends) {
    const filtered = prevFriends.filter((f) => String(f.id) !== String(friendId));
    friendsListMemoryStore.set(userId, filtered);
    void writeFriendsListCache(userId, filtered);
  }
  const prevChat = chatListMemoryStore.get(userId);
  if (prevChat) {
    const nextFriends = Array.isArray(prevChat.friends)
      ? prevChat.friends.filter((f) => String(f.id) !== String(friendId))
      : [];
    const nextFriendsMap = { ...(prevChat.friendsMap ?? {}) };
    delete nextFriendsMap[friendId];
    const nextLatest = { ...(prevChat.latestMessages ?? {}) };
    delete nextLatest[friendId];
    const nextTimes = { ...(prevChat.lastMsgTimes ?? {}) };
    delete nextTimes[friendId];
    const nextUnread = { ...(prevChat.unreadCounts ?? {}) };
    delete nextUnread[friendId];
    const nextChat: ChatListCachePayload = {
      ...prevChat,
      friends: nextFriends,
      friendsMap: nextFriendsMap,
      latestMessages: nextLatest,
      lastMsgTimes: nextTimes,
      unreadCounts: nextUnread,
      cachedAt: Date.now(),
    };
    chatListMemoryStore.set(userId, nextChat);
    void writeChatListCache(userId, nextChat);
  } else {
    void readChatListCache(userId).then((disk) => {
      if (!disk) return;
      const nextFriends = Array.isArray(disk.friends)
        ? disk.friends.filter((f) => String(f.id) !== String(friendId))
        : [];
      const nextFriendsMap = { ...(disk.friendsMap ?? {}) };
      delete nextFriendsMap[friendId];
      const nextLatest = { ...(disk.latestMessages ?? {}) };
      delete nextLatest[friendId];
      const nextTimes = { ...(disk.lastMsgTimes ?? {}) };
      delete nextTimes[friendId];
      const nextUnread = { ...(disk.unreadCounts ?? {}) };
      delete nextUnread[friendId];
      const nextChat: ChatListCachePayload = {
        ...disk,
        friends: nextFriends,
        friendsMap: nextFriendsMap,
        latestMessages: nextLatest,
        lastMsgTimes: nextTimes,
        unreadCounts: nextUnread,
        cachedAt: Date.now(),
      };
      chatListMemoryStore.set(userId, nextChat);
      void writeChatListCache(userId, nextChat);
    });
  }
}

export async function prefetchChatList(userId: string | null | undefined): Promise<void> {
  if (!userId) return;
  const [cached, cachedFriends] = await Promise.all([
    readChatListCache(userId),
    readFriendsListCache(userId),
  ]);
  if (cached) {
    chatListMemoryStore.set(userId, cached);
  }
  if (cachedFriends) {
    friendsListMemoryStore.set(userId, cachedFriends);
  } else if (cached?.friends) {
    friendsListMemoryStore.set(userId, cached.friends);
  }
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
  return formatAgoraPreview({
    id: String(msg.id ?? ''),
    type: (msg.type || 'text') as MessageType,
    subtype: (msg.subtype ?? null) as MessageSubtype,
    text: msg.text ?? null,
    isMe: false,
    timestamp: Date.now(),
  });
};

export function clearChatListMemoryForUser(userId: string | null | undefined): void {
  if (!userId) return;
  chatListMemoryStore.delete(userId);
  friendsListMemoryStore.delete(userId);
}

/**
 * 会话列表数据层（Convex 好友关系 + Agora Chat 实时会话摘要与未读数）
 */
export function useChatList(user: ChatListUser | null | undefined): ChatListApi {
  const initialUid = user?.id ?? null;
  const initialChatMem = initialUid ? chatListMemoryStore.get(initialUid) : undefined;
  const initialFriendsMem = initialUid
    ? (friendsListMemoryStore.get(initialUid) ?? initialChatMem?.friends ?? null)
    : null;

  const [friends, setFriends] = useState<FriendProfile[]>(() => initialFriendsMem ?? []);
  const [requests, setRequests] = useState<FriendRequestWithProfile[]>(() => initialChatMem?.requests ?? []);
  const [unreadCounts, setUnreadCounts] = useState<Record<string, number>>(
    () => initialChatMem?.unreadCounts ?? {},
  );
  const [friendsMap, setFriendsMap] = useState<Record<string, FriendRelation>>(
    () => initialChatMem?.friendsMap ?? {},
  );
  const [latestMessages, setLatestMessages] = useState<Record<string, string>>(
    () => initialChatMem?.latestMessages ?? {},
  );
  const [lastMsgTimes, setLastMsgTimes] = useState<Record<string, number>>(
    () => initialChatMem?.lastMsgTimes ?? {},
  );
  const [loading, setLoading] = useState(() => Boolean(initialUid && !initialChatMem && !initialFriendsMem));

  const { ownerKey, isOwnerKeyCurrent } = useOwnerKey();
  const [dataOwnerKey, setDataOwnerKey] = useState<string>(ownerKey);

  // 维护 agoraUserId -> convexUserId 反查表，便于 Agora 实时回调精准定位会话
  const agoraToConvexRef = useRef<Map<string, string>>(new Map());
  // 仅在首次挂载 / 切号时读一次本地缓存，避免后续实时刷新被旧缓存回弹覆盖（杜绝删好友后鬼影闪现）
  const cacheHydratedOwnerRef = useRef<string | null>(
    initialChatMem || initialFriendsMem ? ownerKey : null,
  );
  const latestMessagesRef = useRef(latestMessages);
  const lastMsgTimesRef = useRef(lastMsgTimes);
  const unreadCountsRef = useRef(unreadCounts);
  useEffect(() => {
    latestMessagesRef.current = latestMessages;
    lastMsgTimesRef.current = lastMsgTimes;
    unreadCountsRef.current = unreadCounts;
  }, [latestMessages, lastMsgTimes, unreadCounts]);

  const prevOwnerKeyRef = useRef<string>(ownerKey);
  useEffect(() => {
    if (prevOwnerKeyRef.current === ownerKey) return;
    prevOwnerKeyRef.current = ownerKey;
    agoraToConvexRef.current.clear();
    const uid = user?.id ?? null;
    const memChat = uid ? chatListMemoryStore.get(uid) : undefined;
    const memFriends = uid ? (friendsListMemoryStore.get(uid) ?? memChat?.friends ?? null) : null;
    cacheHydratedOwnerRef.current = memChat || memFriends ? ownerKey : null;
    setFriends(memFriends ?? []);
    setRequests(memChat?.requests ?? []);
    setUnreadCounts(memChat?.unreadCounts ?? {});
    setFriendsMap(memChat?.friendsMap ?? {});
    setLatestMessages(memChat?.latestMessages ?? {});
    setLastMsgTimes(memChat?.lastMsgTimes ?? {});
    setLoading(Boolean(uid && !memChat && !memFriends));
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

    // 1️⃣ 仅首屏 / 切号后并行读一次本地缓存秒开，实时更新阶段不再用旧缓存回写状态
    if (!skipCacheHydration && cacheHydratedOwnerRef.current !== ownerKeySnapshot) {
      cacheHydratedOwnerRef.current = ownerKeySnapshot;
      const [cached, cachedFriends] = await Promise.all([
        readChatListCache(currentUserId),
        readFriendsListCache(currentUserId),
      ]);
      if (isStale()) return;
      if (cached) {
        chatListMemoryStore.set(currentUserId, cached);
        if (Array.isArray(cached.friends)) setFriends(cached.friends);
        if (cached.friendsMap && typeof cached.friendsMap === 'object') setFriendsMap(cached.friendsMap);
        if (Array.isArray(cached.requests)) setRequests(cached.requests);
        if (cached.latestMessages && typeof cached.latestMessages === 'object') setLatestMessages(cached.latestMessages);
        if (cached.lastMsgTimes && typeof cached.lastMsgTimes === 'object') setLastMsgTimes(cached.lastMsgTimes);
        if (cached.unreadCounts && typeof cached.unreadCounts === 'object') setUnreadCounts(cached.unreadCounts);
        setLoading(false);
      }
      if (cachedFriends) {
        friendsListMemoryStore.set(currentUserId, cachedFriends);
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
          bio: f.bio ?? null,
          cover_url: f.coverUrl ?? null,
          remark: f.remark ?? null,
          is_starred: Boolean(f.isStarred),
          isMuted: Boolean(f.isMuted),
          isBlocked: Boolean(f.isBlocked),
          hideMyMoments: Boolean(f.hideMyMoments),
          hideTheirMoments: Boolean(f.hideTheirMoments),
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

      // 若 Agora 摘要请求超时或刚建连返回空对象，严禁抹除已缓存的预览/时间/未读数
      const hasAnySummary = Object.keys(agoraSummaries).length > 0;
      const prevLatest = latestMessagesRef.current;
      const prevTimes = lastMsgTimesRef.current;
      const prevUnread = unreadCountsRef.current;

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
        } else if (!hasAnySummary) {
          if (prevLatest[f.id]) latestMap[f.id] = prevLatest[f.id]!;
          if (prevTimes[f.id]) timeMap[f.id] = prevTimes[f.id]!;
          if (prevUnread[f.id]) nextUnread[f.id] = prevUnread[f.id]!;
        }
      }

      if (isStale()) return;
      setFriends(nextFriends);
      setFriendsMap(fMap);
      setRequests(nextRequests);
      setLatestMessages(latestMap);
      setLastMsgTimes(timeMap);
      setUnreadCounts(nextUnread);

      const cachePayload: ChatListCachePayload = {
        friends: nextFriends,
        friendsMap: fMap,
        requests: nextRequests,
        latestMessages: latestMap,
        lastMsgTimes: timeMap,
        unreadCounts: nextUnread,
        cachedAt: Date.now(),
      };
      chatListMemoryStore.set(currentUserId, cachePayload);
      friendsListMemoryStore.set(currentUserId, nextFriends);
      writeChatListCache(currentUserId, cachePayload);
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
      const baseMem = chatListMemoryStore.get(uid);
      if (baseMem) {
        const nextPayload = { ...mutator(baseMem), cachedAt: Date.now() };
        chatListMemoryStore.set(uid, nextPayload);
        void writeChatListCache(uid, nextPayload);
        return;
      }
      void readChatListCache(uid).then((prev) => {
        if (!isOwnerKeyCurrent(ownerKeySnapshot)) return;
        const base: ChatListCachePayload = prev ?? {};
        const nextPayload = { ...mutator(base), cachedAt: Date.now() };
        chatListMemoryStore.set(uid, nextPayload);
        void writeChatListCache(uid, nextPayload);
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

  // 订阅 Convex 好友关系 + 好友申请实时变更（250ms 防抖 + 在途合并，彻底消除冷启动与重连瞬间的 3~4 轮并发惊群）
  useEffect(() => {
    if (!user?.id || !convexClient) return undefined;
    const ownerKeySnapshot = ownerKey;
    const watchFriends = convexClient.watchQuery(api.friends.listFriends, {});
    const watchRequests = convexClient.watchQuery(api.friends.listPendingRequests, {});
    let debounceTimer: ReturnType<typeof setTimeout> | null = null;
    let inFlight = false;
    let queuedAgain = false;

    const triggerCoalescedRefresh = () => {
      if (!isOwnerKeyCurrent(ownerKeySnapshot)) return;
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        if (!isOwnerKeyCurrent(ownerKeySnapshot)) return;
        if (inFlight) {
          queuedAgain = true;
          return;
        }
        inFlight = true;
        void fetchAll(true).finally(() => {
          inFlight = false;
          if (queuedAgain && isOwnerKeyCurrent(ownerKeySnapshot)) {
            queuedAgain = false;
            triggerCoalescedRefresh();
          }
        });
      }, 250);
    };

    const unsubFriends = watchFriends.onUpdate(triggerCoalescedRefresh);
    const unsubRequests = watchRequests.onUpdate(triggerCoalescedRefresh);
    const reconnectSub = DeviceEventEmitter.addListener(
      'SYNC_NETWORK_RECONNECTED',
      triggerCoalescedRefresh,
    );
    return () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      unsubFriends();
      unsubRequests();
      reconnectSub.remove();
    };
  }, [user?.id, ownerKey, isOwnerKeyCurrent, fetchAll]);

  // 叠加离线队列中的好友元信息修改（同时覆盖 friendsMap 与 friends[]，保证所有下游零延迟生效且联网零闪回）
  const pendingMetaOverlay = useOutboxAllFriendMetaOverlay(user?.id);
  const effectiveFriends = (() => {
    const keys = Object.keys(pendingMetaOverlay);
    if (keys.length === 0) return friends;
    return friends.map((f) => {
      const ov = pendingMetaOverlay[f.id];
      if (!ov) return f;
      return {
        ...f,
        ...(ov.remark !== undefined ? { remark: ov.remark } : {}),
        ...(ov.isStarred !== undefined ? { is_starred: ov.isStarred } : {}),
        ...(ov.isMuted !== undefined ? { isMuted: ov.isMuted } : {}),
        ...(ov.isBlocked !== undefined ? { isBlocked: ov.isBlocked } : {}),
        ...(ov.hideMyMoments !== undefined ? { hideMyMoments: ov.hideMyMoments } : {}),
        ...(ov.hideTheirMoments !== undefined ? { hideTheirMoments: ov.hideTheirMoments } : {}),
      };
    });
  })();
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

  const conversations = [...effectiveFriends].sort((a, b) => {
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
    friends: effectiveFriends,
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
