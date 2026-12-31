import {
  ChatClient,
  ChatConversationType,
  ChatCustomMessageBody,
  ChatFetchMessageOptions,
  ChatMessage,
  ChatMessageChatType,
  ChatMessageType,
  ChatOptions,
  type ChatRecalledMessageInfo,
  ChatSearchDirection,
  ChatTextMessageBody,
} from 'react-native-agora-chat';
import { api } from '../../convex/_generated/api';
import { convexClient } from './convex';
import { presentLocalChatNotification } from '../hooks/usePushNotifications';
import type { LocalChatMessage } from '../hooks/chat/useChatMessages';
import type { MessageSubtype, MessageType } from '../types/chat';

const CUSTOM_EVENT_SYNC_MSG = 'sync_chat_payload_v1';

export interface AgoraChatEventHandlers {
  onMessagesReceived?: (messages: LocalChatMessage[], peerAgoraId: string) => void;
  onMessagesRecalled?: (recalledIds: string[]) => void;
  onMessagesRead?: (readMsgIds: string[], peerAgoraId: string) => void;
  onConversationRead?: (peerAgoraId: string) => void;
}

export interface AgoraConversationSummary {
  peerAgoraId: string;
  preview: string;
  lastTimestamp: number;
  unreadCount: number;
}

export function toAgoraUserId(convexUserId: string): string {
  return convexUserId.toLowerCase().replace(/[^a-z0-9_-]/g, '_').slice(0, 64);
}

let initializedAppKey: string | null = null;
let connectedConvexUserId: string | null = null;
let connectedAgoraUserId: string | null = null;
let connectPromise: Promise<boolean> | null = null;
let listenerRegistered = false;
let activeChatPeerAgoraId: string | null = null;

const subscribers = new Set<AgoraChatEventHandlers>();
// 映射 agoraUserId -> 真实显示名（用于本地通知弹窗标题）
const peerNameLookup = new Map<string, string>();
// 映射 agoraUserId -> Convex userId（用于点击通知跳转）
const peerConvexIdLookup = new Map<string, string>();

export function registerPeerDirectory(
  peers: { id: string; displayName: string }[],
): void {
  for (const p of peers) {
    if (!p.id) continue;
    const aid = toAgoraUserId(p.id);
    peerConvexIdLookup.set(aid, p.id);
    if (p.displayName) peerNameLookup.set(aid, p.displayName);
  }
}

export function setActiveChatPeer(convexPeerId: string | null): void {
  activeChatPeerAgoraId = convexPeerId ? toAgoraUserId(convexPeerId) : null;
}

export function subscribeAgoraChatEvents(handler: AgoraChatEventHandlers): () => void {
  subscribers.add(handler);
  return () => {
    subscribers.delete(handler);
  };
}

export function formatAgoraPreview(msg: LocalChatMessage | null | undefined): string {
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
  if (msg.type === 'action') return msg.text || '撤回了一条消息';
  return msg.text || '暂无新消息';
}

/**
 * 将 Agora ChatMessage 转换为 Sync 客户端统一 LocalChatMessage
 */
export function agoraToLocalMessage(
  msg: ChatMessage,
  selfAgoraUserId: string,
): LocalChatMessage {
  const isMe = msg.from === selfAgoraUserId;
  const ts = msg.serverTime || msg.localTime || Date.now();
  const baseId = msg.msgId || String(ts);

  if (msg.body.type === ChatMessageType.TXT) {
    const txt = (msg.body as ChatTextMessageBody).content || '';
    const attrs = (msg.attributes ?? {}) as Record<string, unknown>;
    const subtype = (typeof attrs.subtype === 'string' ? attrs.subtype : null) as MessageSubtype;
    return {
      id: baseId,
      type: (typeof attrs.syncType === 'string' ? attrs.syncType : 'text') as MessageType,
      subtype,
      text: txt,
      mediaUrl: null,
      thumbnailUrl: null,
      duration: 0,
      isMe,
      isRead: Boolean(msg.hasReadAck),
      timestamp: ts,
    };
  }

  if (msg.body.type === ChatMessageType.CUSTOM) {
    const custom = msg.body as ChatCustomMessageBody;
    const params = (custom.params ?? {}) as Record<string, string>;
    const syncType = (params.syncType || 'text') as MessageType;
    const subtype = (params.subtype || null) as MessageSubtype;
    return {
      id: baseId,
      type: syncType,
      subtype,
      text: params.text ?? null,
      mediaUrl: params.mediaUrl || null,
      thumbnailUrl: params.thumbnailUrl || null,
      duration: params.duration ? Number(params.duration) || 0 : 0,
      isMe,
      isRead: Boolean(msg.hasReadAck),
      timestamp: ts,
    };
  }

  return {
    id: baseId,
    type: 'text',
    subtype: null,
    text: '[暂不支持的消息类型]',
    mediaUrl: null,
    thumbnailUrl: null,
    duration: 0,
    isMe,
    isRead: Boolean(msg.hasReadAck),
    timestamp: ts,
  };
}

function attachGlobalListeners(): void {
  if (listenerRegistered) return;
  try {
    const client = ChatClient.getInstance();
    client.chatManager.addMessageListener({
      onMessagesReceived(messages: ChatMessage[]) {
        if (!connectedAgoraUserId || !Array.isArray(messages)) return;
        const grouped = new Map<string, LocalChatMessage[]>();
        for (const m of messages) {
          const peer = m.from === connectedAgoraUserId ? m.to : m.from;
          const local = agoraToLocalMessage(m, connectedAgoraUserId);
          const list = grouped.get(peer) ?? [];
          list.push(local);
          grouped.set(peer, list);
        }
        for (const [peerAgoraId, list] of grouped.entries()) {
          for (const sub of subscribers) {
            try {
              sub.onMessagesReceived?.(list, peerAgoraId);
            } catch {}
          }
          // 若当前不在该好友聊天室内，触发本机系统弹窗（国内无谷歌安卓同样秒弹）
          if (peerAgoraId !== activeChatPeerAgoraId) {
            const latest = list[list.length - 1];
            const peerConvexId = peerConvexIdLookup.get(peerAgoraId) ?? peerAgoraId;
            const title = peerNameLookup.get(peerAgoraId) || 'Sync 新消息';
            void presentLocalChatNotification({
              title,
              body: formatAgoraPreview(latest),
              targetId: peerConvexId,
              targetName: title,
            });
          }
        }
      },
      onMessagesRecalledInfo(infos: ChatRecalledMessageInfo[]) {
        const ids = infos.map((item) => item.recalledMessageId).filter(Boolean);
        if (!ids.length) return;
        for (const sub of subscribers) {
          try {
            sub.onMessagesRecalled?.(ids);
          } catch {}
        }
      },
      onMessagesRead(messages: ChatMessage[]) {
        if (!Array.isArray(messages) || messages.length === 0) return;
        const grouped = new Map<string, string[]>();
        for (const m of messages) {
          const peer = m.from === connectedAgoraUserId ? m.to : m.from;
          if (!peer || !m.msgId) continue;
          const ids = grouped.get(peer) ?? [];
          ids.push(m.msgId);
          grouped.set(peer, ids);
        }
        for (const [peerAgoraId, ids] of grouped.entries()) {
          for (const sub of subscribers) {
            try {
              sub.onMessagesRead?.(ids, peerAgoraId);
            } catch {}
          }
        }
      },
      onConversationRead(from: string) {
        for (const sub of subscribers) {
          try {
            sub.onConversationRead?.(from);
          } catch {}
        }
      },
    });
    listenerRegistered = true;
  } catch (e) {
    console.warn('⚠️ 注册 Agora Chat 监听器失败:', (e as { message?: string } | null)?.message ?? e);
  }
}

/**
 * 确保当前登录用户已连接 Agora Chat（幂等、并发去重）。
 */
export async function ensureAgoraChatConnected(convexUserId: string): Promise<boolean> {
  if (!convexUserId || !convexClient) return false;
  if (connectedConvexUserId === convexUserId && connectedAgoraUserId) {
    return true;
  }
  if (connectPromise) return connectPromise;

  connectPromise = (async () => {
    try {
      const creds = await convexClient.action(api.agora.getChatToken, {});
      const client = ChatClient.getInstance();

      if (initializedAppKey !== creds.appKey) {
        const options = ChatOptions.withAppKey({
          appKey: creds.appKey,
          autoLogin: false,
          debugModel: false,
          requireAck: true,
        });
        await client.init(options);
        initializedAppKey = creds.appKey;
      }

      const alreadyLoggedIn = await client.isLoginBefore().catch(() => false);
      const curUser = await client.getCurrentUsername().catch(() => '');
      if (alreadyLoggedIn && curUser && curUser !== creds.agoraUserId) {
        await client.logout(false).catch(() => {});
      }

      if (!alreadyLoggedIn || curUser !== creds.agoraUserId) {
        try {
          await client.loginWithToken(creds.agoraUserId, creds.token);
        } catch (loginErr) {
          const msg = String((loginErr as { description?: string; message?: string } | null)?.description ?? (loginErr as { message?: string } | null)?.message ?? '');
          // Error 200 = USER_ALREADY_LOGIN，视为已登录成功
          if (!/already\s*log/i.test(msg) && !/\b200\b/.test(msg)) {
            throw loginErr;
          }
        }
      }

      connectedConvexUserId = convexUserId;
      connectedAgoraUserId = creds.agoraUserId;
      attachGlobalListeners();
      return true;
    } catch (e) {
      console.warn('⚠️ Agora Chat 连接失败（需重新打包含原生 SDK 的 Dev Build）:', (e as { message?: string } | null)?.message ?? e);
      return false;
    } finally {
      connectPromise = null;
    }
  })();

  return connectPromise;
}

export async function logoutAgoraChat(): Promise<void> {
  connectedConvexUserId = null;
  connectedAgoraUserId = null;
  activeChatPeerAgoraId = null;
  try {
    const client = ChatClient.getInstance();
    await client.logout(true);
  } catch {
    // 未初始化或离线环境静默忽略
  }
}

export interface SendAgoraPayload {
  type: MessageType;
  subtype?: MessageSubtype;
  text?: string | null;
  mediaUrl?: string | null;
  thumbnailUrl?: string | null;
  duration?: number;
}

export async function sendAgoraChatMessage(
  selfConvexUserId: string,
  targetConvexUserId: string,
  payload: SendAgoraPayload,
): Promise<{ ok: boolean; msgId?: string; error?: string }> {
  const ready = await ensureAgoraChatConnected(selfConvexUserId);
  if (!ready) {
    return { ok: false, error: 'IM 通道未连接' };
  }
  const targetAgoraId = toAgoraUserId(targetConvexUserId);

  let msg: ChatMessage;
  if (payload.type === 'text' && !payload.subtype) {
    msg = ChatMessage.createTextMessage(
      targetAgoraId,
      payload.text || '',
      ChatMessageChatType.PeerChat,
    );
  } else {
    const params: Record<string, string> = {
      syncType: payload.type,
      ...(payload.subtype ? { subtype: String(payload.subtype) } : {}),
      ...(payload.text ? { text: payload.text } : {}),
      ...(payload.mediaUrl ? { mediaUrl: payload.mediaUrl } : {}),
      ...(payload.thumbnailUrl ? { thumbnailUrl: payload.thumbnailUrl } : {}),
      ...(payload.duration ? { duration: String(payload.duration) } : {}),
    };
    msg = ChatMessage.createCustomMessage(
      targetAgoraId,
      CUSTOM_EVENT_SYNC_MSG,
      ChatMessageChatType.PeerChat,
      { params },
    );
  }

  return await new Promise((resolve) => {
    ChatClient.getInstance()
      .chatManager.sendMessage(msg, {
        onSuccess(sentMsg) {
          resolve({ ok: true, msgId: sentMsg.msgId });
        },
        onError(_localMsgId, error) {
          resolve({ ok: false, error: error.description || String(error.code) });
        },
      })
      .catch((err) => {
        resolve({ ok: false, error: (err as { message?: string } | null)?.message ?? String(err) });
      });
  });
}

export async function fetchAgoraHistoryMessages(
  selfConvexUserId: string,
  targetConvexUserId: string,
  limit: number = 50,
): Promise<LocalChatMessage[]> {
  const ready = await ensureAgoraChatConnected(selfConvexUserId);
  if (!ready || !connectedAgoraUserId) return [];
  const targetAgoraId = toAgoraUserId(targetConvexUserId);
  const selfAgoraId = connectedAgoraUserId;

  try {
    const manager = ChatClient.getInstance().chatManager;
    // 先尝试从云端漫游拉取最新历史，失败则回退到本机 SQLite 缓存
    const cursorRes = await manager
      .fetchHistoryMessagesByOptions(targetAgoraId, ChatConversationType.PeerChat, {
        pageSize: limit,
        options: new ChatFetchMessageOptions({
          direction: ChatSearchDirection.UP,
          startTs: -1,
          endTs: -1,
          needSave: true,
        }),
      })
      .catch(() => null);

    let list: ChatMessage[] = cursorRes?.list ?? [];
    if (list.length === 0) {
      const conv = await manager.getConversation(targetAgoraId, ChatConversationType.PeerChat, true);
      if (conv) {
        list = await conv.getMessages('', ChatSearchDirection.UP, limit).catch(() => []);
      }
    }

    return list
      .map((m) => agoraToLocalMessage(m, selfAgoraId))
      .sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
  } catch {
    return [];
  }
}

export async function fetchAgoraConversationSummaries(
  selfConvexUserId: string,
): Promise<Record<string, AgoraConversationSummary>> {
  const ready = await ensureAgoraChatConnected(selfConvexUserId);
  if (!ready || !connectedAgoraUserId) return {};
  const selfAgoraId = connectedAgoraUserId;

  try {
    const convs = await ChatClient.getInstance().chatManager.getAllConversations();
    const out: Record<string, AgoraConversationSummary> = {};
    for (const conv of convs) {
      const latest = await conv.getLatestMessage().catch(() => undefined);
      const unreadCount = await conv.getUnreadCount().catch(() => 0);
      const localLatest = latest ? agoraToLocalMessage(latest, selfAgoraId) : null;
      out[conv.convId] = {
        peerAgoraId: conv.convId,
        preview: localLatest ? formatAgoraPreview(localLatest) : '',
        lastTimestamp: localLatest?.timestamp ?? 0,
        unreadCount: unreadCount || 0,
      };
    }
    return out;
  } catch {
    return {};
  }
}

export async function markAgoraConversationRead(targetConvexUserId: string): Promise<void> {
  if (!connectedAgoraUserId) return;
  try {
    const targetAgoraId = toAgoraUserId(targetConvexUserId);
    await ChatClient.getInstance().chatManager.markAllMessagesAsRead(
      targetAgoraId,
      ChatConversationType.PeerChat,
    );
    await ChatClient.getInstance()
      .chatManager.sendConversationReadAck(targetAgoraId)
      .catch(() => {});
  } catch {}
}

export async function recallAgoraMessage(msgId: string): Promise<{ ok: boolean; error?: string }> {
  try {
    await ChatClient.getInstance().chatManager.recallMessage(msgId);
    return { ok: true };
  } catch (e) {
    return {
      ok: false,
      error: (e as { description?: string; message?: string } | null)?.description
        ?? (e as { message?: string } | null)?.message
        ?? '撤回失败',
    };
  }
}

export async function deleteAgoraConversation(targetConvexUserId: string): Promise<void> {
  try {
    const targetAgoraId = toAgoraUserId(targetConvexUserId);
    await ChatClient.getInstance().chatManager.deleteConversation(targetAgoraId, true);
  } catch {}
}

export async function deleteAgoraSingleMessage(
  targetConvexUserId: string,
  msgId: string,
): Promise<void> {
  try {
    const targetAgoraId = toAgoraUserId(targetConvexUserId);
    const conv = await ChatClient.getInstance().chatManager.getConversation(
      targetAgoraId,
      ChatConversationType.PeerChat,
      false,
    );
    if (conv) {
      await conv.deleteMessage(msgId);
    }
  } catch {}
}

export async function searchAgoraMessages(
  selfConvexUserId: string,
  targetConvexUserId: string,
  keyword: string,
): Promise<LocalChatMessage[]> {
  const ready = await ensureAgoraChatConnected(selfConvexUserId);
  if (!ready || !connectedAgoraUserId) return [];
  const targetAgoraId = toAgoraUserId(targetConvexUserId);
  try {
    const hits = await ChatClient.getInstance().chatManager.getMessagesWithKeyword(
      targetAgoraId,
      ChatConversationType.PeerChat,
      keyword,
      ChatSearchDirection.UP,
      -1,
      50,
    );
    return hits.map((m) => agoraToLocalMessage(m, connectedAgoraUserId!));
  } catch {
    return [];
  }
}

export async function getTotalAgoraUnreadCount(selfConvexUserId: string): Promise<number> {
  const ready = await ensureAgoraChatConnected(selfConvexUserId);
  if (!ready) return 0;
  try {
    return await ChatClient.getInstance().chatManager.getUnreadCount();
  } catch {
    return 0;
  }
}
