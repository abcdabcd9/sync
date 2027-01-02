/**
 * Sync Local-First 离线优先操作队列与乐观状态覆盖层（Offline Outbox）
 *
 * 核心原则（对标微信 / WhatsApp / Linear 本地优先客户端）：
 * 1. 所有写操作在断网或弱网下立即可执行，界面立刻呈现用户修改后的状态（0 转圈、0 报错卡死）。
 * 2. 变更按账号持久化到 AsyncStorage（`@sync_offline_outbox_v1_${userId}`），支持同目标字段合并去重。
 * 3. 在队列尚未被云端确认前，通过响应式 Overlay 覆盖层锁住本地已改字段，联网恢复时后台静默回放，
 *    绝不出现「联网瞬间被云端旧值闪回覆盖」的违和感。
 * 4. 当 Convex WebSocket 重连、App 切回前台或指数退避定时器触发时，自动按 FIFO 顺序静默上云。
 */
import { useEffect, useState } from 'react';
import { DeviceEventEmitter } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { api } from '../../convex/_generated/api';
import type { Id } from '../../convex/_generated/dataModel';
import { convexClient } from './convex';
import { uploadLocalUriToConvex, uploadLocalUriToR2OrConvex } from './convexMedia';
import { bindAvatarRemoteFingerprint } from './avatarDiskCache';

const OUTBOX_KEY_PREFIX = '@sync_offline_outbox_v1_';

export type ProfileUpdatePayload = {
  nickname?: string;
  bio?: string;
  allowSearch?: boolean;
  allowFriendRequest?: boolean;
  clearCover?: boolean;
  avatarLocalUri?: string;
  coverLocalUri?: string;
};

export type FriendMetaPayload = {
  friendId: string;
  remark?: string;
  isStarred?: boolean;
  isMuted?: boolean;
  isBlocked?: boolean;
  hideMyMoments?: boolean;
  hideTheirMoments?: boolean;
};

export type HealthPlanPrefsPayload = {
  waterGoalMl?: number;
  motto?: string;
};

export type PartnerAuthPayload = {
  granteeId: string;
  active: boolean;
  allowedCategories: string[];
};

export type ComplaintPayload = {
  targetUserId?: string;
  reason: string;
  detail?: string;
};

export type ChatMirrorPayload = {
  peerId: string;
  clientMsgId: string;
  type: 'text' | 'image' | 'video' | 'audio' | 'location' | 'cinema_invite';
  text?: string;
  mediaUrl?: string;
  thumbnailUrl?: string;
  duration?: number;
  subtype?: string;
  replyToJson?: string;
};

export type OutboxOp =
  | {
      id: string;
      kind: 'profile.update';
      payload: ProfileUpdatePayload;
      createdAt: number;
      attempts: number;
    }
  | {
      id: string;
      kind: 'friend.updateMeta';
      payload: FriendMetaPayload;
      createdAt: number;
      attempts: number;
    }
  | {
      id: string;
      kind: 'health.patchPlanPrefs';
      payload: HealthPlanPrefsPayload;
      createdAt: number;
      attempts: number;
    }
  | {
      id: string;
      kind: 'health.setPartnerAuthorization';
      payload: PartnerAuthPayload;
      createdAt: number;
      attempts: number;
    }
  | {
      id: string;
      kind: 'social.submitComplaint';
      payload: ComplaintPayload;
      createdAt: number;
      attempts: number;
    }
  | {
      id: string;
      kind: 'social.setMomentLike';
      payload: { momentId: string; liked: boolean };
      createdAt: number;
      attempts: number;
    }
  | {
      id: string;
      kind: 'social.createMoment';
      payload: {
        localId: string;
        content: string;
        localMediaUris: string[];
        visibility: 'all' | 'friends' | 'partner' | 'self';
      };
      createdAt: number;
      attempts: number;
    }
  | {
      id: string;
      kind: 'social.deleteMoment';
      payload: { momentId: string };
      createdAt: number;
      attempts: number;
    }
  | {
      id: string;
      kind: 'social.upsertPrivateNote';
      payload: {
        localId: string;
        noteId?: string;
        title: string;
        content: string;
        pinned?: boolean;
      };
      createdAt: number;
      attempts: number;
    }
  | {
      id: string;
      kind: 'social.deletePrivateNote';
      payload: { noteId: string };
      createdAt: number;
      attempts: number;
    }
  | {
      id: string;
      kind: 'chat.markRead';
      payload: { peerId: string };
      createdAt: number;
      attempts: number;
    }
  | {
      id: string;
      kind: 'chat.mirrorSentMessage';
      payload: ChatMirrorPayload;
      createdAt: number;
      attempts: number;
    }
  | {
      id: string;
      kind: 'chat.deleteMessage';
      payload: { peerId: string; clientMsgId: string };
      createdAt: number;
      attempts: number;
    }
  | {
      id: string;
      kind: 'chat.clearConversation';
      payload: { peerId: string };
      createdAt: number;
      attempts: number;
    };

export type NewOutboxOp =
  | { kind: 'profile.update'; payload: ProfileUpdatePayload }
  | { kind: 'friend.updateMeta'; payload: FriendMetaPayload }
  | { kind: 'health.patchPlanPrefs'; payload: HealthPlanPrefsPayload }
  | { kind: 'health.setPartnerAuthorization'; payload: PartnerAuthPayload }
  | { kind: 'social.submitComplaint'; payload: ComplaintPayload }
  | { kind: 'social.setMomentLike'; payload: { momentId: string; liked: boolean } }
  | {
      kind: 'social.createMoment';
      payload: {
        localId: string;
        content: string;
        localMediaUris: string[];
        visibility: 'all' | 'friends' | 'partner' | 'self';
      };
    }
  | { kind: 'social.deleteMoment'; payload: { momentId: string } }
  | {
      kind: 'social.upsertPrivateNote';
      payload: {
        localId: string;
        noteId?: string;
        title: string;
        content: string;
        pinned?: boolean;
      };
    }
  | { kind: 'social.deletePrivateNote'; payload: { noteId: string } }
  | { kind: 'chat.markRead'; payload: { peerId: string } }
  | { kind: 'chat.mirrorSentMessage'; payload: ChatMirrorPayload }
  | { kind: 'chat.deleteMessage'; payload: { peerId: string; clientMsgId: string } }
  | { kind: 'chat.clearConversation'; payload: { peerId: string } };

interface OwnerState {
  loaded: boolean;
  loadingPromise: Promise<void> | null;
  ops: OutboxOp[];
  flushing: boolean;
  retryTimer: ReturnType<typeof setTimeout> | null;
  persistChain: Promise<void>;
  cancelledMomentIds: Set<string>;
  cancelledNoteIds: Set<string>;
}

let activeOwnerId: string | null = null;
let ownerEpoch = 0;
let reconnectResetBound = false;
const ownerStates = new Map<string, OwnerState>();
const listeners = new Set<() => void>();
const momentSyncedCallbacks = new Set<(localId: string, cloudId: string) => void>();
const noteSyncedCallbacks = new Set<(localId: string, cloudId: string) => void>();

function ensureReconnectResetListener(): void {
  if (reconnectResetBound) return;
  reconnectResetBound = true;
  DeviceEventEmitter.addListener('SYNC_NETWORK_RECONNECTED', () => {
    const uid = activeOwnerId;
    if (!uid) return;
    const st = ownerStates.get(uid);
    if (!st) return;
    let changed = false;
    for (const op of st.ops) {
      if (op.attempts > 0) {
        op.attempts = 0;
        changed = true;
      }
    }
    if (changed) {
      void persistOps(uid);
    }
  });
}

function notifyListeners(): void {
  for (const fn of listeners) {
    try {
      fn();
    } catch {}
  }
}

function getStorageKey(userId: string): string {
  return `${OUTBOX_KEY_PREFIX}${userId}`;
}

function getOrCreateState(userId: string): OwnerState {
  ensureReconnectResetListener();
  let st = ownerStates.get(userId);
  if (!st) {
    st = {
      loaded: false,
      loadingPromise: null,
      ops: [],
      flushing: false,
      retryTimer: null,
      persistChain: Promise.resolve(),
      cancelledMomentIds: new Set<string>(),
      cancelledNoteIds: new Set<string>(),
    };
    ownerStates.set(userId, st);
  }
  return st;
}

/** 按账号串行持久化，永远落盘当前最新的 `st.ops` 快照，杜绝并发写覆盖 */
function persistOps(userId: string): Promise<void> {
  const st = ownerStates.get(userId);
  if (!st) return Promise.resolve();
  st.persistChain = st.persistChain
    .catch(() => {})
    .then(async () => {
      const current = ownerStates.get(userId);
      if (!current) return;
      const snapshot = current.ops;
      try {
        if (snapshot.length === 0) {
          await AsyncStorage.removeItem(getStorageKey(userId));
        } else {
          await AsyncStorage.setItem(getStorageKey(userId), JSON.stringify(snapshot));
        }
      } catch {}
    });
  return st.persistChain;
}

/** 供冷启动 Splash 退出前预热指定账号的离线队列与所有乐观覆盖层 */
export async function preloadOutboxForUser(userId: string | null | undefined): Promise<void> {
  if (!userId) return;
  await hydrateOwner(userId);
}

async function hydrateOwner(userId: string): Promise<OwnerState> {
  const st = getOrCreateState(userId);
  if (st.loaded) return st;
  if (st.loadingPromise) {
    await st.loadingPromise;
    return st;
  }
  st.loadingPromise = (async () => {
    let needsDiskRewrite = false;
    try {
      const raw = await AsyncStorage.getItem(getStorageKey(userId));
      if (raw) {
        const parsed = JSON.parse(raw) as unknown;
        if (Array.isArray(parsed)) {
          const diskOps = parsed.filter((x): x is OutboxOp => {
            if (!x || typeof x !== 'object' || typeof (x as OutboxOp).kind !== 'string') return false;
            const op = x as OutboxOp;
            // 过滤已废弃的 chat.recallMessage 遗留项
            if ((op as { kind: string }).kind === 'chat.recallMessage') return false;
            if (op.kind === 'social.createMoment' && st.cancelledMomentIds.has(op.payload.localId)) {
              return false;
            }
            if (
              op.kind === 'social.upsertPrivateNote' &&
              !op.payload.noteId &&
              st.cancelledNoteIds.has(op.payload.localId)
            ) {
              return false;
            }
            return true;
          });
          if (diskOps.length !== parsed.length || st.ops.length > 0) {
            needsDiskRewrite = true;
          }
          // 保留水合完成前已经入队的新操作，排在磁盘旧操作之后
          const merged = [...diskOps];
          for (const op of st.ops) {
            mergeIntoQueue(merged, op);
          }
          st.ops = merged;
        }
      }
    } catch {}
    st.loaded = true;
    st.loadingPromise = null;
    if (needsDiskRewrite) {
      await persistOps(userId);
    }
    notifyListeners();
  })();
  await st.loadingPromise;
  return st;
}

function mergeIntoQueue(queue: OutboxOp[], incoming: OutboxOp): void {
  if (incoming.kind === 'profile.update') {
    const idx = queue.findIndex((o) => o.kind === 'profile.update');
    if (idx >= 0) {
      const prev = queue[idx] as Extract<OutboxOp, { kind: 'profile.update' }>;
      const mergedPayload: ProfileUpdatePayload = { ...prev.payload, ...incoming.payload };
      if (incoming.payload.clearCover) {
        delete mergedPayload.coverLocalUri;
      } else if (incoming.payload.coverLocalUri) {
        delete mergedPayload.clearCover;
      }
      queue[idx] = { ...incoming, payload: mergedPayload };
      return;
    }
  } else if (incoming.kind === 'friend.updateMeta') {
    const idx = queue.findIndex(
      (o) => o.kind === 'friend.updateMeta' && o.payload.friendId === incoming.payload.friendId,
    );
    if (idx >= 0) {
      const prev = queue[idx] as Extract<OutboxOp, { kind: 'friend.updateMeta' }>;
      queue[idx] = { ...incoming, payload: { ...prev.payload, ...incoming.payload } };
      return;
    }
  } else if (incoming.kind === 'health.patchPlanPrefs') {
    const idx = queue.findIndex((o) => o.kind === 'health.patchPlanPrefs');
    if (idx >= 0) {
      const prev = queue[idx] as Extract<OutboxOp, { kind: 'health.patchPlanPrefs' }>;
      queue[idx] = { ...incoming, payload: { ...prev.payload, ...incoming.payload } };
      return;
    }
  } else if (incoming.kind === 'health.setPartnerAuthorization') {
    const idx = queue.findIndex(
      (o) =>
        o.kind === 'health.setPartnerAuthorization' &&
        o.payload.granteeId === incoming.payload.granteeId,
    );
    if (idx >= 0) {
      queue[idx] = incoming;
      return;
    }
  } else if (incoming.kind === 'social.deleteMoment') {
    for (let i = queue.length - 1; i >= 0; i -= 1) {
      const o = queue[i];
      if (o?.kind === 'social.setMomentLike' && o.payload.momentId === incoming.payload.momentId) {
        queue.splice(i, 1);
      }
    }
  } else if (incoming.kind === 'social.setMomentLike') {
    const idx = queue.findIndex(
      (o) => o.kind === 'social.setMomentLike' && o.payload.momentId === incoming.payload.momentId,
    );
    if (idx >= 0) {
      queue[idx] = incoming;
      return;
    }
  } else if (incoming.kind === 'social.deletePrivateNote') {
    for (let i = queue.length - 1; i >= 0; i -= 1) {
      const o = queue[i];
      if (
        o?.kind === 'social.upsertPrivateNote' &&
        (o.payload.noteId === incoming.payload.noteId || o.payload.localId === incoming.payload.noteId)
      ) {
        queue.splice(i, 1);
      }
    }
  } else if (incoming.kind === 'social.upsertPrivateNote') {
    const idx = queue.findIndex(
      (o) =>
        o.kind === 'social.upsertPrivateNote' &&
        (o.payload.localId === incoming.payload.localId ||
          (incoming.payload.noteId && o.payload.noteId === incoming.payload.noteId)),
    );
    if (idx >= 0) {
      queue[idx] = incoming;
      return;
    }
  } else if (incoming.kind === 'chat.markRead') {
    const idx = queue.findIndex(
      (o) => o.kind === 'chat.markRead' && o.payload.peerId === incoming.payload.peerId,
    );
    if (idx >= 0) {
      queue[idx] = incoming;
      return;
    }
  } else if (incoming.kind === 'chat.mirrorSentMessage') {
    const idx = queue.findIndex(
      (o) =>
        o.kind === 'chat.mirrorSentMessage' &&
        o.payload.clientMsgId === incoming.payload.clientMsgId,
    );
    if (idx >= 0) {
      queue[idx] = incoming;
      return;
    }
  } else if (incoming.kind === 'chat.clearConversation') {
    for (let i = queue.length - 1; i >= 0; i -= 1) {
      const o = queue[i];
      if (
        (o?.kind === 'chat.clearConversation' ||
          o?.kind === 'chat.deleteMessage' ||
          o?.kind === 'chat.markRead') &&
        o.payload.peerId === incoming.payload.peerId
      ) {
        queue.splice(i, 1);
      }
    }
  }
  queue.push(incoming);
}

/** 实体分组键：同一实体内保持严格 FIFO 保序，不同独立实体允许跳过瞬态队头阻塞 */
function getOpEntityKey(op: OutboxOp): string {
  switch (op.kind) {
    case 'profile.update':
      return 'profile';
    case 'friend.updateMeta':
      return `friend:${op.payload.friendId}`;
    case 'health.patchPlanPrefs':
      return 'health:prefs';
    case 'health.setPartnerAuthorization':
      return `health:auth:${op.payload.granteeId}`;
    case 'social.submitComplaint':
      return `complaint:${op.id}`;
    case 'social.createMoment':
      return `moment:create:${op.payload.localId}`;
    case 'social.deleteMoment':
    case 'social.setMomentLike':
      return `moment:${op.payload.momentId}`;
    case 'social.upsertPrivateNote':
      return `note:${op.payload.noteId || op.payload.localId}`;
    case 'social.deletePrivateNote':
      return `note:${op.payload.noteId}`;
    case 'chat.markRead':
    case 'chat.mirrorSentMessage':
    case 'chat.deleteMessage':
    case 'chat.clearConversation':
      return `chat:${op.payload.peerId}`;
  }
}

function isTerminalServerError(err: unknown): boolean {
  const raw = err as { data?: { code?: string }; message?: string } | null;
  const code = String(raw?.data?.code ?? '');
  if (
    code === 'FORBIDDEN' ||
    code === 'NOT_FOUND' ||
    code === 'BLOCKED' ||
    code === 'EMPTY' ||
    code === 'INVALID' ||
    code === 'INVALID_TARGET' ||
    code === 'NOT_FRIENDS'
  ) {
    return true;
  }
  const msg = String(raw?.message ?? '');
  return /FORBIDDEN|NOT_FOUND|无权|不存在/i.test(msg);
}

function isTerminalLocalMediaError(err: unknown): boolean {
  const msg = String((err as { message?: unknown } | null)?.message ?? '');
  if (/无法读取本地文件|本地文件为空|ENOENT|No such file|does not exist|unsupported URL/i.test(msg)) {
    return true;
  }
  const httpMatch = msg.match(/\bHTTP\s+(4\d\d)\b/i);
  if (httpMatch && httpMatch[1] !== '408' && httpMatch[1] !== '429') {
    return true;
  }
  return false;
}

function isOutboxOnline(): boolean {
  try {
    return Boolean(convexClient?.connectionState().isWebSocketConnected);
  } catch {
    return false;
  }
}

async function runWithTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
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

async function pruneLocalMomentDraft(userId: string, localId: string): Promise<void> {
  try {
    const key = `@sync_moments_v1_${userId}`;
    const raw = await AsyncStorage.getItem(key);
    if (!raw) return;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return;
    const next = parsed.filter((p: { id?: unknown }) => p?.id !== localId);
    if (next.length !== parsed.length) {
      await AsyncStorage.setItem(key, JSON.stringify(next));
    }
  } catch {}
}

async function executeOp(op: OutboxOp, userId: string, startEpoch: number): Promise<void> {
  if (!convexClient) throw new Error('CONVEX_NOT_READY');
  if (!isOutboxOnline()) throw new Error('OFFLINE_NO_NETWORK');
  if (activeOwnerId !== userId || ownerEpoch !== startEpoch) {
    throw new Error('OWNER_CHANGED');
  }
  const guardBeforeMutation = () => {
    if (!isOutboxOnline()) throw new Error('OFFLINE_NO_NETWORK');
    if (activeOwnerId !== userId || ownerEpoch !== startEpoch) {
      throw new Error('OWNER_CHANGED');
    }
  };
  switch (op.kind) {
    case 'profile.update': {
      // 浅拷贝 payload，避免在途期间被并发编辑合并修改导致状态不一致
      const p: ProfileUpdatePayload = { ...op.payload };
      let avatarStorageId: Id<'_storage'> | undefined;
      let avatarRemoteUrl: string | undefined;
      let coverStorageId: Id<'_storage'> | undefined;
      let coverRemoteUrl: string | undefined;
      let strippedLocalMedia = false;
      if (p.avatarLocalUri) {
        try {
          const up = await uploadLocalUriToConvex(p.avatarLocalUri, 'avatar', 'image/jpeg');
          avatarStorageId = up.storageId;
          avatarRemoteUrl = up.url || undefined;
        } catch (err) {
          if (isTerminalLocalMediaError(err)) {
            delete p.avatarLocalUri;
            delete op.payload.avatarLocalUri;
            strippedLocalMedia = true;
          } else {
            throw err;
          }
        }
      }
      if (p.coverLocalUri && !p.clearCover) {
        try {
          const up = await uploadLocalUriToConvex(p.coverLocalUri, 'cover', 'image/jpeg');
          coverStorageId = up.storageId;
          coverRemoteUrl = up.url || undefined;
        } catch (err) {
          if (isTerminalLocalMediaError(err)) {
            delete p.coverLocalUri;
            delete op.payload.coverLocalUri;
            strippedLocalMedia = true;
          } else {
            throw err;
          }
        }
      }
      if (strippedLocalMedia) {
        void persistOps(userId);
      }
      const hasMutationFields =
        p.nickname !== undefined ||
        p.bio !== undefined ||
        p.allowSearch !== undefined ||
        p.allowFriendRequest !== undefined ||
        Boolean(avatarStorageId) ||
        Boolean(coverStorageId) ||
        Boolean(p.clearCover);
      if (!hasMutationFields) return;
      guardBeforeMutation();
      await runWithTimeout(
        convexClient.mutation(api.users.updateProfile, {
          ...(p.nickname !== undefined ? { nickname: p.nickname } : {}),
          ...(p.bio !== undefined ? { bio: p.bio } : {}),
          ...(p.allowSearch !== undefined ? { allowSearch: p.allowSearch } : {}),
          ...(p.allowFriendRequest !== undefined ? { allowFriendRequest: p.allowFriendRequest } : {}),
          ...(avatarStorageId ? { avatarStorageId } : {}),
          ...(coverStorageId ? { coverStorageId } : {}),
          ...(p.clearCover ? { clearCover: true } : {}),
        }),
        8000,
        'OUTBOX_PROFILE',
      );
      // 同步回写远端指纹到 avatarDiskCache：云端 liveMe 推回时指纹一致零下载、零闪烁
      if (avatarRemoteUrl) {
        bindAvatarRemoteFingerprint(userId, 'avatar', avatarRemoteUrl);
      }
      if (coverRemoteUrl) {
        bindAvatarRemoteFingerprint(userId, 'cover', coverRemoteUrl);
      }
      // 若执行期间有并发的新 profile.update 合并进队，剥离本次已成功上传的同源本地媒体 URI，防止重复上传
      const stNow = ownerStates.get(userId);
      if (stNow) {
        const mergedOp = stNow.ops.find(
          (o): o is Extract<OutboxOp, { kind: 'profile.update' }> =>
            o.kind === 'profile.update' && o.id !== op.id,
        );
        if (mergedOp) {
          let patched = false;
          if (avatarStorageId && mergedOp.payload.avatarLocalUri === p.avatarLocalUri) {
            delete mergedOp.payload.avatarLocalUri;
            patched = true;
          }
          if (coverStorageId && mergedOp.payload.coverLocalUri === p.coverLocalUri) {
            delete mergedOp.payload.coverLocalUri;
            patched = true;
          }
          if (patched) void persistOps(userId);
        }
      }
      return;
    }
    case 'friend.updateMeta': {
      const p = op.payload;
      guardBeforeMutation();
      await runWithTimeout(
        convexClient.mutation(api.friends.updateFriendMeta, {
          friendId: p.friendId as Id<'users'>,
          ...(p.remark !== undefined ? { remark: p.remark } : {}),
          ...(p.isStarred !== undefined ? { isStarred: p.isStarred } : {}),
          ...(p.isMuted !== undefined ? { isMuted: p.isMuted } : {}),
          ...(p.isBlocked !== undefined ? { isBlocked: p.isBlocked } : {}),
          ...(p.hideMyMoments !== undefined ? { hideMyMoments: p.hideMyMoments } : {}),
          ...(p.hideTheirMoments !== undefined ? { hideTheirMoments: p.hideTheirMoments } : {}),
        }),
        8000,
        'OUTBOX_FRIEND_META',
      );
      return;
    }
    case 'health.patchPlanPrefs': {
      guardBeforeMutation();
      await runWithTimeout(
        convexClient.mutation(api.health.patchMyPlanPrefs, op.payload),
        8000,
        'OUTBOX_HEALTH_PREFS',
      );
      return;
    }
    case 'health.setPartnerAuthorization': {
      guardBeforeMutation();
      await runWithTimeout(
        convexClient.mutation(api.health.setPartnerAuthorization, {
          granteeId: op.payload.granteeId as Id<'users'>,
          active: op.payload.active,
          allowedCategories: op.payload.allowedCategories,
        }),
        8000,
        'OUTBOX_PARTNER_AUTH',
      );
      return;
    }
    case 'social.submitComplaint': {
      guardBeforeMutation();
      await runWithTimeout(
        convexClient.mutation(api.social.submitComplaint, {
          ...(op.payload.targetUserId ? { targetUserId: op.payload.targetUserId as Id<'users'> } : {}),
          reason: op.payload.reason,
          ...(op.payload.detail ? { detail: op.payload.detail } : {}),
        }),
        8000,
        'OUTBOX_COMPLAINT',
      );
      return;
    }
    case 'social.setMomentLike': {
      guardBeforeMutation();
      await runWithTimeout(
        convexClient.mutation(api.social.setMomentLike, {
          momentId: op.payload.momentId as Id<'moments'>,
          liked: op.payload.liked,
        }),
        8000,
        'OUTBOX_MOMENT_LIKE',
      );
      return;
    }
    case 'social.createMoment': {
      const mediaR2Keys: string[] = [];
      const mediaStorageIds: Id<'_storage'>[] = [];
      for (const uri of op.payload.localMediaUris) {
        guardBeforeMutation();
        if (/^r2:/i.test(uri)) {
          mediaR2Keys.push(uri.replace(/^r2:/i, ''));
        } else {
          const uploaded = await uploadLocalUriToR2OrConvex(uri, 'moment', 'image/jpeg');
          if (uploaded.r2Key) mediaR2Keys.push(uploaded.r2Key);
          else if (uploaded.storageId) mediaStorageIds.push(uploaded.storageId);
        }
      }
      guardBeforeMutation();
      const res = await runWithTimeout(
        convexClient.mutation(api.social.createMoment, {
          content: op.payload.content,
          ...(mediaStorageIds.length > 0 ? { mediaStorageIds } : {}),
          ...(mediaR2Keys.length > 0 ? { mediaR2Keys } : {}),
          visibility: op.payload.visibility,
        }),
        10000,
        'OUTBOX_CREATE_MOMENT',
      );
      if (res?.id) {
        // 即使朋友圈页面已卸载，也在底层清理本地待发草稿，杜绝重连后出现永久重复动态
        await pruneLocalMomentDraft(userId, op.payload.localId);
        for (const cb of momentSyncedCallbacks) {
          try {
            cb(op.payload.localId, String(res.id));
          } catch {}
        }
      }
      return;
    }
    case 'social.deleteMoment': {
      guardBeforeMutation();
      await runWithTimeout(
        convexClient.mutation(api.social.deleteMoment, {
          momentId: op.payload.momentId as Id<'moments'>,
        }),
        8000,
        'OUTBOX_DELETE_MOMENT',
      );
      return;
    }
    case 'social.upsertPrivateNote': {
      guardBeforeMutation();
      const res = await runWithTimeout(
        convexClient.mutation(api.social.upsertPrivateNote, {
          ...(op.payload.noteId ? { noteId: op.payload.noteId as Id<'privateNotes'> } : {}),
          title: op.payload.title,
          content: op.payload.content,
          ...(op.payload.pinned !== undefined ? { pinned: op.payload.pinned } : {}),
        }),
        8000,
        'OUTBOX_UPSERT_NOTE',
      );
      if (res?.id) {
        for (const cb of noteSyncedCallbacks) {
          try {
            cb(op.payload.localId, String(res.id));
          } catch {}
        }
      }
      return;
    }
    case 'social.deletePrivateNote': {
      guardBeforeMutation();
      await runWithTimeout(
        convexClient.mutation(api.social.deletePrivateNote, {
          noteId: op.payload.noteId as Id<'privateNotes'>,
        }),
        8000,
        'OUTBOX_DELETE_NOTE',
      );
      return;
    }
    case 'chat.markRead': {
      guardBeforeMutation();
      await runWithTimeout(
        convexClient.mutation(api.chat.markConversationRead, {
          targetUserId: op.payload.peerId as Id<'users'>,
        }),
        8000,
        'OUTBOX_MARK_READ',
      );
      return;
    }
    case 'chat.mirrorSentMessage': {
      const p = op.payload;
      guardBeforeMutation();
      await runWithTimeout(
        convexClient.mutation(api.chat.sendMessage, {
          targetUserId: p.peerId as Id<'users'>,
          clientMsgId: p.clientMsgId,
          type: p.type,
          ...(p.text !== undefined ? { text: p.text } : {}),
          ...(p.mediaUrl ? { mediaUrl: p.mediaUrl } : {}),
          ...(p.thumbnailUrl ? { thumbnailUrl: p.thumbnailUrl } : {}),
          ...(typeof p.duration === 'number' ? { duration: p.duration } : {}),
          ...(p.subtype ? { subtype: p.subtype } : {}),
          ...(p.replyToJson ? { replyToJson: p.replyToJson } : {}),
        }),
        10000,
        'OUTBOX_CHAT_MIRROR',
      );
      return;
    }
    case 'chat.deleteMessage': {
      guardBeforeMutation();
      await runWithTimeout(
        convexClient.mutation(api.chat.deleteSingleMessage, {
          clientMsgId: op.payload.clientMsgId,
          targetUserId: op.payload.peerId as Id<'users'>,
        }),
        8000,
        'OUTBOX_DELETE_MSG',
      );
      return;
    }
    case 'chat.clearConversation': {
      guardBeforeMutation();
      await runWithTimeout(
        convexClient.mutation(api.chat.clearConversation, {
          targetUserId: op.payload.peerId as Id<'users'>,
        }),
        8000,
        'OUTBOX_CLEAR_CONV',
      );
      return;
    }
  }
}

function scheduleRetry(userId: string, attempts: number): void {
  const st = getOrCreateState(userId);
  if (st.retryTimer) {
    clearTimeout(st.retryTimer);
    st.retryTimer = null;
  }
  const delayMs = Math.min(30000, 3000 * Math.pow(2, Math.min(attempts, 4)));
  st.retryTimer = setTimeout(() => {
    st.retryTimer = null;
    if (activeOwnerId === userId) {
      void flushOutboxNow(userId);
    }
  }, delayMs);
}

/** 切换当前登录账号（由 AuthProvider 在 useLayoutEffect 同步调用，支持 forceBump 处理同账号重登） */
export function setOutboxOwner(userId: string | null, forceBump = false): void {
  const next = userId ?? null;
  if (next === activeOwnerId && !forceBump) return;
  if (activeOwnerId) {
    const prev = ownerStates.get(activeOwnerId);
    if (prev?.retryTimer) {
      clearTimeout(prev.retryTimer);
      prev.retryTimer = null;
    }
  }
  activeOwnerId = next;
  ownerEpoch += 1;
  notifyListeners();
  if (next) {
    void hydrateOwner(next).then(() => {
      if (activeOwnerId === next) void flushOutboxNow(next);
    });
  }
}

/** 账号注销时彻底清除该账号的离线队列 */
export async function clearOutboxForUser(userId: string | null | undefined): Promise<void> {
  if (!userId) return;
  const st = ownerStates.get(userId);
  if (st?.retryTimer) clearTimeout(st.retryTimer);
  ownerStates.delete(userId);
  try {
    await AsyncStorage.removeItem(getStorageKey(userId));
  } catch {}
  notifyListeners();
}

/**
 * 入队一条本地优先操作：
 * - 同帧进入内存队列并触发 UI 覆盖层更新（原地立刻生效）；
 * - 持久化到磁盘；
 * - 立即在后台尝试静默同步，断网时静默留待重连后自动回放。
 */
export function enqueueOutboxOp(userId: string | null | undefined, opInput: NewOutboxOp): void {
  if (!userId) return;
  const st = getOrCreateState(userId);
  const op: OutboxOp = {
    ...opInput,
    id: `ob_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    createdAt: Date.now(),
    attempts: 0,
  } as OutboxOp;
  mergeIntoQueue(st.ops, op);
  notifyListeners();
  void (async () => {
    await hydrateOwner(userId);
    await persistOps(userId);
    if (activeOwnerId === userId) {
      void flushOutboxNow(userId);
    }
  })();
}

/** 立刻尝试后台回放指定账号的离线队列（联网恢复、切回前台、登出前均可调用） */
export async function flushOutboxNow(targetUserId?: string | null): Promise<void> {
  const userId = targetUserId ?? activeOwnerId;
  if (!userId || userId !== activeOwnerId || !convexClient) return;
  if (!isOutboxOnline()) return;
  const startEpoch = ownerEpoch;
  const st = await hydrateOwner(userId);
  if (st.flushing || st.ops.length === 0) return;

  st.flushing = true;
  if (st.retryTimer) {
    clearTimeout(st.retryTimer);
    st.retryTimer = null;
  }

  try {
    // 记录本轮已遇瞬态失败的实体分组，避免队头阻塞独立实体的后续轻量操作
    const blockedEntities = new Set<string>();
    let maxTransientAttempts = 0;

    while (st.ops.length > 0) {
      if (activeOwnerId !== userId || ownerEpoch !== startEpoch || !isOutboxOnline()) break;
      const candidate = st.ops.find((o) => !blockedEntities.has(getOpEntityKey(o)));
      if (!candidate) break;
      const entityKey = getOpEntityKey(candidate);
      try {
        await executeOp(candidate, userId, startEpoch);
        // 仅在队列中仍是同一条 op 时移除（防止执行期间同 key 被新本地编辑覆盖）
        const idx = st.ops.findIndex((o) => o.id === candidate.id);
        if (idx >= 0) {
          st.ops.splice(idx, 1);
          await persistOps(userId);
          notifyListeners();
        }
      } catch (err) {
        const msg = String((err as { message?: unknown } | null)?.message ?? '');
        if (msg === 'OWNER_CHANGED' || msg === 'OFFLINE_NO_NETWORK') {
          break;
        }
        // 仅针对服务端/本地明确不可恢复的终态错误才丢弃，绝不因弱网瞬态超时累计 8 次就静默删数据
        if (isTerminalServerError(err) || isTerminalLocalMediaError(err)) {
          const idx = st.ops.findIndex((o) => o.id === candidate.id);
          if (idx >= 0) {
            st.ops.splice(idx, 1);
            await persistOps(userId);
            notifyListeners();
          }
          continue;
        }
        // 瞬态网络/超时错误：保留该实体并继续尝试其他独立实体的操作
        candidate.attempts = Math.min(candidate.attempts + 1, 20);
        maxTransientAttempts = Math.max(maxTransientAttempts, candidate.attempts);
        blockedEntities.add(entityKey);
        await persistOps(userId);
      }
    }
    if (blockedEntities.size > 0 && activeOwnerId === userId && ownerEpoch === startEpoch) {
      scheduleRetry(userId, maxTransientAttempts);
    }
  } finally {
    st.flushing = false;
  }
}

/** 取消一条尚未上传的离线待发动态（用户离线删除草稿时调用，避免联网后复活） */
export function cancelPendingMomentCreate(
  userId: string | null | undefined,
  localId: string,
): void {
  if (!userId || !localId) return;
  const st = getOrCreateState(userId);
  st.cancelledMomentIds.add(localId);
  const next = st.ops.filter(
    (op) => !(op.kind === 'social.createMoment' && op.payload.localId === localId),
  );
  if (next.length !== st.ops.length) {
    st.ops = next;
    void persistOps(userId);
    notifyListeners();
  } else if (!st.loaded) {
    void hydrateOwner(userId);
  }
}

/** 取消一条尚未上传的离线新建私密笔记（避免联网后复活） */
export function cancelPendingNoteCreate(
  userId: string | null | undefined,
  localId: string,
): void {
  if (!userId || !localId) return;
  const st = getOrCreateState(userId);
  st.cancelledNoteIds.add(localId);
  const next = st.ops.filter(
    (op) => !(op.kind === 'social.upsertPrivateNote' && !op.payload.noteId && op.payload.localId === localId),
  );
  if (next.length !== st.ops.length) {
    st.ops = next;
    void persistOps(userId);
    notifyListeners();
  } else if (!st.loaded) {
    void hydrateOwner(userId);
  }
}

/** 读取离线队列中待同步的饮水目标与寄语覆盖层（防止冷启动水合被云端旧值覆盖） */
export function getPendingHealthPlanPrefs(
  userId: string | null | undefined,
): HealthPlanPrefsPayload | null {
  if (!userId) return null;
  const st = ownerStates.get(userId);
  if (!st) return null;
  const found = st.ops.find(
    (o): o is Extract<OutboxOp, { kind: 'health.patchPlanPrefs' }> => o.kind === 'health.patchPlanPrefs',
  );
  return found ? found.payload : null;
}

/** 返回该账号当前在离线队列中待删除的远端动态 ID 集合（用于离线删帖立即隐藏） */
export function getPendingDeletedMomentIds(userId: string | null | undefined): Set<string> {
  const out = new Set<string>();
  if (!userId) return out;
  const st = ownerStates.get(userId);
  if (!st) return out;
  for (const op of st.ops) {
    if (op.kind === 'social.deleteMoment') {
      out.add(op.payload.momentId);
    }
  }
  return out;
}

export function onOutboxMomentSynced(cb: (localId: string, cloudId: string) => void): () => void {
  momentSyncedCallbacks.add(cb);
  return () => {
    momentSyncedCallbacks.delete(cb);
  };
}

export function onOutboxNoteSynced(cb: (localId: string, cloudId: string) => void): () => void {
  noteSyncedCallbacks.add(cb);
  return () => {
    noteSyncedCallbacks.delete(cb);
  };
}

// ──────────────────── 响应式本地优先覆盖层 Hooks ────────────────────

function useOutboxOps(userId: string | null | undefined): OutboxOp[] {
  const [, setTick] = useState(0);
  useEffect(() => {
    const onChange = () => setTick((t) => t + 1);
    listeners.add(onChange);
    if (userId) {
      void hydrateOwner(userId);
    }
    return () => {
      listeners.delete(onChange);
    };
  }, [userId]);

  if (!userId) return [];
  return ownerStates.get(userId)?.ops ?? [];
}

/** 个人资料待同步覆盖层（离线改昵称/签名/隐私/头像/封面后，联网前绝不被服务器旧值闪回） */
export function useOutboxProfileOverlay(userId: string | null | undefined): ProfileUpdatePayload | null {
  const ops = useOutboxOps(userId);
  const found = ops.find((o): o is Extract<OutboxOp, { kind: 'profile.update' }> => o.kind === 'profile.update');
  return found ? found.payload : null;
}

/** 好友元信息待同步覆盖层（备注/星标/免打扰/拉黑/朋友圈权限） */
export function useOutboxFriendMetaOverlay(
  userId: string | null | undefined,
  friendId: string | null | undefined,
): FriendMetaPayload | null {
  const ops = useOutboxOps(userId);
  if (!friendId) return null;
  const found = ops.find(
    (o): o is Extract<OutboxOp, { kind: 'friend.updateMeta' }> =>
      o.kind === 'friend.updateMeta' && o.payload.friendId === friendId,
  );
  return found ? found.payload : null;
}

/** 全部好友元信息待同步映射表（供聊天列表 / 通讯录零延迟叠加） */
export function useOutboxAllFriendMetaOverlay(
  userId: string | null | undefined,
): Record<string, FriendMetaPayload> {
  const ops = useOutboxOps(userId);
  const map: Record<string, FriendMetaPayload> = {};
  for (const op of ops) {
    if (op.kind === 'friend.updateMeta') {
      map[op.payload.friendId] = op.payload;
    }
  }
  return map;
}

/** 朋友圈点赞待同步覆盖层 */
export function useOutboxMomentLikeOverlay(userId: string | null | undefined): Record<string, boolean> {
  const ops = useOutboxOps(userId);
  const map: Record<string, boolean> = {};
  for (const op of ops) {
    if (op.kind === 'social.setMomentLike') {
      map[op.payload.momentId] = op.payload.liked;
    }
  }
  return map;
}

/** 私密笔记待同步增改删覆盖层 */
export function useOutboxPrivateNoteOverlay(userId: string | null | undefined): {
  upserts: { localId: string; noteId?: string; title: string; content: string; pinned?: boolean; updatedAt: number }[];
  deletedIds: Set<string>;
} {
  const ops = useOutboxOps(userId);
  const upserts: { localId: string; noteId?: string; title: string; content: string; pinned?: boolean; updatedAt: number }[] = [];
  const deletedIds = new Set<string>();
  for (const op of ops) {
    if (op.kind === 'social.upsertPrivateNote') {
      upserts.push({ ...op.payload, updatedAt: op.createdAt });
    } else if (op.kind === 'social.deletePrivateNote') {
      deletedIds.add(op.payload.noteId);
    }
  }
  return { upserts, deletedIds };
}

/** 健康搭子共享授权待同步覆盖层（断网切换开关 0 闪回） */
export function useOutboxPartnerAuthOverlay(
  userId: string | null | undefined,
  granteeId: string | null | undefined,
): PartnerAuthPayload | null {
  const ops = useOutboxOps(userId);
  if (!granteeId) return null;
  const found = ops.find(
    (o): o is Extract<OutboxOp, { kind: 'health.setPartnerAuthorization' }> =>
      o.kind === 'health.setPartnerAuthorization' && o.payload.granteeId === granteeId,
  );
  return found ? found.payload : null;
}

/** 响应式待删除远端动态 ID 集合（离线删帖即时隐藏，冷启动水合后自动同步） */
export function useOutboxDeletedMomentIds(userId: string | null | undefined): Set<string> {
  const ops = useOutboxOps(userId);
  const out = new Set<string>();
  for (const op of ops) {
    if (op.kind === 'social.deleteMoment') {
      out.add(op.payload.momentId);
    }
  }
  return out;
}

/** 当前账号尚未同步上云的操作数 */
export function useOutboxPendingCount(userId: string | null | undefined): number {
  return useOutboxOps(userId).length;
}
