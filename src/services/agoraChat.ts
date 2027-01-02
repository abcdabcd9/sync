import type {
  ChatCustomMessageBody,
  ChatMessage,
  ChatRecalledMessageInfo,
  ChatTextMessageBody,
} from 'react-native-agora-chat';
import * as Crypto from 'expo-crypto';
import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { convexClient } from './convex';
import { hasNativeModule, isExpoGoRuntime } from './nativeRuntime';
import { presentLocalChatNotification } from '../hooks/usePushNotifications';
import { dismissInAppNotification } from './inAppNotificationBus';
import { isPeerMutedSnapshot } from '../hooks/chat/useChatPrefs';
import { enqueueOutboxOp } from './offlineOutbox';
import type { LocalChatMessage } from '../hooks/chat/useChatMessages';
import type { ChatReplyQuote, MessageSubtype, MessageType } from '../types/chat';

type AgoraChatModule = typeof import('react-native-agora-chat');

const CUSTOM_EVENT_SYNC_MSG = 'sync_chat_payload_v1';

let cachedChatModule: AgoraChatModule | null | undefined;

function loadAgoraChatModule(): AgoraChatModule | null {
  if (cachedChatModule !== undefined) return cachedChatModule;
  if (isExpoGoRuntime() || !hasNativeModule('ChatSdk')) {
    cachedChatModule = null;
    return null;
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    cachedChatModule = require('react-native-agora-chat') as AgoraChatModule;
  } catch {
    cachedChatModule = null;
  }
  return cachedChatModule;
}

/**
 * 当前宿主环境是否包含原生 Agora Chat SDK（Expo Go 自动降级为 Convex 实时消息通道）。
 */
export function isAgoraChatAvailable(): boolean {
  return loadAgoraChatModule() !== null;
}

export interface AgoraChatEventHandlers {
  onMessagesReceived?: (messages: LocalChatMessage[], peerAgoraId: string) => void;
  onMessagesRecalled?: (recalledIds: string[]) => void;
  onMessagesRead?: (readMsgIds: string[], peerAgoraId: string) => void;
  onConversationRead?: (peerAgoraId: string) => void;
  /** 本机主动清空/已读某会话时触发，用于刷新会话列表未读红点 */
  onSelfReadConversation?: (targetConvexId: string) => void;
  /** 本机主动清空某会话记录时触发，用于同步清空已挂载的聊天室与列表预览 */
  onConversationCleared?: (targetConvexId: string) => void;
  /** 本机刚发出一条消息时触发，用于即时刷新会话列表/iPad 分栏预览 */
  onMessageSent?: (msg: LocalChatMessage, targetConvexId: string) => void;
  /** 本机删除单条消息时触发，用于同步刷新会话列表预览 */
  onMessageDeleted?: (targetConvexId: string, msgId: string) => void;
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
let agoraNativeConnected = false;
let connectEpoch = 0;
let connectPromise: Promise<boolean> | null = null;
let connectPromiseUserId: string | null = null;
let listenerRegistered = false;
let activeChatPeerAgoraId: string | null = null;
let activeChatPeerConvexId: string | null = null;

function isConvexWsConnected(): boolean {
  try {
    return Boolean(convexClient?.connectionState().isWebSocketConnected);
  } catch {
    return false;
  }
}

async function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label}_TIMEOUT`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const MAX_SEEN_IDS = 2000;
function trackSeenId(set: Set<string>, id: string): boolean {
  if (!id || set.has(id)) return false;
  set.add(id);
  if (set.size > MAX_SEEN_IDS) {
    const oldest = set.values().next().value;
    if (oldest !== undefined) set.delete(oldest);
  }
  return true;
}

// Convex 实时事件监听（供 Expo Go 零原生降级，及与 Dev Build 互通）
let convexWatchUnsub: (() => void) | null = null;
let convexWatchUserId: string | null = null;
let convexBaselineReady = false;
const seenIncomingIds = new Set<string>();
const seenRecalledIds = new Set<string>();
const seenReadReceiptIds = new Set<string>();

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
  activeChatPeerConvexId = convexPeerId ?? null;
  activeChatPeerAgoraId = convexPeerId ? toAgoraUserId(convexPeerId) : null;
  if (convexPeerId) {
    dismissInAppNotification(convexPeerId);
  }
}

export function getActiveChatPeer(): string | null {
  return activeChatPeerAgoraId;
}

export function getActiveChatConvexPeerId(): string | null {
  return activeChatPeerConvexId;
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
  if (msg.subtype === 'SYNC_PARTNER_CANCELLED') return '已取消健康搭子邀请';
  if (msg.subtype === 'SYNC_PARTNER_UNBOUND') return '已解除健康守护伴侣关系';
  if (msg.type === 'action') return msg.text || '撤回了一条消息';
  const rawText = (msg.text || '').trim();
  if (rawText === '[拍一拍]') return msg.isMe ? '你拍了拍对方' : '拍了拍你';
  if (rawText === '[拍一拍] 自己') return msg.isMe ? '你拍了拍自己' : '拍了拍自己';
  if (rawText.startsWith('[拍一拍]')) {
    return rawText.replace(/^\[拍一拍\]\s*/, '').trim() || '拍了拍你';
  }
  return msg.text || '暂无新消息';
}

function dispatchIncomingMessages(peerAgoraId: string, list: LocalChatMessage[], notifyLocal: boolean): void {
  const fresh = list.filter((m) => trackSeenId(seenIncomingIds, m.id));
  if (!fresh.length) return;

  for (const sub of subscribers) {
    try {
      sub.onMessagesReceived?.(fresh, peerAgoraId);
    } catch {}
  }

  if (notifyLocal && peerAgoraId !== activeChatPeerAgoraId) {
    const latest = fresh[fresh.length - 1];
    if (latest && !latest.isMe) {
      const peerConvexId = peerConvexIdLookup.get(peerAgoraId) ?? peerAgoraId;
      if (!isPeerMutedSnapshot(connectedConvexUserId, peerConvexId)) {
        const title = peerNameLookup.get(peerAgoraId) || 'Sync 新消息';
        void presentLocalChatNotification({
          title,
          body: formatAgoraPreview(latest),
          targetId: peerConvexId,
          targetName: title,
        });
      }
    }
  }
}

function dispatchRecalledIds(ids: string[]): void {
  const fresh = ids.filter((id) => trackSeenId(seenRecalledIds, id));
  if (!fresh.length) return;
  for (const sub of subscribers) {
    try {
      sub.onMessagesRecalled?.(fresh);
    } catch {}
  }
}

function dispatchReadReceiptIds(peerAgoraId: string, ids: string[]): void {
  const fresh = ids.filter((id) => trackSeenId(seenReadReceiptIds, id));
  if (!fresh.length) return;
  for (const sub of subscribers) {
    try {
      sub.onMessagesRead?.(fresh, peerAgoraId);
    } catch {}
  }
}

function parseReplyToJson(raw: unknown): ChatReplyQuote | null {
  if (!raw || typeof raw !== 'string') return null;
  try {
    const parsed = JSON.parse(raw) as Partial<ChatReplyQuote> | null;
    if (!parsed || typeof parsed.msgId !== 'string' || !parsed.msgId.trim()) return null;
    const contextBefore =
      typeof parsed.contextBefore === 'string' && parsed.contextBefore.length > 0
        ? parsed.contextBefore.slice(0, 48)
        : undefined;
    const contextAfter =
      typeof parsed.contextAfter === 'string' && parsed.contextAfter.length > 0
        ? parsed.contextAfter.slice(0, 48)
        : undefined;
    return {
      msgId: parsed.msgId.trim().slice(0, 128),
      senderName: typeof parsed.senderName === 'string' ? parsed.senderName.trim().slice(0, 48) : '',
      type: typeof parsed.type === 'string' ? parsed.type.trim().slice(0, 32) : 'text',
      preview: typeof parsed.preview === 'string' ? parsed.preview.trim().slice(0, 500) : '',
      ...(contextBefore ? { contextBefore } : {}),
      ...(contextAfter ? { contextAfter } : {}),
    };
  } catch {
    return null;
  }
}

function serializeReplyTo(replyTo?: ChatReplyQuote | null): string | undefined {
  if (!replyTo || !replyTo.msgId?.trim()) return undefined;
  const contextBefore =
    typeof replyTo.contextBefore === 'string' && replyTo.contextBefore.length > 0
      ? replyTo.contextBefore.slice(0, 48)
      : undefined;
  const contextAfter =
    typeof replyTo.contextAfter === 'string' && replyTo.contextAfter.length > 0
      ? replyTo.contextAfter.slice(0, 48)
      : undefined;
  return JSON.stringify({
    msgId: replyTo.msgId.trim().slice(0, 128),
    senderName: (replyTo.senderName || '').trim().slice(0, 48),
    type: (replyTo.type || 'text').trim().slice(0, 32),
    preview: (replyTo.preview || '').trim().slice(0, 500),
    ...(contextBefore ? { contextBefore } : {}),
    ...(contextAfter ? { contextAfter } : {}),
  });
}

/**
 * 将 Agora ChatMessage 转换为 Sync 客户端统一 LocalChatMessage
 */
export function agoraToLocalMessage(
  msg: ChatMessage,
  selfAgoraUserId: string,
): LocalChatMessage {
  const mod = loadAgoraChatModule();
  const isMe = msg.from === selfAgoraUserId;
  const ts = msg.serverTime || msg.localTime || Date.now();
  const baseId = msg.msgId || String(ts);

  if (mod && msg.body.type === mod.ChatMessageType.TXT) {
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
      replyTo: parseReplyToJson(attrs.replyToJson),
      isMe,
      isRead: Boolean(msg.hasReadAck),
      timestamp: ts,
    };
  }

  if (mod && msg.body.type === mod.ChatMessageType.CUSTOM) {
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
      replyTo: parseReplyToJson(params.replyToJson),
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

function attachConvexActivityWatcher(convexUserId: string): void {
  if (!convexClient) return;
  if (convexWatchUserId === convexUserId && convexWatchUnsub) return;

  convexWatchUnsub?.();
  convexWatchUnsub = null;
  convexWatchUserId = convexUserId;
  convexBaselineReady = false;
  seenIncomingIds.clear();
  seenRecalledIds.clear();
  seenReadReceiptIds.clear();

  const watch = convexClient.watchQuery(api.chat.listRecentActivity, {});
  convexWatchUnsub = watch.onUpdate(() => {
    let data: ReturnType<typeof watch.localQueryResult>;
    try {
      data = watch.localQueryResult();
    } catch {
      return;
    }
    if (!data) return;
    // 严格核对服务端返回归属 ID，防止切号过渡期把上一个账号的缓存快照写进当前账号基线
    if (data.ownerId && data.ownerId !== convexUserId) return;

    // 首次快照只建立已见基线，不重复触发历史消息弹窗通知
    if (!convexBaselineReady) {
      convexBaselineReady = true;
      for (const m of data.incoming) {
        seenIncomingIds.add(m.id);
        if (m.isRecalled) seenRecalledIds.add(m.id);
      }
      for (const s of data.sentReceipts) {
        if (s.isRead) seenReadReceiptIds.add(s.id);
        if (s.isRecalled) seenRecalledIds.add(s.id);
      }
      return;
    }

    const groupedIncoming = new Map<string, LocalChatMessage[]>();
    const newlyRecalled: string[] = [];
    let needMarkActivePeerRead = false;

    for (const m of data.incoming) {
      const peerAgoraId = toAgoraUserId(m.peerId);
      if (m.isRecalled && !seenRecalledIds.has(m.id)) {
        newlyRecalled.push(m.id);
      }
      // 修复双通道已读竞态：原生 Agora 先到达并标记已读时 Convex 镜像尚未入库，
      // 待 Convex 入库推送过来时即使已在 seenIncomingIds 中，若用户仍在该聊天室且未读则补打一次已读
      if (activeChatPeerConvexId && m.peerId === activeChatPeerConvexId && !m.isRead && !m.isRecalled) {
        needMarkActivePeerRead = true;
      }
      if (!seenIncomingIds.has(m.id)) {
        const list = groupedIncoming.get(peerAgoraId) ?? [];
        list.push({
          id: m.id,
          type: m.type as MessageType,
          subtype: (m.subtype ?? null) as MessageSubtype,
          text: m.text,
          mediaUrl: m.mediaUrl,
          thumbnailUrl: m.thumbnailUrl,
          duration: m.duration || 0,
          replyTo: parseReplyToJson(m.replyToJson),
          isMe: false,
          isRead: Boolean(m.isRead),
          timestamp: m.timestamp,
        });
        groupedIncoming.set(peerAgoraId, list);
      }
    }

    for (const [peerAgoraId, list] of groupedIncoming.entries()) {
      dispatchIncomingMessages(peerAgoraId, list, true);
    }

    if (needMarkActivePeerRead && activeChatPeerConvexId && isConvexWsConnected()) {
      void markAgoraConversationRead(activeChatPeerConvexId, convexUserId);
    }

    const groupedRead = new Map<string, string[]>();
    for (const s of data.sentReceipts) {
      if (s.isRecalled && !seenRecalledIds.has(s.id)) {
        newlyRecalled.push(s.id);
      }
      if (s.isRead && !seenReadReceiptIds.has(s.id)) {
        const peerAgoraId = toAgoraUserId(s.peerId);
        const ids = groupedRead.get(peerAgoraId) ?? [];
        ids.push(s.id);
        groupedRead.set(peerAgoraId, ids);
      }
    }

    if (newlyRecalled.length) {
      dispatchRecalledIds(newlyRecalled);
    }
    for (const [peerAgoraId, ids] of groupedRead.entries()) {
      dispatchReadReceiptIds(peerAgoraId, ids);
    }
  });
}

function attachGlobalListeners(): void {
  const mod = loadAgoraChatModule();
  if (!mod || listenerRegistered) return;
  try {
    const client = mod.ChatClient.getInstance();
    client.chatManager.addMessageListener({
      onMessagesReceived(messages: ChatMessage[]) {
        if (!agoraNativeConnected || !connectedAgoraUserId || !Array.isArray(messages)) return;
        const grouped = new Map<string, LocalChatMessage[]>();
        for (const m of messages) {
          const peer = m.from === connectedAgoraUserId ? m.to : m.from;
          const local = agoraToLocalMessage(m, connectedAgoraUserId);
          const list = grouped.get(peer) ?? [];
          list.push(local);
          grouped.set(peer, list);
        }
        for (const [peerAgoraId, list] of grouped.entries()) {
          dispatchIncomingMessages(peerAgoraId, list, true);
        }
      },
      onMessagesRecalledInfo(infos: ChatRecalledMessageInfo[]) {
        const ids = infos.map((item) => item.recalledMessageId).filter(Boolean);
        dispatchRecalledIds(ids);
      },
      onMessagesRead(messages: ChatMessage[]) {
        if (!agoraNativeConnected || !connectedAgoraUserId || !Array.isArray(messages) || messages.length === 0) return;
        const grouped = new Map<string, string[]>();
        for (const m of messages) {
          const peer = m.from === connectedAgoraUserId ? m.to : m.from;
          if (!peer || !m.msgId) continue;
          const ids = grouped.get(peer) ?? [];
          ids.push(m.msgId);
          grouped.set(peer, ids);
        }
        for (const [peerAgoraId, ids] of grouped.entries()) {
          dispatchReadReceiptIds(peerAgoraId, ids);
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
    client.addConnectionListener({
      onDisconnected() {
        agoraNativeConnected = false;
      },
      onConnected() {
        agoraNativeConnected = true;
      },
      onTokenWillExpire() {
        if (!convexClient || !connectedConvexUserId) return;
        const uid = connectedConvexUserId;
        const epochAtStart = connectEpoch;
        const delays = [0, 3000, 10000];
        void (async () => {
          for (const waitMs of delays) {
            if (waitMs > 0) await new Promise((r) => setTimeout(r, waitMs));
            if (epochAtStart !== connectEpoch || connectedConvexUserId !== uid) return;
            if (!isConvexWsConnected()) continue;
            try {
              const creds = await withTimeout(
                convexClient.action(api.agora.getChatToken, {}),
                6000,
                'AGORA_RENEW_TOKEN',
              );
              if (epochAtStart !== connectEpoch || connectedConvexUserId !== uid) return;
              const renew = (client as unknown as { renewAgoraToken?: (t: string) => Promise<void> }).renewAgoraToken;
              if (creds?.token && typeof renew === 'function') {
                await renew.call(client, creds.token);
                return;
              }
              agoraNativeConnected = false;
              await ensureAgoraChatConnected(uid);
              return;
            } catch {}
          }
        })();
      },
      onTokenDidExpire() {
        agoraNativeConnected = false;
        const uid = connectedConvexUserId;
        const epochAtStart = connectEpoch;
        if (!uid || !isConvexWsConnected()) return;
        void (async () => {
          if (epochAtStart !== connectEpoch || connectedConvexUserId !== uid) return;
          await ensureAgoraChatConnected(uid);
        })();
      },
    });
    listenerRegistered = true;
  } catch (e) {
    console.warn('⚠️ 注册 Agora Chat 监听器失败:', (e as { message?: string } | null)?.message ?? e);
  }
}

/**
 * 确保当前登录用户的消息通道已连接：
 * - Dev Build / 正式版：自动连接原生 Agora Chat + 挂载 Convex 互通监听；
 * - Expo Go（iOS / Android）：自动跳过声网原生 SDK，零闪退降级为 Convex 实时消息通道。
 */
export async function ensureAgoraChatConnected(convexUserId: string): Promise<boolean> {
  if (!convexUserId || !convexClient) return false;
  attachConvexActivityWatcher(convexUserId);

  const mod = loadAgoraChatModule();
  if (!mod) {
    connectedConvexUserId = convexUserId;
    connectedAgoraUserId = toAgoraUserId(convexUserId);
    agoraNativeConnected = false;
    return true;
  }

  if (connectedConvexUserId === convexUserId && connectedAgoraUserId && agoraNativeConnected) {
    return true;
  }
  // 断网时立即降级到本地就绪态，绝不挂起在 getChatToken action 上
  if (!isConvexWsConnected()) {
    connectedConvexUserId = convexUserId;
    connectedAgoraUserId = toAgoraUserId(convexUserId);
    agoraNativeConnected = false;
    return true;
  }
  if (connectPromise && connectPromiseUserId === convexUserId) return connectPromise;

  const epochAtStart = connectEpoch;
  connectPromiseUserId = convexUserId;
  connectPromise = (async () => {
    try {
      const creds = await withTimeout(
        convexClient.action(api.agora.getChatToken, {}),
        6000,
        'AGORA_TOKEN',
      );
      if (epochAtStart !== connectEpoch) return false;
      const client = mod.ChatClient.getInstance();

      if (initializedAppKey !== creds.appKey) {
        const options = mod.ChatOptions.withAppKey({
          appKey: creds.appKey,
          autoLogin: false,
          debugModel: false,
          requireAck: true,
        });
        await client.init(options);
        if (epochAtStart !== connectEpoch) return false;
        initializedAppKey = creds.appKey;
      }

      const alreadyLoggedIn = await client.isLoginBefore().catch(() => false);
      const curUser = await client.getCurrentUsername().catch(() => '');
      if (epochAtStart !== connectEpoch) return false;
      if (alreadyLoggedIn && curUser && curUser !== creds.agoraUserId) {
        await client.logout(false).catch(() => {});
        if (epochAtStart !== connectEpoch) return false;
      }

      if (!alreadyLoggedIn || curUser !== creds.agoraUserId) {
        try {
          await client.loginWithToken(creds.agoraUserId, creds.token);
        } catch (loginErr) {
          const msg = String((loginErr as { description?: string; message?: string } | null)?.description ?? (loginErr as { message?: string } | null)?.message ?? '');
          if (!/already\s*log/i.test(msg) && !/\b200\b/.test(msg)) {
            throw loginErr;
          }
        }
      }
      if (epochAtStart !== connectEpoch) return false;

      connectedConvexUserId = convexUserId;
      connectedAgoraUserId = creds.agoraUserId;
      agoraNativeConnected = true;
      attachGlobalListeners();
      return true;
    } catch (e) {
      if (epochAtStart !== connectEpoch) return false;
      console.warn('⚠️ Agora Chat 连接失败，暂走 Convex 云端通道（下次操作将自动重试原生连接）:', (e as { message?: string } | null)?.message ?? e);
      connectedConvexUserId = convexUserId;
      connectedAgoraUserId = toAgoraUserId(convexUserId);
      agoraNativeConnected = false;
      return true;
    } finally {
      if (connectPromiseUserId === convexUserId) {
        connectPromise = null;
        connectPromiseUserId = null;
      }
    }
  })();

  return connectPromise;
}

export async function reconnectAgoraChatIfNeeded(convexUserId: string | null | undefined): Promise<void> {
  if (!convexUserId || !isConvexWsConnected()) return;
  const mod = loadAgoraChatModule();
  if (mod && connectedConvexUserId === convexUserId && agoraNativeConnected) {
    try {
      const client = mod.ChatClient.getInstance();
      const checkConnected = (client as unknown as { isConnected?: () => Promise<boolean> }).isConnected;
      if (typeof checkConnected === 'function') {
        const liveConnected = await withTimeout(checkConnected.call(client), 2500, 'AGORA_IS_CONNECTED').catch(() => false);
        if (liveConnected) return;
        agoraNativeConnected = false;
      } else {
        return;
      }
    } catch {
      agoraNativeConnected = false;
    }
  } else if (connectedConvexUserId === convexUserId && agoraNativeConnected) {
    return;
  }
  try {
    await ensureAgoraChatConnected(convexUserId);
  } catch {}
}

export async function logoutAgoraChat(): Promise<void> {
  connectEpoch += 1;
  connectPromise = null;
  connectPromiseUserId = null;
  connectedConvexUserId = null;
  connectedAgoraUserId = null;
  agoraNativeConnected = false;
  activeChatPeerAgoraId = null;
  activeChatPeerConvexId = null;
  peerNameLookup.clear();
  peerConvexIdLookup.clear();
  convexWatchUnsub?.();
  convexWatchUnsub = null;
  convexWatchUserId = null;
  convexBaselineReady = false;
  seenIncomingIds.clear();
  seenRecalledIds.clear();
  seenReadReceiptIds.clear();

  const mod = loadAgoraChatModule();
  if (!mod) return;
  try {
    const client = mod.ChatClient.getInstance();
    // 推送由 Convex + Expo Push 统一管理，这里本地快速登出并加 3s 超时，断网也能彻底清理原生 SDK 状态不串号
    await withTimeout(client.logout(false), 3000, 'AGORA_LOGOUT');
  } catch {
    // 未初始化或离线环境静默忽略
  }
}

export interface SendAgoraPayload {
  /** 稳定的客户端消息 ID，供手动重发与超时兜底走服务端幂等去重 */
  clientMsgId?: string;
  type: MessageType;
  subtype?: MessageSubtype;
  text?: string | null;
  mediaUrl?: string | null;
  thumbnailUrl?: string | null;
  duration?: number;
  replyTo?: ChatReplyQuote | null;
}

function notifySentLocally(targetConvexUserId: string, msgId: string, payload: SendAgoraPayload): void {
  const localMsg: LocalChatMessage = {
    id: msgId,
    type: payload.type,
    subtype: payload.subtype ?? null,
    text: payload.text ?? null,
    mediaUrl: payload.mediaUrl ?? null,
    thumbnailUrl: payload.thumbnailUrl ?? null,
    duration: payload.duration ?? 0,
    replyTo: payload.replyTo ?? null,
    isMe: true,
    isRead: false,
    status: 'sent',
    timestamp: Date.now(),
  };
  for (const sub of subscribers) {
    try {
      sub.onMessageSent?.(localMsg, targetConvexUserId);
    } catch {}
  }
}

export async function sendAgoraChatMessage(
  selfConvexUserId: string,
  targetConvexUserId: string,
  payload: SendAgoraPayload,
): Promise<{ ok: boolean; msgId?: string; error?: string }> {
  // 断网快速失败：Convex WebSocket 未连通时立刻返回失败（安卓开飞行模式时 Agora TCP 断连回调可能延迟 15-30s），
  // 确保文字/图片/视频/语音/位置/邀请等所有消息断网秒亮红色感叹号，待恢复网络后由用户手动点击重发
  const isConvexOnline = Boolean(convexClient?.connectionState().isWebSocketConnected);
  const mod = loadAgoraChatModule();
  if (!isConvexOnline) {
    return { ok: false, error: '当前处于离线状态' };
  }

  const ready = await Promise.race([
    ensureAgoraChatConnected(selfConvexUserId),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 6000)),
  ]);
  if (!ready || !convexClient) {
    return { ok: false, error: 'IM 通道未连接' };
  }

  const replyToJson = serializeReplyTo(payload.replyTo);
  const mirrorToConvex = async (clientMsgId: string): Promise<{ ok: boolean; msgId?: string; error?: string }> => {
    if (!convexClient?.connectionState().isWebSocketConnected) {
      return { ok: false, error: '当前处于离线状态' };
    }
    try {
      const res = await Promise.race([
        convexClient.mutation(api.chat.sendMessage, {
          targetUserId: targetConvexUserId as Id<'users'>,
          clientMsgId,
          type: payload.type,
          subtype: payload.subtype ? String(payload.subtype) : undefined,
          text: payload.text ?? undefined,
          mediaUrl: payload.mediaUrl ?? undefined,
          thumbnailUrl: payload.thumbnailUrl ?? undefined,
          duration: typeof payload.duration === 'number' ? payload.duration : undefined,
          replyToJson,
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('SEND_TIMEOUT')), 8000),
        ),
      ]);
      return { ok: true, msgId: res.msgId || clientMsgId };
    } catch (err) {
      return {
        ok: false,
        error: (err as { data?: { message?: string }; message?: string } | null)?.data?.message
          ?? (err as { message?: string } | null)?.message
          ?? '发送失败',
      };
    }
  };

  const stableClientId = payload.clientMsgId?.trim() || Crypto.randomUUID();

  // Expo Go 或原生 SDK 暂未连上时，直接走 Convex 实时消息通道（复用稳定 clientMsgId 防止重发重复）
  if (!mod || !agoraNativeConnected) {
    const res = await mirrorToConvex(stableClientId);
    if (res.ok && res.msgId) {
      notifySentLocally(targetConvexUserId, res.msgId, payload);
    }
    return res;
  }

  const targetAgoraId = toAgoraUserId(targetConvexUserId);
  let msg: ChatMessage;
  if (payload.type === 'text' && !payload.subtype) {
    msg = mod.ChatMessage.createTextMessage(
      targetAgoraId,
      payload.text || '',
      mod.ChatMessageChatType.PeerChat,
    );
    msg.attributes = {
      ...(msg.attributes ?? {}),
      syncClientMsgId: stableClientId,
      ...(replyToJson ? { replyToJson } : {}),
    };
  } else {
    const params: Record<string, string> = {
      syncType: payload.type,
      syncClientMsgId: stableClientId,
      ...(payload.subtype ? { subtype: String(payload.subtype) } : {}),
      ...(payload.text ? { text: payload.text } : {}),
      ...(payload.mediaUrl ? { mediaUrl: payload.mediaUrl } : {}),
      ...(payload.thumbnailUrl ? { thumbnailUrl: payload.thumbnailUrl } : {}),
      ...(payload.duration ? { duration: String(payload.duration) } : {}),
      ...(replyToJson ? { replyToJson } : {}),
    };
    msg = mod.ChatMessage.createCustomMessage(
      targetAgoraId,
      CUSTOM_EVENT_SYNC_MSG,
      mod.ChatMessageChatType.PeerChat,
      { params },
    );
  }

  const agoraRes = await new Promise<{ ok: boolean; msgId?: string; error?: string }>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve({ ok: false, error: '发送超时' });
    }, 8000);
    const done = (result: { ok: boolean; msgId?: string; error?: string }) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    mod.ChatClient.getInstance()
      .chatManager.sendMessage(msg, {
        onSuccess(sentMsg) {
          done({ ok: true, msgId: sentMsg.msgId });
        },
        onError(_localMsgId, error) {
          done({ ok: false, error: error.description || String(error.code) });
        },
      })
      .catch((err) => {
        done({ ok: false, error: (err as { message?: string } | null)?.message ?? String(err) });
      });
  });

  if (agoraRes.ok && agoraRes.msgId) {
    // 异步镜像至 Convex（先快速重试 3 次；若期间断网/挂起失败则落入持久化 offlineOutbox，杜绝双通道失同步）
    const syncedId = agoraRes.msgId;
    const epochAtSend = connectEpoch;
    const mirrorType: 'text' | 'image' | 'video' | 'audio' | 'location' | 'cinema_invite' =
      payload.type === 'image'
        ? 'image'
        : payload.type === 'video'
          ? 'video'
          : payload.type === 'audio'
            ? 'audio'
            : payload.type === 'location'
              ? 'location'
              : payload.type === 'cinema_invite'
                ? 'cinema_invite'
                : 'text';
    void (async () => {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (connectEpoch !== epochAtSend || connectedConvexUserId !== selfConvexUserId) return;
        const res = await mirrorToConvex(syncedId);
        if (res.ok) return;
        await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
      }
      if (connectEpoch !== epochAtSend || connectedConvexUserId !== selfConvexUserId) return;
      enqueueOutboxOp(selfConvexUserId, {
        kind: 'chat.mirrorSentMessage',
        payload: {
          peerId: targetConvexUserId,
          clientMsgId: syncedId,
          type: mirrorType,
          ...(payload.text !== undefined && payload.text !== null ? { text: payload.text } : {}),
          ...(payload.mediaUrl ? { mediaUrl: payload.mediaUrl } : {}),
          ...(payload.thumbnailUrl ? { thumbnailUrl: payload.thumbnailUrl } : {}),
          ...(typeof payload.duration === 'number' ? { duration: payload.duration } : {}),
          ...(payload.subtype ? { subtype: String(payload.subtype) } : {}),
          ...(replyToJson ? { replyToJson } : {}),
        },
      });
    })();
    notifySentLocally(targetConvexUserId, agoraRes.msgId, payload);
    return agoraRes;
  }

  // 若是发送超时而非明确拒绝，跳过盲目再走 Convex 另发一条不同 ID 的消息（防止弱网第 9s Agora 实际送达产生双气泡），
  // 由 UI 亮红叹号供用户显式幂等重发；其余非超时 SDK 异常则安全降级 Convex 通道
  if (agoraRes.error === '发送超时') {
    return agoraRes;
  }
  const fallbackRes = await mirrorToConvex(stableClientId);
  if (fallbackRes.ok && fallbackRes.msgId) {
    notifySentLocally(targetConvexUserId, fallbackRes.msgId, payload);
    return fallbackRes;
  }
  return agoraRes;
}

export async function fetchAgoraHistoryMessages(
  selfConvexUserId: string,
  targetConvexUserId: string,
  limit: number = 50,
  beforeTimestamp?: number,
): Promise<LocalChatMessage[]> {
  const ready = await ensureAgoraChatConnected(selfConvexUserId);
  if (!ready || !convexClient) return [];

  const mod = loadAgoraChatModule();
  const convexPromise = !isConvexWsConnected()
    ? Promise.resolve([] as LocalChatMessage[])
    : withTimeout(
        convexClient.query(api.chat.listConversation, {
          targetUserId: targetConvexUserId as Id<'users'>,
          limit,
          ...(typeof beforeTimestamp === 'number' ? { beforeTimestamp } : {}),
        }),
        6000,
        'LIST_CONVERSATION',
      )
        .then((rows) =>
          rows.map(
            (r): LocalChatMessage => ({
              id: r.id,
              type: r.type as MessageType,
              subtype: (r.subtype ?? null) as MessageSubtype,
              text: r.text,
              mediaUrl: r.mediaUrl,
              thumbnailUrl: r.thumbnailUrl,
              duration: r.duration || 0,
              replyTo: parseReplyToJson(r.replyToJson),
              isMe: r.isMe,
              isRead: r.isRead,
              timestamp: r.timestamp,
            }),
          ),
        )
        .catch(() => [] as LocalChatMessage[]);

  if (!mod || !agoraNativeConnected || !connectedAgoraUserId || typeof beforeTimestamp === 'number') {
    return await convexPromise;
  }

  const targetAgoraId = toAgoraUserId(targetConvexUserId);
  const selfAgoraId = connectedAgoraUserId;
  const agoraPromise = withTimeout(
    (async (): Promise<LocalChatMessage[]> => {
      try {
        const manager = mod.ChatClient.getInstance().chatManager;
        const cursorRes = await manager
          .fetchHistoryMessagesByOptions(targetAgoraId, mod.ChatConversationType.PeerChat, {
            pageSize: limit,
            options: new mod.ChatFetchMessageOptions({
              direction: mod.ChatSearchDirection.UP,
              startTs: -1,
              endTs: -1,
              needSave: true,
            }),
          })
          .catch(() => null);

        let list: ChatMessage[] = cursorRes?.list ?? [];
        if (list.length === 0) {
          const conv = await manager.getConversation(targetAgoraId, mod.ChatConversationType.PeerChat, true);
          if (conv) {
            list = await conv.getMessages('', mod.ChatSearchDirection.UP, limit).catch(() => []);
          }
        }
        return list.map((m) => agoraToLocalMessage(m, selfAgoraId));
      } catch {
        return [];
      }
    })(),
    6000,
    'AGORA_HISTORY',
  ).catch(() => [] as LocalChatMessage[]);

  const [agoraMsgs, convexMsgs] = await Promise.all([agoraPromise, convexPromise]);
  const mergedMap = new Map<string, LocalChatMessage>();
  for (const m of convexMsgs) {
    mergedMap.set(m.id, m);
  }
  for (const m of agoraMsgs) {
    const prev = mergedMap.get(m.id);
    if (prev) {
      const isRecalled = prev.type === 'action' && !prev.subtype;
      mergedMap.set(
        m.id,
        isRecalled
          ? prev
          : {
              ...m,
              replyTo: m.replyTo ?? prev.replyTo ?? null,
              isRead: Boolean(m.isRead || prev.isRead),
            },
      );
    } else {
      mergedMap.set(m.id, m);
    }
  }
  return Array.from(mergedMap.values()).sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
}

export async function fetchAgoraConversationSummaries(
  selfConvexUserId: string,
): Promise<Record<string, AgoraConversationSummary>> {
  const ready = await ensureAgoraChatConnected(selfConvexUserId);
  if (!ready || !convexClient) return {};

  const out: Record<string, AgoraConversationSummary> = {};

  if (isConvexWsConnected()) {
    try {
      const convexSummaries = await withTimeout(
        convexClient.query(api.chat.listSummaries, {}),
        6000,
        'LIST_SUMMARIES',
      );
      for (const [peerId, s] of Object.entries(convexSummaries ?? {})) {
        const aid = toAgoraUserId(peerId);
        const preview = formatAgoraPreview({
          id: s.latestId,
          type: s.type as MessageType,
          subtype: (s.subtype ?? null) as MessageSubtype,
          text: s.text,
          isMe: s.isMe,
          timestamp: s.lastTimestamp,
        });
        out[aid] = {
          peerAgoraId: aid,
          preview,
          lastTimestamp: s.lastTimestamp,
          unreadCount: s.unreadCount,
        };
      }
    } catch {}
  }

  const mod = loadAgoraChatModule();
  if (!mod || !agoraNativeConnected || !connectedAgoraUserId) {
    return out;
  }

  const selfAgoraId = connectedAgoraUserId;
  try {
    const convs = await mod.ChatClient.getInstance().chatManager.getAllConversations();
    for (const conv of convs) {
      const latest = await conv.getLatestMessage().catch(() => undefined);
      const unreadCount = await conv.getUnreadCount().catch(() => 0);
      const localLatest = latest ? agoraToLocalMessage(latest, selfAgoraId) : null;
      const existing = out[conv.convId];
      const agoraTs = localLatest?.timestamp ?? 0;
      if (!existing || agoraTs >= existing.lastTimestamp) {
        out[conv.convId] = {
          peerAgoraId: conv.convId,
          preview: localLatest ? formatAgoraPreview(localLatest) : existing?.preview ?? '',
          lastTimestamp: Math.max(agoraTs, existing?.lastTimestamp ?? 0),
          unreadCount: Math.max(unreadCount || 0, existing?.unreadCount ?? 0),
        };
      } else {
        out[conv.convId] = {
          ...existing,
          unreadCount: Math.max(unreadCount || 0, existing.unreadCount),
        };
      }
    }
  } catch {}

  return out;
}

export async function markAgoraConversationRead(
  targetConvexUserId: string,
  selfConvexUserId?: string | null,
): Promise<void> {
  // 先立刻通知本地会话列表清零未读（0 延迟体验）
  for (const sub of subscribers) {
    try {
      sub.onSelfReadConversation?.(targetConvexUserId);
    } catch {}
  }

  const outboxUid = selfConvexUserId || connectedConvexUserId;
  if (convexClient) {
    if (!isConvexWsConnected()) {
      enqueueOutboxOp(outboxUid, {
        kind: 'chat.markRead',
        payload: { peerId: targetConvexUserId },
      });
    } else {
      try {
        await withTimeout(
          convexClient.mutation(api.chat.markConversationRead, {
            targetUserId: targetConvexUserId as Id<'users'>,
          }),
          6000,
          'MARK_READ',
        );
        // 云端落库后再确认广播一次，确保底栏红点读到最新已清零的云端总数
        for (const sub of subscribers) {
          try {
            sub.onSelfReadConversation?.(targetConvexUserId);
          } catch {}
        }
      } catch {
        enqueueOutboxOp(outboxUid, {
          kind: 'chat.markRead',
          payload: { peerId: targetConvexUserId },
        });
      }
    }
  }

  const mod = loadAgoraChatModule();
  if (!mod || !agoraNativeConnected || !connectedAgoraUserId) return;
  try {
    const targetAgoraId = toAgoraUserId(targetConvexUserId);
    await mod.ChatClient.getInstance().chatManager.markAllMessagesAsRead(
      targetAgoraId,
      mod.ChatConversationType.PeerChat,
    );
    await mod.ChatClient.getInstance()
      .chatManager.sendConversationReadAck(targetAgoraId)
      .catch(() => {});
  } catch {}
}

export async function recallAgoraMessage(
  msgId: string,
  targetConvexUserId?: string,
): Promise<{ ok: boolean; error?: string }> {
  if (!isConvexWsConnected() && !agoraNativeConnected) {
    return { ok: false, error: '当前处于离线状态，无法撤回' };
  }

  const mod = loadAgoraChatModule();
  let agoraOk = false;
  let lastError: string | undefined;

  if (mod && agoraNativeConnected && connectedAgoraUserId) {
    try {
      await withTimeout(
        mod.ChatClient.getInstance().chatManager.recallMessage(msgId),
        6000,
        'AGORA_RECALL',
      );
      agoraOk = true;
    } catch (e) {
      lastError =
        (e as { description?: string; message?: string } | null)?.description ??
        (e as { message?: string } | null)?.message ??
        '撤回失败';
    }
  }

  if (convexClient && isConvexWsConnected()) {
    try {
      const res = await withTimeout(
        convexClient.mutation(api.chat.recallMessage, {
          clientMsgId: msgId,
          ...(targetConvexUserId ? { targetUserId: targetConvexUserId as Id<'users'> } : {}),
        }),
        6000,
        'CONVEX_RECALL',
      );
      if (res?.ok) return { ok: true };
      if (!agoraOk && res?.error) lastError = res.error;
    } catch (e) {
      if (!agoraOk) {
        lastError = (e as { message?: string } | null)?.message ?? lastError ?? '撤回失败';
      }
    }
  }

  return agoraOk ? { ok: true } : { ok: false, error: lastError || '撤回失败' };
}

export async function deleteAgoraConversation(
  targetConvexUserId: string,
  selfConvexUserId?: string | null,
): Promise<void> {
  for (const sub of subscribers) {
    try {
      sub.onConversationCleared?.(targetConvexUserId);
    } catch {}
  }

  const outboxUid = selfConvexUserId || connectedConvexUserId;
  if (convexClient) {
    if (!isConvexWsConnected()) {
      enqueueOutboxOp(outboxUid, {
        kind: 'chat.clearConversation',
        payload: { peerId: targetConvexUserId },
      });
    } else {
      try {
        await withTimeout(
          convexClient.mutation(api.chat.clearConversation, {
            targetUserId: targetConvexUserId as Id<'users'>,
          }),
          6000,
          'CLEAR_CONV',
        );
      } catch {
        enqueueOutboxOp(outboxUid, {
          kind: 'chat.clearConversation',
          payload: { peerId: targetConvexUserId },
        });
      }
    }
  }

  const mod = loadAgoraChatModule();
  if (!mod || !initializedAppKey) return;
  try {
    const targetAgoraId = toAgoraUserId(targetConvexUserId);
    await mod.ChatClient.getInstance().chatManager.deleteConversation(targetAgoraId, true);
  } catch {}
}

export async function deleteAgoraSingleMessage(
  targetConvexUserId: string,
  msgId: string,
  selfConvexUserId?: string | null,
): Promise<void> {
  const outboxUid = selfConvexUserId || connectedConvexUserId;
  const tasks: Promise<unknown>[] = [];

  if (convexClient) {
    if (!isConvexWsConnected()) {
      enqueueOutboxOp(outboxUid, {
        kind: 'chat.deleteMessage',
        payload: { peerId: targetConvexUserId, clientMsgId: msgId },
      });
    } else {
      tasks.push(
        withTimeout(
          convexClient.mutation(api.chat.deleteSingleMessage, {
            clientMsgId: msgId,
            targetUserId: targetConvexUserId as Id<'users'>,
          }),
          6000,
          'DELETE_MSG',
        ).catch(() => {
          enqueueOutboxOp(outboxUid, {
            kind: 'chat.deleteMessage',
            payload: { peerId: targetConvexUserId, clientMsgId: msgId },
          });
        }),
      );
    }
  }

  const mod = loadAgoraChatModule();
  if (mod && initializedAppKey) {
    tasks.push(
      (async () => {
        try {
          const targetAgoraId = toAgoraUserId(targetConvexUserId);
          const conv = await mod.ChatClient.getInstance().chatManager.getConversation(
            targetAgoraId,
            mod.ChatConversationType.PeerChat,
            false,
          );
          if (conv) {
            await conv.deleteMessage(msgId);
          }
        } catch {}
      })(),
    );
  }

  // 等待后端与本地 SDK 落库后再广播 onMessageDeleted，避免列表回查拿到已删除的旧末条消息
  if (tasks.length > 0) {
    await Promise.allSettled(tasks);
  }

  for (const sub of subscribers) {
    try {
      sub.onMessageDeleted?.(targetConvexUserId, msgId);
    } catch {}
  }
}

export async function searchAgoraMessages(
  selfConvexUserId: string,
  targetConvexUserId: string,
  keyword: string,
): Promise<LocalChatMessage[]> {
  const ready = await ensureAgoraChatConnected(selfConvexUserId);
  if (!ready || !convexClient) return [];

  const merged = new Map<string, LocalChatMessage>();
  if (isConvexWsConnected()) {
    try {
      const convexHits = await withTimeout(
        convexClient.query(api.chat.searchMessages, {
          targetUserId: targetConvexUserId as Id<'users'>,
          keyword,
        }),
        5000,
        'SEARCH_MSGS',
      );
      for (const r of convexHits) {
        merged.set(r.id, {
          id: r.id,
          type: r.type as MessageType,
          subtype: (r.subtype ?? null) as MessageSubtype,
          text: r.text,
          mediaUrl: r.mediaUrl,
          thumbnailUrl: r.thumbnailUrl,
          duration: r.duration || 0,
          isMe: r.isMe,
          isRead: r.isRead,
          timestamp: r.timestamp,
        });
      }
    } catch {}
  }

  const mod = loadAgoraChatModule();
  if (mod && agoraNativeConnected && connectedAgoraUserId) {
    const targetAgoraId = toAgoraUserId(targetConvexUserId);
    try {
      const hits = await mod.ChatClient.getInstance().chatManager.getMessagesWithKeyword(
        targetAgoraId,
        mod.ChatConversationType.PeerChat,
        keyword,
        mod.ChatSearchDirection.UP,
        -1,
        50,
      );
      for (const m of hits) {
        const local = agoraToLocalMessage(m, connectedAgoraUserId);
        if (!merged.has(local.id)) merged.set(local.id, local);
      }
    } catch {}
  }

  return Array.from(merged.values()).sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
}

export async function getTotalAgoraUnreadCount(selfConvexUserId: string): Promise<number> {
  const ready = await ensureAgoraChatConnected(selfConvexUserId);
  if (!ready) return 0;

  let convexCount = 0;
  if (convexClient && isConvexWsConnected()) {
    convexCount = await withTimeout(
      convexClient.query(api.chat.getTotalUnread, {}),
      5000,
      'TOTAL_UNREAD',
    ).catch(() => 0);
  }

  const mod = loadAgoraChatModule();
  if (!mod || !agoraNativeConnected) return convexCount;
  try {
    const agoraCount = await mod.ChatClient.getInstance().chatManager.getUnreadCount();
    return Math.max(agoraCount || 0, convexCount || 0);
  } catch {
    return convexCount;
  }
}
