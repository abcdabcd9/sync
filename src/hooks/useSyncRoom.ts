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
 *   2. 成员在线状态由 `cinemaMembers` 心跳（15s 一次，35s TTL）实时推送；
 *   3. 实时弹幕由 `cinemaDanmaku` 持久化推送（最多 100 条），新人进房立即可见近期弹幕；
 *   4. 保持零 `react-native` 依赖与既有 `SyncRoomState` 返回契约，完全兼容 `useCinema.tsx` 的原生播放引擎与长后台续播。
 */

const MAX_DANMAKU_COUNT = 100;
const HEARTBEAT_INTERVAL_MS = 15_000;
const DEVICE_ID_STORAGE_KEY = '@sync_device_id';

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
  const activeRoomIdRef = useRef<string | null>(null);
  const snapshotReaderRef = useRef<(() => void) | null>(null);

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

  // 2️⃣ 进房 + 15s 心跳 + Convex watchQuery 实时订阅房间快照
  useEffect(() => {
    if (!roomId || !deviceId || !convexClient) {
      activeRoomIdRef.current = null;
      lastSeenSeqRef.current = -1;
      return;
    }

    const client = convexClient;
    const ownerKeySnapshot = ownerKey;
    let active = true;
    const isCurrentRoom = () => active && isOwnerKeyCurrent(ownerKeySnapshot);

    activeRoomIdRef.current = roomId;
    lastSeenSeqRef.current = -1;

    // 登记进房并立即开始心跳保活（切勿在异步 .then 中覆盖已消费的快照 remoteCommand/danmakuList）
    client
      .mutation(api.cinema.joinOrCreateRoom, { roomId, deviceId })
      .then(() => {
        if (!isCurrentRoom()) return;
        setPartnerStatus((prev) =>
          prev === '对方已加入房间' || prev === '放映已结束' ? prev : '等待对方加入...',
        );
      })
      .catch((err) => {
        if (isCurrentRoom()) {
          console.warn('⚠️ 加入放映厅失败:', (err as { message?: string } | null)?.message ?? err);
          setPartnerStatus('连接已断开，重连中...');
        }
      });

    const heartbeatTimer = setInterval(() => {
      if (!isCurrentRoom()) return;
      client.mutation(api.cinema.heartbeatMember, { roomId, deviceId }).catch(() => {});
    }, HEARTBEAT_INTERVAL_MS);

    const watch = client.watchQuery(api.cinema.getRoomSnapshot, { roomId });

    const consumeSnapshot = (forcePull: boolean = false) => {
      if (!isCurrentRoom()) return;
      let snap: ReturnType<typeof watch.localQueryResult>;
      try {
        snap = watch.localQueryResult();
      } catch {
        return;
      }
      if (!snap) return;

      const room = snap.room;
      if (room?.endedAt) {
        setPartnerStatus('放映已结束');
        return;
      }

      // 在线人数判定（基于 35s TTL 的活跃成员，精确支持同账号多设备测试）
      const onlineCount = snap.members?.length ?? 0;
      const hasOtherDevice =
        onlineCount > 1 ||
        Boolean(snap.members?.some((m) => m.deviceId && m.deviceId !== deviceId));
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

      if (forcePull || (isFirstSnapshot && room.stateSeq > 0) || seqAdvanced) {
        lastSeenSeqRef.current = Math.max(lastSeenSeqRef.current, room.stateSeq);
        if (!fromOtherDevice && !forcePull) return;
        if (!room.mediaUrl && isFirstSnapshot) return;

        const rawAction = room.lastAction as PlaybackCommandType;
        const cmdType: PlaybackCommandType =
          forcePull || isFirstSnapshot
            ? 'FORCE_SYNC'
            : VALID_ACTIONS.has(rawAction)
              ? rawAction
              : 'FORCE_SYNC';

        const cmd: SyncCommandPayload = {
          senderId: room.lastActorDeviceId ?? String(room.lastActorId),
          type: cmdType,
          time: room.positionSec,
          url: room.mediaUrl ?? null,
          pageUrl: room.pageUrl ?? null,
          title: room.title ?? null,
          episodeLabel: room.episodeLabel ?? null,
          playing: room.isPlaying,
          sentAt: room.updatedAt,
        };
        setRemoteCommand(cmd);
      }
    };

    snapshotReaderRef.current = () => consumeSnapshot(true);
    const unsub = watch.onUpdate(() => consumeSnapshot(false));
    const initialTimer = setTimeout(() => consumeSnapshot(false), 0);

    return () => {
      active = false;
      snapshotReaderRef.current = null;
      clearTimeout(initialTimer);
      clearInterval(heartbeatTimer);
      unsub();
      client.mutation(api.cinema.leaveRoom, { roomId, deviceId }).catch(() => {});
    };
  }, [roomId, deviceId, ownerKey, isOwnerKeyCurrent, reconnectSignal]);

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
