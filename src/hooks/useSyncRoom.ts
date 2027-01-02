// --- START OF FILE src/hooks/useSyncRoom.ts ---
import { useEffect, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Crypto from 'expo-crypto';
import { api } from '../../convex/_generated/api';
import { convexClient } from '../services/convex';
import { useOwnerKey } from './useOwnerKey';
import type {
  DanmakuPayload,
  PlaybackCommandType,
  SyncCommandMeta,
  SyncCommandPayload,
  SyncRoomState,
} from '../types/cinema';

/**
 * 🎬 放映室持久响应式同步 Hook（Convex 驱动）
 *
 * 相比旧版 Supabase Broadcast（纯内存广播、丢包即失联、新人进房拿不到进度）：
 *   1. 房间状态持久化于 Convex `cinemaRooms` 表（带单调递增 `stateSeq` 与服务端时间戳 `updatedAt`），
 *      断线重连或跨洋高延迟下自动对齐最新权威状态，永不丢指令；
 *   2. 成员在线状态由 `cinemaMembers` 心跳（10s 一次，40s TTL）与断网重连瞬时续签实时推送；
 *   3. 实时弹幕由 `cinemaDanmaku` 持久化推送（最多 100 条），新人进房立即可见近期弹幕；
 *   4. 保持零 `react-native` 依赖与既有 `SyncRoomState` 返回契约，完全兼容 `useCinema.tsx` 的原生播放引擎与长后台续播。
 */

const MAX_DANMAKU_COUNT = 100;
const HEARTBEAT_INTERVAL_MS = 10_000;
const HEARTBEAT_POLL_TICK_MS = 3_000;
const DISCONNECT_GRACE_MS = 4_000;
const SELF_HEAL_COOLDOWN_MS = 5_000;
const FORCE_PULL_COOLDOWN_MS = 5_000;
const RECONNECT_RETRY_MS = 2_000;
const MAX_EXTRAPOLATE_SEC = 600;
const DEVICE_ID_STORAGE_KEY = '@sync_device_id';

function isForbiddenRoomError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const record = err as { data?: { code?: unknown }; message?: unknown };
  if (record.data?.code === 'FORBIDDEN') return true;
  return typeof record.message === 'string' && /FORBIDDEN/i.test(record.message);
}

const VALID_ACTIONS = new Set<PlaybackCommandType>([
  'PLAY',
  'PAUSE',
  'SEEK',
  'FORCE_SYNC',
  'AUTO_SYNC',
  'SYNC_REQUEST',
]);

async function getOrCreateDeviceId(): Promise<string> {
  try {
    const saved = await AsyncStorage.getItem(DEVICE_ID_STORAGE_KEY);
    if (saved) return saved;

    const fresh = Crypto.randomUUID();
    await AsyncStorage.setItem(DEVICE_ID_STORAGE_KEY, fresh);
    return fresh;
  } catch (e) {
    console.warn(
      '⚠️ 设备 ID 持久化失败，本次会话使用临时 ID:',
      (e as { message?: unknown } | null | undefined)?.message ?? e
    );
    return Crypto.randomUUID();
  }
}

export function useSyncRoom(roomId: string | null, reconnectSignal: number = 0): SyncRoomState {
  const [partnerStatus, setPartnerStatus] = useState<string>('等待建立连接...');
  const [remoteCommand, setRemoteCommand] = useState<SyncCommandPayload | null>(null);
  const [danmakuList, setDanmakuList] = useState<DanmakuPayload[]>([]);
  const [deviceId, setDeviceId] = useState<string | null>(null);

  const { ownerKey, isOwnerKeyCurrent } = useOwnerKey();
  const [dataOwnerKey, setDataOwnerKey] = useState<string>(ownerKey);

  const lastSeenSeqRef = useRef<number>(-1);
  const clockOffsetMsRef = useRef<number>(0);
  const hasClockSampleRef = useRef<boolean>(false);
  const activeRoomIdRef = useRef<string | null>(null);
  const snapshotReaderRef = useRef<(() => void) | null>(null);
  const triggerReconnectRef = useRef<(() => void) | null>(null);
  const prevReconnectSignalRef = useRef<number>(reconnectSignal);

  // 🆔 切号瞬间清理残留房间状态
  const prevOwnerKeyRef = useRef<string>(ownerKey);
  useEffect(() => {
    if (prevOwnerKeyRef.current === ownerKey) return;
    prevOwnerKeyRef.current = ownerKey;
    lastSeenSeqRef.current = -1;
    setRemoteCommand(null);
    setDanmakuList([]);
    setPartnerStatus('等待建立连接...');
    setDataOwnerKey(ownerKey);
  }, [ownerKey]);

  // 1️⃣ 加载或生成持久化设备 ID
  useEffect(() => {
    let cancelled = false;
    const ownerKeySnapshot = ownerKey;
    (async () => {
      const id = await getOrCreateDeviceId();
      if (!cancelled && isOwnerKeyCurrent(ownerKeySnapshot)) setDeviceId(id);
    })();
    return () => {
      cancelled = true;
    };
  }, [ownerKey, isOwnerKeyCurrent]);

  // 2️⃣ 进房 + 10s 心跳（3s 唤醒检测）+ WebSocket 断线重连瞬时续签 + Convex watchQuery 实时订阅房间快照
  //    注意：不把 reconnectSignal 放进本 effect 依赖，避免重连时触发 cleanup 调用 leaveRoom 误把自己删掉！
  useEffect(() => {
    if (!roomId || !deviceId || !convexClient) {
      activeRoomIdRef.current = null;
      lastSeenSeqRef.current = -1;
      snapshotReaderRef.current = null;
      triggerReconnectRef.current = null;
      return;
    }

    const client = convexClient;
    const ownerKeySnapshot = ownerKey;
    let active = true;
    const isCurrentRoom = () => active && isOwnerKeyCurrent(ownerKeySnapshot);

    activeRoomIdRef.current = roomId;
    lastSeenSeqRef.current = -1;

    let accessDenied = false;
    let hasJoinedOnce = false;
    let presenceInFlight = false;
    let pendingRejoinAfterFlight = false;
    let lastPresenceSentAt = 0;
    let lastSelfHealAt = 0;
    let lastForcePullAt = 0;
    let selfInMembers = false;
    let isRoomEnded = false;
    let isDisconnected = false;
    let awaitingReconnectSync = false;
    let disconnectGraceTimer: ReturnType<typeof setTimeout> | null = null;
    let reconnectRetryTimer: ReturnType<typeof setTimeout> | null = null;

    const isSocketConnected = (): boolean => {
      if (typeof client.connectionState !== 'function') return true;
      try {
        return Boolean(client.connectionState().isWebSocketConnected);
      } catch {
        return true;
      }
    };

    const clearTimers = () => {
      if (disconnectGraceTimer) {
        clearTimeout(disconnectGraceTimer);
        disconnectGraceTimer = null;
      }
      if (reconnectRetryTimer) {
        clearTimeout(reconnectRetryTimer);
        reconnectRetryTimer = null;
      }
    };

    const watch = client.watchQuery(api.cinema.getRoomSnapshot, { roomId });

    const scheduleReconnectRetry = (delayMs: number = RECONNECT_RETRY_MS) => {
      if (reconnectRetryTimer || !isCurrentRoom() || accessDenied || isRoomEnded) return;
      reconnectRetryTimer = setTimeout(() => {
        reconnectRetryTimer = null;
        if (!isCurrentRoom() || accessDenied || isRoomEnded) return;
        if (!isSocketConnected()) return;
        void syncPresence('retry', true);
      }, delayMs);
    };

    const syncPresence = async (
      reason: 'initial' | 'ws_reconnected' | 'manual_reconnect' | 'self_missing' | 'heartbeat' | 'retry',
      useJoin: boolean,
    ): Promise<void> => {
      if (!isCurrentRoom() || accessDenied || isRoomEnded) return;
      if (presenceInFlight) {
        if (reason === 'ws_reconnected' || reason === 'manual_reconnect' || reason === 'self_missing') {
          pendingRejoinAfterFlight = true;
        }
        return;
      }
      if (reason === 'heartbeat' && !isSocketConnected()) return;

      presenceInFlight = true;
      lastPresenceSentAt = Date.now();
      const shouldJoin = useJoin || !hasJoinedOnce;

      try {
        if (shouldJoin) {
          await client.mutation(api.cinema.joinOrCreateRoom, { roomId, deviceId });
        } else {
          const res = await client.mutation(api.cinema.heartbeatMember, { roomId, deviceId });
          if (res && 'ended' in res && res.ended) {
            isRoomEnded = true;
            if (isCurrentRoom()) setPartnerStatus('放映已结束');
            return;
          }
        }
        if (!isCurrentRoom()) return;
        hasJoinedOnce = true;
        const wasOfflineOrWaiting = isDisconnected || awaitingReconnectSync;
        isDisconnected = false;
        awaitingReconnectSync = false;
        lastPresenceSentAt = Date.now();

        // 若本地快照尚未就绪，先保底把状态从「等待建立连接 / 已断开」切到「等待对方加入」
        if (wasOfflineOrWaiting || reason === 'initial') {
          setPartnerStatus((prev) =>
            prev === '对方已加入房间' || prev === '放映已结束' ? prev : '等待对方加入...',
          );
        }

        // 立刻消费一次最新服务端快照（join/heartbeat 写入后 Convex 会同步刷新本地订阅）
        consumeSnapshot(false);

        // 若刚完成断网重连，但最新快照里仍未见到自己（例如并发刷新延迟），1.5s 后补一次确认续签
        if (shouldJoin && !selfInMembers && reason !== 'retry') {
          scheduleReconnectRetry(RECONNECT_RETRY_MS);
        }
      } catch (err) {
        if (!isCurrentRoom()) return;
        if (isForbiddenRoomError(err)) {
          accessDenied = true;
          isDisconnected = false;
          awaitingReconnectSync = false;
          pendingRejoinAfterFlight = false;
          return;
        }
        if (shouldJoin || isDisconnected || awaitingReconnectSync) {
          console.warn(
            '⚠️ 加入/重连放映厅失败:',
            (err as { message?: string } | null)?.message ?? err,
          );
          isDisconnected = true;
          awaitingReconnectSync = false;
          setPartnerStatus('连接已断开，重连中...');
          if (isSocketConnected()) {
            scheduleReconnectRetry(RECONNECT_RETRY_MS);
          }
        }
      } finally {
        presenceInFlight = false;
        if (pendingRejoinAfterFlight) {
          pendingRejoinAfterFlight = false;
          if (
            isCurrentRoom() &&
            !accessDenied &&
            !isRoomEnded &&
            isSocketConnected() &&
            (!selfInMembers || isDisconnected || awaitingReconnectSync)
          ) {
            void syncPresence('ws_reconnected', true);
          }
        }
      }
    };

    const consumeSnapshot = (forcePull: boolean = false) => {
      if (!isCurrentRoom()) return;
      // 断网或刚重连尚未完成服务端续签时，不拿断线前的旧缓存覆盖「连接已断开，重连中...」
      if ((isDisconnected || awaitingReconnectSync) && !forcePull) return;

      let snap: ReturnType<typeof watch.localQueryResult>;
      try {
        snap = watch.localQueryResult();
      } catch {
        return;
      }
      if (!snap) return;

      // ⏱️ 平滑估算服务端时钟相对本机时钟的偏移（serverNow - Date.now()），消除跨设备时钟漂移
      if (typeof snap.serverNow === 'number' && Number.isFinite(snap.serverNow)) {
        const sample = snap.serverNow - Date.now();
        if (!hasClockSampleRef.current) {
          clockOffsetMsRef.current = sample;
          hasClockSampleRef.current = true;
        } else {
          clockOffsetMsRef.current = clockOffsetMsRef.current * 0.75 + sample * 0.25;
        }
      }

      const room = snap.room;
      if (room?.endedAt) {
        isRoomEnded = true;
        setPartnerStatus('放映已结束');
        return;
      }
      isRoomEnded = false;

      const members = snap.members ?? [];
      selfInMembers = members.some((m) => m.deviceId === deviceId);

      // 🛡️ 自愈兜底：当前已在线但服务端活跃成员表里没有自己（例如后台休眠超过 TTL 或并发抖动），
      //    立即重新登记在线状态，确保对方屏幕上绝不会长期「消失」
      if (
        !selfInMembers &&
        !accessDenied &&
        !presenceInFlight &&
        isSocketConnected() &&
        Date.now() - lastSelfHealAt >= SELF_HEAL_COOLDOWN_MS
      ) {
        lastSelfHealAt = Date.now();
        void syncPresence('self_missing', true);
      }

      // 在线人数判定（基于 40s TTL 的去重活跃成员，兼顾跨洋高延迟与精确多设备判定）
      const hasOtherDevice = members.some((m) =>
        m.deviceId ? m.deviceId !== deviceId : !m.isSelf,
      );
      setPartnerStatus(hasOtherDevice ? '对方已加入房间' : '等待对方加入...');

      // 弹幕同步（服务端已按时间升序裁剪至最多 100 条）
      if (Array.isArray(snap.danmaku)) {
        setDanmakuList(snap.danmaku.slice(-MAX_DANMAKU_COUNT));
      }

      // 房间播放权威状态同步
      if (!room) return;

      const isFirstSnapshot = lastSeenSeqRef.current < 0;
      const seqAdvanced = room.stateSeq > lastSeenSeqRef.current;
      const fromOtherDevice =
        room.lastActorDeviceId ? room.lastActorDeviceId !== deviceId : true;

      if (forcePull) {
        const nowTs = Date.now();
        if (nowTs - lastForcePullAt < FORCE_PULL_COOLDOWN_MS) {
          return;
        }
        lastForcePullAt = nowTs;
      }

      if (forcePull || (isFirstSnapshot && room.stateSeq > 0) || seqAdvanced) {
        lastSeenSeqRef.current = Math.max(lastSeenSeqRef.current, room.stateSeq);
        // 避免同设备断网重连时的 forcePull 把本机刚推进的新进度倒拉回自己断线前的旧快照
        if (!fromOtherDevice && !isFirstSnapshot) return;
        if (!room.mediaUrl && (isFirstSnapshot || forcePull)) return;

        // ⏱️ 断网重连 / 首次进房拉齐时，用服务端同一时钟外推正在播放的进度，
        //    避免 room.updatedAt 超过 4s 时把刚重连的手机倒拉回几十秒前
        const serverElapsedSec =
          room.isPlaying &&
          typeof snap.serverNow === 'number' &&
          Number.isFinite(snap.serverNow) &&
          snap.serverNow > room.updatedAt
            ? Math.max(0, (snap.serverNow - room.updatedAt) / 1000)
            : 0;
        const shouldExtrapolate =
          (forcePull || isFirstSnapshot) &&
          serverElapsedSec > 4 &&
          serverElapsedSec <= MAX_EXTRAPOLATE_SEC;
        const targetTime = shouldExtrapolate
          ? room.positionSec + serverElapsedSec
          : room.positionSec;
        // 转为本机时钟坐标系，使消费端 `Date.now() - sentAt` 严格等于真实服务端飞行延迟而非设备时钟差
        const effectiveSentAt = shouldExtrapolate
          ? Date.now()
          : room.updatedAt - Math.round(clockOffsetMsRef.current);

        const rawAction = room.lastAction as PlaybackCommandType;
        // 重连自动拉齐（forcePull）使用 PLAY/PAUSE：同源且误差 ≤2.5s 时零抖动不 seek，
        // 误差 >2.5s / 播放态变化 / 换集时自动无缝对齐；首次进房与手动指令保持既有语义
        const cmdType: PlaybackCommandType = forcePull
          ? room.isPlaying
            ? 'PLAY'
            : 'PAUSE'
          : isFirstSnapshot
            ? 'FORCE_SYNC'
            : VALID_ACTIONS.has(rawAction)
              ? rawAction
              : 'FORCE_SYNC';

        const cmd: SyncCommandPayload = {
          senderId: room.lastActorDeviceId ?? String(room.lastActorId),
          type: cmdType,
          time: targetTime,
          url: room.mediaUrl ?? null,
          pageUrl: room.pageUrl ?? null,
          title: room.title ?? null,
          episodeLabel: room.episodeLabel ?? null,
          playing: room.isPlaying,
          sentAt: effectiveSentAt,
        };
        setRemoteCommand(cmd);
      }
    };

    // 首次进房登记
    void syncPresence('initial', true);

    // 轻量 3s 墙钟巡检：每 10s 发送一次心跳；若 App 从后台休眠唤醒且距上次心跳已超 10s，立即补发
    const heartbeatTimer = setInterval(() => {
      if (!isCurrentRoom() || accessDenied || isRoomEnded) return;
      if (!isSocketConnected()) return;
      const elapsed = Date.now() - lastPresenceSentAt;
      if (elapsed >= HEARTBEAT_INTERVAL_MS || !hasJoinedOnce) {
        void syncPresence(hasJoinedOnce ? 'heartbeat' : 'retry', !hasJoinedOnce);
      }
    }, HEARTBEAT_POLL_TICK_MS);

    // 监听 Convex WebSocket 真实断线/重连事件（零 react-native 依赖）
    let prevConnected = isSocketConnected();
    let everConnected = prevConnected;
    const unsubConnection =
      typeof client.subscribeToConnectionState === 'function'
        ? client.subscribeToConnectionState((connState) => {
            if (!isCurrentRoom() || isRoomEnded) return;
            const nowConnected = Boolean(connState?.isWebSocketConnected);
            if (nowConnected === prevConnected) return;
            prevConnected = nowConnected;

            if (!nowConnected) {
              if (reconnectRetryTimer) {
                clearTimeout(reconnectRetryTimer);
                reconnectRetryTimer = null;
              }
              if (!disconnectGraceTimer && !isDisconnected) {
                disconnectGraceTimer = setTimeout(() => {
                  disconnectGraceTimer = null;
                  if (!isCurrentRoom() || isRoomEnded || isSocketConnected()) return;
                  isDisconnected = true;
                  setPartnerStatus('连接已断开，重连中...');
                }, DISCONNECT_GRACE_MS);
              }
            } else {
              if (disconnectGraceTimer) {
                clearTimeout(disconnectGraceTimer);
                disconnectGraceTimer = null;
              }
              const wasOffline = isDisconnected || everConnected || !hasJoinedOnce;
              everConnected = true;
              if (wasOffline) {
                if (isDisconnected) {
                  awaitingReconnectSync = true;
                }
                void syncPresence('ws_reconnected', true);
              }
            }
          })
        : () => {};

    snapshotReaderRef.current = () => consumeSnapshot(true);
    triggerReconnectRef.current = () => {
      if (!isCurrentRoom() || isRoomEnded) return;
      if (isDisconnected) awaitingReconnectSync = true;
      void syncPresence('manual_reconnect', true);
    };

    const unsub = watch.onUpdate(() => consumeSnapshot(false));
    const initialTimer = setTimeout(() => consumeSnapshot(false), 0);

    return () => {
      active = false;
      snapshotReaderRef.current = null;
      triggerReconnectRef.current = null;
      clearTimeout(initialTimer);
      clearInterval(heartbeatTimer);
      clearTimers();
      unsubConnection();
      unsub();
      client.mutation(api.cinema.leaveRoom, { roomId, deviceId }).catch(() => {});
    };
  }, [roomId, deviceId, ownerKey, isOwnerKeyCurrent]);

  // 3️⃣ 外部触发手动重连（仅刷新在线续签与同步快照，绝不调用 leaveRoom 退房）
  useEffect(() => {
    if (prevReconnectSignalRef.current === reconnectSignal) return;
    prevReconnectSignalRef.current = reconnectSignal;
    triggerReconnectRef.current?.();
  }, [reconnectSignal]);

  const emitCommand = (
    type: PlaybackCommandType,
    time: number = 0,
    url: string | null = null,
    meta?: SyncCommandMeta,
  ): void => {
    if (!roomId || !deviceId || !convexClient) return;

    // 持久化架构下，SYNC_REQUEST 直接从已订阅的 Convex 权威快照拉齐，无需对端在线回包
    if (type === 'SYNC_REQUEST') {
      snapshotReaderRef.current?.();
      return;
    }

    // 断网期间直接丢弃瞬态周期心跳 AUTO_SYNC，防止重连瞬间旧心跳洪峰倒拉对方进度
    if (type === 'AUTO_SYNC' && typeof convexClient.connectionState === 'function') {
      try {
        if (!convexClient.connectionState().isWebSocketConnected) return;
      } catch {}
    }

    convexClient
      .mutation(api.cinema.updateRoomState, {
        roomId,
        action: type,
        positionSec: Number.isFinite(time) && time >= 0 ? time : 0,
        ...(typeof meta?.playing === 'boolean' ? { isPlaying: meta.playing } : {}),
        ...(url ? { mediaUrl: url } : {}),
        ...(meta?.pageUrl ? { pageUrl: meta.pageUrl } : {}),
        ...(meta?.title ? { title: meta.title } : {}),
        ...(meta?.episodeLabel ? { episodeLabel: meta.episodeLabel } : {}),
        senderDeviceId: deviceId,
      })
      .then((res) => {
        if (res?.stateSeq && res.stateSeq > lastSeenSeqRef.current) {
          lastSeenSeqRef.current = res.stateSeq;
        }
      })
      .catch(() => {});
  };

  const emitDanmaku = (text: string, color: string = '#FFFFFF'): void => {
    if (!roomId || !deviceId || !convexClient) return;
    const clean = text.trim();
    if (!clean) return;
    const optimistic: DanmakuPayload = {
      senderId: deviceId,
      id: `local_${Date.now()}`,
      text: clean,
      color,
      timestamp: Date.now(),
    };
    setDanmakuList((prev) => [...prev, optimistic].slice(-MAX_DANMAKU_COUNT));
    convexClient
      .mutation(api.cinema.sendDanmaku, {
        roomId,
        senderDeviceId: deviceId,
        text: clean,
        color,
      })
      .catch(() => {});
  };

  return {
    partnerStatus: roomId ? partnerStatus : '等待建立连接...',
    remoteCommand: roomId ? remoteCommand : null,
    emitCommand,
    danmakuList: roomId ? danmakuList : [],
    emitDanmaku,
    ownerKey: dataOwnerKey,
  };
}
// --- END OF FILE src/hooks/useSyncRoom.ts ---
