import { AppState, DeviceEventEmitter } from 'react-native';
import * as Notifications from 'expo-notifications';
import { ConvexReactClient } from 'convex/react';
import { api } from '../../convex/_generated/api';
import { convexDeploymentUrl } from './convex';
import {
  getAccountTokens,
  refreshVaultAccountTokens,
} from './accountSessionVault';
import { formatAgoraPreview } from './agoraChat';
import { showInAppNotification, type InAppNotificationPayload } from './inAppNotificationBus';
import { getAppSettingsSnapshot } from '../hooks/useAppSettings';
import {
  getActiveDevicePushToken,
  hasRegisteredRemotePushForUser,
  markRemotePushBoundForUser,
  shouldSkipDuplicateLocalOsNotification,
  subscribeActiveDevicePushToken,
} from '../hooks/usePushNotifications';
import type { MessageSubtype, MessageType } from '../types/chat';

export interface SecondaryAccountDescriptor {
  id: string;
  displayName: string;
}

interface WatcherEntry {
  userId: string;
  displayName: string;
  client: ConvexReactClient;
  unsub: () => void;
  unsubPushToken: () => void;
  disposed: boolean;
  baselineReady: boolean;
  seenIds: Set<string>;
  seenFriendReqIds: Set<string>;
  seenCallIds: Set<string>;
  authFailedNeedsRetry: boolean;
}

const activeWatchers = new Map<string, WatcherEntry>();
const secondaryUnreadCounts = new Map<string, number>();
const unreadListeners = new Set<() => void>();
const pausedForBgAccounts = new Map<string, SecondaryAccountDescriptor>();
const retryNeededAccounts = new Map<string, SecondaryAccountDescriptor>();
let currentActiveUserId: string | null = null;
let desiredSecondaryIds = new Set<string>();
let lastKnownAccounts: SecondaryAccountDescriptor[] = [];
let bgSleepTimer: ReturnType<typeof setTimeout> | null = null;
let lifecycleListenersInstalled = false;

let unreadSnapshot: Record<string, number> = {};

function emitUnreadChange(): void {
  const next: Record<string, number> = {};
  for (const [uid, count] of secondaryUnreadCounts.entries()) {
    if (count > 0) next[uid] = count;
  }
  unreadSnapshot = next;
  for (const fn of unreadListeners) {
    try {
      fn();
    } catch {}
  }
}

export function getSecondaryUnreadSnapshot(): Record<string, number> {
  return unreadSnapshot;
}

export function subscribeSecondaryUnread(listener: () => void): () => void {
  unreadListeners.add(listener);
  return () => {
    unreadListeners.delete(listener);
  };
}

function disposeEntry(userId: string): void {
  const entry = activeWatchers.get(userId);
  if (!entry) return;
  entry.disposed = true;
  activeWatchers.delete(userId);
  try {
    entry.unsub();
  } catch {}
  try {
    entry.unsubPushToken();
  } catch {}
  try {
    void entry.client.close();
  } catch {}
}

/**
 * 切换到指定账号前必须先停止该账号的副号监听，避免新主会话与旧副号客户端抢夺 RefreshToken 轮转
 */
export function pauseSecondaryWatcher(userId: string): void {
  desiredSecondaryIds.delete(userId);
  pausedForBgAccounts.delete(userId);
  retryNeededAccounts.delete(userId);
  disposeEntry(userId);
  if (secondaryUnreadCounts.delete(userId)) {
    emitUnreadChange();
  }
}

export function stopAllSecondaryWatchers(): void {
  currentActiveUserId = null;
  desiredSecondaryIds = new Set<string>();
  pausedForBgAccounts.clear();
  retryNeededAccounts.clear();
  if (bgSleepTimer) {
    clearTimeout(bgSleepTimer);
    bgSleepTimer = null;
  }
  for (const uid of Array.from(activeWatchers.keys())) {
    disposeEntry(uid);
  }
  if (secondaryUnreadCounts.size > 0) {
    secondaryUnreadCounts.clear();
    emitUnreadChange();
  }
}

async function notifySecondaryEvent(opts: {
  type: InAppNotificationPayload['type'];
  recipientId: string;
  recipientName: string;
  peerId?: string;
  senderName: string;
  avatarUrl?: string | null;
  roomId?: string;
  messageId?: string;
  body: string;
}): Promise<void> {
  const s = getAppSettingsSnapshot();
  if (opts.type === 'health') {
    if (s.notifyPartner === false) return;
  } else if (opts.type !== 'call') {
    if (s.notifyMessage === false) return;
  }

  const previewBody =
    opts.type === 'chat' && s.messagePreview === false ? '发来一条新消息' : opts.body;
  const senderLabel = opts.senderName || 'Sync 好友';
  const recipientLabel = opts.recipientName || '其他账号';

  // ① 软件位于前台：弹出软件内 Liquid Glass 顶部弹窗，并明确标注接收账号与头像
  if (AppState.currentState === 'active') {
    showInAppNotification({
      type: opts.type,
      title: senderLabel,
      body: previewBody,
      targetId: opts.peerId,
      targetName: senderLabel,
      avatarUrl: opts.avatarUrl ?? null,
      roomId: opts.roomId,
      messageId: opts.messageId,
      recipientId: opts.recipientId,
      recipientName: recipientLabel,
    });
    return;
  }

  // ② 软件位于后台/锁屏：
  //    - 若该副账号已绑定本机 APNs / FCM 远程推送令牌，系统通知已由 Convex 服务端直达（带接收账号标注），不再本地重复弹窗；
  //    - 仅国内无谷歌安卓或未绑定远程 Token 时，才由本地触发系统通知兜底（带 5s 去重）。
  if (hasRegisteredRemotePushForUser(opts.recipientId)) {
    return;
  }
  const dedupKey = `${opts.recipientId}:${opts.type}:${opts.peerId ?? opts.roomId ?? ''}:${previewBody.trim()}`;
  if (shouldSkipDuplicateLocalOsNotification(dedupKey)) {
    return;
  }

  try {
    await Notifications.scheduleNotificationAsync({
      content: {
        title: `${senderLabel} · 发给 ${recipientLabel}`,
        body: previewBody,
        sound: s.notifySound !== false,
        data: {
          type: opts.type,
          targetId: opts.peerId,
          targetName: senderLabel,
          roomId: opts.roomId,
          recipientId: opts.recipientId,
          recipientName: recipientLabel,
        },
      },
      trigger: null,
    });
  } catch {
    // 无通知权限或模拟环境静默忽略
  }
}

async function startWatcherForAccount(acc: SecondaryAccountDescriptor): Promise<void> {
  if (!convexDeploymentUrl) return;
  if (activeWatchers.has(acc.id)) {
    const existing = activeWatchers.get(acc.id)!;
    existing.displayName = acc.displayName;
    return;
  }

  const initialTokens = await getAccountTokens(acc.id);
  if (!initialTokens) return;
  // 异步读取期间若已切换为当前主号、不再需要监听或已被其他调用建立，立刻中止，绝不抢占主号 RefreshToken
  if (
    acc.id === currentActiveUserId ||
    !desiredSecondaryIds.has(acc.id) ||
    activeWatchers.has(acc.id)
  ) {
    return;
  }

  retryNeededAccounts.delete(acc.id);
  pausedForBgAccounts.delete(acc.id);

  const client = new ConvexReactClient(convexDeploymentUrl, {
    unsavedChangesWarning: false,
  });

  const entry: WatcherEntry = {
    userId: acc.id,
    displayName: acc.displayName,
    client,
    unsub: () => {},
    unsubPushToken: () => {},
    disposed: false,
    baselineReady: false,
    seenIds: new Set<string>(),
    seenFriendReqIds: new Set<string>(),
    seenCallIds: new Set<string>(),
    authFailedNeedsRetry: false,
  };
  activeWatchers.set(acc.id, entry);

  let lastPushBindAttemptAt = 0;
  const bindDevicePushToken = (token: string | null) => {
    if (entry.disposed || !token || hasRegisteredRemotePushForUser(acc.id)) return;
    if (!client.connectionState().isWebSocketConnected) return;
    const now = Date.now();
    if (now - lastPushBindAttemptAt < 10_000) return;
    lastPushBindAttemptAt = now;
    void client
      .mutation(api.users.savePushToken, { expoPushToken: token })
      .then(() => {
        markRemotePushBoundForUser(acc.id);
      })
      .catch(() => {});
  };

  entry.unsubPushToken = subscribeActiveDevicePushToken((token) => {
    bindDevicePushToken(token);
  });

  client.setAuth(async ({ forceRefreshToken }) => {
    if (entry.disposed) return null;
    if (!forceRefreshToken) {
      const cached = await getAccountTokens(acc.id);
      if (cached?.accessToken) {
        entry.authFailedNeedsRetry = false;
        return cached.accessToken;
      }
    }
    // 走独立 HTTP 客户端刷新（绝不复用 WebSocket client），彻底消除 setAuth 死锁；
    // forceRefreshToken 时网络异常返回 null 并标记 authFailedNeedsRetry，等待网络恢复/回前台自动复活。
    const refreshed = await refreshVaultAccountTokens(acc.id, convexDeploymentUrl, {
      allowCachedOnNetworkError: false,
    });
    if (!refreshed?.accessToken) {
      const stillExists = await getAccountTokens(acc.id);
      if (!stillExists) {
        disposeEntry(acc.id);
      } else {
        entry.authFailedNeedsRetry = true;
        retryNeededAccounts.set(acc.id, { id: acc.id, displayName: entry.displayName });
      }
      return null;
    }
    entry.authFailedNeedsRetry = false;
    retryNeededAccounts.delete(acc.id);
    return refreshed.accessToken;
  });

  const watch = client.watchQuery(api.chat.listRecentActivity, {});
  entry.unsub = watch.onUpdate(() => {
    if (entry.disposed) return;
    let data: ReturnType<typeof watch.localQueryResult>;
    try {
      data = watch.localQueryResult();
    } catch {
      return;
    }
    if (!data) return;

    const unread = typeof data.unreadCount === 'number' ? data.unreadCount : 0;
    if (secondaryUnreadCounts.get(acc.id) !== unread) {
      secondaryUnreadCounts.set(acc.id, unread);
      emitUnreadChange();
    }

    const pendingReqs = Array.isArray(data.pendingFriendRequests) ? data.pendingFriendRequests : [];
    const incomingCall = data.incomingCall ?? null;

    if (!entry.baselineReady) {
      entry.baselineReady = true;
      for (const m of data.incoming) {
        entry.seenIds.add(m.id);
      }
      for (const req of pendingReqs) {
        entry.seenFriendReqIds.add(req.id);
      }
      if (incomingCall?.callId) {
        entry.seenCallIds.add(incomingCall.callId);
      }
      // 副账号连通后同步一次本机远程 Push Token，确保后台/杀进程也能收到带接收账号标注的系统推送且不重复弹窗
      bindDevicePushToken(getActiveDevicePushToken());
      return;
    }

    // 若冷启动时序导致首帧未能绑定推送令牌，在后续在线更新时按 10s 节流自动补绑
    if (!hasRegisteredRemotePushForUser(acc.id)) {
      bindDevicePushToken(getActiveDevicePushToken());
    }

    // ① 副账号来电提醒（最高优先级）
    if (incomingCall?.callId && !entry.seenCallIds.has(incomingCall.callId)) {
      entry.seenCallIds.add(incomingCall.callId);
      if (entry.seenCallIds.size > 50) {
        entry.seenCallIds = new Set(Array.from(entry.seenCallIds).slice(-25));
      }
      void notifySecondaryEvent({
        type: 'call',
        recipientId: acc.id,
        recipientName: entry.displayName,
        peerId: incomingCall.callerId,
        senderName: incomingCall.callerName || 'Sync 好友',
        avatarUrl: incomingCall.callerAvatarUrl ?? null,
        body: incomingCall.kind === 'video' ? '邀请你视频通话，轻点切换账号接听' : '邀请你语音通话，轻点切换账号接听',
      });
    }

    // ② 副账号新好友申请提醒
    const freshReqs = pendingReqs.filter((req) => req.id && !entry.seenFriendReqIds.has(req.id));
    for (const req of pendingReqs) {
      if (req.id) entry.seenFriendReqIds.add(req.id);
    }
    if (entry.seenFriendReqIds.size > 100) {
      entry.seenFriendReqIds = new Set(Array.from(entry.seenFriendReqIds).slice(-50));
    }
    if (freshReqs.length > 0) {
      const latestReq = freshReqs[0]!;
      void notifySecondaryEvent({
        type: 'friend_request',
        recipientId: acc.id,
        recipientName: entry.displayName,
        peerId: latestReq.fromUserId,
        senderName: latestReq.senderName || 'Sync 用户',
        avatarUrl: latestReq.senderAvatarUrl ?? null,
        body: latestReq.message?.trim()
          ? `请求添加好友：${latestReq.message.trim()}`
          : '请求添加你为好友',
      });
    }

    // ③ 副账号新聊天消息 / 影院邀请提醒（支持多发件人聚合防刷屏）
    const freshIncoming = data.incoming.filter(
      (m) => m.id && !entry.seenIds.has(m.id) && !m.isRecalled && !m.isRead,
    );
    for (const m of data.incoming) {
      if (m.id) entry.seenIds.add(m.id);
    }
    if (entry.seenIds.size > 500) {
      const trimmed = Array.from(entry.seenIds).slice(-300);
      entry.seenIds = new Set(trimmed);
    }

    const nonMuted = freshIncoming.filter((m) => !m.senderMuted);
    if (nonMuted.length === 0) return;

    const latest = nonMuted[0]!;
    const isCinemaInvite =
      latest.type === 'cinema_invite' || latest.subtype === 'SYNC_CINEMA_INVITE';
    const distinctSenders = new Set(nonMuted.map((m) => m.peerId));

    let body: string;
    if (distinctSenders.size > 1) {
      body = `等 ${distinctSenders.size} 位好友发来 ${nonMuted.length} 条新消息`;
    } else if (nonMuted.length > 1 && !isCinemaInvite) {
      const latestPreview = formatAgoraPreview({
        id: latest.id,
        type: latest.type as MessageType,
        subtype: (latest.subtype ?? null) as MessageSubtype,
        text: latest.text,
        isMe: false,
        timestamp: latest.timestamp,
      });
      body = `[${nonMuted.length}条] ${latestPreview}`;
    } else {
      body = formatAgoraPreview({
        id: latest.id,
        type: latest.type as MessageType,
        subtype: (latest.subtype ?? null) as MessageSubtype,
        text: latest.text,
        isMe: false,
        timestamp: latest.timestamp,
      });
    }

    void notifySecondaryEvent({
      type: isCinemaInvite ? 'cinema' : 'chat',
      recipientId: acc.id,
      recipientName: entry.displayName,
      peerId: latest.peerId,
      senderName: latest.senderName || 'Sync 好友',
      avatarUrl: latest.senderAvatarUrl ?? null,
      roomId: isCinemaInvite && latest.text ? latest.text.trim() : undefined,
      messageId: latest.id,
      body,
    });
  });
}

function reviveRetryAndPausedWatchers(): void {
  if (!currentActiveUserId) return;
  const toRevive = new Map<string, SecondaryAccountDescriptor>();
  for (const [uid, acc] of pausedForBgAccounts.entries()) {
    if (desiredSecondaryIds.has(uid) && uid !== currentActiveUserId) toRevive.set(uid, acc);
  }
  for (const [uid, acc] of retryNeededAccounts.entries()) {
    if (desiredSecondaryIds.has(uid) && uid !== currentActiveUserId) toRevive.set(uid, acc);
  }
  for (const entry of activeWatchers.values()) {
    if (entry.authFailedNeedsRetry && desiredSecondaryIds.has(entry.userId)) {
      toRevive.set(entry.userId, { id: entry.userId, displayName: entry.displayName });
    }
  }
  for (const [uid, acc] of toRevive.entries()) {
    pausedForBgAccounts.delete(uid);
    retryNeededAccounts.delete(uid);
    disposeEntry(uid);
    void startWatcherForAccount(acc);
  }
}

function installLifecycleListeners(): void {
  if (lifecycleListenersInstalled) return;
  lifecycleListenersInstalled = true;

  // 🔋 后台省电：已绑定 APNs/FCM 远程推送的副号，退后台 15s 后暂停常驻 WS（由系统推送接管），回前台秒级恢复
  AppState.addEventListener('change', (nextState) => {
    if (nextState === 'background') {
      if (bgSleepTimer) clearTimeout(bgSleepTimer);
      bgSleepTimer = setTimeout(() => {
        bgSleepTimer = null;
        if (AppState.currentState !== 'background') return;
        for (const [uid, entry] of Array.from(activeWatchers.entries())) {
          if (hasRegisteredRemotePushForUser(uid)) {
            pausedForBgAccounts.set(uid, { id: uid, displayName: entry.displayName });
            disposeEntry(uid);
          }
        }
      }, 15_000);
    } else if (nextState === 'active') {
      if (bgSleepTimer) {
        clearTimeout(bgSleepTimer);
        bgSleepTimer = null;
      }
      reviveRetryAndPausedWatchers();
    }
  });

  // 🌐 网络恢复后自动复活因断网导致刷新失败的副号监听器
  DeviceEventEmitter.addListener('SYNC_NETWORK_RECONNECTED', () => {
    reviveRetryAndPausedWatchers();
  });
}

/**
 * 同步本机所有「非当前活跃」的已保存会话账号的实时后台监听：
 * - 当前活跃主账号始终排除（由主 Convex 客户端 + Agora Chat 处理）；
 * - 其余本机已登账号各自保持 1 条轻量级实时订阅，收到消息 50ms 内弹出带接收账号标注的提醒。
 */
export function syncSecondaryAccountWatchers(
  activeUserId: string | null,
  knownAccounts: SecondaryAccountDescriptor[],
): void {
  installLifecycleListeners();
  lastKnownAccounts = knownAccounts;
  if (!activeUserId) {
    stopAllSecondaryWatchers();
    return;
  }

  currentActiveUserId = activeUserId;
  // 主账号绝不留在副号监听池中
  pauseSecondaryWatcher(activeUserId);

  const desired = knownAccounts.filter((a) => a.id && a.id !== activeUserId).slice(0, 4);
  desiredSecondaryIds = new Set(desired.map((a) => a.id));

  for (const existingUid of Array.from(activeWatchers.keys())) {
    if (!desiredSecondaryIds.has(existingUid)) {
      pauseSecondaryWatcher(existingUid);
    }
  }
  for (const uid of Array.from(pausedForBgAccounts.keys())) {
    if (!desiredSecondaryIds.has(uid)) pausedForBgAccounts.delete(uid);
  }
  for (const uid of Array.from(retryNeededAccounts.keys())) {
    if (!desiredSecondaryIds.has(uid)) retryNeededAccounts.delete(uid);
  }

  for (const acc of desired) {
    void startWatcherForAccount(acc);
  }
}

/** 切号或添加账号中途失败回滚时，重新拉起被提前暂停的副账号后台监听 */
export function resyncSecondaryWatchers(activeUserId?: string | null): void {
  const uid = activeUserId !== undefined ? activeUserId : currentActiveUserId;
  if (!uid || lastKnownAccounts.length === 0) return;
  syncSecondaryAccountWatchers(uid, lastKnownAccounts);
}

interface ReconnectableSyncLike {
  webSocketManager?: {
    tryReconnectImmediately?: () => void;
  };
}

/**
 * 回前台时唤醒所有已挂载的副号 Convex WebSocket：
 * - 恢复后台休眠暂停或认证失败待重试的监听器；
 * - 若后台驻留超过 90s（存在半开假活风险）或 WS 已断开，强制立刻重连解除退避等待。
 */
export function nudgeSecondaryWatchersOnForeground(bgDurationMs: number = 0): void {
  if (bgSleepTimer) {
    clearTimeout(bgSleepTimer);
    bgSleepTimer = null;
  }
  reviveRetryAndPausedWatchers();
  const forceHalfOpenRefresh = bgDurationMs >= 90_000;
  for (const entry of activeWatchers.values()) {
    if (entry.disposed) continue;
    try {
      const state = entry.client.connectionState();
      if (!state.isWebSocketConnected || forceHalfOpenRefresh) {
        const sync = (entry.client as unknown as { sync?: ReconnectableSyncLike }).sync;
        sync?.webSocketManager?.tryReconnectImmediately?.();
      }
    } catch {}
  }
}
