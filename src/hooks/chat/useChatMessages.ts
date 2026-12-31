// --- START OF FILE src/hooks/chat/useChatMessages.ts ---
import { useState, useRef, useCallback, useEffect } from 'react';
import type { MutableRefObject } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Haptics from 'expo-haptics';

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

  const { ownerKey, isOwnerKeyCurrent } = useOwnerKey();
  const [dataOwnerKey, setDataOwnerKey] = useState(ownerKey);

  const prevOwnerKeyRef = useRef(ownerKey);
  useEffect(() => {
    if (prevOwnerKeyRef.current === ownerKey) return;
    prevOwnerKeyRef.current = ownerKey;
    setMessages([]);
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
          setMessages([]);
          return;
        }
        const cachedMsgs = JSON.parse(cachedStr);
        if (!Array.isArray(cachedMsgs) || cachedMsgs.length === 0) {
          setMessages([]);
          return;
        }

        const deletedStr = await AsyncStorage.getItem(CACHE_DEL_KEY);
        const deletedSet = new Set<string>(deletedStr ? JSON.parse(deletedStr) : []);
        const visible = (cachedMsgs as LocalChatMessage[]).filter((m) => !deletedSet.has(m.id));

        if (isStale()) return;
        setMessages(visible);
        setLoading(false);
      } catch {}
    };

    const fetchMessages = async (): Promise<void> => {
      await loadCachedMessages();
      if (isStale()) return;

      try {
        const remoteList = await fetchAgoraHistoryMessages(user.id, targetId, FETCH_LIMIT);
        if (isStale()) return;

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
            return {
              ...remoteMsg,
              localUri: localMatch?.localUri || null,
              localThumbUri: localMatch?.localThumbUri || null,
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

        await markAgoraConversationRead(targetId);
      } catch {
        console.warn('离线状态，使用本地缓存消息');
      } finally {
        if (!isStale()) setLoading(false);
      }
    };

    void fetchMessages();

    const unsub = subscribeAgoraChatEvents({
      onMessagesReceived(incoming, peerAgoraId) {
        if (isStale() || peerAgoraId !== targetAgoraId) return;
        for (const m of incoming) {
          void autoDownloadMediaInBackground(m);
        }
        setMessages((prev) => {
          if (!isOwnerKeyCurrent(ownerKeySnapshot)) return prev;
          const existingIds = new Set(prev.map((x) => x.id));
          const fresh = incoming.filter((m) => !existingIds.has(m.id));
          if (fresh.length === 0) return prev;
          const next = [...fresh, ...prev].sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
          AsyncStorage.setItem(CACHE_MSG_KEY, JSON.stringify(next.slice(0, CACHE_LIMIT))).catch(
            () => {},
          );
          return next;
        });
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
        void markAgoraConversationRead(targetId);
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
      unsub();
    };
  }, [user, targetId, CACHE_MSG_KEY, CACHE_DEL_KEY, ownerKey, isOwnerKeyCurrent]);

  const saveAndSend = useCallback(
    (newMsg: LocalChatMessage) => {
      const normalized: LocalChatMessage = {
        ...newMsg,
        clientKey: newMsg.clientKey || newMsg.id,
      };
      setMessages((prev) => {
        const next = [normalized, ...prev.filter((m) => m.id !== normalized.id)].sort(
          (a, b) => (b.timestamp || 0) - (a.timestamp || 0),
        );
        AsyncStorage.setItem(CACHE_MSG_KEY, JSON.stringify(next.slice(0, CACHE_LIMIT))).catch(
          () => {},
        );
        return next;
      });
    },
    [CACHE_MSG_KEY],
  );

  const patchMessage = useCallback(
    (id: string, patch: Partial<LocalChatMessage>) => {
      setMessages((prev) => {
        const next = prev.map((m) =>
          m.id === id ? { ...m, ...patch, clientKey: m.clientKey || m.id } : m,
        );
        AsyncStorage.setItem(CACHE_MSG_KEY, JSON.stringify(next.slice(0, CACHE_LIMIT))).catch(
          () => {},
        );
        return next;
      });
    },
    [CACHE_MSG_KEY],
  );

  const revokeMessage = useCallback(
    async (id: string): Promise<ChatMutationResult | undefined> => {
      if (!user?.id) return undefined;
      const snap = messagesRef.current.find((m) => m.id === id) ?? null;

      setMessages((prev) => {
        const next = prev.map((m) =>
          m.id === id
            ? {
                ...m,
                type: 'action' as MessageType,
                subtype: null,
                text: '你撤回了一条消息',
                mediaUrl: null,
                thumbnailUrl: null,
              }
            : m,
        );
        AsyncStorage.setItem(CACHE_MSG_KEY, JSON.stringify(next.slice(0, CACHE_LIMIT))).catch(
          () => {},
        );
        return next;
      });

      const res = await recallAgoraMessage(id, targetId || undefined);
      if (!res.ok) {
        if (snap) {
          setMessages((prev) => {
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
    [user?.id, targetId, CACHE_MSG_KEY],
  );

  const deleteMessage = useCallback(
    async (id: string): Promise<void> => {
      setMessages((prev) => {
        const next = prev.filter((m) => m.id !== id);
        AsyncStorage.setItem(CACHE_MSG_KEY, JSON.stringify(next.slice(0, CACHE_LIMIT))).catch(
          () => {},
        );
        return next;
      });

      try {
        const raw = await AsyncStorage.getItem(CACHE_DEL_KEY);
        const deletedIds: string[] = raw ? JSON.parse(raw) : [];
        if (!deletedIds.includes(id)) {
          deletedIds.push(id);
          await AsyncStorage.setItem(CACHE_DEL_KEY, JSON.stringify(deletedIds));
        }
      } catch {}

      if (targetId) {
        await deleteAgoraSingleMessage(targetId, id);
      }
    },
    [CACHE_MSG_KEY, CACHE_DEL_KEY, targetId],
  );

  return {
    messages,
    loading,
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
