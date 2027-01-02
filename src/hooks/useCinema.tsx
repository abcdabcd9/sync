import { resolveEpisodeLabel } from './browser/watchHistoryLogic';
// --- START OF FILE src/hooks/useCinema.tsx ---
import React, { createContext, useContext, useState, useEffect, useRef, useCallback, useMemo } from 'react';
import type { ReactNode } from 'react';
import { Platform, AppState, DeviceEventEmitter } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useVideoPlayer } from 'expo-video';
import type { VideoPlayer } from 'expo-video';
import { setAudioModeAsync } from 'expo-audio';
import * as Haptics from 'expo-haptics';
import { useSyncRoom } from './useSyncRoom';
import { useOwnerKey } from './useOwnerKey';
import { api } from '../../convex/_generated/api';
import { convexClient } from '../services/convex';
import { buildPlaybackSource, isLocalMediaUri } from './cinema/videoSource';
import { setPlayerCurrentTime } from './cinema/nativePlayerProps';
import { cancelIOSRateTransition, flushIOSRate, isIOSRateTransitionActive } from './cinema/iosRateTransition';
import type {
  EpisodeItem,
  DanmakuItem,
  PlaybackCommandType,
  PartnerPresenceStatus,
  SyncCommandMeta,
} from '../types/cinema';

// ---------------------------------------------------------------------------
// 类型契约（逐字段核对自迁移前真实源码，不新增/不删除任何运行时字段）
// ---------------------------------------------------------------------------

/** 切集请求：`{ url, index, nonce }` —— 由 cinema 页监听并驱动隐藏 WebView 重新嗅探。 */
export interface EpisodeSwitchRequest {
  url: string;
  index: number;
  nonce: number;
}

/** 首次抓取请求：`{ url, nonce }` —— 投屏后自动抓一次选集列表（不切集，只抓列表）。 */
export interface EpisodeListRequest {
  url: string;
  nonce: number;
}

/** `useSyncRoom` 的返回形状（该模块为 .js，此处按真实实现声明）。 */
interface SyncRoomLike {
  partnerStatus: PartnerPresenceStatus;
  remoteCommand: ({
    type: PlaybackCommandType;
    time: number;
    url: string | null;
  } & SyncCommandMeta) | null;
  emitCommand: (
    type: PlaybackCommandType,
    time?: number,
    url?: string | null,
    meta?: SyncCommandMeta,
  ) => void;
  danmakuList: DanmakuItem[];
  emitDanmaku: (text: string, color?: string) => void;
  ownerKey: string;
}

/** `useOwnerKey` 的返回形状（该模块为 .js，此处按真实实现声明）。 */
interface OwnerKeyLike {
  ownerKey: string;
}

/**
 * 读取播放器「当前已加载源」的 uri。
 *
 * 说明：迁移前源码使用 `player?.currentSource?.uri ?? null`。expo-video 58 的
 * `VideoPlayer` 类型声明未导出 `currentSource`（运行时属性存在），因此这里用
 * 局部类型断言读取，**不改变任何运行时表达式**（仍是可选链 + `?? null`）。
 */
function readLoadedUri(player: VideoPlayer | null | undefined): string | null {
  return (player as unknown as { currentSource?: { uri?: string } | null } | null | undefined)
    ?.currentSource?.uri ?? null;
}

type LocalLoad = {
  generation: number;
  status: 'idle' | 'loading' | 'ready' | 'error';
  url: string | null;
  pageUrl?: string | null;
};
export interface LoadUrlOptions {
  /** 自定义标题（用于本地/离线视频展示文件名或剧名） */
  title?: string | null;
  /** 明确标记是否为本地离线视频（缺省时按 URL 协议自动判断） */
  isLocal?: boolean;
  /** 切集命中预嗅探缓存时保留既有选集列表，不清空不重抓 */
  keepEpisodes?: boolean;
  /** 历史续播初始跳转秒数：在 replaceAsync 完成后、play() 之前直接定位，消除 00:00→目标点二次加载 */
  initialSeek?: number;
}

export interface CinemaContextValue {
  player: VideoPlayer;
  currentUrl: string | null;
  customTitle: string | null;
  isLocalMedia: boolean;
  isMinimized: boolean;
  setIsMinimized: (value: boolean) => void;
  partnerStatus: PartnerPresenceStatus;
  emitCommand: (type: PlaybackCommandType, time?: number, url?: string | null, meta?: SyncCommandMeta) => void;
  loadUrl: (url: string, pageUrl?: string | null, options?: LoadUrlOptions) => void;
  retryPlayback: () => void;
  reconnectSyncRoom: () => void;
  closePlayer: () => Promise<void>;
  isPlaying: boolean;
  togglePlay: () => void;
  cinemaRoomId: string | null;
  setCinemaRoomId: (value: string | null) => void;
  danmakuList: DanmakuItem[];
  emitDanmaku: (text: string, color?: string) => void;
  ownerKey: string;
  setScrubbing: (value: boolean) => void;
  episodeList: EpisodeItem[];
  episodePageUrl: string | null;
  mediaPageUrl: string | null;
  currentEpisodeLabel: string;
  localLoad: LocalLoad;
  isLocalLoadCurrent: (generation: number, url: string) => boolean;
  currentEpisodeIndex: number;
  episodeSwitchRequest: EpisodeSwitchRequest | null;
  episodeListRequested: boolean;
  episodeListRequest: EpisodeListRequest | null;
  isSwitchingEpisode: boolean;
  setIsSwitchingEpisode: (value: boolean) => void;
  registerPreSniffedEpisode: (pageUrl: string, mediaUrl: string) => void;
  getPreSniffedEpisode: (pageUrl: string | null | undefined) => string | null;
  applyEpisodeList: (list: EpisodeItem[], pageUrl?: string | null) => void;
  requestEpisode: (index: number) => void;
  playPrevEpisode: () => void;
  playNextEpisode: () => void;
  clearEpisodes: () => void;
}

export interface CinemaProviderProps {
  children?: ReactNode;
}

// 迁移前 `createContext()` 无默认值 → Provider 外 `useCinema()` 返回 undefined。
// 这里保持同一语义：类型上标注可能为 undefined，运行时仍是 `createContext()`（无参）。
const CinemaContext = createContext<CinemaContextValue | undefined>(undefined);

// 🍎 iOS 防盗链修复：m3u8 在 WebView 里能播（带 Referer / Cookie），
//    但 expo-video 的原生播放器（iOS AVPlayer）直接请求时不带 Referer，
//    被 CDN 以 HTTP 403 Forbidden 拒绝（CoreMediaErrorDomain -12660）。
//    这里把播放源包装成 VideoSourceObject，附带 Referer（剧集播放页）与移动 UA，
//    让原生播放器请求带上与 WebView 一致的头部，绕过防盗链。
//    → 已提取到 ./cinema/videoSource（P1.4 R4 有界解耦），调用表达式保持不变。

const PRE_SNIFF_TTL_MS = 15 * 60 * 1000;
const CINEMA_SESSION_STORAGE_PREFIX = '@sync_cinema_session_v1_';
const CINEMA_SESSION_TTL_MS = 24 * 60 * 60 * 1000;

interface PersistedCinemaSession {
  url: string;
  pageUrl: string | null;
  title: string | null;
  episodeLabel: string | null;
  episodeIndex?: number;
  time: number;
  isLocal: boolean;
  roomId: string | null;
  savedAt: number;
}

function buildCinemaSessionKey(ownerKey: string | null | undefined): string | null {
  const uid = typeof ownerKey === 'string' ? ownerKey.split('::')[0]?.trim() : '';
  return uid && uid !== 'anon' ? `${CINEMA_SESSION_STORAGE_PREFIX}${uid}` : null;
}

let sessionPersistChain: Promise<void> = Promise.resolve();
let sessionPersistEpoch = 0;

function persistCinemaSession(
  ownerKey: string | null | undefined,
  snap: PersistedCinemaSession | null,
  options?: { bumpEpoch?: boolean },
): Promise<void> {
  const key = buildCinemaSessionKey(ownerKey);
  if (!key) return Promise.resolve();
  if (options?.bumpEpoch) {
    sessionPersistEpoch += 1;
  }
  const capturedEpoch = sessionPersistEpoch;
  sessionPersistChain = sessionPersistChain
    .then(async () => {
      // 跳过已被 closePlayer/登出作废的陈旧写请求，防止 15s 定时持久化反写覆盖清空
      if (snap !== null && capturedEpoch !== sessionPersistEpoch) return;
      if (!snap) {
        await AsyncStorage.removeItem(key);
      } else {
        await AsyncStorage.setItem(key, JSON.stringify(snap));
      }
    })
    .catch(() => {});
  return sessionPersistChain;
}
const STALL_NUDGE_MS = 7000;
const STALL_REBUILD_MS = 16000;
const STALL_REBUILD_COOLDOWN_MS = 30000;
// 🌐 P2.3 跨大洲（如西班牙 ↔ 中国）同步保护参数：
// - 远端静音锁 2000ms：覆盖 300–700ms 跨境 RTT + 原生 seek 回调，防双端回环互拉
// - 低频校准心跳 15000ms + 缓冲后 10000ms 冷静期：防丢包/缓冲后永久错位，且绝不让卡顿端倒拉流畅端
// - 飞行时间补偿窗口 (0.15s, 4.0s]：仅在双方时钟正常且存在跨境传输耗时时补偿，免疫设备时钟偏差
const REMOTE_SILENCE_MS = 2000;
const HEARTBEAT_SYNC_INTERVAL_MS = 15000;
const HEARTBEAT_STALL_COOLDOWN_MS = 10000;
const MIN_TRANSIT_COMPENSATION_SEC = 0.15;
const MAX_TRANSIT_COMPENSATION_SEC = 4.0;

function compensateCrossOceanTime(baseTime: number, sentAt: unknown, shouldCompensate: boolean): number {
  if (!shouldCompensate || typeof sentAt !== 'number' || !Number.isFinite(sentAt)) return baseTime;
  const transitSec = (Date.now() - sentAt) / 1000;
  if (transitSec > MIN_TRANSIT_COMPENSATION_SEC && transitSec <= MAX_TRANSIT_COMPENSATION_SEC) {
    return baseTime + transitSec;
  }
  return baseTime;
}

export function CinemaProvider({ children }: CinemaProviderProps) {
  const [currentUrl, setCurrentUrl] = useState<string | null>(null);
  const [customTitle, setCustomTitle] = useState<string | null>(null);
  const [isLocalMedia, setIsLocalMedia] = useState(false);
  const [isMinimized, setIsMinimized] = useState(false);
  const [isPlaying, setIsPlaying] = useState(false);
  const [isSwitchingEpisode, setIsSwitchingEpisode] = useState(false);

  // 📺 选集上下文：由隐藏 WebView 抓取整部剧的选集列表后写入
  //    episodeList: [{ url, label, vodId, sourceId, episodeId }]
  //    episodePageUrl: 当前正在嗅探的剧集播放页（用于判断是否同一部剧）
  const [episodeList, setEpisodeList] = useState<EpisodeItem[]>([]);
  const [episodePageUrl, setEpisodePageUrl] = useState<string | null>(null);
  const [mediaPageUrl, setMediaPageUrl] = useState<string | null>(null);
  const [currentEpisodeIndex, setCurrentEpisodeIndex] = useState(-1);
  const [remoteEpisodeLabel, setRemoteEpisodeLabel] = useState<string | null>(null);
  // 🔄 切集请求：{ url, index, nonce } —— 由 cinema 页监听并驱动隐藏 WebView 重新嗅探
  const [episodeSwitchRequest, setEpisodeSwitchRequest] = useState<EpisodeSwitchRequest | null>(null);
  // 🚀 首次抓取请求：{ url, nonce } —— 投屏后自动抓一次选集列表（不切集，只抓列表）
  const [episodeListRequested, setEpisodeListRequested] = useState(false);
  const [episodeListRequest, setEpisodeListRequest] = useState<EpisodeListRequest | null>(null);

  const [cinemaRoomId, setCinemaRoomId] = useState<string | null>(null);
  const cinemaRoomIdRef = useRef<string | null>(null);
  const [syncReconnectSignal, setSyncReconnectSignal] = useState(0);
  // 🆔 R1-D3：useSyncRoom 返回的 ownerKey 是「数据所属身份」（dataOwnerKey），
  //    用于消费端渲染期遮罩；与下方 useOwnerKey() 的「当前渲染身份」是两个不同概念。
  const { partnerStatus, remoteCommand, emitCommand, danmakuList, emitDanmaku, ownerKey: dataOwnerKey } =
    useSyncRoom(cinemaRoomId, syncReconnectSignal) as SyncRoomLike;
  const partnerStatusRef = useRef<PartnerPresenceStatus>(partnerStatus);
  useEffect(() => { partnerStatusRef.current = partnerStatus; }, [partnerStatus]);
  // 🛡️ P2.3：标记本端是否刚经历断线/重连恢复。恢复后应向在线对端发起 SYNC_REQUEST 拉取最新进度，
  //    绝不把本端滞后的旧进度推给对方导致房主被倒拉。
  const needsPullAfterReconnectRef = useRef(false);
  useEffect(() => {
    if (cinemaRoomIdRef.current !== cinemaRoomId) {
      cinemaRoomIdRef.current = cinemaRoomId;
      needsPullAfterReconnectRef.current = false;
    }
  }, [cinemaRoomId]);

  // 🆔 C2：身份作用域令牌（当前渲染身份）。切号时清空放映厅全部内存态。
  //    注意：清理 effect 必须用「当前身份」检测切换，不能用 dataOwnerKey（它滞后一帧）。
  const { ownerKey } = useOwnerKey() as OwnerKeyLike;
  const ownerKeyRef = useRef(ownerKey);
  useEffect(() => { ownerKeyRef.current = ownerKey; }, [ownerKey]);
  const restoredSessionUidRef = useRef<string | null>(null);

  const player = useVideoPlayer(null, (p) => {
    p.loop = false;
    p.muted = false;
    p.staysActiveInBackground = true;
    p.preservesPitch = true;
    // 与 expo-audio 的 mixWithOthers 对齐，避免每次播放态切换反复改写 iOS AVAudioSession
    p.audioMixingMode = 'mixWithOthers';
    // 放宽 seek 容差到 ±1.5s，匹配常见 HLS 关键帧间隔，显著缩短拖动/快进起播延迟
    p.seekTolerance = { toleranceBefore: 1.5, toleranceAfter: 1.5 };
    // 解除分辨率上限，允许自适应流优先选择最高清晰度（1080p / 原画）
    p.maxResolution = null;
    // 跨平台前向缓冲配置（兼顾抗抖动、高清 ABR 升档、切集自动起播与快进续播）：
    // - iOS：preferredForwardBufferDuration: 0（苹果官方自动默认，与原版高清行为一致，避免在小窗
    //   预存 20s 低清分段导致进全屏后持续发糊）+ waitsToMinimizeStalling: true（保障 HLS ABR
    //   迅速升至最高原画清晰度，且切集/快进自动起播不掉停）
    // - Android：15s 目标缓冲（expo-video 会同时把 minBufferUs 与 maxBufferUs 设为该值；
    //   若设成 45s，ExoPlayer ABR 在攒满 45s 前会长期锁定在低清档位导致画面发糊，15s 与默认
    //   minBuffer 对齐，既防转圈又能快速升至原画）
    p.bufferOptions = Platform.OS === 'ios'
      ? {
          preferredForwardBufferDuration: 0,
          waitsToMinimizeStalling: true,
        }
      : {
          preferredForwardBufferDuration: 15,
          minBufferForPlayback: 1.5,
          maxBufferBytes: 0,
          prioritizeTimeOverSizeThreshold: true,
        };
  });

  useEffect(() => {
    const setupAudioMixing = async () => {
      try {
        if (typeof setAudioModeAsync === 'function') {
          // 🍎 全局底层约束：SDK 58 要求 interruptionMode 为字符串枚举（传 Number 会红屏崩溃）
          // 'mixWithOthers' = 一切音频完全共存（电影 / 语音 / 微信通话互不打断）
          await setAudioModeAsync({
            playsInSilentMode: true,
            shouldPlayInBackground: true,
            interruptionMode: 'mixWithOthers',
            shouldRouteThroughEarpiece: false,
            allowsRecording: false,
          });
        }
      } catch {
        // 音频模式设置失败不阻断播放（保持既有容错行为）
      }
    };
    setupAudioMixing();
  }, []);

  const isHandlingRemote = useRef(false);
  const silenceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastPlayingState = useRef(false);
  const manualPauseRef = useRef(false);
  const lastVideoTime = useRef<number | null>(null);
  const lastGoodTimeRef = useRef(0);
  const lastForceSyncTime = useRef(0);
  const lastSyncActivityAtRef = useRef(0);
  const lastStallEndedAtRef = useRef(0);
  // 🛡️ 本地主动切集/换源优先锁：切集嗅探与换源缓冲期间，忽略对方滞后的旧集同步指令，防止被拉回原集数同秒数
  const localSwitchLockUntilRef = useRef(0);
  const seekLockTimer = useRef(0);
  const currentUrlRef = useRef<string | null>(null);
  const isLocalMediaRef = useRef(false);
  const rawEmitCommandRef = useRef(emitCommand);
  useEffect(() => { rawEmitCommandRef.current = emitCommand; }, [emitCommand]);
  // 🍎 记录当前剧集播放页，供 remoteCommand 重载与元数据同步使用
  const episodePageUrlRef = useRef<string | null>(null);
  const customTitleRef = useRef<string | null>(null);
  const currentEpisodeLabelRef = useRef<string | null>(null);
  useEffect(() => { customTitleRef.current = customTitle; }, [customTitle]);
  const emitCommandWithMeta = useCallback(
    (
      type: PlaybackCommandType,
      time: number = 0,
      url: string | null = null,
      meta?: SyncCommandMeta,
    ) => {
      if (isLocalMediaRef.current) return;
      const mergedMeta: SyncCommandMeta = {
        pageUrl: meta?.pageUrl ?? episodePageUrlRef.current ?? null,
        title: meta?.title ?? customTitleRef.current ?? null,
        episodeLabel: meta?.episodeLabel ?? currentEpisodeLabelRef.current ?? null,
        ...(typeof meta?.playing === 'boolean' ? { playing: meta.playing } : {}),
        ...(type !== 'SYNC_REQUEST' ? { sentAt: meta?.sentAt ?? Date.now() } : {}),
      };
      const targetUrl = type === 'SYNC_REQUEST' ? null : (url ?? currentUrlRef.current);
      lastSyncActivityAtRef.current = Date.now();
      rawEmitCommandRef.current(type, time, targetUrl, mergedMeta);
    },
    [],
  );
  const emitCommandRef = useRef(emitCommandWithMeta);
  useEffect(() => { emitCommandRef.current = emitCommandWithMeta; }, [emitCommandWithMeta]);

  // 预嗅探缓存：key = 剧集播放页 URL，value = { mediaUrl, sniffedAt }（TTL 15 分钟）
  const preSniffedEpisodesRef = useRef<Map<string, { mediaUrl: string; sniffedAt: number }>>(new Map());
  const registerPreSniffedEpisode = useCallback((pageUrl: string, mediaUrl: string) => {
    if (!pageUrl || !mediaUrl) return;
    preSniffedEpisodesRef.current.set(pageUrl, { mediaUrl, sniffedAt: Date.now() });
  }, []);
  const getPreSniffedEpisode = useCallback((pageUrl: string | null | undefined): string | null => {
    if (!pageUrl) return null;
    const hit = preSniffedEpisodesRef.current.get(pageUrl);
    if (!hit) return null;
    if (Date.now() - hit.sniffedAt > PRE_SNIFF_TTL_MS) {
      preSniffedEpisodesRef.current.delete(pageUrl);
      return null;
    }
    return hit.mediaUrl;
  }, []);

  const initialLocalLoad: LocalLoad = { generation: 0, status: 'idle', url: null };
  const localLoadRef = useRef(initialLocalLoad);
  const [localLoad, setLocalLoad] = useState(initialLocalLoad);
  // 播放中卡顿看门狗状态
  const stallStateRef = useRef<{
    stuckSince: number | null;
    lastPos: number;
    nudged: boolean;
    lastRebuildAt: number;
  }>({ stuckSince: null, lastPos: -1, nudged: false, lastRebuildAt: 0 });
  const publishLocalLoad = useCallback(
    (next: LocalLoad, opts?: { preserveManualPause?: boolean }) => {
      if (localLoadRef.current.generation !== next.generation) {
        if (Platform.OS === 'ios') cancelIOSRateTransition(player, true);
        if (silenceTimer.current) clearTimeout(silenceTimer.current);
        silenceTimer.current = null;
        isHandlingRemote.current = false;
        if (!opts?.preserveManualPause) {
          manualPauseRef.current = false;
        }
        if (next.status === 'loading') {
          localSwitchLockUntilRef.current = Date.now() + 6000;
          setRemoteEpisodeLabel(null);
        }
        stallStateRef.current.stuckSince = null;
        stallStateRef.current.nudged = false;
      }
      localLoadRef.current = next;
      setLocalLoad(next);
      if (next.status === 'ready' && next.url && !isLocalMediaRef.current) {
        const rawTime = player?.currentTime;
        const startPos = typeof rawTime === 'number' && Number.isFinite(rawTime) && rawTime > 0 ? rawTime : 0;
        emitCommandRef.current('PLAY', startPos, next.url, {
          pageUrl: next.pageUrl ?? episodePageUrlRef.current ?? null,
          title: customTitleRef.current ?? null,
        });
      }
    },
    [player],
  );
  const isLocalLoadCurrent = useCallback((generation: number, url: string) => {
    const active = localLoadRef.current;
    return active.generation === generation && active.status === 'ready' && active.url === url;
  }, []);
  // 🎚️ 用户正在拖动进度条 / 屏幕横向快进中。
  //    拖动期间 currentTime 会被人为跳变，若轮询照常计算漂移，会把「用户主动 seek」
  //    误判成「播放漂移」并广播 AUTO_SYNC，导致对方画面乱跳。
  //    这里用 ref 让轮询循环即时读取（不触发重渲染），并在拖动期间跳过漂移判定。
  const isScrubbingRef = useRef(false);
  // 供 cinema 页调用的开关（稳定引用，避免每次渲染新建函数）
  const setScrubbing = useCallback((v: boolean) => { isScrubbingRef.current = !!v; }, []);
  useEffect(() => {
    if (Platform.OS !== 'ios' || !player) return;
    const sub = player.addListener('playingChange', event => {
      if (event.isPlaying) flushIOSRate(player, true);
    });
    return () => { sub.remove(); cancelIOSRateTransition(player, true); };
  }, [player]);
  const SYNC_THRESHOLD = 2.5;

  useEffect(() => { currentUrlRef.current = currentUrl; }, [currentUrl]);
  useEffect(() => { episodePageUrlRef.current = episodePageUrl; }, [episodePageUrl]);

  // 🐞 修复「安卓：重新进入影院时进度条清空 / 从 0 重播」：
  //    旧实现只要 partnerStatus 变成「已加入」就无条件广播 PLAY(currentTime)。
  //    影院页重新挂载 → 房间号若发生变化会重建 Channel → presence 重新 sync →
  //    partnerStatus 从「等待」变「已加入」→ 这里广播一次 PLAY。
  //    若此时 player.currentTime 尚未就绪（原生侧刚 attach 新 VideoView，读回 0），
  //    就会把 0 广播出去；对端/本端消费后 seek 到 0 → 表现为「进度条清空、从头播放」。
  //    这里加两道保护：
  //      ① 只在「确实有有效播放位置」时才广播（currentTime > 0 或 duration 未知）；
  //      ② 用 ref 记录已广播过的房间状态，同一状态不重复广播。
  const lastPartnerBroadcastRef = useRef<string | null>(null);
  useEffect(() => {
    if (partnerStatus.includes('已断开')) {
      needsPullAfterReconnectRef.current = true;
      lastPartnerBroadcastRef.current = null;
      return;
    }
    if (!partnerStatus.includes('已加入')) {
      lastPartnerBroadcastRef.current = null;
      return;
    }
    if (lastPartnerBroadcastRef.current === partnerStatus) return;
    lastPartnerBroadcastRef.current = partnerStatus;
    if (needsPullAfterReconnectRef.current) {
      needsPullAfterReconnectRef.current = false;
      emitCommandRef.current('SYNC_REQUEST', 0, null);
      return;
    }
    if (!currentUrlRef.current || !player) return;
    const t = player.currentTime;
    // 位置无效（NaN / 负数）时不广播，避免把 0 当成「从头开始」的指令发出去
    if (typeof t !== 'number' || !isFinite(t) || t < 0) return;
    emitCommandRef.current(player.playing ? 'PLAY' : 'PAUSE', t, currentUrlRef.current);
  }, [partnerStatus, player]);

  // 🔋 500ms 进度漂移检测轮询
  //    仅在 App 处于前台（active）时运行；切后台/切屏立即暂停，回前台自动恢复。
  //    定时器句柄放在 ref 中，便于 AppState 回调与卸载清理统一管理。
  const pollTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const recoverCurrentSourceRef = useRef<(resumeTimeOverride?: number, shouldPlayOverride?: boolean) => void>(() => {});

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const startPolling = useCallback(() => {
    // 幂等：已在运行则不重复创建，避免定时器叠加
    if (pollTimerRef.current) return;
    if (!player || !currentUrl) return;

    pollTimerRef.current = setInterval(() => {
      if (!player) return;
      const currentVideoTime = player.currentTime;
      const currentPlaying = player.playing;
      if (typeof currentVideoTime === 'number' && isFinite(currentVideoTime) && currentVideoTime > 0) {
        lastGoodTimeRef.current = currentVideoTime;
      }
      if (Platform.OS === 'ios') {
        if (currentPlaying) flushIOSRate(player, true);
        if (!currentPlaying && lastPlayingState.current && isIOSRateTransitionActive(player)) {
          // A bounded rate-transition waiting state is not an explicit PAUSE.
          lastVideoTime.current = currentVideoTime;
          return;
        }
      }

      // 记录缓冲态结束时刻：供跨洋低频心跳冷静期判断，避免刚卡顿恢复的一端把流畅端倒拉
      if (player.status === 'loading') {
        lastStallEndedAtRef.current = Date.now();
      }

      // 播放中卡死看门狗（仅针对远程流，且非拖动/远端同步态）：
      // 连续停留在 loading 且播放位置不推进时，7s 轻推一次，16s 自动重建连接（30s 冷却）
      const stall = stallStateRef.current;
      if (
        !isLocalMediaRef.current &&
        !isScrubbingRef.current &&
        !isHandlingRemote.current &&
        player.status === 'loading' &&
        (lastPlayingState.current || currentPlaying)
      ) {
        const now = Date.now();
        if (stall.stuckSince === null || Math.abs(currentVideoTime - stall.lastPos) > 0.25) {
          stall.stuckSince = now;
          stall.lastPos = currentVideoTime;
          stall.nudged = false;
        } else {
          const elapsed = now - stall.stuckSince;
          if (!stall.nudged && elapsed >= STALL_NUDGE_MS) {
            stall.nudged = true;
            try {
              const target = lastGoodTimeRef.current > 0 ? lastGoodTimeRef.current : Math.max(0, currentVideoTime);
              setPlayerCurrentTime(player, target);
              player.play();
            } catch {}
          } else if (elapsed >= STALL_REBUILD_MS && now - stall.lastRebuildAt >= STALL_REBUILD_COOLDOWN_MS) {
            stall.lastRebuildAt = now;
            stall.stuckSince = null;
            stall.nudged = false;
            recoverCurrentSourceRef.current(lastGoodTimeRef.current, true);
          }
        }
      } else {
        stall.stuckSince = null;
        stall.lastPos = currentVideoTime;
        stall.nudged = false;
      }

      // 🎚️ 用户正在拖动进度条 / 屏幕横向快进：
      //    此时 currentTime 是人为主观跳变，不是播放漂移。
      //    只刷新基准值（避免松手瞬间被误判为巨大漂移），绝不广播 AUTO_SYNC。
      if (isScrubbingRef.current) {
        lastVideoTime.current = currentVideoTime;
        lastPlayingState.current = currentPlaying;
        return;
      }

      if (isHandlingRemote.current) {
        lastVideoTime.current = currentVideoTime;
        lastPlayingState.current = currentPlaying;
        return;
      }

      // 远程流处于 loading 缓冲瞬断时，不把“等待缓冲”当成主动暂停广播给对方
      if (currentPlaying !== lastPlayingState.current) {
        if (!currentPlaying && player.status === 'loading') {
          lastVideoTime.current = currentVideoTime;
          return;
        }
        lastPlayingState.current = currentPlaying;
        if (currentPlaying) manualPauseRef.current = false;
        setIsPlaying(currentPlaying);
        if (!isLocalMediaRef.current) {
          emitCommandRef.current(currentPlaying ? 'PLAY' : 'PAUSE', currentVideoTime, currentUrl);
        }
      }

      if (lastVideoTime.current !== null && !isLocalMediaRef.current) {
        const videoDelta = currentVideoTime - lastVideoTime.current;
        const expectedDelta = currentPlaying ? 0.5 : 0;
        const now = Date.now();
        if (Math.abs(videoDelta - expectedDelta) > SYNC_THRESHOLD) {
          if (now - lastForceSyncTime.current > 2000) {
            emitCommandRef.current('AUTO_SYNC', currentVideoTime, currentUrl, { playing: currentPlaying });
            lastForceSyncTime.current = now;
          }
        } else if (
          currentPlaying &&
          player.status === 'readyToPlay' &&
          cinemaRoomIdRef.current &&
          partnerStatusRef.current.includes('已加入') &&
          now - lastSyncActivityAtRef.current >= HEARTBEAT_SYNC_INTERVAL_MS &&
          now - lastStallEndedAtRef.current >= HEARTBEAT_STALL_COOLDOWN_MS
        ) {
          // 🌐 P2.3 跨洋低频校准心跳：仅在流畅播放且近 10s 未缓冲时每 15s 轻推一次，
          //    差距 <= 2.5s 时对端静默忽略（零抖动），丢包或长缓冲后自动重新对齐。
          emitCommandRef.current('AUTO_SYNC', currentVideoTime, currentUrl, { playing: true });
        }
      }
      lastVideoTime.current = currentVideoTime;
    }, 500);
  }, [player, currentUrl]);

  // 1️⃣ 播放源/播放器变化时，按当前前后台状态决定是否启动轮询
  useEffect(() => {
    if (!currentUrl || !player) {
      stopPolling();
      return;
    }
    if (AppState.currentState === 'active') startPolling();
    else stopPolling();
    return () => stopPolling();
  }, [player, currentUrl, startPolling, stopPolling]);

  // 2️⃣ 监听前后台切换（强后台留存 & 毫秒级回前台续播）：
  //    - 仅在从 active 切走的首帧锁存进度与播放意图，防止 iOS/Android 依次派发 inactive → background
  //      时第二帧把 wasPlaying 误覆写为 false；
  //    - 回前台优先零重载秒播（readyToPlay / 本地视频立刻 play()）；同时为长后台（≥15s）挂载
  //      2.2s 进度推进探针：若底层 TCP 已假活/MediaCodec 表面被回收，2.2s 内自动无感重建源，不再干等 16s；
  //    - 补齐 idle 态（系统回收播放器资源）瞬时恢复，压缩 error（300ms）与长后台 loading（1.0s 轻推 / 2.6s 重建）恢复窗口；
  //    - replaceAsync 完成后附带一次性 readyToPlay 断点校验，杜绝 HLS 播放列表未解析完导致 seek 归零。
  const foregroundRecoveryRef = useRef<{ lastAt: number; inFlight: boolean }>({ lastAt: 0, inFlight: false });
  const recoverySeekSubRef = useRef<{ remove: () => void } | null>(null);
  const clearRecoverySeekSub = useCallback(() => {
    try {
      recoverySeekSubRef.current?.remove();
    } catch {}
    recoverySeekSubRef.current = null;
  }, []);

  // 🎯 统一可靠定位器：兼容 HLS 清单未解析完时初次 seek 被原生忽略的情况，
  //    readyToPlay 到达时做一次精准断点校验，统一服务于 recoverCurrentSource / 冷启动恢复 / loadUrl(initialSeek) / 远端换源。
  const applyReliableSeek = useCallback(
    (
      targetTime: number,
      generation: number,
      targetUrl: string,
      shouldPlay: boolean,
      onSettled?: () => void,
    ) => {
      if (!player) return;
      clearRecoverySeekSub();
      const safeTarget = Number.isFinite(targetTime) && targetTime > 0 ? targetTime : 0;
      if (safeTarget > 0) {
        try {
          setPlayerCurrentTime(player, safeTarget);
        } catch {}
      }
      const applyPlayState = () => {
        if (shouldPlay && !manualPauseRef.current) {
          if (!player.playing) {
            player.play();
            setIsPlaying(true);
            lastPlayingState.current = true;
          }
        } else if (!shouldPlay) {
          player.pause();
          setIsPlaying(false);
          lastPlayingState.current = false;
        }
      };
      if (player.status === 'readyToPlay' || typeof player.addListener !== 'function') {
        try {
          applyPlayState();
        } catch {}
        onSettled?.();
        return;
      }
      // 先按期望立即发出 play/pause 意图，待 readyToPlay 到达时校验是否被 HLS 重置回 0
      try {
        applyPlayState();
      } catch {}
      let settled = false;
      const sub = player.addListener('statusChange', ({ status }) => {
        if (settled) return;
        if (localLoadRef.current.generation !== generation || currentUrlRef.current !== targetUrl) {
          settled = true;
          clearRecoverySeekSub();
          return;
        }
        if (status === 'readyToPlay') {
          settled = true;
          clearRecoverySeekSub();
          try {
            if (
              safeTarget > 1.5 &&
              (!Number.isFinite(player.currentTime) || Math.abs(player.currentTime - safeTarget) > 2.5)
            ) {
              setPlayerCurrentTime(player, safeTarget);
            }
            applyPlayState();
          } catch {}
          onSettled?.();
        } else if (status === 'error') {
          settled = true;
          clearRecoverySeekSub();
          onSettled?.();
        }
      });
      recoverySeekSubRef.current = sub;
    },
    [player, clearRecoverySeekSub],
  );

  const recoverCurrentSource = useCallback((resumeTimeOverride?: number, shouldPlayOverride?: boolean) => {
    const url = currentUrlRef.current;
    if (!player || !url) return;
    const now = Date.now();
    const guard = foregroundRecoveryRef.current;
    if (guard.inFlight || now - guard.lastAt < 2200) return;
    guard.inFlight = true;
    guard.lastAt = now;
    clearRecoverySeekSub();
    const rawTime = typeof resumeTimeOverride === 'number' && isFinite(resumeTimeOverride) && resumeTimeOverride > 0
      ? resumeTimeOverride
      : (player.currentTime > 0 ? player.currentTime : lastGoodTimeRef.current);
    const resumeTime = isFinite(rawTime) && rawTime > 0 ? rawTime : 0;
    const wasPlaying = typeof shouldPlayOverride === 'boolean' ? shouldPlayOverride : lastPlayingState.current;
    const source = buildPlaybackSource(url, episodePageUrlRef.current, Platform.OS);
    const generation = localLoadRef.current.generation;
    void (async () => {
      try {
        await player.replaceAsync(source);
        if (localLoadRef.current.generation !== generation || currentUrlRef.current !== url) return;
        applyReliableSeek(resumeTime, generation, url, wasPlaying);
      } catch {
        // 重载失败：保持错误态，交由用户手动点击重试，不自动死循环
      } finally {
        guard.inFlight = false;
      }
    })();
  }, [player, clearRecoverySeekSub, applyReliableSeek]);

  useEffect(() => {
    recoverCurrentSourceRef.current = recoverCurrentSource;
  }, [recoverCurrentSource]);

  useEffect(() => () => clearRecoverySeekSub(), [clearRecoverySeekSub]);

  const retryPlayback = useCallback(() => {
    foregroundRecoveryRef.current.lastAt = 0;
    recoverCurrentSource(undefined, true);
  }, [recoverCurrentSource]);

  const reconnectSyncRoom = useCallback(() => {
    if (!cinemaRoomIdRef.current) return;
    needsPullAfterReconnectRef.current = true;
    setSyncReconnectSignal((n) => n + 1);
  }, []);

  // 🌐 全局网络重连事件：若正在放映厅内自动续签并恢复断流播放器
  useEffect(() => {
    const sub = DeviceEventEmitter.addListener('SYNC_NETWORK_RECONNECTED', () => {
      if (cinemaRoomIdRef.current) {
        needsPullAfterReconnectRef.current = true;
        setSyncReconnectSignal((n) => n + 1);
      }
      if (
        AppState.currentState === 'active' &&
        player &&
        currentUrlRef.current &&
        !isLocalMediaRef.current &&
        (player.status === 'error' || player.status === 'idle')
      ) {
        recoverCurrentSource(undefined, !manualPauseRef.current);
      }
    });
    return () => sub.remove();
  }, [player, recoverCurrentSource]);

  // 📞 全局实时通话协同（同时覆盖影院页与最小化悬浮窗）：通话接通自动暂停，挂断按需恢复
  const pausedByCallRef = useRef(false);
  useEffect(() => {
    const connSub = DeviceEventEmitter.addListener('SYNC_CALL_CONNECTED', () => {
      if (!player || !currentUrlRef.current) return;
      try {
        if (player.playing) {
          pausedByCallRef.current = true;
          player.pause();
          setIsPlaying(false);
        }
      } catch {}
    });
    const endSub = DeviceEventEmitter.addListener('SYNC_CALL_ENDED', () => {
      if (!pausedByCallRef.current) return;
      pausedByCallRef.current = false;
      if (!player || !currentUrlRef.current || manualPauseRef.current) return;
      try {
        if (!player.playing) {
          player.play();
          setIsPlaying(true);
        }
      } catch {}
    });
    return () => {
      connSub.remove();
      endSub.remove();
    };
  }, [player]);

  const backgroundSnapshotRef = useRef<{ url: string | null; time: number; wasPlaying: boolean; at: number } | null>(null);
  const prevAppStateRef = useRef(AppState.currentState);
  const foregroundTimersRef = useRef<ReturnType<typeof setTimeout>[]>([]);
  const clearForegroundTimers = useCallback(() => {
    foregroundTimersRef.current.forEach((t) => clearTimeout(t));
    foregroundTimersRef.current = [];
  }, []);

  useEffect(() => {
    const subscription = AppState.addEventListener('change', (nextState) => {
      const prevState = prevAppStateRef.current;
      prevAppStateRef.current = nextState;
      clearForegroundTimers();

      if (nextState === 'active') {
        startPolling();
        const snap = backgroundSnapshotRef.current;
        const bgDurationMs = snap ? Math.max(0, Date.now() - snap.at) : 0;

        // 🔄 回前台时若房间处于断线态，或后台驻留超过 20s，静默续签一次房间在线状态（绝不退房、不打断播放）；
        //    仅在真实断线态才标记 needsPullAfterReconnectRef，避免独享观影后伙伴首次加入时被误拉回旧进度
        if (cinemaRoomIdRef.current) {
          const isRoomDisconnected = partnerStatusRef.current.includes('已断开');
          if (isRoomDisconnected) {
            needsPullAfterReconnectRef.current = true;
            setSyncReconnectSignal((n) => n + 1);
          } else if (bgDurationMs >= 20_000) {
            setSyncReconnectSignal((n) => n + 1);
          }
        }

        const url = currentUrlRef.current;
        if (!player || !url) return;
        const resumeTime = snap && snap.url === url && snap.time > 0
          ? snap.time
          : (player.currentTime > 0 ? player.currentTime : lastGoodTimeRef.current);
        const shouldResume = snap && snap.url === url ? snap.wasPlaying : lastPlayingState.current;
        const currentStatus = player.status;

        // ① 快速路径：本地文件或远程缓冲仍就绪 → 立即恢复播放，零重载
        if (currentStatus === 'readyToPlay') {
          const probeStartPos =
            typeof player.currentTime === 'number' && Number.isFinite(player.currentTime)
              ? player.currentTime
              : resumeTime;
          if (shouldResume && !manualPauseRef.current && !player.playing) {
            try {
              player.play();
              setIsPlaying(true);
            } catch {}
          }
          // 长后台（≥15s）远程流挂载 2.2s 进度推进探针：正常秒播时零干扰；若底层 TCP 已假活/表面脱离，2.2s 内秒重建
          if (!isLocalMediaRef.current && shouldResume && !manualPauseRef.current && bgDurationMs >= 15_000) {
            const tProbe = setTimeout(() => {
              if (AppState.currentState !== 'active' || currentUrlRef.current !== url || manualPauseRef.current) return;
              const posNow =
                typeof player.currentTime === 'number' && Number.isFinite(player.currentTime)
                  ? player.currentTime
                  : probeStartPos;
              const stalledOnResume =
                player.status === 'error' ||
                player.status === 'idle' ||
                (player.status === 'loading' && Math.abs(posNow - probeStartPos) < 0.15) ||
                (!player.playing && Math.abs(posNow - probeStartPos) < 0.15);
              if (stalledOnResume) {
                recoverCurrentSource(Math.max(resumeTime, posNow), true);
              }
            }, 2200);
            foregroundTimersRef.current.push(tProbe);
          }
          return;
        }

        // ② 播放器因长后台被系统重置回 idle：立刻无感重建并跳回原进度
        if (currentStatus === 'idle') {
          const tIdle = setTimeout(() => {
            if (AppState.currentState !== 'active' || currentUrlRef.current !== url) return;
            if (player.status === 'idle' || player.status === 'error') {
              recoverCurrentSource(resumeTime, shouldResume);
            } else if (player.status === 'readyToPlay' && shouldResume && !manualPauseRef.current && !player.playing) {
              try {
                player.play();
                setIsPlaying(true);
              } catch {}
            }
          }, 150);
          foregroundTimersRef.current.push(tIdle);
          return;
        }

        // ③ 错误态：延迟 300ms 复检（避开 iOS 原生瞬态 reloadIfFailed），仍为 error 立即重建
        const tError = setTimeout(() => {
          if (AppState.currentState !== 'active' || currentUrlRef.current !== url) return;
          if (player.status === 'error' || player.status === 'idle') {
            recoverCurrentSource(resumeTime, shouldResume);
          } else if (player.status === 'readyToPlay' && shouldResume && !manualPauseRef.current && !player.playing) {
            try {
              player.play();
              setIsPlaying(true);
            } catch {}
          }
        }, 300);
        foregroundTimersRef.current.push(tError);

        // ④ 远程流回前台卡在 loading：长后台（≥45s）TCP 大概率已断开，1.0s 轻推、2.6s 立即重建（大幅缩短旧版 9.5s 干等）
        if (!isLocalMediaRef.current) {
          const nudgeDelayMs = bgDurationMs >= 45_000 ? 1000 : 1800;
          const rebuildDelayMs = bgDurationMs >= 45_000 ? 2600 : 4200;
          const tNudge = setTimeout(() => {
            if (AppState.currentState !== 'active' || currentUrlRef.current !== url) return;
            if (player.status === 'loading') {
              try {
                if (resumeTime > 0) setPlayerCurrentTime(player, resumeTime);
                if (shouldResume && !manualPauseRef.current) {
                  player.play();
                  setIsPlaying(true);
                }
              } catch {}
            }
          }, nudgeDelayMs);
          const tRebuild = setTimeout(() => {
            if (AppState.currentState !== 'active' || currentUrlRef.current !== url) return;
            if (player.status === 'loading' || player.status === 'error' || player.status === 'idle') {
              recoverCurrentSource(resumeTime, shouldResume);
            }
          }, rebuildDelayMs);
          foregroundTimersRef.current.push(tNudge, tRebuild);
        }
      } else {
        // 'background' | 'inactive'（iOS 切屏/来电/下拉通知中心）
        // 仅在刚离开 active（或尚无快照/换片源）时记录快照，避免 inactive → background 二次触发覆盖 wasPlaying
        if (player && currentUrlRef.current) {
          const existing = backgroundSnapshotRef.current;
          const isSecondBgEvent =
            prevState !== 'active' &&
            existing !== null &&
            existing.url === currentUrlRef.current;
          const curTime = player.currentTime > 0 ? player.currentTime : lastGoodTimeRef.current;
          const safeTime = isFinite(curTime) && curTime > 0 ? curTime : (existing?.time ?? 0);
          backgroundSnapshotRef.current = {
            url: currentUrlRef.current,
            time: safeTime,
            wasPlaying: isSecondBgEvent
              ? existing.wasPlaying
              : (manualPauseRef.current ? false : (player.playing || lastPlayingState.current)),
            at: isSecondBgEvent ? existing.at : Date.now(),
          };
          // 持久化断点快照：即使系统在极端内存压力下回收进程，重新打开仍保留未关闭的观影悬浮会话
          void persistCinemaSession(ownerKeyRef.current, {
            url: currentUrlRef.current,
            pageUrl: episodePageUrlRef.current ?? null,
            title: customTitleRef.current ?? null,
            episodeLabel: currentEpisodeLabelRef.current ?? null,
            time: safeTime,
            isLocal: isLocalMediaRef.current,
            roomId: cinemaRoomIdRef.current ?? null,
            savedAt: Date.now(),
          });
        }
        if (Platform.OS === 'ios' && player) cancelIOSRateTransition(player);
        stopPolling();
      }
    });
    return () => {
      clearForegroundTimers();
      subscription?.remove();
      stopPolling();
    };
  }, [startPolling, stopPolling, player, recoverCurrentSource, clearForegroundTimers]);

  const handledRemoteCommandRef = useRef<SyncRoomLike['remoteCommand']>(null);

  // 🆔 C2-①：身份切换清理（置于冷启动断点恢复之前，避免冷启动 anon→u1 反向删掉新账号断点）
  const prevOwnerKeyRef = useRef(ownerKey);
  useEffect(() => {
    const prevOwnerKey = prevOwnerKeyRef.current;
    if (prevOwnerKey === ownerKey) return;
    prevOwnerKeyRef.current = ownerKey;
    const prevUid = typeof prevOwnerKey === 'string' ? prevOwnerKey.split('::')[0]?.trim() ?? '' : '';
    const nextUid = typeof ownerKey === 'string' ? ownerKey.split('::')[0]?.trim() ?? '' : '';
    // 仅从真实登录账号登出时清理旧账号磁盘断点；切号时保留各自账号断点、冷启动 anon→u1 直接放行恢复
    const isTrueSignOut = Boolean(prevUid && prevUid !== 'anon' && (!nextUid || nextUid === 'anon'));
    const isRuntimeAccountSwitch = Boolean(prevUid && prevUid !== 'anon' && nextUid && nextUid !== 'anon' && prevUid !== nextUid);
    if (isTrueSignOut) {
      restoredSessionUidRef.current = null;
      void persistCinemaSession(prevOwnerKey, null, { bumpEpoch: true });
    } else if (isRuntimeAccountSwitch) {
      // 运行中 A→B 切号不自动弹出 B 历史悬浮窗，避免切号后意外出现旧片源
      restoredSessionUidRef.current = nextUid;
    }
    if (!prevUid || prevUid === 'anon') {
      return;
    }
    clearRecoverySeekSub();
    clearForegroundTimers();
    const closed: LocalLoad = { generation: localLoadRef.current.generation + 1, status: 'idle', url: null };
    publishLocalLoad(closed);
    currentUrlRef.current = null;
    isLocalMediaRef.current = false;
    lastGoodTimeRef.current = 0;
    episodePageUrlRef.current = null;
    backgroundSnapshotRef.current = null;
    preSniffedEpisodesRef.current.clear();
    if (player) {
      try { player.pause(); } catch {}
      void (async () => {
        if (localLoadRef.current.generation !== closed.generation) return;
        try { await player.replaceAsync(null); } catch {}
      })();
    }
    queueMicrotask(() => {
      setMediaPageUrl(null);
      setCurrentUrl(null);
      setCustomTitle(null);
      setIsLocalMedia(false);
      setIsMinimized(false);
      setIsPlaying(false);
      setIsSwitchingEpisode(false);
      setEpisodeList([]);
      setEpisodePageUrl(null);
      setCurrentEpisodeIndex(-1);
      setRemoteEpisodeLabel(null);
      setEpisodeSwitchRequest(null);
      setEpisodeListRequested(false);
      setEpisodeListRequest(null);
      setCinemaRoomId(null);
    });
    // 重置同步基准，避免新账号首帧误判漂移
    lastVideoTime.current = null;
    lastPlayingState.current = false;
    lastForceSyncTime.current = 0;
    lastSyncActivityAtRef.current = 0;
    lastStallEndedAtRef.current = 0;
    localSwitchLockUntilRef.current = 0;
    seekLockTimer.current = 0;
    manualPauseRef.current = false;
    needsPullAfterReconnectRef.current = false;
    stallStateRef.current.stuckSince = null;
    stallStateRef.current.nudged = false;
    stallStateRef.current.lastPos = -1;
    lastPartnerBroadcastRef.current = null;
    handledRemoteCommandRef.current = null;
  }, [ownerKey, player, publishLocalLoad, clearRecoverySeekSub, clearForegroundTimers]);

  // 🧊 进程被系统意外回收后的断点自愈：冷启动时若该账号存在 24h 内未关闭的观影快照，
  //    以最小化暂停态静默挂载原视频断点（不自动出声打扰），点开悬浮窗即从原秒数续播。
  useEffect(() => {
    const uid = ownerKey ? ownerKey.split('::')[0]?.trim() : '';
    if (!uid || uid === 'anon' || !player || restoredSessionUidRef.current === uid) return;
    const key = buildCinemaSessionKey(ownerKey);
    if (!key) return;
    let cancelled = false;
    void AsyncStorage.getItem(key)
      .then(async (raw) => {
        if (cancelled) return;
        restoredSessionUidRef.current = uid;
        if (!raw || currentUrlRef.current) return;
        const parsed = JSON.parse(raw) as Partial<PersistedCinemaSession> | null;
        if (
          !parsed ||
          typeof parsed.url !== 'string' ||
          !parsed.url ||
          typeof parsed.savedAt !== 'number' ||
          Date.now() - parsed.savedAt > CINEMA_SESSION_TTL_MS
        ) {
          void AsyncStorage.removeItem(key).catch(() => {});
          return;
        }
        const safeTime = typeof parsed.time === 'number' && Number.isFinite(parsed.time) && parsed.time > 0
          ? parsed.time
          : 0;
        const isLocal = Boolean(parsed.isLocal);
        const pageUrl = isLocal ? null : (typeof parsed.pageUrl === 'string' ? parsed.pageUrl : null);
        const title = typeof parsed.title === 'string' ? parsed.title : null;
        const epLabel = typeof parsed.episodeLabel === 'string' ? parsed.episodeLabel : null;
        const roomId = !isLocal && typeof parsed.roomId === 'string' ? parsed.roomId : null;

        currentUrlRef.current = parsed.url;
        isLocalMediaRef.current = isLocal;
        episodePageUrlRef.current = pageUrl;
        customTitleRef.current = title;
        lastGoodTimeRef.current = safeTime;
        manualPauseRef.current = true;
        lastPlayingState.current = false;

        setCurrentUrl(parsed.url);
        setIsLocalMedia(isLocal);
        setCustomTitle(title);
        setEpisodePageUrl(pageUrl);
        setMediaPageUrl(pageUrl);
        if (epLabel) setRemoteEpisodeLabel(epLabel);
        if (roomId) setCinemaRoomId(roomId);
        setIsPlaying(false);
        setIsMinimized(true);

        const generation = localLoadRef.current.generation + 1;
        publishLocalLoad(
          { generation, status: 'loading', url: parsed.url, pageUrl },
          { preserveManualPause: true },
        );
        if (pageUrl) {
          setEpisodeListRequested(true);
          setEpisodeListRequest({ url: pageUrl, nonce: Date.now() });
        }
        const source = buildPlaybackSource(parsed.url, pageUrl, Platform.OS);
        try {
          await player.replaceAsync(source);
          if (cancelled || localLoadRef.current.generation !== generation || currentUrlRef.current !== parsed.url) {
            return;
          }
          applyReliableSeek(safeTime, generation, parsed.url, false);
          const readyLoad: LocalLoad = { generation, status: 'ready', url: parsed.url, pageUrl };
          localLoadRef.current = readyLoad;
          setLocalLoad(readyLoad);
        } catch {
          if (cancelled || localLoadRef.current.generation !== generation) return;
          const errLoad: LocalLoad = { generation, status: 'error', url: parsed.url, pageUrl };
          localLoadRef.current = errLoad;
          setLocalLoad(errLoad);
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [ownerKey, player, publishLocalLoad, applyReliableSeek]);

  // 播放期间每 15 秒静默刷新断点快照（仅在前台 active 时写入，避免后台无谓唤醒磁盘）
  useEffect(() => {
    if (!currentUrl || !player) return undefined;
    const interval = setInterval(() => {
      if (AppState.currentState !== 'active' || !currentUrlRef.current) return;
      const curTime = player.currentTime > 0 ? player.currentTime : lastGoodTimeRef.current;
      const safeTime = isFinite(curTime) && curTime > 0 ? curTime : 0;
      void persistCinemaSession(ownerKeyRef.current, {
        url: currentUrlRef.current,
        pageUrl: episodePageUrlRef.current ?? null,
        title: customTitleRef.current ?? null,
        episodeLabel: currentEpisodeLabelRef.current ?? null,
        time: safeTime,
        isLocal: isLocalMediaRef.current,
        roomId: cinemaRoomIdRef.current ?? null,
        savedAt: Date.now(),
      });
    }, 15_000);
    return () => clearInterval(interval);
  }, [currentUrl, player]);

  // 🐞 修复「最小化后点悬浮窗/影院卡回到影院，视频从 0 秒重播」：
  //    remoteCommand 由 useSyncRoom 持有（CinemaProvider 内），影院页卸载后仍残留。
  //    影院页重新挂载时本 effect 会以「同一条旧指令」再次执行，若其 url 与当前
  //    播放源不一致就会 replaceAsync → 从 0:00 重播。
  //    这里用「指令对象引用」去重：同一条指令只处理一次，重新挂载后不会重放。

  useEffect(() => {
    if (!remoteCommand) return;
    // 同一条指令只消费一次（防止影院页重新挂载 / 重渲染时重复执行）
    if (handledRemoteCommandRef.current === remoteCommand) return;
    handledRemoteCommandRef.current = remoteCommand;
    isHandlingRemote.current = true;
    if (silenceTimer.current) clearTimeout(silenceTimer.current);

    const {
      type,
      time,
      url,
      pageUrl: remotePageUrl,
      title: remoteTitle,
      episodeLabel: incomingEpisodeLabel,
      playing: remotePlaying,
      sentAt: remoteSentAt,
    } = remoteCommand;
    const now = Date.now();
    lastSyncActivityAtRef.current = now;

    // 🔄 被邀请方尚未加载视频时发起「请求同步」：已有片源的一方回推当前片源、剧名、集数、进度与播放态，绝不把房主拉回 00:00
    if (type === 'SYNC_REQUEST') {
      isHandlingRemote.current = false;
      if (currentUrlRef.current && !isLocalMediaRef.current && player) {
        const curPos =
          typeof player.currentTime === 'number' && Number.isFinite(player.currentTime) && player.currentTime >= 0
            ? player.currentTime
            : 0;
        emitCommandRef.current('FORCE_SYNC', curPos, currentUrlRef.current, {
          pageUrl: episodePageUrlRef.current ?? null,
          title: customTitleRef.current ?? null,
          episodeLabel: currentEpisodeLabelRef.current ?? null,
          playing: Boolean(player.playing),
        });
      }
      return;
    }

    // 🛡️ 若本机刚刚主动发起切集/换源，忽略对方发来的旧集/过期自动指令，避免把主人拉回被共享人原集数同秒数；
    //    但用户显式点击同步按钮发出的 FORCE_SYNC 始终放行。
    if (now < localSwitchLockUntilRef.current && type !== 'FORCE_SYNC') {
      if (url && currentUrlRef.current && url !== currentUrlRef.current) {
        isHandlingRemote.current = false;
        return;
      }
      if (!url) {
        isHandlingRemote.current = false;
        return;
      }
    }

    // 🎬 双人同步元数据：同步对方的真实剧名、集数与播放页地址，并自动触发抓取选集列表
    const validRemotePage =
      typeof remotePageUrl === 'string' &&
      /^https?:\/\//i.test(remotePageUrl.trim())
        ? remotePageUrl.trim()
        : null;
    const validRemoteTitle =
      typeof remoteTitle === 'string' && remoteTitle.trim().length > 0
        ? remoteTitle.trim()
        : null;
    const validRemoteEpisodeLabel =
      typeof incomingEpisodeLabel === 'string' && incomingEpisodeLabel.trim().length > 0
        ? incomingEpisodeLabel.trim()
        : null;
    const isSameUrl = Boolean(url && url === currentUrlRef.current);
    const applyRemoteMediaMeta = () => {
      if (validRemoteTitle && validRemoteTitle !== customTitleRef.current) {
        customTitleRef.current = validRemoteTitle;
        queueMicrotask(() => setCustomTitle(validRemoteTitle));
      }
      if (validRemoteEpisodeLabel) {
        queueMicrotask(() => setRemoteEpisodeLabel(validRemoteEpisodeLabel));
      }
      if (validRemotePage && validRemotePage !== episodePageUrlRef.current) {
        episodePageUrlRef.current = validRemotePage;
        queueMicrotask(() => {
          setEpisodePageUrl(validRemotePage);
          // 仅同源或无需换源时立即写入 mediaPageUrl；若即将 replaceAsync 换源，
          // 等新源加载完成后再写入，既防旧集进度污染新集（P18-13），又确保被邀请人正常记录观看历史。
          if (!url || isSameUrl) {
            setMediaPageUrl(validRemotePage);
          }
          setEpisodeListRequested(true);
          setEpisodeListRequest({ url: validRemotePage, nonce: Date.now() });
        });
      }
    };
    applyRemoteMediaMeta();

    // 🛡️ 防误重载：指令携带的 url 与「当前播放源」一致时，说明只是同步信令，
    //    绝不能 replaceAsync（否则视频从头开始）。此处先于 loadedUri 判断，
    //    避免播放器尚未就绪（loadedUri 为 null）时误走重载分支。
    const applySyncPlayState = (playing: boolean) => {
      queueMicrotask(() => setIsPlaying(playing));
    };

    const safeSeek = (target: number) => {
      try {
        setPlayerCurrentTime(player, target);
      } catch {
        // 原生播放器处于切换过渡态时 seek 可能抛错，不阻断 silenceTimer 复位
      }
    };

    const applySameSourceCommand = () => {
      if (!player) return;
      const baseTime = isNaN(time) ? 0 : time;
      const shouldCompensate =
        type === 'PLAY' ||
        (type === 'AUTO_SYNC' && remotePlaying !== false) ||
        (type === 'FORCE_SYNC' && remotePlaying === true);
      const safeTime = compensateCrossOceanTime(baseTime, remoteSentAt, shouldCompensate);
      if (type === 'FORCE_SYNC') {
        if (Platform.OS === 'ios') cancelIOSRateTransition(player);
        Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
        safeSeek(safeTime);
        lastVideoTime.current = safeTime;
        seekLockTimer.current = now;
        if (typeof remotePlaying === 'boolean') {
          if (remotePlaying) {
            manualPauseRef.current = false;
            if (!player.playing) { player.play(); applySyncPlayState(true); }
          } else {
            manualPauseRef.current = true;
            if (player.playing || (Platform.OS === 'ios' && isIOSRateTransitionActive(player))) {
              if (Platform.OS === 'ios') cancelIOSRateTransition(player);
              player.pause(); applySyncPlayState(false);
            }
          }
        }
      } else if (type === 'SEEK') {
        if (Platform.OS === 'ios') cancelIOSRateTransition(player);
        safeSeek(safeTime);
        lastVideoTime.current = safeTime;
        seekLockTimer.current = now;
      } else {
        if (type === 'PLAY') {
          if (!player.playing) { player.play(); applySyncPlayState(true); }
        } else if (type === 'PAUSE') {
          if (player.playing || (Platform.OS === 'ios' && isIOSRateTransitionActive(player))) {
            if (Platform.OS === 'ios') cancelIOSRateTransition(player);
            player.pause(); applySyncPlayState(false);
          }
        }
        if (Math.abs(player.currentTime - safeTime) > SYNC_THRESHOLD) {
          safeSeek(safeTime);
          lastVideoTime.current = safeTime;
          seekLockTimer.current = now;
        }
      }
      silenceTimer.current = setTimeout(() => { isHandlingRemote.current = false; }, REMOTE_SILENCE_MS);
    };

    if (url && url === currentUrlRef.current) {
      applySameSourceCommand();
      return;
    }

    if (url && url !== currentUrlRef.current) {
      const generation = localLoadRef.current.generation + 1;
      const resolvedRemotePage = validRemotePage || episodePageUrlRef.current || null;
      queueMicrotask(() => {
        publishLocalLoad({ generation, status: 'idle', url: null });
        setMediaPageUrl(null);
      });
      localLoadRef.current = { generation, status: 'idle', url: null };
      isHandlingRemote.current = true;
      // 🛡️ 防误重载：若播放器当前已加载的正是该源（例如影院页重新挂载后
      //    收到自己/对方携带同一 URL 的指令），只做时间同步，绝不 replaceAsync，
      //    否则视频会从头开始播放。
      const loadedUri = readLoadedUri(player);
      if (loadedUri && loadedUri === url) {
        currentUrlRef.current = url;
        queueMicrotask(() => {
          setCurrentUrl(url);
          if (resolvedRemotePage) setMediaPageUrl(resolvedRemotePage);
        });
        applySameSourceCommand();
        return;
      }

      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      const isLocalRemote = isLocalMediaUri(url);
      currentUrlRef.current = url;
      isLocalMediaRef.current = isLocalRemote;
      queueMicrotask(() => {
        setCurrentUrl(url);
        if (!validRemoteTitle) setCustomTitle(null);
        setIsLocalMedia(isLocalRemote);
      });
      // 🍎 附带 Referer / UA，绕过 iOS 原生播放器的防盗链 403；直接调用 replaceAsync 让原生取消旧挂起任务
      const source = buildPlaybackSource(url, resolvedRemotePage, Platform.OS);
      void (async () => {
        if (localLoadRef.current.generation !== generation) return;
        try {
          await player.replaceAsync(source);
        } catch {
          if (localLoadRef.current.generation === generation) isHandlingRemote.current = false;
          return;
        }
        if (localLoadRef.current.generation !== generation || handledRemoteCommandRef.current !== remoteCommand) return;
        // 🎯 恢复 mediaPageUrl：新片源加载成功后解除切集过渡暂停态，让被邀请人也能完整记录观看历史
        if (resolvedRemotePage) {
          setMediaPageUrl(resolvedRemotePage);
        }
        const baseTime = isNaN(time) ? 0 : time;
        const shouldPlayAfterSync =
          type === 'PLAY' ||
          (type === 'FORCE_SYNC' && remotePlaying !== false);
        const safeTime = compensateCrossOceanTime(baseTime, remoteSentAt, shouldPlayAfterSync);
        manualPauseRef.current = !shouldPlayAfterSync;
        lastVideoTime.current = safeTime;
        seekLockTimer.current = Date.now();
        applyReliableSeek(safeTime, generation, url, shouldPlayAfterSync, () => {
          if (localLoadRef.current.generation === generation) {
            isHandlingRemote.current = false;
          }
        });
        // 兜底释放远端静音锁，避免异常流长时间不触发 readyToPlay 锁死本地控制
        silenceTimer.current = setTimeout(() => {
          if (localLoadRef.current.generation === generation) {
            isHandlingRemote.current = false;
          }
        }, REMOTE_SILENCE_MS);
      })();
      return;
    }

    if (!player) return;
    const baseTime = isNaN(time) ? 0 : time;
    const shouldCompensate =
      type === 'PLAY' ||
      (type === 'AUTO_SYNC' && remotePlaying !== false) ||
      (type === 'FORCE_SYNC' && remotePlaying === true);
    const safeTime = compensateCrossOceanTime(baseTime, remoteSentAt, shouldCompensate);
    const diff = Math.abs(player.currentTime - safeTime);
    const needsSync = diff > SYNC_THRESHOLD;
    const isSeekLocked = (now - seekLockTimer.current) < 3000;

    if (type === 'PLAY') {
      if (!player.playing) { player.play(); applySyncPlayState(true); }
      if (needsSync && !isSeekLocked) { safeSeek(safeTime); lastVideoTime.current = safeTime; seekLockTimer.current = now; }
    } else if (type === 'PAUSE') {
      if (player.playing || (Platform.OS === 'ios' && isIOSRateTransitionActive(player))) {
        if (Platform.OS === 'ios') cancelIOSRateTransition(player);
        player.pause(); applySyncPlayState(false);
      }
      if (needsSync && !isSeekLocked) { safeSeek(safeTime); lastVideoTime.current = safeTime; seekLockTimer.current = now; }
    } else if (type === 'FORCE_SYNC') {
      if (Platform.OS === 'ios') cancelIOSRateTransition(player);
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
      safeSeek(safeTime); lastVideoTime.current = safeTime; seekLockTimer.current = now;
      if (typeof remotePlaying === 'boolean') {
        if (remotePlaying) {
          manualPauseRef.current = false;
          if (!player.playing) { player.play(); applySyncPlayState(true); }
        } else {
          manualPauseRef.current = true;
          if (player.playing) { player.pause(); applySyncPlayState(false); }
        }
      }
    } else if (type === 'SEEK') {
      if (Platform.OS === 'ios') cancelIOSRateTransition(player);
      safeSeek(safeTime);
      lastVideoTime.current = safeTime;
      seekLockTimer.current = now;
    } else if (type === 'AUTO_SYNC') {
      if (needsSync && !isSeekLocked) { safeSeek(safeTime); lastVideoTime.current = safeTime; seekLockTimer.current = now; }
    }
    silenceTimer.current = setTimeout(() => { isHandlingRemote.current = false; }, REMOTE_SILENCE_MS);
  }, [remoteCommand, player, publishLocalLoad, applyReliableSeek]);

  // 📺 loadUrl(url, pageUrl?, options?)
  //    pageUrl：该 m3u8 对应的「剧集播放页」URL（如 /play/392563-36-700596.html）
  //    传入后影院可据此启动隐藏 WebView 抓取整部剧的选集列表
  const loadUrl = useCallback((url: string, pageUrl: string | null = null, options?: LoadUrlOptions) => {
    if (!player || !url) return;
    const localFlag = typeof options?.isLocal === 'boolean' ? options.isLocal : isLocalMediaUri(url);
    const keepEpisodes = options?.keepEpisodes === true;
    const previous = localLoadRef.current;
    const resolvedPage = localFlag ? null : (pageUrl || episodePageUrlRef.current || null);
    // Repeated invocation while the same local load is in flight must not launch another replace.
    if (previous.status === 'loading' && previous.url === url && previous.pageUrl === resolvedPage) return;
    const loadedUri = readLoadedUri(player);
    const sameSource = url === currentUrlRef.current &&
      (!loadedUri || loadedUri === url) && previous.status !== 'loading' &&
      player.status !== 'error' &&
      (previous.status === 'ready' && previous.url === url || loadedUri === url);
    const request: LocalLoad = { generation: previous.generation + 1, status: 'loading', url, pageUrl: resolvedPage };
    publishLocalLoad(request);
    currentUrlRef.current = url;
    isLocalMediaRef.current = localFlag;
    lastGoodTimeRef.current = 0;
    setCurrentUrl(url);
    setIsLocalMedia(localFlag);
    if (!keepEpisodes || options?.title !== undefined) {
      setCustomTitle(options?.title ?? null);
    }
    setIsMinimized(false);
    setIsSwitchingEpisode(false);
    setEpisodeSwitchRequest(null);
    if (sameSource) {
      if (pageUrl && !localFlag) setEpisodePageUrl(pageUrl);
      setMediaPageUrl(resolvedPage);
      try {
        if (!player.playing) player.play();
        setIsPlaying(true);
        lastPlayingState.current = true;
        publishLocalLoad({ ...request, status: 'ready' });
      } catch {
        publishLocalLoad({ ...request, status: 'error' });
      }
      return;
    }
    setMediaPageUrl(null);
    if (localFlag) {
      // 本地视频清空远端选集上下文，避免残留在线剧集信息
      episodePageUrlRef.current = null;
      setEpisodePageUrl(null);
      setEpisodeList([]);
      setCurrentEpisodeIndex(-1);
      setEpisodeSwitchRequest(null);
      setEpisodeListRequested(false);
      setEpisodeListRequest(null);
    } else if (pageUrl && !keepEpisodes) {
      setEpisodePageUrl(pageUrl);
      setEpisodeList([]);
      setCurrentEpisodeIndex(-1);
      setEpisodeListRequested(true);
      setEpisodeListRequest({ url: pageUrl, nonce: Date.now() });
    }
    const source = buildPlaybackSource(url, resolvedPage, Platform.OS);
    // 直接调用 replaceAsync 让原生 VideoSourceLoader 立即取消上一条可能卡死的加载，
    // 仍以 generation 代际守卫确保过期加载完成后绝不启动播放。
    void (async () => {
      if (localLoadRef.current.generation !== request.generation) return;
      try {
        if (Platform.OS === 'ios') player.pause();
        await player.replaceAsync(source);
        if (localLoadRef.current.generation !== request.generation) return;
        const seekTarget = options?.initialSeek;
        if (typeof seekTarget === 'number' && Number.isFinite(seekTarget) && seekTarget > 0) {
          applyReliableSeek(seekTarget, request.generation, url, true);
        } else {
          player.play();
          setIsPlaying(true);
          lastPlayingState.current = true;
        }
        setMediaPageUrl(resolvedPage);
        publishLocalLoad({ ...request, status: 'ready' });
      } catch {
        if (localLoadRef.current.generation !== request.generation) return;
        setIsPlaying(false);
        lastPlayingState.current = false;
        publishLocalLoad({ ...request, status: 'error' });
      }
    })();
  }, [player, publishLocalLoad, applyReliableSeek]);

  const closePlayer = useCallback(async () => {
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    const closed: LocalLoad = { generation: localLoadRef.current.generation + 1, status: 'idle', url: null };
    clearRecoverySeekSub();
    clearForegroundTimers();
    void persistCinemaSession(ownerKeyRef.current, null, { bumpEpoch: true });
    publishLocalLoad(closed);
    currentUrlRef.current = null;
    isLocalMediaRef.current = false;
    lastGoodTimeRef.current = 0;
    lastForceSyncTime.current = 0;
    lastSyncActivityAtRef.current = 0;
    lastStallEndedAtRef.current = 0;
    localSwitchLockUntilRef.current = 0;
    seekLockTimer.current = 0;
    manualPauseRef.current = false;
    needsPullAfterReconnectRef.current = false;
    stallStateRef.current.stuckSince = null;
    stallStateRef.current.nudged = false;
    stallStateRef.current.lastPos = -1;
    backgroundSnapshotRef.current = null;
    if (player) {
      try { player.pause(); } catch {}
      void (async () => {
        if (localLoadRef.current.generation !== closed.generation) return;
        try { await player.replaceAsync(null); } catch {}
      })();
    }
    setCurrentUrl(null);
    setCustomTitle(null);
    setIsLocalMedia(false);
    setIsMinimized(false);
    setIsPlaying(false);
    setIsSwitchingEpisode(false);
    preSniffedEpisodesRef.current.clear();
    // 🐞 修复「关闭影院后重新进入，约 10 秒后自动嗅探并播放上一次的视频」：
    //    loadUrl(url, pageUrl) 会写入 episodeListRequest / episodeSwitchRequest，
    //    这两个请求是「一次性」的，但此前只在 applyEpisodeList 成功时才清空。
    //    若用户在隐藏 WebView 抓取完成前就关闭影院（或抓取失败），请求会残留在
    //    CinemaProvider（全局 Context，不随影院页卸载而销毁）里。
    //    下次进入影院时 cinema.js 的监听 effect 读到旧请求 → 重新挂载隐藏 WebView
    //    → 15 秒兜底手动嗅探命中旧 m3u8 → 自动播放上次的视频。
    //    这里在关闭播放器时一并清空所有选集/嗅探请求，彻底切断残留链路。
    setEpisodeList([]);
    setEpisodePageUrl(null);
    setCurrentEpisodeIndex(-1);
    setRemoteEpisodeLabel(null);
    setMediaPageUrl(null);
    setEpisodeSwitchRequest(null);
    setEpisodeListRequested(false);
    setEpisodeListRequest(null);
    if (cinemaRoomId) {
      // 🍎 P2-16 / FIX-B 修复：邀请卡片的 type 固定为 'cinema_invite'（见 invite_friend.js），
      //    text 字段写入的是放映厅 roomId。
      //
      //    ⚠️ 关键：客户端（authenticated）**没有** messages.subtype 的 UPDATE 权限
      //    （迁移 21 的列级授权 + 迁移 28 的触发器共同限制），直接 UPDATE subtype
      //    会报 `permission denied for table messages`。
      //    因此改为调用受控的 SECURITY DEFINER RPC `end_cinema_invite(uuid)`：
      //      · RPC 内校验「调用者=发送方 + type=cinema_invite + 起点 subtype 合法」；
      //      · 只改 subtype 一列，幂等，返回受影响行数。
      //
      //    🔒 L4 第五批修正 1：**禁止**「最近一条邀请卡片」兜底。
      //       旧兜底会误结束其它放映厅的邀请（用户可能同时有多个未结束的邀请卡片），
      //       属于越权副作用。
      //
      //    🔒 L4 第六批第 2 项：同一 roomId 可能对应**多张**邀请卡片 ——
      //       invite_friend.js 每次点击「邀请」都生成新的 msgId 并插入新消息，
      //       而 text 始终是同一个 roomId。因此必须结束该 roomId 下**全部**
      //       合法邀请卡片，不能只更新 limit(1) 的任意一张。
      //
      //    改为调用批量 RPC `end_cinema_invites_by_room(p_room_id)`：
      //      · RPC 内限定 user_id = auth.uid() + type='cinema_invite' + text=roomId
      //      · 只处理 subtype ∈ (NULL, 'SYNC_CINEMA_INVITE') 的行
      //      · 只改 subtype 一列，幂等，返回受影响行数
      //      · 接收方/无关账号调用影响 0 行（无越权）
      //    全程 try/catch，任何异常都不向外抛出，避免未捕获异常导致后续状态更新中断。
      try {
        if (convexClient) {
          await convexClient.mutation(api.cinema.endRoom, { roomId: cinemaRoomId });
        }
      } catch (e) {
        // 静默降级：关闭房间的本地状态清理不应因网络失败而中断
        console.warn('⚠️ closePlayer 结束云端放映厅失败（已忽略）:', (e as { message?: unknown } | null | undefined)?.message ?? e);
      }
    }
    setCinemaRoomId(null);
    DeviceEventEmitter.emit('cinemaRoomClosed');
  }, [player, cinemaRoomId, publishLocalLoad, clearRecoverySeekSub, clearForegroundTimers]);

  // （身份切换清理已前移至冷启动断点恢复之前，避免冷启动 anon→u1 反向删掉新账号断点）

  const togglePlay = useCallback(() => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (!player) return;
    const pos =
      typeof player.currentTime === 'number' && Number.isFinite(player.currentTime) && player.currentTime >= 0
        ? player.currentTime
        : lastGoodTimeRef.current;
    if (player.playing || (Platform.OS === 'ios' && isIOSRateTransitionActive(player))) {
      if (Platform.OS === 'ios') cancelIOSRateTransition(player);
      manualPauseRef.current = true;
      stallStateRef.current.stuckSince = null;
      stallStateRef.current.nudged = false;
      player.pause();
      lastPlayingState.current = false;
      setIsPlaying(false);
      if (!isLocalMediaRef.current && currentUrlRef.current) {
        emitCommandRef.current('PAUSE', pos, currentUrlRef.current, { playing: false });
      }
    } else {
      manualPauseRef.current = false;
      player.play();
      lastPlayingState.current = true;
      setIsPlaying(true);
      if (!isLocalMediaRef.current && currentUrlRef.current) {
        emitCommandRef.current('PLAY', pos, currentUrlRef.current, { playing: true });
      }
    }
  }, [player]);

  // 📺 写入选集列表（隐藏 WebView 抓取完成后调用）
  const applyEpisodeList = useCallback((list: EpisodeItem[], pageUrl?: string | null) => {
    // 🐞 无论列表是否为空，都必须清空「一次性」抓取请求：
    //    空列表（容器未渲染 / 抓取失败）时若不清空，episodeListRequest 会一直残留，
    //    影院页每次重新挂载都会重新挂载隐藏 WebView → 兜底嗅探 → 误播旧视频。
    setEpisodeListRequested(false);
    setEpisodeListRequest(null);
    if (!Array.isArray(list) || list.length === 0) return;
    setEpisodeList(list);
    if (pageUrl) setEpisodePageUrl(pageUrl);
    // 🐞 真机故障（切集后点历史无法打开对应网页）根因修复（第二处）：
    //   切集模式下 media found 会先置空 snifferUrlRef，随后延迟注入的选集列表
    //   回调可能拿到 pageUrl=null。旧实现此时 idx=-1 并 setCurrentEpisodeIndex(-1)，
    //   把切集时已正确设置的索引清掉 → episodeLabel 丢失、身份回退。
    //   现在：pageUrl 缺失时，优先用「当前 episodePageUrl」在列表中定位；
    //   仍无法定位则保留原索引（不覆盖为 -1），避免破坏切集已建立的正确身份。
    let idx = -1;
    if (pageUrl) {
      idx = list.findIndex((ep) => ep.url === pageUrl);
    } else if (episodePageUrlRef.current) {
      idx = list.findIndex((ep) => ep.url === episodePageUrlRef.current);
    }
    if (idx >= 0) {
      setCurrentEpisodeIndex(idx);
      setRemoteEpisodeLabel(null);
    }
  }, []);

  // 📺 请求切换到指定集：优先命中预嗅探缓存秒切；未命中则驱动隐藏 WebView 嗅探
  const requestEpisode = useCallback((index: number) => {
    if (index < 0 || index >= episodeList.length) return;
    const ep = episodeList[index];
    if (!ep) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    // 提前上锁覆盖嗅探与换源空窗期，防止对方滞后的旧集指令把本机拉回原集数
    localSwitchLockUntilRef.current = Date.now() + 8000;
    setCurrentEpisodeIndex(index);
    setRemoteEpisodeLabel(null);
    if (ep.url) {
      episodePageUrlRef.current = ep.url;
      setEpisodePageUrl(ep.url);
    }
    const cachedMediaUrl = getPreSniffedEpisode(ep.url);
    if (cachedMediaUrl) {
      // 命中预嗅探缓存：直接换源秒播，跳过隐藏 WebView 15-30s 等待
      loadUrl(cachedMediaUrl, ep.url, { keepEpisodes: true });
      return;
    }
    // 未命中缓存：走隐藏 WebView 嗅探，并标记切集中状态供 UI 展示明确反馈
    publishLocalLoad({ generation: localLoadRef.current.generation + 1, status: 'idle', url: null });
    setMediaPageUrl(null);
    setIsSwitchingEpisode(true);
    setEpisodeSwitchRequest({ url: ep.url, index, nonce: Date.now() });
  }, [episodeList, publishLocalLoad, getPreSniffedEpisode, loadUrl]);

  // 📺 上一集 / 下一集
  const playPrevEpisode = useCallback(() => {
    if (currentEpisodeIndex > 0) requestEpisode(currentEpisodeIndex - 1);
  }, [currentEpisodeIndex, requestEpisode]);

  const playNextEpisode = useCallback(() => {
    if (currentEpisodeIndex >= 0 && currentEpisodeIndex < episodeList.length - 1) {
      requestEpisode(currentEpisodeIndex + 1);
    }
  }, [currentEpisodeIndex, episodeList.length, requestEpisode]);

  // 📺 清空选集上下文（关闭播放器时）
  const clearEpisodes = useCallback(() => {
    setEpisodeList([]);
    setEpisodePageUrl(null);
    setCurrentEpisodeIndex(-1);
    setRemoteEpisodeLabel(null);
    setMediaPageUrl(null);
    setEpisodeSwitchRequest(null);
  }, []);

  const currentEpisodeLabel = resolveEpisodeLabel(episodeList, currentEpisodeIndex) || remoteEpisodeLabel || '';
  useEffect(() => { currentEpisodeLabelRef.current = currentEpisodeLabel; }, [currentEpisodeLabel]);

  const value = useMemo<CinemaContextValue>(() => ({
    player, currentUrl, customTitle, isLocalMedia, isMinimized, setIsMinimized, partnerStatus,
    emitCommand: emitCommandWithMeta,
    loadUrl, retryPlayback, reconnectSyncRoom, closePlayer, isPlaying, togglePlay, cinemaRoomId, setCinemaRoomId,
    danmakuList, emitDanmaku,
    // 🆔 C2-④ / R1-D3：暴露「数据所属身份」dataOwnerKey，供放映厅在
    //    dataOwnerKey !== 当前身份 时渲染遮罩而非播放器（切号首帧即生效）。
    ownerKey: dataOwnerKey,
    // 🎚️ 拖动进度条开关：拖动期间屏蔽漂移检测，避免误发 AUTO_SYNC
    setScrubbing,
    // 📺 选集相关
    episodeList, episodePageUrl, currentEpisodeIndex, episodeSwitchRequest,
    episodeListRequested, episodeListRequest,
    isSwitchingEpisode, setIsSwitchingEpisode,
    registerPreSniffedEpisode, getPreSniffedEpisode,
    mediaPageUrl, currentEpisodeLabel, localLoad, isLocalLoadCurrent,
    applyEpisodeList, requestEpisode, playPrevEpisode, playNextEpisode, clearEpisodes,
  }), [
    player, currentUrl, customTitle, isLocalMedia, isMinimized, partnerStatus, emitCommandWithMeta,
    loadUrl, retryPlayback, reconnectSyncRoom, closePlayer, isPlaying, togglePlay, cinemaRoomId, setCinemaRoomId,
    danmakuList, emitDanmaku, dataOwnerKey, setScrubbing,
    episodeList, episodePageUrl, currentEpisodeIndex, episodeSwitchRequest,
    episodeListRequested, episodeListRequest,
    isSwitchingEpisode, registerPreSniffedEpisode, getPreSniffedEpisode,
    mediaPageUrl, currentEpisodeLabel, localLoad, isLocalLoadCurrent,
    applyEpisodeList, requestEpisode, playPrevEpisode, playNextEpisode, clearEpisodes,
  ]);
  return <CinemaContext.Provider value={value}>{children}</CinemaContext.Provider>;
}
export function useCinema(): CinemaContextValue | undefined { return useContext(CinemaContext); }
// --- END OF FILE src/hooks/useCinema.tsx ---
