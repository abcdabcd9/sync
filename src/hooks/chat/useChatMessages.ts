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
  const [messages, setMessages] = useState<LocalChatMessage[]>([]);
  const [loading, setLoading] = useState(Boolean(user && targetId));
  const [loadingMore, setLoadingMore] = useState(false);
  const [hasMore, setHasMore] = useState(false);
  const loadingMoreRef = useRef(false);

  const { ownerKey, isOwnerKeyCurrent } = useOwnerKey();
  const [dataOwnerKey, setDataOwnerKey] = useState(ownerKey);

  const prevOwnerKeyRef = useRef(ownerKey);
  useEffect(() => {
    if (prevOwnerKeyRef.current === ownerKey) return;
    prevOwnerKeyRef.current = ownerKey;
    setMessages([]);
    setHasMore(false);
    setDataOwnerKey(ownerKey);
  }, [ownerKey]);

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
    const targetAgoraId = toAgoraUserId(targetId);
    const isStale = (): boolean => cancelled || !isOwnerKeyCurrent(ownerKeySnapshot);

    // 登记当前打开的会话对象（避免当前聊着天还弹重复本地通知）
    setActiveChatPeer(targetId);

    const loadCachedMessages = async (): Promise<void> => {
      if (isStale()) return;
      try {
        const cachedStr = await AsyncStorage.getItem(CACHE_MSG_KEY);
        if (isStale()) return;
        if (!cachedStr) {
          // 首次进入无缓存会话时不清空首帧乐观消息，且立即解除阻塞态避免骨架/白屏卡死
          setLoading(false);
          return;
        }
        const cachedMsgs = JSON.parse(cachedStr);
        if (!Array.isArray(cachedMsgs) || cachedMsgs.length === 0) {
          setLoading(false);
          return;
        }

        const deletedStr = await AsyncStorage.getItem(CACHE_DEL_KEY);
        const deletedSet = new Set<string>(deletedStr ? JSON.parse(deletedStr) : []);
        const visible = (cachedMsgs as LocalChatMessage[]).filter((m) => !deletedSet.has(m.id));

        if (isStale()) return;
        // 函数式合并而非直接覆盖，保护首帧写入的乐观消息（如位置分享回调）
        setMessages((prev) => {
          if (!isOwnerKeyCurrent(ownerKeySnapshot)) return prev;
          if (prev.length === 0) return visible;
          const prevIds = new Set(prev.map((m) => m.id));
          const merged = [...prev, ...visible.filter((m) => !prevIds.has(m.id))].sort(
            (a, b) => (b.timestamp || 0) - (a.timestamp || 0),
          );
          return merged;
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
          AsyncStorage.setItem(CACHE_MSG_KEY, JSON.stringify(next.slice(0, CACHE_LIMIT))).catch(
            () => {},
          );
          return next;
        });
      },
      onConversationCleared(clearedTargetId) {
        if (isStale() || clearedTargetId !== targetId) return;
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
        AsyncStorage.setItem(CACHE_MSG_KEY, JSON.stringify(next.slice(0, CACHE_LIMIT))).catch(
          () => {},
        );
        return next;
      });
    },
    [CACHE_MSG_KEY, ownerKey, isOwnerKeyCurrent],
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
        AsyncStorage.setItem(CACHE_MSG_KEY, JSON.stringify(next.slice(0, CACHE_LIMIT))).catch(
          () => {},
        );
        return next;
      });
    },
    [CACHE_MSG_KEY, ownerKey, isOwnerKeyCurrent],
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
    [user?.id, targetId, CACHE_MSG_KEY, ownerKey, isOwnerKeyCurrent],
  );

  const deleteMessage = useCallback(
    async (id: string): Promise<void> => {
      const ownerKeySnapshot = ownerKey;
      if (!isOwnerKeyCurrent(ownerKeySnapshot)) return;
      setMessages((prev) => {
        if (!isOwnerKeyCurrent(ownerKeySnapshot)) return prev;
        const next = prev.filter((m) => m.id !== id);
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
    [CACHE_MSG_KEY, CACHE_DEL_KEY, targetId, user?.id, ownerKey, isOwnerKeyCurrent],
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
        return [...prev, ...toAdd].sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
      });
    } catch {
      // 离线静默保留现有消息
    } finally {
      loadingMoreRef.current = false;
      setLoadingMore(false);
    }
  }, [user, targetId, hasMore, ownerKey, isOwnerKeyCurrent, CACHE_DEL_KEY]);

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
