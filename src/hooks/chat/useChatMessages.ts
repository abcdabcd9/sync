// --- START OF FILE src/hooks/chat/useChatMessages.ts ---
import { useState, useRef, useCallback, useEffect } from 'react';
import type { MutableRefObject } from 'react';
import { DeviceEventEmitter } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Haptics from 'expo-haptics';

import { convexClient } from '../../services/convex';
import {
  deleteAgoraSingleMessage,
  fetchAgoraHistoryMessages,
  markAgoraConversationRead,
  recallAgoraMessage,
  setActiveChatPeer,
  subscribeAgoraChatEvents,
  toAgoraUserId,
} from '../../services/agoraChat';
import { downloadToSandbox } from '../../services/mediaCache';
import { getAppSettingsSnapshot } from '../useAppSettings';
import { getSignedUrl } from './useSignedMediaUrl';
import { useOwnerKey } from '../useOwnerKey';
import type { ChatMessage, MessageRow, MessageType, MessageSubtype } from '../../types/chat';

const CACHE_LIMIT = 300;
const FETCH_LIMIT = 50;
const MEMORY_LRU_LIMIT = 20;

// ⚡ 聊天室消息模块级 LRU 内存缓存（按 userId::targetId 隔离，最多常驻 20 个会话）：
//    进任意最近聊天室第 0 帧直接渲染本地消息，零白屏、零骨架屏闪烁。
const chatMessagesMemoryLRU = new Map<string, LocalChatMessage[]>();

function chatConvMemKey(userId: string | null | undefined, targetId: string | null | undefined): string | null {
  if (!userId || !targetId) return null;
  return `${userId}::${targetId}`;
}

function setChatMessagesMemory(key: string | null, list: LocalChatMessage[]): void {
  if (!key) return;
  if (chatMessagesMemoryLRU.has(key)) chatMessagesMemoryLRU.delete(key);
  chatMessagesMemoryLRU.set(key, list);
  while (chatMessagesMemoryLRU.size > MEMORY_LRU_LIMIT) {
    const oldest = chatMessagesMemoryLRU.keys().next().value;
    if (oldest === undefined) break;
    chatMessagesMemoryLRU.delete(oldest);
  }
}

export function getChatMessagesMemory(
  userId: string | null | undefined,
  targetId: string | null | undefined,
): LocalChatMessage[] | null {
  const key = chatConvMemKey(userId, targetId);
  if (!key) return null;
  return chatMessagesMemoryLRU.get(key) ?? null;
}

export function upsertChatMessagesMemory(
  userId: string | null | undefined,
  targetId: string | null | undefined,
  list: LocalChatMessage[],
): void {
  setChatMessagesMemory(chatConvMemKey(userId, targetId), list);
}

/** 删除/清空指定会话或删除好友时同步移除 LRU 内存缓存，彻底消除重进聊天室幽灵消息闪回 */
export function clearChatMessagesMemory(
  userId: string | null | undefined,
  targetId: string | null | undefined,
): void {
  const key = chatConvMemKey(userId, targetId);
  if (key) chatMessagesMemoryLRU.delete(key);
}

/** 注销账号 / 清除缓存时清空该账号全部会话 LRU 内存 */
export function clearAllChatMessagesMemoryForUser(userId: string | null | undefined): void {
  if (!userId) return;
  const prefix = `${userId}::`;
  for (const k of [...chatMessagesMemoryLRU.keys()]) {
    if (k.startsWith(prefix)) chatMessagesMemoryLRU.delete(k);
  }
}

export async function preheatTopChatConversations(
  userId: string | null | undefined,
  peerIds: readonly string[],
): Promise<void> {
  if (!userId || peerIds.length === 0) return;
  const topIds = peerIds.slice(0, 3);
  await Promise.allSettled(
    topIds.map(async (tid) => {
      const memKey = chatConvMemKey(userId, tid);
      if (!memKey || chatMessagesMemoryLRU.has(memKey)) return;
      const [cachedStr, deletedStr] = await Promise.all([
        AsyncStorage.getItem(`@chatMessages_${userId}_${tid}`),
        AsyncStorage.getItem(`@deletedMsgIds_${userId}_${tid}`),
      ]);
      if (!cachedStr) return;
      const cachedMsgs = JSON.parse(cachedStr);
      if (!Array.isArray(cachedMsgs)) return;
      const deletedSet = new Set<string>(deletedStr ? JSON.parse(deletedStr) : []);
      const visible = (cachedMsgs as LocalChatMessage[]).filter((m) => !deletedSet.has(m.id));
      setChatMessagesMemory(memKey, visible);
    }),
  );
}

export interface LocalChatMessage
  extends Omit<ChatMessage, 'subtype' | 'text' | 'mediaUrl' | 'thumbnailUrl' | 'duration'> {
  /** 不可变客户端稳定键，防止发送成功 id 替换为服务端 msgId 时整条气泡卸载重挂闪屏 */
  clientKey?: string;
  subtype?: ChatMessage['subtype'];
  text?: ChatMessage['text'];
  mediaUrl?: ChatMessage['mediaUrl'];
  thumbnailUrl?: ChatMessage['thumbnailUrl'];
  duration?: ChatMessage['duration'];
  created_at?: string | null;
  uri?: string | null;
  url?: string | null;
  remotePath?: string | null;
  remoteThumbPath?: string | null;
  mediaWidth?: number;
  mediaHeight?: number;
  localUri?: string | null;
  localThumbUri?: string | null;
  replyTo?: ChatMessage['replyTo'];
  status?: string;
  isRead?: boolean;
  resendBlocked?: unknown;
}

export interface ChatMutationResult {
  ok: boolean;
  error?: unknown;
}

export interface ChatMessagesApi {
  messages: LocalChatMessage[];
  loading: boolean;
  loadingMore: boolean;
  hasMore: boolean;
  loadMoreMessages: () => Promise<void>;
  messagesRef: MutableRefObject<LocalChatMessage[]>;
  saveAndSend: (newMsg: LocalChatMessage) => void;
  patchMessage: (id: string, patch: Partial<LocalChatMessage>) => void;
  revokeMessage: (id: string) => Promise<ChatMutationResult | undefined>;
  deleteMessage: (id: string) => Promise<void>;
  formatDbMsg: (row: MessageRow, currentUserId: string) => LocalChatMessage;
  CACHE_MSG_KEY: string;
  CACHE_DEL_KEY: string;
  ownerKey: string;
}

export interface ChatMessagesUser {
  id: string;
}

export const formatDbMsg = (
  row: MessageRow,
  currentUserId: string,
): LocalChatMessage => ({
  id: row.id,
  type: row.type as MessageType,
  subtype: (row.subtype ?? null) as MessageSubtype,
  text:
    row.type === 'action' && !row.subtype
      ? row.user_id === currentUserId
        ? '你撤回了一条消息'
        : '对方撤回了一条消息'
      : row.text,
  mediaUrl: row.media_url,
  thumbnailUrl: row.thumbnail_url,
  duration: row.duration || 0,
  isMe: row.user_id === currentUserId,
  timestamp: new Date(row.created_at).getTime(),
});

const autoDownloadMediaInBackground = async (
  msg: LocalChatMessage | null | undefined,
): Promise<void> => {
  if (!msg) return;

  const downloadIfMissing = async (
    path: string | null | undefined,
    id: string,
    kind: string,
  ): Promise<void> => {
    if (!path) return;
    let downloadUrl: string | null = path;
    if (!/^(https?|file|content|data):/i.test(path)) {
      downloadUrl = await getSignedUrl(path);
    }
    if (downloadUrl) {
      await downloadToSandbox(downloadUrl, id, kind);
    }
  };

  const appSettings = getAppSettingsSnapshot();
  if (msg.type === 'image' && appSettings.autoDownloadImage !== false && msg.mediaUrl && !msg.localUri) {
    void downloadIfMissing(msg.mediaUrl, msg.id, 'image');
  }
  if (msg.type === 'video' && appSettings.autoDownloadVideo === true && msg.mediaUrl && !msg.localUri) {
    void downloadIfMissing(msg.mediaUrl, msg.id, 'video');
  }
  if (msg.type === 'video' && msg.thumbnailUrl && !msg.localThumbUri) {
    void downloadIfMissing(msg.thumbnailUrl, msg.id, 'thumb');
  }
  if ((msg.type === 'audio' || msg.subtype === 'SYNC_AUDIO') && (msg.mediaUrl || msg.text)) {
    const rawAudioPath = (msg.mediaUrl || msg.text || '')
      .replace(/^\[SYNC_AUDIO\]\s*/i, '')
      .trim();
    if (rawAudioPath && !msg.localUri) {
      void downloadIfMissing(rawAudioPath, msg.id, 'audio');
    }
  }
};

export function useChatMessages(
  targetId: string | null | undefined,
  user: ChatMessagesUser | null | undefined,
): ChatMessagesApi {
  const convKey = chatConvMemKey(user?.id, targetId);
  const [messages, setMessages] = useState<LocalChatMessage[]>(() =>
    convKey ? (chatMessagesMemoryLRU.get(convKey) ?? []) : [],
  );
  const [loading, setLoading] = useState(() =>
    Boolean(convKey && !chatMessagesMemoryLRU.has(convKey)),
  );
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const loadingMoreRef = useRef(false);

  const { ownerKey, isOwnerKeyCurrent } = useOwnerKey();
  const [dataOwnerKey, setDataOwnerKey] = useState(ownerKey);

  const scopeKey = `${ownerKey}::${targetId ?? ''}`;
  const prevScopeKeyRef = useRef(scopeKey);
  useEffect(() => {
    if (prevScopeKeyRef.current === scopeKey) return;
    prevScopeKeyRef.current = scopeKey;
    const mem = convKey ? chatMessagesMemoryLRU.get(convKey) : undefined;
    setMessages(mem ?? []);
    setLoading(Boolean(convKey && !mem));
    setHasMore(false);
    setDataOwnerKey(ownerKey);
  }, [scopeKey, convKey, ownerKey]);

  const messagesRef = useRef<LocalChatMessage[]>([]);
  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  const CACHE_MSG_KEY = `@chatMessages_${user?.id}_${targetId}`;
  const CACHE_DEL_KEY = `@deletedMsgIds_${user?.id}_${targetId}`;

  useEffect(() => {
    if (!user || !targetId) return undefined;

    let cancelled = false;
    const ownerKeySnapshot = ownerKey;
    const activeConvKey = chatConvMemKey(user.id, targetId);
    const targetAgoraId = toAgoraUserId(targetId);
    const isStale = (): boolean => cancelled || !isOwnerKeyCurrent(ownerKeySnapshot);

    // 登记当前打开的会话对象（避免当前聊着天还弹重复本地通知）
    setActiveChatPeer(targetId);

    const loadCachedMessages = async (): Promise<void> => {
      if (isStale()) return;
      try {
        const [cachedStr, deletedStr] = await Promise.all([
          AsyncStorage.getItem(CACHE_MSG_KEY),
          AsyncStorage.getItem(CACHE_DEL_KEY),
        ]);
        if (isStale()) return;
        if (!cachedStr) {
          setChatMessagesMemory(activeConvKey, []);
          setLoading(false);
          return;
        }
        const cachedMsgs = JSON.parse(cachedStr);
        if (!Array.isArray(cachedMsgs) || cachedMsgs.length === 0) {
          setChatMessagesMemory(activeConvKey, []);
          setLoading(false);
          return;
        }

        const deletedSet = new Set<string>(deletedStr ? JSON.parse(deletedStr) : []);
        const visible = (cachedMsgs as LocalChatMessage[]).filter((m) => !deletedSet.has(m.id));

        if (isStale()) return;
        setMessages((prev) => {
          if (!isOwnerKeyCurrent(ownerKeySnapshot)) return prev;
          const next =
            prev.length === 0
              ? visible
              : (() => {
                  const prevIds = new Set(prev.map((m) => m.id));
                  return [...prev, ...visible.filter((m) => !prevIds.has(m.id))].sort(
                    (a, b) => (b.timestamp || 0) - (a.timestamp || 0),
                  );
                })();
          setChatMessagesMemory(activeConvKey, next);
          return next;
        });
        setLoading(false);
      } catch {
        if (!isStale()) setLoading(false);
      }
    };

    const syncRemoteMessages = async (): Promise<void> => {
      if (isStale()) return;
      const isOnline = Boolean(convexClient?.connectionState().isWebSocketConnected);
      if (!isOnline) {
        if (!isStale()) setLoading(false);
        return;
      }

      try {
        const remoteList = await fetchAgoraHistoryMessages(user.id, targetId, FETCH_LIMIT);
        if (isStale()) return;

        setHasMore(remoteList.length >= FETCH_LIMIT);

        const deletedStr = await AsyncStorage.getItem(CACHE_DEL_KEY);
        const deletedIds = deletedStr ? JSON.parse(deletedStr) : [];
        const deletedSet = new Set<string>(deletedIds);
        if (isStale()) return;

        let remoteMessages = remoteList.filter((m) => !deletedSet.has(m.id));

        setMessages((prev) => {
          if (!isOwnerKeyCurrent(ownerKeySnapshot)) return prev;
          const remoteIds = new Set(remoteMessages.map((m) => m.id));
          const localOnly = prev.filter((m) => !remoteIds.has(m.id) && !deletedSet.has(m.id));

          remoteMessages = remoteMessages.map((remoteMsg) => {
            const localMatch = prev.find((p) => p.id === remoteMsg.id);
            if (!localMatch?.localUri) {
              void autoDownloadMediaInBackground(remoteMsg);
            }
            // 本地已处于终态的搭子邀请不被未同步前的远端邀请态覆盖回退
            const resolvedSubtype =
              remoteMsg.subtype === 'SYNC_PARTNER_INVITE' &&
              (localMatch?.subtype === 'SYNC_PARTNER_ACCEPTED' ||
                localMatch?.subtype === 'SYNC_PARTNER_REJECTED')
                ? localMatch.subtype
                : remoteMsg.subtype;
            return {
              ...remoteMsg,
              subtype: resolvedSubtype,
              clientKey: localMatch?.clientKey || remoteMsg.id,
              localUri: localMatch?.localUri || null,
              localThumbUri: localMatch?.localThumbUri || null,
              remotePath: localMatch?.remotePath ?? null,
              remoteThumbPath: localMatch?.remoteThumbPath ?? null,
              replyTo: remoteMsg.replyTo ?? localMatch?.replyTo ?? null,
              isRead: Boolean(remoteMsg.isRead || localMatch?.isRead),
              ...(localMatch?.status === 'failed' ? { status: 'failed' } : {}),
              ...(localMatch?.resendBlocked ? { resendBlocked: localMatch.resendBlocked } : {}),
            };
          });

          const merged = [...localOnly, ...remoteMessages]
            .filter((m) => !deletedSet.has(m.id))
            .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
          setChatMessagesMemory(activeConvKey, merged);
          AsyncStorage.setItem(CACHE_MSG_KEY, JSON.stringify(merged.slice(0, CACHE_LIMIT))).catch(
            () => {},
          );
          return merged;
        });

        await markAgoraConversationRead(targetId, user.id);
      } catch {
        console.warn('离线状态，使用本地缓存消息');
      } finally {
        if (!isStale()) setLoading(false);
      }
    };

    const fetchMessages = async (): Promise<void> => {
      await loadCachedMessages();
      await syncRemoteMessages();
    };

    void fetchMessages();

    // 断网恢复时静默拉取离线期间对方发来的新消息与已读回执（绝不自动重发本地失败消息）
    const reconnectSub = DeviceEventEmitter.addListener('SYNC_NETWORK_RECONNECTED', () => {
      void syncRemoteMessages();
    });

    const unsub = subscribeAgoraChatEvents({
      onMessagesReceived(incoming, peerAgoraId) {
        if (isStale() || peerAgoraId !== targetAgoraId) return;
        for (const m of incoming) {
          void autoDownloadMediaInBackground(m);
        }
        setMessages((prev) => {
          if (!isOwnerKeyCurrent(ownerKeySnapshot)) return prev;
          const existingIds = new Set(prev.map((x) => x.id));
          const fresh = incoming
            .filter((m) => !existingIds.has(m.id))
            .map((m) => ({ ...m, clientKey: m.clientKey || m.id }));
          if (fresh.length === 0) return prev;
          const next = [...fresh, ...prev].sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
          setChatMessagesMemory(activeConvKey, next);
          AsyncStorage.setItem(CACHE_MSG_KEY, JSON.stringify(next.slice(0, CACHE_LIMIT))).catch(
            () => {},
          );
          return next;
        });
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        void markAgoraConversationRead(targetId, user.id);
      },
      onMessagesRecalled(recalledIds) {
        if (isStale()) return;
        const idSet = new Set(recalledIds);
        setMessages((prev) => {
          if (!isOwnerKeyCurrent(ownerKeySnapshot)) return prev;
          const next = prev.map((m) =>
            idSet.has(m.id)
              ? {
                  ...m,
                  type: 'action' as MessageType,
                  subtype: null,
                  text: m.isMe ? '你撤回了一条消息' : '对方撤回了一条消息',
                  mediaUrl: null,
                  thumbnailUrl: null,
                  replyTo: null,
                }
              : m,
          );
          setChatMessagesMemory(activeConvKey, next);
          AsyncStorage.setItem(CACHE_MSG_KEY, JSON.stringify(next.slice(0, CACHE_LIMIT))).catch(
            () => {},
          );
          return next;
        });
      },
      onConversationCleared(clearedTargetId) {
        if (isStale() || clearedTargetId !== targetId) return;
        setChatMessagesMemory(activeConvKey, []);
        setMessages([]);
        AsyncStorage.multiRemove([CACHE_MSG_KEY, CACHE_DEL_KEY]).catch(() => {});
      },
      onMessagesRead(readMsgIds, peerAgoraId) {
        if (isStale() || peerAgoraId !== targetAgoraId || !readMsgIds.length) return;
        const idSet = new Set(readMsgIds);
        setMessages((prev) => {
          if (!isOwnerKeyCurrent(ownerKeySnapshot)) return prev;
          let changed = false;
          const next = prev.map((m) => {
            if (m.isMe && idSet.has(m.id) && !m.isRead) {
              changed = true;
              return { ...m, isRead: true };
            }
            return m;
          });
          if (!changed) return prev;
          setChatMessagesMemory(activeConvKey, next);
          AsyncStorage.setItem(CACHE_MSG_KEY, JSON.stringify(next.slice(0, CACHE_LIMIT))).catch(
            () => {},
          );
          return next;
        });
      },
      onConversationRead(peerAgoraId) {
        if (isStale() || peerAgoraId !== targetAgoraId) return;
        setMessages((prev) => {
          if (!isOwnerKeyCurrent(ownerKeySnapshot)) return prev;
          let changed = false;
          const next = prev.map((m) => {
            if (m.isMe && m.status !== 'failed' && m.status !== 'error' && !m.isRead) {
              changed = true;
              return { ...m, isRead: true };
            }
            return m;
          });
          if (!changed) return prev;
          setChatMessagesMemory(activeConvKey, next);
          AsyncStorage.setItem(CACHE_MSG_KEY, JSON.stringify(next.slice(0, CACHE_LIMIT))).catch(
            () => {},
          );
          return next;
        });
      },
    });

    return () => {
      cancelled = true;
      setActiveChatPeer(null);
      reconnectSub.remove();
      unsub();
    };
  }, [user, targetId, CACHE_MSG_KEY, CACHE_DEL_KEY, ownerKey, isOwnerKeyCurrent]);

  const saveAndSend = useCallback(
    (newMsg: LocalChatMessage) => {
      const ownerKeySnapshot = ownerKey;
      if (!isOwnerKeyCurrent(ownerKeySnapshot)) return;
      const normalized: LocalChatMessage = {
        ...newMsg,
        clientKey: newMsg.clientKey || newMsg.id,
      };
      setMessages((prev) => {
        if (!isOwnerKeyCurrent(ownerKeySnapshot)) return prev;
        const next = [normalized, ...prev.filter((m) => m.id !== normalized.id)].sort(
          (a, b) => (b.timestamp || 0) - (a.timestamp || 0),
        );
        setChatMessagesMemory(convKey, next);
        AsyncStorage.setItem(CACHE_MSG_KEY, JSON.stringify(next.slice(0, CACHE_LIMIT))).catch(
          () => {},
        );
        return next;
      });
    },
    [CACHE_MSG_KEY, convKey, ownerKey, isOwnerKeyCurrent],
  );

  const patchMessage = useCallback(
    (id: string, patch: Partial<LocalChatMessage>) => {
      const ownerKeySnapshot = ownerKey;
      if (!isOwnerKeyCurrent(ownerKeySnapshot)) return;
      setMessages((prev) => {
        if (!isOwnerKeyCurrent(ownerKeySnapshot)) return prev;
        const next = prev.map((m) =>
          m.id === id ? { ...m, ...patch, clientKey: m.clientKey || m.id } : m,
        );
        setChatMessagesMemory(convKey, next);
        AsyncStorage.setItem(CACHE_MSG_KEY, JSON.stringify(next.slice(0, CACHE_LIMIT))).catch(
          () => {},
        );
        return next;
      });
    },
    [CACHE_MSG_KEY, convKey, ownerKey, isOwnerKeyCurrent],
  );

  const revokeMessage = useCallback(
    async (id: string): Promise<ChatMutationResult | undefined> => {
      if (!user?.id) return undefined;
      const ownerKeySnapshot = ownerKey;
      if (!isOwnerKeyCurrent(ownerKeySnapshot)) return undefined;
      const snap = messagesRef.current.find((m) => m.id === id) ?? null;

      setMessages((prev) => {
        if (!isOwnerKeyCurrent(ownerKeySnapshot)) return prev;
        const next = prev.map((m) =>
          m.id === id
            ? {
                ...m,
                type: 'action' as MessageType,
                subtype: null,
                text: '你撤回了一条消息',
                mediaUrl: null,
                thumbnailUrl: null,
                replyTo: null,
              }
            : m,
        );
        setChatMessagesMemory(convKey, next);
        AsyncStorage.setItem(CACHE_MSG_KEY, JSON.stringify(next.slice(0, CACHE_LIMIT))).catch(
          () => {},
        );
        return next;
      });

      const res = await recallAgoraMessage(id, targetId || undefined);
      if (!isOwnerKeyCurrent(ownerKeySnapshot)) return { ok: false, error: 'OWNER_CHANGED' };
      if (!res.ok) {
        if (snap) {
          setMessages((prev) => {
            if (!isOwnerKeyCurrent(ownerKeySnapshot)) return prev;
            const rolled = prev.map((m) => (m.id === id ? snap : m));
            setChatMessagesMemory(convKey, rolled);
            AsyncStorage.setItem(CACHE_MSG_KEY, JSON.stringify(rolled.slice(0, CACHE_LIMIT))).catch(
              () => {},
            );
            return rolled;
          });
        }
        return { ok: false, error: res.error };
      }
      return { ok: true };
    },
    [user?.id, targetId, CACHE_MSG_KEY, convKey, ownerKey, isOwnerKeyCurrent],
  );

  const deleteMessage = useCallback(
    async (id: string): Promise<void> => {
      const ownerKeySnapshot = ownerKey;
      if (!isOwnerKeyCurrent(ownerKeySnapshot)) return;
      setMessages((prev) => {
        if (!isOwnerKeyCurrent(ownerKeySnapshot)) return prev;
        const next = prev.filter((m) => m.id !== id);
        setChatMessagesMemory(convKey, next);
        AsyncStorage.setItem(CACHE_MSG_KEY, JSON.stringify(next.slice(0, CACHE_LIMIT))).catch(
          () => {},
        );
        return next;
      });

      try {
        const raw = await AsyncStorage.getItem(CACHE_DEL_KEY);
        if (!isOwnerKeyCurrent(ownerKeySnapshot)) return;
        const deletedIds: string[] = raw ? JSON.parse(raw) : [];
        if (!deletedIds.includes(id)) {
          deletedIds.push(id);
          await AsyncStorage.setItem(CACHE_DEL_KEY, JSON.stringify(deletedIds));
        }
      } catch {}

      if (targetId && isOwnerKeyCurrent(ownerKeySnapshot)) {
        await deleteAgoraSingleMessage(targetId, id, user?.id);
      }
    },
    [CACHE_MSG_KEY, CACHE_DEL_KEY, convKey, targetId, user?.id, ownerKey, isOwnerKeyCurrent],
  );

  const loadMoreMessages = useCallback(async (): Promise<void> => {
    if (!user?.id || !targetId || !hasMore || loadingMoreRef.current) return;
    const current = messagesRef.current;
    if (current.length === 0) return;
    const oldestTs = current.reduce(
      (min, m) => (typeof m.timestamp === 'number' && m.timestamp < min ? m.timestamp : min),
      Number.MAX_SAFE_INTEGER,
    );
    if (!Number.isFinite(oldestTs) || oldestTs === Number.MAX_SAFE_INTEGER) return;

    loadingMoreRef.current = true;
    setLoadingMore(true);
    const ownerKeySnapshot = ownerKey;
    try {
      const older = await fetchAgoraHistoryMessages(user.id, targetId, FETCH_LIMIT, oldestTs);
      if (!isOwnerKeyCurrent(ownerKeySnapshot)) return;
      if (older.length < FETCH_LIMIT) {
        setHasMore(false);
      }
      if (older.length === 0) return;

      const deletedStr = await AsyncStorage.getItem(CACHE_DEL_KEY);
      const deletedSet = new Set<string>(deletedStr ? JSON.parse(deletedStr) : []);
      if (!isOwnerKeyCurrent(ownerKeySnapshot)) return;

      const filtered = older.filter((m) => !deletedSet.has(m.id));
      for (const m of filtered) {
        void autoDownloadMediaInBackground(m);
      }
      setMessages((prev) => {
        if (!isOwnerKeyCurrent(ownerKeySnapshot)) return prev;
        const existingIds = new Set(prev.map((m) => m.id));
        const toAdd = filtered
          .filter((m) => !existingIds.has(m.id))
          .map((m) => ({ ...m, clientKey: m.clientKey || m.id }));
        if (toAdd.length === 0) return prev;
        const next = [...prev, ...toAdd].sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
        setChatMessagesMemory(convKey, next);
        return next;
      });
    } catch {
      // 离线静默保留现有消息
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  }, [user, targetId, hasMore, ownerKey, isOwnerKeyCurrent, CACHE_DEL_KEY, convKey]);

  return {
    messages,
    loading,
    loadingMore,
    hasMore,
    loadMoreMessages,
    messagesRef,
    saveAndSend,
    patchMessage,
    revokeMessage,
    deleteMessage,
    formatDbMsg,
    CACHE_MSG_KEY,
    CACHE_DEL_KEY,
    ownerKey: dataOwnerKey,
  };
}
// --- END OF FILE src/hooks/chat/useChatMessages.ts ---
