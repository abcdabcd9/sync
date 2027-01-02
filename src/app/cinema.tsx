// --- START OF FILE src/app/cinema.tsx ---
import type { VideoPlayer } from 'expo-video';
import type { PendingResumeTask } from '../context/BrowserSessionContext';
import type { EpisodeItem } from '../types/cinema';
import type { CinemaParams } from '../types/navigation';
import React, { useState, useEffect, useRef, useCallback, useLayoutEffect } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, Pressable, ScrollView, Platform, useWindowDimensions, PanResponder, Animated, TextInput, KeyboardAvoidingView, Keyboard, StatusBar, BackHandler, ActivityIndicator, AppState, Alert, DeviceEventEmitter } from 'react-native';
import { StatusBar as ExpoStatusBar } from 'expo-status-bar';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import * as Haptics from 'expo-haptics';
import * as Crypto from 'expo-crypto';
import { useRouter, useLocalSearchParams, useNavigation, useFocusEffect } from 'expo-router';
import { VideoView } from 'expo-video';
// 使用事件订阅；状态值去重，避免原生重复事件触发全页更新。
import { useEventListener } from 'expo';
import * as Brightness from 'expo-brightness';
import { claimCinemaOrientation } from '../components/cinema/cinemaOrientation';
// 💡 屏幕常亮：播放中禁止息屏（expo-keep-awake 是 expo 自带模块，无需额外安装）
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { useAppTheme } from '../context/ThemeContext';
import { useCinema } from '../hooks/useCinema';
import { requestIOSRate, requestedIOSRate, cancelIOSRateTransition, isIOSRateTransitionActive } from '../hooks/cinema/iosRateTransition';
import { setPlayerCurrentTime, setPlayerVolume } from '../hooks/cinema/nativePlayerProps';
import { useSeekFramePreview } from '../hooks/cinema/useSeekFramePreview';
import { useAuth } from '../hooks/useAuth';
import { useOwnerKey } from '../hooks/useOwnerKey';
import { useBrowserSession } from '../context/BrowserSessionContext';
import HiddenSnifferWebView from '../components/cinema/HiddenSnifferWebView';
import CinemaOrdinaryPlayer from '../components/cinema/CinemaOrdinaryPlayer';
import CinemaFullscreenControls from '../components/cinema/CinemaFullscreenControls';
import FullscreenSpeedPopover from '../components/cinema/FullscreenSpeedPopover';
import FullscreenMorePopover from '../components/cinema/FullscreenMorePopover';
import FullscreenEpisodesPopover from '../components/cinema/FullscreenEpisodesPopover';
import FullscreenInviteOverlay from '../components/cinema/FullscreenInviteOverlay';
import CinemaInviteFriends from '../components/cinema/CinemaInviteFriends';
import GestureFeedbackHud, { type GestureFeedbackHandle } from '../components/cinema/GestureFeedbackHud';
import SpeedBadgeHud, { type SpeedBadgeHandle } from '../components/cinema/SpeedBadgeHud';
import { usePopupPresence } from '../components/ui/usePopupPresence';
import GlassSurface from '../components/ui/GlassSurface';
import FigmaSwitch from '../components/ui/FigmaSwitch';
import SemanticIcon from '../components/ui/SemanticIcon';
import SpringGlassPressable from '../components/ui/SpringGlassPressable';
// 🔤 §10：影院模块字体统一 —— 所有 Text 的字重/字体族统一由 useSharedTypography 决定，
//    禁止在样式里硬编码 fontWeight（Android 会触发系统字体回退，出现字重异常/裁切）。
import { useSharedTypography } from '../components/ui/sharedTypography';
import type { ComponentRef } from 'react';
// 🧑‍🤝‍🧑 R4 / R3-05：真实房间成员数据 —— 复用 owner 隔离的资料缓存，
//    取当前用户昵称/头像 + 真实 presence 派生的搭子昵称，禁止伪造 S/A 头像。
import { useProfileCache } from '../hooks/profile/useProfileCache';
import { useRoomMembers } from '../hooks/cinema/useRoomMembers';
import { useOutboxProfileOverlay } from '../services/offlineOutbox';
import { getDeviceLayout } from '../components/ui/adaptiveLayout';
import { startOfflineDownload } from '../services/cinema/offlineDownloadManager';
import { fetchEpisodeListFast } from '../services/cinema/episodeListFetcher';
import {
  getCachedWebPoster,
  isPlaceholderMediaTitle,
  useWebMediaTitle,
} from '../services/cinema/webPosterResolver';
// 🎬 视频观看历史（V1）：播放进度采集 + 续播匹配
import { useWatchHistory } from '../hooks/browser/useWatchHistory';
import { useWatchProgressRecorder } from '../hooks/browser/useWatchProgressRecorder';
import { startResumePosition } from '../hooks/browser/resumePositionController';
import {
  buildMediaKey,
  buildRecordKey,
  buildWatchMeta,
  confirmTargetPageLoaded,
  isPendingResumeMatch,
  isResumeTargetCurrent,
  isResumeTaskExpired,
  parseEpisodeTriple,
  RESUME_TASK_STATUS,
} from '../hooks/browser/watchHistoryLogic';
// ⏭️ Sync Cinema V1.1：自定义跳过片头 / 片尾
import { useSkipIntroOutro } from '../hooks/browser/useSkipIntroOutro';
import {
  buildShowKey,
  decideIntroButton,
  decideOutroButton,
  formatSkipDuration,
  parseDurationInput,
  splitDuration,
} from '../hooks/browser/skipIntroOutroLogic';

const IS_IOS = Platform.OS === 'ios';

// 🐞 模块级「最近一次使用的影院房间号」：
//    影院页被卸载（最小化 → router.back()）后重新挂载时，CinemaProvider 里的
//    cinemaRoomId 可能已被清空（closePlayer）或尚未写入（首次 effect 未跑完）。
//    若此时生成新 UUID，会重建 Supabase Channel → presence 重新 sync →
//    partnerStatus 变化 → 广播 PLAY → 播放器被 replaceAsync/seek 到 0。
//    用模块级变量记住上一次的房间号，保证同一次 App 会话内房间号稳定不变。
//
// 🆔 CLIENT-03：房间号必须与「所属账号」绑定，禁止跨账号复用。
//    旧实现只存 roomId，切号后 B 会复用 A 的历史房间号 → 进入 A 的放映厅
//    （presence / 广播串号）。现改为存 { ownerKey, roomId }：
//      · 仅当「当前 ownerKey === 记录中的 ownerKey」时才复用（同账号最小化/重挂载）；
//      · 真实身份切换（A→B、A→B→A、同账号重新登录导致 authEpoch 变化）时
//        ownerKey 不同 → 不复用，生成新房间号。
//    ownerKey 由 useOwnerKey 提供（`${ownerId}::${authEpoch}`），已区分同账号重登。
interface CinemaRoomBinding { ownerKey: string; roomId: string }
interface RememberedCinemaRoom { ownerKey: string | null; roomId: string | null }
type GestureMode = 'none' | 'horizontal' | 'brightness' | 'volume';

let lastCinemaRoom: RememberedCinemaRoom = { ownerKey: null, roomId: null };
DeviceEventEmitter.addListener('cinemaRoomClosed', () => {
  lastCinemaRoom = { ownerKey: null, roomId: null };
});
// 模块级记录已消费的选集/切集请求 nonce：避免影院页最小化卸载后，
// 从悬浮窗重新进入时把上一次已完成的切集请求再次消费（导致重新嗅探并把暂停中的视频自动播放）。
let lastConsumedSwitchNonce: number | null = null;
let lastConsumedListNonce: number | null = null;

// 🆔 CLIENT-03：房间号解析（纯函数，便于单测）。
//   优先级：
//     ① 邀请链接/上下文已带 roomId → 直接使用（不覆盖）；
//     ② 记录中的 ownerKey 与当前 ownerKey 相同 → 复用（同账号最小化/重挂载）；
//     ③ 否则生成新 UUID（真实身份切换 / 首次进入）。
//   ownerKey 形如 `${ownerId}::${authEpoch}`，同账号重新登录 authEpoch 变化 → 不复用。
export function resolveCinemaRoomId({ cinemaRoomId, lastRoom, currentOwnerKey, newUuid }: {
  cinemaRoomId: string | null;
  lastRoom: RememberedCinemaRoom | null;
  currentOwnerKey: string;
  newUuid: () => string;
}) {
  if (cinemaRoomId) return cinemaRoomId;
  if (lastRoom && lastRoom.ownerKey === currentOwnerKey && lastRoom.roomId) {
    return lastRoom.roomId;
  }
  return newUuid();
}

// 保持挂载的页面遇到身份变化时，必须轮换房间 ID；不能把旧房间
// 简单地重新标记为新 owner。此函数由真实 effect 调用，便于边界测试。
export function resolveOwnedCinemaRoomBinding({ roomBinding, currentOwnerKey, newUuid }: {
  roomBinding: CinemaRoomBinding | null;
  currentOwnerKey: string;
  newUuid: () => string;
}): CinemaRoomBinding {
  if (roomBinding?.ownerKey === currentOwnerKey) return roomBinding;
  return { ownerKey: currentOwnerKey, roomId: newUuid() };
}

// Expo's native player exposes mutable playback properties.
//
// §3/§8 平台隔离：仅 iOS/iPadOS 走「无卡顿」写入路径，Android 保持原样。
//   · Android（现状正常，禁止改动）：直接写 playbackRate，行为与历史一致。
//   · iOS：expo-video 的 `playbackRate.didSet` 会无条件 `ref.rate = playbackRate`，
//     即便新旧值相同也会让 AVPlayer 短暂进入 .waitingToPlayAtSpecifiedRate，
//     VideoPlayerObserver 随即把 status 置为 .loading → 画面卡顿。
//     这里在写之前先读一次当前原生速率做二次幂等校验（JS 侧 player.playbackRate
//     可能因事件回传延迟而滞后），把「同值写入」彻底挡在原生层之外。
function setNativePlaybackRate(player: VideoPlayer, rate: number) {
  if (IS_IOS && player.playbackRate === rate) return;
  player.playbackRate = rate;
}

function enableNativePitchPreservation(player: VideoPlayer) {
  player.preservesPitch = true;
}

interface GestureBridge {
  handlers: Parameters<typeof PanResponder.create>[0] | null;
}

function updateGestureBridge(bridge: GestureBridge, handlers: Parameters<typeof PanResponder.create>[0]) {
  bridge.handlers = handlers;
}

function createDelegatedPanResponder(bridge: GestureBridge) {
  return PanResponder.create({
    onStartShouldSetPanResponder: (...args) => bridge.handlers!.onStartShouldSetPanResponder!(...args),
    onPanResponderTerminationRequest: (...args) => bridge.handlers!.onPanResponderTerminationRequest!(...args),
    onPanResponderGrant: (...args) => bridge.handlers!.onPanResponderGrant!(...args),
    onPanResponderMove: (...args) => bridge.handlers!.onPanResponderMove!(...args),
    onPanResponderRelease: (...args) => bridge.handlers!.onPanResponderRelease!(...args),
    onPanResponderTerminate: (...args) => bridge.handlers!.onPanResponderTerminate!(...args),
  });
}

// 🎬 从播放页 URL 派生「影片名称」展示文案（不臆造内容）。
//   设计稿 `37:453` 的「影片名称」为占位文本；真实运行时优先取 URL 的
//   host（站点名）作为可读标题，缺失时回退到中性文案「正在播放」。
//   绝不硬编码任何具体片名，避免伪造业务数据。
function deriveMediaTitle(pageUrl: string | null | undefined): string {
  if (!pageUrl) return '正在播放';
  try {
    const host = new URL(pageUrl).hostname.replace(/^www\./, '');
    return host || '正在播放';
  } catch {
    return '正在播放';
  }
}

const DanmakuItem = React.memo<{ text: string; color: string; screenWidth: number; screenHeight: number }>(function DanmakuItem({ text, color, screenWidth, screenHeight }) {
  const [translateX] = useState(() => new Animated.Value(screenWidth));
  const [top] = useState(() => Math.random() * (screenHeight * 0.15) + 10);
  // 🔤 §10：弹幕字重同样走平台字体策略（Android 用 sans-serif-medium，避免 900 触发回退）
  const type = useSharedTypography();

  useEffect(() => {
    Animated.timing(translateX, { toValue: -screenWidth, duration: 6000 + Math.random() * 2000, useNativeDriver: true }).start();
  }, [screenWidth, translateX]);

  return (
    <Animated.View style={[{ position: 'absolute', top, transform: [{ translateX }] }]} pointerEvents="none">
      <Text style={[styles.danmakuText, type('900'), { color, textShadowColor: 'rgba(0,0,0,0.85)', textShadowOffset: { width: 1, height: 1 }, textShadowRadius: 3 }]}>{text}</Text>
    </Animated.View>
  );
});

export default function CinemaScreen() {
  const { isDark, colors: palette } = useAppTheme();
  const router = useRouter();
  // Keep the existing stack event subscription. The generic Router navigation
  // type exposes only core events, not this legacy native-stack event.
  const navigation = useNavigation<{
    setOptions(options: { gestureEnabled: boolean }): void;
    addListener(event: 'beforeRemove', callback: (event: { preventDefault: () => void }) => void): () => void;
  }>();
  const params = useLocalSearchParams<CinemaParams>();
  // 🐞 BUG-P1-FINAL-001 修复：expo-router 的 useLocalSearchParams() 每次渲染都会
  //    重新构造返回对象；当同一路由累积了重复的 roomId 参数时，roomId 会变成
  //    string[]，且每次渲染都是**新的数组引用**（见 expo-router useLocalSearchParams
  //    的 Object.fromEntries + value.map 实现）。
  //    旧实现把 params.roomId 直接放进 effect 依赖数组，并在 effect 内
  //    setActiveRoomId(params.roomId) —— 数组引用每次渲染都变 → effect 每次渲染都重跑
  //    → setState 写入新数组 → 再渲染 → 无限循环（Maximum update depth exceeded）。
  //    这里把 roomId 归一化为「单个稳定字符串」，从源头消除不稳定引用：
  //      · string[] → 取首段（与邀请链接语义一致：一个房间号）；
  //      · string   → 原样；
  //      · 缺失     → undefined。
  //    归一化后 routeRoomId 是原始字符串，effect 依赖按值比较稳定，不再循环。
  const routeRoomId = Array.isArray(params.roomId)
    ? params.roomId[0]
    : params.roomId;
  const { user } = useAuth()!; // CinemaScreen mounts below AuthProvider.
  
  const { width: SCREEN_WIDTH, height: SCREEN_HEIGHT } = useWindowDimensions(); 
  const insets = useSafeAreaInsets();
  const type = useSharedTypography();
  
  const {
    player, partnerStatus, emitCommand, setIsMinimized, cinemaRoomId, setCinemaRoomId, danmakuList, emitDanmaku,
    loadUrl, retryPlayback, reconnectSyncRoom, currentUrl, customTitle, isLocalMedia,
    // 🎚️ 拖动进度条开关（拖动期间屏蔽同步漂移检测）
    setScrubbing,
    // 📺 选集
    episodeList, currentEpisodeIndex, episodeSwitchRequest, requestEpisode, applyEpisodeList,
    episodeListRequest,
    isSwitchingEpisode, setIsSwitchingEpisode,
    registerPreSniffedEpisode, getPreSniffedEpisode,
    // 📺 自动下一集：复用已有的 playNextEpisode（内部已做边界判断）
    playNextEpisode,
    // 🆔 R1-D3：放映厅数据所属身份
    ownerKey: cinemaOwnerKey,
    // 📺 当前播放页 URL（用于观看历史记录原始网页）
    episodePageUrl,
    // 🎬 当前播放源实际对应的播放页（切集过渡期为 null，用于写入端一致性）
    mediaPageUrl,
    localLoad, isLocalLoadCurrent,
    // 🎬 当前集展示标签（已在 useCinema 内解析，写入端直接使用，避免组件体引用 episodeList）
    currentEpisodeLabel,
  } = useCinema()!; // CinemaScreen mounts below CinemaProvider.

  // 🆔 R1-D3：渲染期 owner 一致性校验。切号瞬间 useCinema 的 useEffect 清理尚未生效，
  //    首帧仍会渲染旧账号的弹幕/在线状态 —— 这里在渲染期直接遮蔽，绝不依赖后续清理。
  const { ownerKey: currentOwnerKey } = useOwnerKey();

  // 🆔 客户端 owner 作用域：roomId 必须同「创建它的 ownerKey」一起存储。
  // 若页面保持挂载而账号切换，旧 roomId 在首帧立即失效，随后 effect 分配新的 UUID。
  const initialRouteOwnerKeyRef = useRef(currentOwnerKey);
  // 🧊 R4 / R3-07：Android 玻璃模糊目标 ref —— 由 BlurTargetView 包裹页面背景后回填，
  //    再下发给普通播放器工具栏 / 全屏控制层 / 更多菜单 / 跳过设置等所有 GlassSurface。
  const blurTargetRef = useRef<ComponentRef<typeof View> | null>(null);
  const [roomBinding, setRoomBinding] = useState(() => ({
    ownerKey: currentOwnerKey,
    roomId: routeRoomId || resolveCinemaRoomId({
      cinemaRoomId: cinemaOwnerKey === currentOwnerKey ? cinemaRoomId : null,
      lastRoom: lastCinemaRoom,
      currentOwnerKey,
      newUuid: () => Crypto.randomUUID(),
    }),
  }));
  const roomId = roomBinding.ownerKey === currentOwnerKey ? roomBinding.roomId : null;
  const isOwnerMismatch = cinemaOwnerKey !== currentOwnerKey || !roomId;
  const safeDanmakuList = isOwnerMismatch ? [] : danmakuList;
  const safePartnerStatus = isOwnerMismatch ? '等待建立连接...' : partnerStatus;

  const partnerJoined = safePartnerStatus === '对方已加入房间';
  const { profile: selfProfile } = useProfileCache(user, 'id, nickname, avatar_url');
  const pendingSelfProfile = useOutboxProfileOverlay(user?.id);
  const effectiveSelfName =
    pendingSelfProfile?.nickname?.trim() || selfProfile?.nickname?.trim() || '我';
  const effectiveSelfAvatarUrl =
    pendingSelfProfile?.avatarLocalUri || (selfProfile?.avatar_url ?? null);
  const roomMembers = useRoomMembers({
    roomId,
    selfUserId: user?.id ?? null,
    selfName: effectiveSelfName,
    selfAvatarUrl: effectiveSelfAvatarUrl,
    partnerJoined,
    isOwnerMismatch,
  });

  // 🆔 CLIENT-02：切号瞬间禁止继续渲染/消费上一个账号的视频与播放控制。
  //    · safePlayer = null → VideoView 不挂载旧 player，旧账号画面立即消失；
  //    · 同时主动 pause 旧 player，避免后台继续解码/出声（不改变视觉样式与业务协议）。
  const safePlayer = isOwnerMismatch ? null : player;
  useEffect(() => {
    if (!isOwnerMismatch) return;
    try { player?.pause?.(); } catch {}
  }, [isOwnerMismatch, player]);

  // 🎬 视频观看历史（V1）：按 owner 隔离的写入 + 待续播任务消费
  const { authEpoch } = useAuth()!;
  const { saveWatchRecord } = useWatchHistory(user?.id ?? null, authEpoch);
  const {
    pendingResume, consumePendingResume, updatePendingResumeStatus,
  } = useBrowserSession();
  // 🎯 待续播任务镜像：供嗅探回调（闭包可能过期）同步读取
  const pendingResumeRef = useRef<PendingResumeTask | null>(null);
  useEffect(() => {
    pendingResumeRef.current = pendingResume;
  }, [pendingResume]);
  // 🎯 已应用的续播 taskId：同一任务只 seek 一次，避免重渲染重复 seek
  //    🆔 用 taskId 而非 nonce：taskId 全局唯一（时间戳+序号+随机），
  //       彻底避免「同一毫秒两次点击」导致 nonce 相同、任务被误判为已应用。
  const appliedResumeTaskIdRef = useRef<string | null>(null);
  // 🎯 续播 seek 定时器：等播放器 readyToPlay 后再 seek，避免「资源未就绪就 seek」失败
  // 🎯 续播超时定时器：任务创建后若在 RESUME_TASK_TIMEOUT_MS 内未能完成，
  //    主动作废任务，避免「历史 URL 存在就无限等待」。
  const resumeTimeoutTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 🍎 P2-15 修复：房间号使用 useState 惰性初始化，仅在组件首次挂载时生成一次。
  //    旧实现把 roomId 放在 useEffect 里用 Date.now() 生成，任何重渲染/依赖变化
  //    都会重新生成新房间号，导致用户被踢出原房间（异常掉线）。
  //    现在整个组件生命周期内 roomId 绝对唯一且不变。
  // 🍎 补充修复：组件被重新挂载（如从悬浮窗最大化回到影院）时，优先复用上下文中
  //    已存在的 cinemaRoomId，避免生成新房间号 → 重建 Supabase Channel → 触发
  //    partnerStatus 变化 → 广播 PLAY 指令 → 播放器 replaceAsync 导致视频从头开始。
  // 🐞 安卓补充修复：重新挂载时 cinemaRoomId 可能为 null（例如从「空间 → 放映厅」
  //    直接进入，或 Provider 刚被重建），此时若生成新 UUID，会与「最小化前」的房间
  //    不一致 → 重建 Channel → presence 重新 sync → partnerStatus 变化 →
  //    useCinema 里 partnerStatus 的 effect 广播 PLAY(currentTime) 到新房间，
  //    同时旧房间的残留指令也可能被消费 → 播放器被 replaceAsync/seek 到 0。
  //    这里把「最近一次使用的房间号」持久化到模块级变量，重新挂载时优先复用，
  //    保证同一次 App 会话内房间号稳定不变。
  // 🆔 CLIENT-03：仅当「记录中的 ownerKey === 当前 ownerKey」时才复用历史房间号。
  //    · 同账号最小化/重挂载：ownerKey 不变 → 复用，保持房间稳定（原行为）；
  //    · 真实身份切换（A→B / A→B→A / 同账号重新登录 authEpoch 变化）：
  //      ownerKey 不同 → 不复用，生成新房间号，避免进入他人放映厅。
  //    注意：currentOwnerKey 在渲染期已可用（useOwnerKey 同步计算），可安全用于惰性初始化。
  const [activeRoomId, setActiveRoomId] = useState<string | null>(null);
  const inviteRoomId = !isOwnerMismatch && roomId === activeRoomId ? roomId : null;

  const [isImmersive, setIsImmersive] = useState(false);
  const [isScreenLocked, setIsScreenLocked] = useState(false);
  const isScreenLockedRef = useRef(false);
  const [lockHintVisible, setLockHintVisible] = useState(false);
  const lockHintVisibleRef = useRef(false);
  const [lockBtnOpacity] = useState(() => new Animated.Value(0));
  const lockHintTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showLockHintRef = useRef<() => void>(() => {});
  const [showEpisodeDrawer, setShowEpisodeDrawer] = useState(false);

  const [controlsVisible, setControlsVisible] = useState(true);
  const controlsVisibleRef = useRef(true);
  const [controlsOpacity] = useState(() => new Animated.Value(1));
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // ⏩ P2.UI §6 / §19 / §21：全屏右侧长按临时 2x —— 与普通播放器同一套「250ms 判定 + 长按结束不触发点按」语义。
  //    §19 根因：旧实现把长按区做成独立 View，却被后渲染的全屏 PanResponder 覆盖层抢占触摸，
  //    导致全屏长按永不触发。现在长按判定并入 screenPanResponder 统一状态机。
  //    §21：longPressTriggered=true 后，本次触摸序列由长按独占，任何移动/越界都不再进入
  //    亮度/音量/进度/点按分支，直到松手或系统取消。
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressActive = useRef(false);
  const longPressTriggered = useRef(false);
  const clearLongPressTimer = () => {
    if (longPressTimer.current) {
      clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  };
  useEffect(() => () => clearLongPressTimer(), []);
  
  const progressRef = useRef(0);
  const [duration, setDuration] = useState(0);
  const durationRef = useRef(1);
  const [currentTime, setCurrentTime] = useState(0);
  const [isPlaying, setIsPlaying] = useState(player?.playing || false);

  // 📊 缓存进度（秒）：expo-video 的 player.bufferedPosition
  //    - iOS：返回「包含 currentTime 的 loadedTimeRanges 区间」的末尾；无 item 时 -1，当前点未缓存时 0
  //    - Android：ExoPlayer 的前向 bufferedPosition；无 item 时 -1，STATE_BUFFERING 时 0
  //    两端都只给「一个前向点」，拿不到完整区间列表，所以只能画「当前点 → 已缓存点」这一段。
  //    -1 / 0 一律归一化为 0（= 不画缓存条），避免出现「缓存条从 0 开始」的错误视觉。
  const [bufferedTime, setBufferedTime] = useState(0);
  // 缓存条刷新阈值：变化超过 0.5s 才 setState，避免每 500ms 都触发一次无谓重渲染
  const bufferedRef = useRef(0);
  // 🕒 松手 seek 时若目标落在缓存区外，立即弹「正在加载中」（跳过 400ms 延迟）
  //    这是一个「一次性强制显示」标记，由 seek 时置 true，status 离开 loading 时清掉。
  const [forceLoadingHint, setForceLoadingHint] = useState(false);

  // ⏳ 播放器加载状态：expo-video 的 status 只有 'idle' | 'loading' | 'readyToPlay' | 'error'。
  //    'loading' 覆盖了「首次打开 / 拖动 seek 后重新拉流 / 网络抖动缓冲」三种情况，
  //    正好对应「画面卡住但没坏」的场景 —— 用它驱动屏幕正中央的「正在加载中」提示，
  //    避免用户以为软件卡死。
  //    只在 status 实际变化时更新页面，避免重复原生事件重渲染。
  const wasPlayingRef = useRef(Boolean(player?.playing));
  // 仅当用户主动点击暂停时置 true（从悬浮窗暂停后重进影院时，依据当前已暂停状态初始化为 true）；
  // 真正切集/换源/播放时清零，防止连续快进或切集在缓冲期间误判为「用户暂停」
  const userPausedRef = useRef(Boolean(currentUrl && player && !player.playing));
  const prevUrlRef = useRef<string | null>(currentUrl);
  const isScrubbing = useRef(false);
  const [snifferUrl, setSnifferUrl] = useState<string | null>(null);
  const snifferUrlRef = useRef<string | null>(null);
  const snifferModeRef = useRef<'switch' | 'list' | 'presniff'>('switch');
  const [snifferMode, setSnifferMode] = useState<'switch' | 'list' | 'presniff'>('switch');
  const attemptedPreSniffUrlsRef = useRef<Set<string>>(new Set());

  const [playerStatus, setPlayerStatus] = useState<VideoPlayer['status']>(() => player?.status ?? 'idle');
  const [trackedPlayer, setTrackedPlayer] = useState(player);
  if (player !== trackedPlayer) {
    setTrackedPlayer(player);
    setPlayerStatus(player?.status ?? 'idle');
  }
  // 快进松手后或 iOS 断流缓冲后，待 readyToPlay 到达时立刻恢复播放（且忽略 iOS 变速窗口内的瞬态 loading）
  const pendingSeekResumeRef = useRef(false);
  const lastStatusRef = useRef<VideoPlayer['status']>(player?.status ?? 'idle');
  useEffect(() => {
    if (!player) return undefined;
    const sub = player.addListener('statusChange', ({ status }) => {
      // iOS 1.0× ↔ 2.0× 变速窗口内屏蔽瞬态 loading，避免触发全页重渲染与定时器抖动
      if (IS_IOS && status === 'loading' && isIOSRateTransitionActive(player)) {
        return;
      }
      const prevStatus = lastStatusRef.current;
      lastStatusRef.current = status;
      setPlayerStatus(previous => previous === status ? previous : status);
      if (status === 'readyToPlay') {
        const shouldResumeAfterBuffer =
          pendingSeekResumeRef.current ||
          (prevStatus === 'loading' && !userPausedRef.current && !isScrubbing.current);
        pendingSeekResumeRef.current = false;
        if (shouldResumeAfterBuffer && !userPausedRef.current && !player.playing) {
          try {
            player.play();
            setIsPlaying(true);
          } catch {}
        }
      }
    });
    const playingSub = player.addListener('playingChange', ({ isPlaying: nextPlaying }) => {
      if (nextPlaying) {
        wasPlayingRef.current = true;
        userPausedRef.current = false;
      } else if (
        AppState.currentState === 'active' &&
        !isScrubbing.current &&
        lastStatusRef.current !== 'loading' &&
        !(IS_IOS && isIOSRateTransitionActive(player))
      ) {
        // 仅在前台时将外部入口（如悬浮窗暂停、系统控制中心）暂停记为用户主动暂停，
        // 避免后台系统挂起音频/画面表面时误把 userPausedRef 置 true 导致回前台拒绝自动续播
        wasPlayingRef.current = false;
        userPausedRef.current = true;
      }
    });
    return () => {
      try { sub?.remove?.(); } catch {}
      try { playingSub?.remove?.(); } catch {}
    };
  }, [player]);
  const [loadingConfirmed, setLoadingConfirmed] = useState(false);
  const [loadingSlow, setLoadingSlow] = useState(false);
  useEffect(() => {
    if (playerStatus !== 'loading') return undefined;
    const timer = setTimeout(() => setLoadingConfirmed(true), 400);
    const slowTimer = setTimeout(() => setLoadingSlow(true), 6000);
    return () => {
      clearTimeout(timer);
      clearTimeout(slowTimer);
      setLoadingConfirmed(false);
      setLoadingSlow(false);
    };
  }, [playerStatus]);
  // 🕒 强制标记的生命周期：一旦离开 loading 就清掉，避免下次加载被误判为「缓存外」
  useEffect(() => {
    if (playerStatus === 'loading') return undefined;
    if (!forceLoadingHint) return undefined;
    const timer = setTimeout(() => setForceLoadingHint(false), 0);
    return () => clearTimeout(timer);
  }, [playerStatus, forceLoadingHint]);
  // 缓存区外 seek → forceLoadingHint 为 true 时立即显示，不等 400ms
  const showLoadingHint = (playerStatus === 'loading' && (loadingConfirmed || forceLoadingHint)) || isSwitchingEpisode;
  const showRetryAction = playerStatus === 'error' || (playerStatus === 'loading' && loadingSlow);

  const [inputText, setInputText] = useState('');
  const [showInput, setShowInput] = useState(false);
  const [indicatorText, setIndicatorText] = useState('');
  // ⏭️ 进度条上方独立小方框预览态（绝不修改主观看画面，松手后才对主播放器执行一次真实 seek）
  const {
    thumbnail: seekThumbnail,
    previewPlayer: seekPreviewPlayer,
    startSeekPreview,
    updateSeekPreview,
    stopSeekPreview,
  } = useSeekFramePreview(safePlayer, currentUrl, episodePageUrl);
  const seekPreviewRef = useRef({
    startSeekPreview,
    updateSeekPreview,
    stopSeekPreview,
  });
  useLayoutEffect(() => {
    seekPreviewRef.current = { startSeekPreview, updateSeekPreview, stopSeekPreview };
  });
  const [scrubUi, setScrubUi] = useState<{ active: boolean; deltaSec: number } | null>(null);
  const scrubStartSecRef = useRef(0);

  // ⏯️ 双击播放/暂停中心轻量磨砂反馈动效
  const [playToggleCue, setPlayToggleCue] = useState<'play' | 'pause' | null>(null);
  const [playToggleCueOpacity] = useState(() => new Animated.Value(0));
  const [playToggleCueScale] = useState(() => new Animated.Value(0.86));
  const playToggleCueTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const triggerPlayToggleCue = useCallback(
    (icon: 'play' | 'pause') => {
      if (playToggleCueTimerRef.current) clearTimeout(playToggleCueTimerRef.current);
      setPlayToggleCue(icon);
      playToggleCueOpacity.stopAnimation();
      playToggleCueScale.stopAnimation();
      playToggleCueOpacity.setValue(0.96);
      playToggleCueScale.setValue(0.86);
      Animated.parallel([
        Animated.spring(playToggleCueScale, {
          toValue: 1,
          friction: 7,
          tension: 180,
          useNativeDriver: true,
        }),
        Animated.sequence([
          Animated.delay(240),
          Animated.timing(playToggleCueOpacity, {
            toValue: 0,
            duration: 240,
            useNativeDriver: true,
          }),
        ]),
      ]).start();
      playToggleCueTimerRef.current = setTimeout(() => {
        setPlayToggleCue(null);
        playToggleCueTimerRef.current = null;
      }, 520);
    },
    [playToggleCueOpacity, playToggleCueScale],
  );
  useEffect(
    () => () => {
      if (playToggleCueTimerRef.current) clearTimeout(playToggleCueTimerRef.current);
    },
    [],
  );

  // 💬 弹幕开关：默认开启（保持原有行为不变），关闭后不再渲染任何弹幕
  const [danmakuEnabled, setDanmakuEnabled] = useState(true);

  // 📺 自动连播开关：默认开启（保持原有行为不变）。
  //    关闭后片尾不再自动跳集，用户仍可用「下一集」按钮手动切换。
  const [autoNextEnabled, setAutoNextEnabled] = useState(true);
  const autoNextEnabledRef = useRef(true);

  // 🎚️ 音量/亮度手势的竖向反馈条 + 长按 2× 顶部零重渲染胶囊
  const gestureHudRef = useRef<GestureFeedbackHandle>(null);
  const speedBadgeRef = useRef<SpeedBadgeHandle>(null);

  // 🧰 底栏「更多」菜单：把弹幕输入 / 2X / 选集 / 弹幕开关收进一个弹出层，
  //    解决底栏图标过多过杂的问题。纯 UI 状态，不改变任何功能逻辑。
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [showFullscreenSpeed, setShowFullscreenSpeed] = useState(false);
  const [showFullscreenInvite, setShowFullscreenInvite] = useState(false);
  // 菜单展开态镜像：供 showUI 等非渲染路径同步读取，避免闭包过期
  const moreMenuVisibleRef = useRef(false);

  // ⏩ 2X 锁定状态：点按锁定 2 倍速，再点取消（长按仍为临时快进）
  const [speedLocked, setSpeedLocked] = useState(false);
  const speedLockedRef = useRef(false);
  const selectedRateRef = useRef(1);
  const [selectedRate, setSelectedRate] = useState(1);
  // 长按判定：按住超过该时长视为「长按快进」，否则视为「点按锁定」
  const speedPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const speedLongPressRef = useRef(false);
  const rateBeforeHold = useRef(1);
  const fullscreenGestureSize = useRef({ width: 0, height: 0 });
  const gestureStart = useRef({ x: 0, width: 1, height: 1 });
  const gestureSequence = useRef(0);
  const finalGestureValue = useRef(0);

  const initialVolume = useRef(0.5);
  const initialBrightness = useRef(0.5);
  const initialTime = useRef(0);
  // 🛡️ P0：进度条拖动生命周期幂等锁。
  //    一次有效触摸序列（grant→move→release/terminate）只能进入一次 beginScrub，
  //    重复 grant（重渲染 / 布局变化 / 手势竞争导致 responder 重新协商）必须被拦截，
  //    否则 beginScrub 会重复暂停播放器、重复 setScrubbing，previewScrub 反复 setState
  //    形成「Maximum update depth exceeded」循环。
  const scrubActiveRef = useRef(false);
  // 🐞 拖动预览去重与节流：相同时间值不重复 setCurrentTime，且全屏拖动时按 50ms 节流避免 120fps 重渲染整页。
  const currentTimeRef = useRef(0);
  const lastRenderedTimeRef = useRef(-1);
  const lastRenderedDurationRef = useRef(0);
  const lastScrubRenderAtRef = useRef(0);
  const lastIndicatorRef = useRef('');
  const lastTapTime = useRef(0);
  const singleTapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearSingleTapTimer = useCallback(() => {
    if (singleTapTimerRef.current) {
      clearTimeout(singleTapTimerRef.current);
      singleTapTimerRef.current = null;
    }
  }, []);
  useEffect(() => () => clearSingleTapTimer(), [clearSingleTapTimer]);
  // 🐞 大跨度 seek 后的播放兜底重试定时器（HLS 重新拉流期间 play() 会被原生侧丢弃）
  const resumeRetryTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const gestureLock = useRef<GestureMode>('none');
  const lastBrightnessTime = useRef(0); // 🍎 硬件节流专用 Ref
  // 🔊 音量节流专用 Ref：避免每帧写原生 volume 导致音频欠载 / 破音
  const lastVolumeTime = useRef(0);
  const lastVolumeValue = useRef(-1);

  useEffect(() => {
    // 保持挂载切号：此时 roomId === null（来源 owner 与当前身份不匹配），
    // 在新房间生成前绝不向 Provider 写入旧账号的房间号。
    if (!roomId) {
      queueMicrotask(() => {
        setActiveRoomId(null);
        setRoomBinding((previous) => resolveOwnedCinemaRoomBinding({
          roomBinding: previous,
          currentOwnerKey,
          newUuid: () => Crypto.randomUUID(),
        }));
      });
      return;
    }
    // 只允许此路由最初所属身份消费既有邀请参数；换账号后旧 params
    // 不再自动被重用。如 B 收到新邀请，应通过新导航进入房间。
    const targetRoom = initialRouteOwnerKeyRef.current === currentOwnerKey && routeRoomId
      ? routeRoomId
      : roomId;
    lastCinemaRoom = { ownerKey: currentOwnerKey, roomId: targetRoom };
    if (targetRoom !== cinemaRoomId) setCinemaRoomId(targetRoom);
    queueMicrotask(() => {
      setActiveRoomId(targetRoom);
    });
  }, [routeRoomId, roomId, cinemaRoomId, setCinemaRoomId, currentOwnerKey]);

  // 进入影院前记录原始亮度，离开影院或切后台时恢复系统亮度（窗口级调节无需申请 Android WRITE_SETTINGS 权限）
  const initialBrightnessRef = useRef<number | null>(null);
  useEffect(() => {
    let mounted = true;
    Brightness.getBrightnessAsync()
      .then((val) => {
        if (mounted && typeof val === 'number' && val >= 0) {
          initialBrightnessRef.current = val;
        }
      })
      .catch(() => {});
    const restoreBrightness = () => {
      if (Platform.OS === 'android') {
        Brightness.restoreSystemBrightnessAsync().catch(() => {});
      } else if (initialBrightnessRef.current !== null) {
        Brightness.setBrightnessAsync(initialBrightnessRef.current).catch(() => {});
      }
    };
    const appSub = AppState.addEventListener('change', (state) => {
      if (state === 'background') restoreBrightness();
    });
    return () => {
      mounted = false;
      appSub.remove();
      restoreBrightness();
    };
  }, []);

  const wasImmersiveRef = useRef(false);
  const screenSizeRef = useRef({ width: SCREEN_WIDTH, height: SCREEN_HEIGHT });
  useLayoutEffect(() => {
    screenSizeRef.current = { width: SCREEN_WIDTH, height: SCREEN_HEIGHT };
  });
  const effectiveScreenLocked = isImmersive && isScreenLocked;
  useFocusEffect(useCallback(() => {
    if (isImmersive) {
      wasImmersiveRef.current = true;
      return claimCinemaOrientation(effectiveScreenLocked ? 'locked' : 'landscape');
    }
    const { width, height } = screenSizeRef.current;
    const isTablet = getDeviceLayout(width, height) !== 'compact';
    if (!isTablet && wasImmersiveRef.current) {
      wasImmersiveRef.current = false;
      // 手机端退出全屏时先顺滑回正竖屏，350ms 后释放为自由横竖屏，既不歪着也不再强制锁死竖屏
      let release: (() => void) | null = claimCinemaOrientation('portrait');
      const timer = setTimeout(() => {
        release?.();
        release = claimCinemaOrientation('adaptive');
      }, 350);
      return () => {
        clearTimeout(timer);
        release?.();
      };
    }
    return claimCinemaOrientation('adaptive');
  }, [isImmersive, effectiveScreenLocked]));

  useEffect(() => {
    // 双端全屏统一平滑隐藏状态栏（覆盖 iPad 与竖屏全屏场景）
    StatusBar.setHidden(isImmersive, 'fade');
    return () => {
      StatusBar.setHidden(false, 'fade');
    };
  }, [isImmersive]);

  const overlayBackRef = useRef<(() => void) | null>(null);
  const leavingForBrowserRef = useRef(false);
  const immersiveRef = useRef(false);
  useEffect(() => { immersiveRef.current = isImmersive; }, [isImmersive]);
  useFocusEffect(useCallback(() => { leavingForBrowserRef.current = false; }, []));

  const handleLayeredBack = useCallback(() => {
    if (immersiveRef.current && isScreenLockedRef.current) {
      showLockHintRef.current();
      return true;
    }
    if (overlayBackRef.current) {
      overlayBackRef.current();
      return true;
    }
    if (immersiveRef.current) {
      setIsImmersive(false);
      return true;
    }
    setIsMinimized(true);
    router.back();
    return true;
  }, [setIsMinimized, router]);

  // 🌐 全屏顶栏「快速返回浏览器」：换片专用，与「退出」语义区分
  //    1) 最小化到悬浮窗 → 当前视频继续播放，进度不丢
  //    2) 退出全屏 → 恢复竖屏与状态栏
  //    3) 回到浏览器：影院是从浏览器 router.replace('/cinema') 进来的，
  //       栈里影院已替换掉浏览器，router.back() 会直接回到空间页（用户反馈的「回首页」）。
  //       因此这里用 replace 回到浏览器，保证一定落在浏览器页。
  //    ⚠️ 不调用 closePlayer，避免播放进度丢失
  const handleQuickBackToBrowser = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    leavingForBrowserRef.current = true;
    setShowMoreMenu(false);
    setIsMinimized(true);
    setIsImmersive(false);
    const browser = { pathname: '/browser' as const, params: { restore: '1' } };
    try {
      router.dismissTo(browser);
    } catch {
      router.replace(browser);
    }
  };

  // 🤖 安卓：系统返回键 / 全面屏左右滑动返回手势
  useFocusEffect(useCallback(() => {
    if (Platform.OS !== 'android') return undefined;
    const subscription = BackHandler.addEventListener('hardwareBackPress', handleLayeredBack);
    return () => subscription.remove();
  }, [handleLayeredBack]));

  // 🍎 iOS：原生 Stack 右滑返回手势 —— 与安卓保持完全一致的分层语义
  //    关键点：手势必须始终「可用」（gestureEnabled: true），否则全屏时用户右滑毫无反应。
  //    真正的分层拦截交给下面的 beforeRemove：全屏时 preventDefault 并退出全屏，
  //    手势回弹到原位，用户看到的就是「右滑 → 回到 2 级放映厅」。
  useEffect(() => {
    if (Platform.OS !== 'ios') return undefined;
    navigation.setOptions({ gestureEnabled: true });
  }, [navigation]);

  // 🍎 iOS：拦截原生返回（右滑手势 / 导航栏返回），复用同一套分层逻辑
  //    注意：非全屏时页面内返回按钮已自行 setIsMinimized(true) 再 router.back()，
  //    这里只负责「手势返回」这一条路径，避免重复设置。
  useEffect(() => {
    if (Platform.OS !== 'ios') return undefined;
    const unsubscribe = navigation.addListener('beforeRemove', (e) => {
      if (leavingForBrowserRef.current) return;
      if (immersiveRef.current || overlayBackRef.current) {
        e.preventDefault();
        handleLayeredBack();
        return;
      }
      setIsMinimized(true);
    });
    return unsubscribe;
  }, [navigation, handleLayeredBack, setIsMinimized]);

  // 🐞 修复「安卓：最小化后点悬浮窗 / 点放映厅卡回到影院，进度条全部清空并从 0 重播」：
  //    旧实现只在「沉浸式全屏」时轮询进度，非全屏（2 级放映厅）时 progress/currentTime
  //    完全靠事件驱动。影院页重新挂载后这些 state 全部回到初始值（0），而播放器
  //    其实还在原位置继续播 —— 于是进度条显示 0、时间显示 00:00，看起来像「重新开始」。
  //    这里把轮询条件从 isImmersive 放宽为「只要有 player 就跑」，并在挂载后
  //    立即用播放器真实位置做一次同步，保证重新进入影院时进度条立刻回到正确位置。
  // 🚀 性能优化：全屏隐藏控制层期间，500ms 轮询仅更新 ref 并按需评估片头/片尾按钮与预嗅探，
  //    跳过 setCurrentTime/setDuration/setBufferedTime，使观影期间 React 零无谓重渲染；
  //    用户点按唤出控制层（showUI）时立即同步最新时间到 state。
  const skipSettingsRef = useRef({ introEnabled: false, introSeconds: 0, outroEnabled: false, outroSeconds: 0 });
  const currentUrlMirrorRef = useRef<string | null>(currentUrl);
  const preSniffTriggerRef = useRef<(cur: number, dur: number) => void>(() => {});
  // 🧠 片头/片尾跳过按钮状态与点击去重 token（提前声明供 500ms 轮询直接驱动）
  const introClickedTokenRef = useRef<string | null>(null);
  const outroClickedTokenRef = useRef<string | null>(null);
  const [introButtonVisible, setIntroButtonVisible] = useState(false);
  const [outroButtonVisible, setOutroButtonVisible] = useState(false);
  const syncPlayerTimeToState = useCallback(() => {
    if (!player || isScrubbing.current || gestureLock.current !== 'none') return;
    const cur = Number.isFinite(player.currentTime) && player.currentTime >= 0 ? player.currentTime : 0;
    const rawDur = player.duration;
    const dur = Number.isFinite(rawDur) && rawDur > 0 ? rawDur : 0;
    currentTimeRef.current = cur;
    durationRef.current = dur > 0 ? dur : 1;
    progressRef.current = dur > 0 ? cur / dur : 0;
    // 用独立的 lastRenderedDurationRef 判断总时长变化，避免被 durationRef 抢先覆盖导致总时长卡死在 00:01
    if (Math.abs(dur - lastRenderedDurationRef.current) > 0.5) {
      lastRenderedDurationRef.current = dur;
      setDuration(dur);
    }
    if (Math.abs(cur - lastRenderedTimeRef.current) >= 0.45) {
      lastRenderedTimeRef.current = cur;
      setCurrentTime(cur);
    }
    if (!IS_IOS || player.playing || !isIOSRateTransitionActive(player)) {
      const playingNow = player.playing;
      setIsPlaying((prev) => (prev === playingNow ? prev : playingNow));
    }
    let buf = 0;
    try {
      const raw = player.bufferedPosition;
      if (typeof raw === 'number' && isFinite(raw) && raw > 0) {
        buf = dur > 0 ? Math.min(raw, dur) : raw;
      }
    } catch {
      buf = 0;
    }
    if (Math.abs(buf - bufferedRef.current) > 0.5 || (buf === 0 && bufferedRef.current !== 0)) {
      bufferedRef.current = buf;
      setBufferedTime(buf);
    }
  }, [player]);

  // 仅在真正换源 / 切集（currentUrl 变化）时重置已渲染时间/时长基准，并解除手动暂停标记确保新集自动起播；
  // 从悬浮窗返回重新挂载影院页时 currentUrl 未变，必须保留用户之前的暂停状态，不得自动起播。
  useEffect(() => {
    if (prevUrlRef.current === currentUrl) return;
    prevUrlRef.current = currentUrl;
    lastRenderedTimeRef.current = -1;
    lastRenderedDurationRef.current = 0;
    bufferedRef.current = 0;
    userPausedRef.current = false;
    wasPlayingRef.current = true;
  }, [currentUrl]);

  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | undefined;
    let initTimer: ReturnType<typeof setTimeout> | undefined;
    if (player) {
      // 立即异步同步一次（不等 500ms），避免重新挂载后出现「进度条空一帧」
      initTimer = setTimeout(syncPlayerTimeToState, 0);
      interval = setInterval(() => {
        if (isScrubbing.current || gestureLock.current !== 'none') return;
        const cur = Number.isFinite(player.currentTime) && player.currentTime >= 0 ? player.currentTime : 0;
        const rawDur = player.duration;
        const dur = Number.isFinite(rawDur) && rawDur > 0 ? rawDur : 0;
        currentTimeRef.current = cur;
        durationRef.current = dur > 0 ? dur : 1;
        progressRef.current = dur > 0 ? cur / dur : 0;

        // 片头/片尾按钮与下一集预嗅探在控制层隐藏时仍需准确触发
        const urlNow = currentUrlMirrorRef.current;
        const s = skipSettingsRef.current;
        const introDec = decideIntroButton({ settings: s, currentTime: cur, duration: dur });
        const nextIntro = introDec.visible && introClickedTokenRef.current !== urlNow;
        setIntroButtonVisible((prev) => (prev === nextIntro ? prev : nextIntro));
        const outroDec = decideOutroButton({ settings: s, currentTime: cur, duration: dur });
        const nextOutro = outroDec.visible && outroClickedTokenRef.current !== urlNow;
        setOutroButtonVisible((prev) => (prev === nextOutro ? prev : nextOutro));
        preSniffTriggerRef.current(cur, dur);

        // 远端同步或系统媒体控制改变播放态时，即便全屏控制层隐藏也要同步 isPlaying（驱动防息屏），
        // 仅在状态真正翻转时触发更新，稳态播放期间仍保持 0 重渲染。
        if (!IS_IOS || player.playing || !isIOSRateTransitionActive(player)) {
          const playingNow = player.playing;
          setIsPlaying((prev) => (prev === playingNow ? prev : playingNow));
        }

        // 全屏且控制层已隐藏：无需驱动 React 重渲染，保证 100% 原生硬件视频帧率
        if (immersiveRef.current && !controlsVisibleRef.current && !moreMenuVisibleRef.current) {
          return;
        }
        syncPlayerTimeToState();
      }, 500);
    }
    return () => {
      if (initTimer) clearTimeout(initTimer);
      clearInterval(interval);
    };
  }, [player, syncPlayerTimeToState]);

  // 🎬 视频观看历史（V1）：播放进度采集
  //    - 仅在「有播放源」时启用，避免空播放器产生脏记录
  //    - getMeta 读取当前播放源 / 原始播放页 / 标题 / 集数标签
  //    - 500ms 采样 + 6s 节流 + 暂停立即写 + 卸载兜底写（见 useWatchProgressRecorder）
  //
  //    🐞 真机故障 A 修复（集数显示成六位数）：
  //       旧实现把 URL 里的 `episodeId`（如 700596，站点内部资源 ID）直接格式化成
  //       「第700596集」。`src/utils/episodeUrl.js` 已明确：第 1 集 = 700596。
  //       现在改为按可信度取真实集数：
  //         ① 选集列表里网页给出的真实标题（ep.label，来自 a.textContent）
  //         ② 选集列表中的真实顺序（index + 1，与 EpisodeDrawer 兜底一致）
  //         ③ 都无法确认 → 留空，绝不编造数字
  //       ⚠️ episodeId 仍完整保留在 URL 定位与 recordKey / mediaKey 身份计算中，
  //          本处只影响「展示给用户的文字」。
  // 🎯 P0-5：落盘「实际成功播放的那一集」的定位信息。
  //    episodePageUrl 是播放器真正加载的播放页（不是首页 / 详情页）；
  //    episodeId 仅用于定位，绝不作为集数展示（故障 A 已隔离）。
  // 🐞 真机故障（切集后点历史无法打开对应网页）根因修复（第三处·过渡期保护）：
  //    切集时 requestEpisode 会先同步 episodePageUrl（新集），而 currentUrl（mediaUrl）
  //    要等隐藏 WebView 嗅探到新 m3u8 后才更新。这中间存在一个极短的过渡窗口：
  //    pageUrl 已是新集、mediaUrl 仍是旧集。若此时恰好触发写入，会落盘
  //    「新集 pageUrl + 旧集 mediaUrl」的错配记录。
  //    一致性保护逻辑已收敛到纯函数 buildWatchMeta（生产与测试共用）：
  //    当 mediaUrl 与 pageUrl 的剧集三元组不一致时，mediaUrl 置空，使
  //    buildMediaKey 走「媒体缺失」分支，仅以 pageUrl 三元组作为身份。
  //    ⚠️ 只影响「写入端元数据」，不触碰播放 / 嗅探 / 续播逻辑。
  //
  //    实现说明：getMeta 仅在真正落盘时（500ms 采样 / 暂停 / 卸载）被调用，
  //    此时组件闭包内的 currentUrl / episodePageUrl / mediaPageUrl / currentEpisodeLabel
  //    均为最新值；useWatchProgressRecorder 内部用 getMetaRef 每次渲染刷新该闭包。
  //    因此直接在此闭包内惰性计算 buildWatchMeta 即可，无需新增 effect / ref。
  //    ⚠️ 集数标签由 useCinema 预先解析（currentEpisodeLabel），此处只传原始字符串，
  //       不在组件体内引用 episodeList / currentEpisodeIndex，避免扰动 React Compiler
  //       对本组件既有 useCallback 记忆化的推断。
  // 🎯 P18 Gatekeeper 补充修复（切集过渡期暂停写入）：
  //    mediaPageUrl 为 null 表示「播放源已与目标集脱钩、新媒体尚未加载完成」，
  //    即切集过渡期。此时播放器仍持有旧集 currentTime / duration，必须暂停写入，
  //    否则会把旧集进度写到新集身份上（旧集进度污染新集）。
  //    只有 loadUrl 把 mediaPageUrl 同步为新集播放页（身份一致）后才恢复记录。
  //    ⚠️ 旧集最后一次有效进度由 requestEpisode 在切集「之前」主动 flush 保留。
  const resolvedWebTitle = useWebMediaTitle(episodePageUrl, isLocalMedia ? null : customTitle);
  const usableCustomTitle =
    customTitle && (isLocalMedia || !isPlaceholderMediaTitle(customTitle))
      ? customTitle.trim()
      : '';
  const realShowTitle = isLocalMedia ? usableCustomTitle : (usableCustomTitle || resolvedWebTitle);

  const isSwitchTransition = mediaPageUrl === null;
  const { markCompleted, flush } = useWatchProgressRecorder({
    player,
    enabled: !!currentUrl,
    paused: isSwitchTransition || localLoad?.status === 'loading' || !!pendingResume,
    getMeta: () => buildWatchMeta({
      currentUrl,
      episodePageUrl,
      mediaPageUrl,
      episodeLabel: currentEpisodeLabel,
      title: realShowTitle,
      posterUrl: getCachedWebPoster(episodePageUrl || mediaPageUrl || ''),
    }),
    saveWatchRecord,
  });

  // 🎯 P18 Gatekeeper 补充修复：切集「之前」主动 flush 旧集最后一次有效进度。
  //    切集瞬间 requestEpisode 会同步 episodePageUrl=新集、mediaPageUrl=null，
  //    此后写入端进入暂停态（paused=true），旧集进度不再被采样。
  //    因此必须在切集动作发生「之前」把旧集当前进度落盘一次，避免丢失。
  //    ⚠️ flush 内部读取的是「切集前」的 getMeta（旧集身份），落盘到旧集记录，
  //       不会污染新集。flush 自身也遵守 paused 规则（此处 paused 仍为 false）。
  const flushBeforeSwitch = useCallback(() => {
    try { flush(); } catch {}
  }, [flush]);

  // 🔁 R4 / R3-06 附加核验：统一「切集」入口，强制先 flush 旧集进度再切。
  //    requestEpisode 内部只做身份切换，不保证 flushBeforeSwitch 契约；
  //    因此所有切集入口（选集 / 下一集 / 自动连播 / 跳过片尾）都必须经由本函数，
  //    避免旧集最后一次有效进度丢失。自动连播 / 跳过片尾已在各自路径显式 flush，
  //    这里再包一层是幂等的（flush 内部按 paused 规则安全落盘）。
  const switchEpisode = useCallback((index: number) => {
    flushBeforeSwitch();
    requestEpisode(index);
  }, [flushBeforeSwitch, requestEpisode]);

  const switchNextEpisode = useCallback(() => {
    flushBeforeSwitch();
    playNextEpisode();
  }, [flushBeforeSwitch, playNextEpisode]);

  // ⏭️ Sync Cinema V1.1：自定义跳过片头 / 片尾
  //    · 设置按 owner（user.id）+ 剧集标识（showKey）隔离持久化；
  //    · showKey 由播放页 URL 的剧集三元组（vodId + sourceId）推导，同剧所有集共享；
  //    · 无法确定剧集（showKey 为 null）时安全降级：不持久化、不自动跳过。
  const { getShowSettings, saveShowSettings } = useSkipIntroOutro(user?.id ?? null, authEpoch);
  const currentShowKey = buildShowKey(episodePageUrl || mediaPageUrl || '');
  const skipSettings = getShowSettings(currentShowKey);
  useEffect(() => {
    skipSettingsRef.current = skipSettings;
    currentUrlMirrorRef.current = currentUrl;
  }, [skipSettings, currentUrl]);
  const syncActive = partnerJoined;
  // 🧠 设置面板开关（在「更多」菜单中打开）
  const [showSkipSettings, setShowSkipSettings] = useState(false);
  const skipPresence = usePopupPresence(showSkipSettings);
  const inputPresence = usePopupPresence(showInput);
  useEffect(() => {
    const closeLayers = [
      showFullscreenInvite && (() => setShowFullscreenInvite(false)),
      showFullscreenSpeed && (() => setShowFullscreenSpeed(false)),
      showSkipSettings && (() => setShowSkipSettings(false)),
      showInput && (() => { setShowInput(false); Keyboard.dismiss(); setControlsVisible(true); controlsVisibleRef.current = true; }),
      showEpisodeDrawer && (() => setShowEpisodeDrawer(false)),
      showMoreMenu && (() => setShowMoreMenu(false)),
    ];
    overlayBackRef.current = closeLayers.find((close): close is () => void => typeof close === 'function') ?? null;
    moreMenuVisibleRef.current = !!overlayBackRef.current;
    if (overlayBackRef.current && hideTimer.current) clearTimeout(hideTimer.current);
  }, [showFullscreenInvite, showFullscreenSpeed, showSkipSettings, showInput, showEpisodeDrawer, showMoreMenu]);
  // 🧠 设置面板的本地输入态（分钟 + 秒，字符串，允许用户自由输入）
  const [introMinInput, setIntroMinInput] = useState('');
  const [introSecInput, setIntroSecInput] = useState('');
  const [outroMinInput, setOutroMinInput] = useState('');
  const [outroSecInput, setOutroSecInput] = useState('');
  const [introEnabledInput, setIntroEnabledInput] = useState(false);
  const [outroEnabledInput, setOutroEnabledInput] = useState(false);
  const [skipInputError, setSkipInputError] = useState('');

  // The browser transfers ownership only when its route transition commits.
  // Native source replacement must resolve before the resume controller can seek.
  useEffect(() => {
    const task = pendingResume;
    if (!task || !player || task.status !== RESUME_TASK_STATUS.MATCHED) return;
    if (appliedResumeTaskIdRef.current === task.taskId) return;
    if (isResumeTaskExpired(task)) {
      updatePendingResumeStatus(task.taskId, RESUME_TASK_STATUS.ABORTED);
      return;
    }
    const pageUrl = episodePageUrl || '';
    const mediaUrl = currentUrl || '';
    if (localLoad?.url === mediaUrl && localLoad.status === 'error') {
      updatePendingResumeStatus(task.taskId, RESUME_TASK_STATUS.ABORTED);
      return;
    }
    if (!mediaUrl || !confirmTargetPageLoaded({ taskPageUrl: task.pageUrl, loadedUrl: mediaPageUrl }) ||
        !confirmTargetPageLoaded({ taskPageUrl: task.pageUrl, loadedUrl: pageUrl }) || !isResumeTargetCurrent(task, {
      recordKey: buildRecordKey({ mediaUrl, pageUrl }),
      mediaKey: buildMediaKey({ mediaUrl, pageUrl }),
      mediaUrl, pageUrl,
    })) return;
    if (localLoad?.status !== 'ready' || localLoad.url !== mediaUrl) return;
    const generation = localLoad.generation;
    const target = Number(task.seekSeconds);
    const isCurrent = () => {
      const active = pendingResumeRef.current;
      return active?.taskId === task.taskId && active.status === RESUME_TASK_STATUS.MATCHED &&
        isLocalLoadCurrent(generation, mediaUrl);
    };
    return startResumePosition({
      player,
      targetSeconds: target,
      isCurrent,
      shouldCancel: () => isScrubbing.current || gestureLock.current === 'horizontal',
      deadline: Number(task.createdAt) + 45000,
      onApplied: () => {
        appliedResumeTaskIdRef.current = task.taskId;
        consumePendingResume(task.taskId);
      },
      onAborted: () => {
        appliedResumeTaskIdRef.current = task.taskId;
        updatePendingResumeStatus(task.taskId, RESUME_TASK_STATUS.ABORTED);
      },
    });
  }, [pendingResume, player, currentUrl, episodePageUrl, mediaPageUrl, localLoad,
    isLocalLoadCurrent, consumePendingResume, updatePendingResumeStatus]);

  // ⏱️ 续播任务超时兜底：任务存在但长时间未完成（如播放器一直未就绪）→ 主动作废
  //    避免「历史 URL 存在就无限等待」。切号 / 卸载时由 Context 渲染期清理。
  useEffect(() => {
    if (!pendingResume || !pendingResume.taskId) return;
    if (resumeTimeoutTimerRef.current) clearTimeout(resumeTimeoutTimerRef.current);
    const remain = Math.max(
      0,
      (Number(pendingResume.createdAt) || 0) + 45000 - Date.now()
    );
    resumeTimeoutTimerRef.current = setTimeout(() => {
      const cur = pendingResumeRef.current;
      if (cur && cur.taskId === pendingResume.taskId) {
        updatePendingResumeStatus(cur.taskId, RESUME_TASK_STATUS.ABORTED);
      }
      resumeTimeoutTimerRef.current = null;
    }, remain);
    return () => {
      if (resumeTimeoutTimerRef.current) {
        clearTimeout(resumeTimeoutTimerRef.current);
        resumeTimeoutTimerRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- updatePendingResumeStatus 为稳定引用
  }, [pendingResume]);

  // ⏭️ 片头/片尾按钮可见性在设置或切换片源时立即重算（日常播放推进由 500ms 轮询内直接更新，避免多余 effect）
  useEffect(() => {
    const cur = currentTimeRef.current;
    const dur = durationRef.current;
    const introDecision = decideIntroButton({ settings: skipSettings, currentTime: cur, duration: dur });
    setIntroButtonVisible(introDecision.visible && introClickedTokenRef.current !== currentUrl);
    const outroDecision = decideOutroButton({ settings: skipSettings, currentTime: cur, duration: dur });
    setOutroButtonVisible(outroDecision.visible && outroClickedTokenRef.current !== currentUrl);
  }, [skipSettings, currentUrl]);

  // 💡 屏幕常亮：仅在「沉浸式全屏 + 正在播放」时激活，其余情况立即释放。
  //    用固定 tag，保证多次激活/释放不会叠加锁；卸载时兜底释放。
  //    注意：deactivateKeepAwake 在未激活时调用是安全的（原生侧幂等）。
  useEffect(() => {
    const KEEP_AWAKE_TAG = 'cinema-playback';
    if (isImmersive && isPlaying) {
      activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => {});
    } else {
      deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => {});
    }
    return () => {
      deactivateKeepAwake(KEEP_AWAKE_TAG).catch(() => {});
    };
  }, [isImmersive, isPlaying]);

  const hideUI = useCallback((force = false) => {
    if (!force && (speedLongPressRef.current || isScrubbing.current)) return;
    if (hideTimer.current) clearTimeout(hideTimer.current);
    setShowMoreMenu(false);
    setShowFullscreenSpeed(false);
    setShowEpisodeDrawer(false);
    setShowFullscreenInvite(false);
    // 🎛️ 立即同步 ref：单击隐藏后立刻标记为不可见，下一次单击即按「显示」处理；
    //    普通模式由 CinemaOrdinaryPlayer 自行淡出，直接置 false 消除双重动画延迟；
    //    全屏模式淡出完成后卸载玻璃控制层（长按倍速按钮期间保持透明挂载以防触摸中断，松手后立即卸载）。
    controlsVisibleRef.current = false;
    if (!immersiveRef.current) {
      setControlsVisible(false);
      return;
    }
    Animated.timing(controlsOpacity, {
      toValue: 0,
      duration: 180,
      useNativeDriver: true,
      isInteraction: false,
    }).start(({ finished }) => {
      if (finished && !controlsVisibleRef.current && !speedLongPressRef.current) {
        setControlsVisible(false);
      }
    });
  }, [controlsOpacity]);

  const showUI = useCallback(() => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    // 🎛️ 立即同步最新进度 + ref：快速连续点按以最新状态为准，唤出瞬间进度条即精准对齐。
    syncPlayerTimeToState();
    setControlsVisible(true);
    controlsVisibleRef.current = true;
    Animated.timing(controlsOpacity, {
      toValue: 1,
      duration: 140,
      useNativeDriver: true,
      isInteraction: false,
    }).start();
    if (moreMenuVisibleRef.current || speedLongPressRef.current || isScrubbing.current) return;
    hideTimer.current = setTimeout(hideUI, 5000);
  }, [controlsOpacity, hideUI, syncPlayerTimeToState]);

  // 浮层全部关闭后恢复 5s 自动隐藏定时器，避免关闭更多/选集/邀请浮层后控制栏一直常驻不隐藏
  const anyOverlayOpen =
    showFullscreenInvite || showFullscreenSpeed || showSkipSettings || showInput || showEpisodeDrawer || showMoreMenu;
  useEffect(() => {
    if (anyOverlayOpen) {
      if (hideTimer.current) clearTimeout(hideTimer.current);
      return;
    }
    if (controlsVisibleRef.current && !speedLongPressRef.current && !isScrubbing.current) {
      if (hideTimer.current) clearTimeout(hideTimer.current);
      hideTimer.current = setTimeout(hideUI, 5000);
    }
  }, [anyOverlayOpen, hideUI]);

  // 进入影院或切换全屏/非全屏时预读一次当前屏幕亮度，保证普通窗口和全屏首次左侧滑动零延迟使用真实初值
  useEffect(() => {
    Brightness.getBrightnessAsync()
      .then((b) => {
        if (typeof b === 'number' && Number.isFinite(b)) {
          initialBrightness.current = b;
        }
      })
      .catch(() => {});
  }, [isImmersive]);

  // 🎬 P2.UI §5：普通播放器画幅内控制层也走 5s 自动隐藏。
  //    进入普通模式（含从全屏退出）时先显示控制层并启动 5s 定时；
  //    离开普通模式时清理定时器，避免在后台继续触发 hideUI。
  useEffect(() => {
    const t = setTimeout(showUI, 0);
    return () => {
      clearTimeout(t);
      if (hideTimer.current) {
        clearTimeout(hideTimer.current);
        hideTimer.current = null;
      }
    };
  }, [isImmersive, showUI]);

  // 📺 播放结束自动下一集：
  const autoNextGuardRef = useRef(false);
  const autoNextStateRef = useRef({ index: -1, total: 0 });
  useEffect(() => {
    autoNextStateRef.current = { index: currentEpisodeIndex, total: episodeList.length };
  }, [currentEpisodeIndex, episodeList.length]);

  useEventListener(player, 'playToEnd', () => {
    try { markCompleted(); } catch {}
    if (autoNextGuardRef.current) return;
    if (!autoNextEnabledRef.current) return;
    const { index, total } = autoNextStateRef.current;
    if (index < 0 || index >= total - 1) return;
    autoNextGuardRef.current = true;
    flushBeforeSwitch();
    playNextEpisode();
    setTimeout(() => { autoNextGuardRef.current = false; }, 800);
  });

  const handleTogglePlay = (options?: { fromDoubleTap?: boolean }) => {
    if (!player) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    // 🐞 用户手动暂停/播放时，取消 seek 后的兜底重试，
    //    否则「拖完立刻点暂停」会在 800ms 后被强行恢复播放。
    if (resumeRetryTimer.current) { clearTimeout(resumeRetryTimer.current); resumeRetryTimer.current = null; }
    pendingSeekResumeRef.current = false;
    const wasPlaying = player.playing || (IS_IOS && isIOSRateTransitionActive(player));
    if (IS_IOS) cancelIOSRateTransition(player);
    wasPlayingRef.current = !wasPlaying;
    userPausedRef.current = wasPlaying;
    if (wasPlaying) {
      player.pause(); setIsPlaying(false);
      if (!isLocalMedia) emitCommand('PAUSE', player.currentTime);
    } else {
      player.play(); setIsPlaying(true);
      if (!isLocalMedia) emitCommand('PLAY', player.currentTime);
    }
    if (options?.fromDoubleTap) {
      triggerPlayToggleCue(wasPlaying ? 'pause' : 'play');
      if (controlsVisibleRef.current) showUI();
    } else {
      showUI();
    }
  };

  // ⏯️ 统一视频画幅点按分发（全屏 + 普通模式共用）：
  //    · 单击：切换控制层显隐（230ms 防双击冲突窗口）
  //    · 双击（260ms 内二次轻触）：立刻播放 / 暂停，并弹出中心磨砂状态微动效
  const handleVideoSurfaceTap = () => {
    const now = Date.now();
    if (singleTapTimerRef.current && now - lastTapTime.current < 260) {
      clearSingleTapTimer();
      lastTapTime.current = 0;
      handleTogglePlay({ fromDoubleTap: true });
      return;
    }
    lastTapTime.current = now;
    clearSingleTapTimer();
    singleTapTimerRef.current = setTimeout(() => {
      singleTapTimerRef.current = null;
      lastTapTime.current = 0;
      if (controlsVisibleRef.current) hideUI();
      else showUI();
    }, 230);
  };

  // ============================================================
  // 🎚️ R4 / R3-01：统一 seek 生命周期（普通播放器 + 全屏控制层共用）
  //    ═══════════════════════════════════════════════════════════════════
  //    背景：R3 重构后，普通播放器与全屏控制层的进度条只回调
  //    `player.currentTime = seconds`，绕过了原 seekPanResponder 的完整生命周期，
  //    导致：拖动期间不暂停解码器、不屏蔽同步漂移检测、松手后不恢复播放、
  //    大跨度 seek 后 play() 被原生丢弃而停在暂停态、缓存区外 seek 无加载反馈。
  //
  //    本组回调把原 seekPanResponder 的完整语义抽成可复用函数，供两个组件调用：
  //      · beginScrub()：按下时暂停解码器 + 记录实时播放态 + 通知同步层屏蔽漂移
  //      · previewScrub(seconds)：拖动中只更新 UI（绝不写 player.currentTime）
  //      · commitSeek(seconds)：松手时唯一一次真实 seek + 缓存判定 + 加载反馈
  //                            + FORCE_SYNC + 恢复播放 + 800ms 兜底重试
  //      · cancelScrub()：手势被系统中断时兜底恢复播放并解除拖动标记
  //    所有入参都做 NaN / Infinity / 负数 / 超时长 归一化，杜绝非法 seek。
  //    ═══════════════════════════════════════════════════════════════════
  const clampSeekTime = useCallback((seconds: number): number => {
    if (!Number.isFinite(seconds)) return 0;
    const max = Number.isFinite(durationRef.current) && durationRef.current > 0 ? durationRef.current : 0;
    const lower = Math.max(0, seconds);
    return max > 0 ? Math.min(lower, max) : lower;
  }, []);

  const beginScrub = useCallback(() => {
    if (!player) return;
    // 🛡️ P0 幂等保护：一次触摸序列只允许进入一次拖动生命周期。
    //    重复 grant（重渲染 / 布局变化 / 手势竞争）直接返回，绝不重复暂停播放器或重复 setScrubbing。
    if (scrubActiveRef.current) return;
    scrubActiveRef.current = true;
    if (hideTimer.current) clearTimeout(hideTimer.current);
    if (singleTapTimerRef.current) {
      clearTimeout(singleTapTimerRef.current);
      singleTapTimerRef.current = null;
    }
    gestureLock.current = 'horizontal';
    isScrubbing.current = true;
    // 🛡️ §9.2：进度条操作开始即清空点按历史，避免松手后误触发视频层双击。
    lastTapTime.current = 0;
    // 🎚️ 通知同步层：拖动期间屏蔽漂移检测，避免把用户 seek 误判为播放漂移
    setScrubbing(true);
    // 🐞 缓冲期间连续快进时 player.playing 可能暂为 false，结合 userPausedRef 与 pendingSeekResumeRef
    //    精准保留用户的真实播放意图，避免拖动进度条后莫名停在暂停态。
    wasPlayingRef.current =
      player.playing ||
      pendingSeekResumeRef.current ||
      !userPausedRef.current ||
      (IS_IOS && isIOSRateTransitionActive(player));
    if (IS_IOS) cancelIOSRateTransition(player);
    if (wasPlayingRef.current) player.pause();
    const startSec = Number.isFinite(player.currentTime) ? player.currentTime : 0;
    scrubStartSecRef.current = startSec;
    setScrubUi({ active: true, deltaSec: 0 });
    seekPreviewRef.current.startSeekPreview(startSec);
  }, [player, setScrubbing]);

  const previewScrub = useCallback((seconds: number) => {
    const t = clampSeekTime(seconds);
    const max = Number.isFinite(durationRef.current) && durationRef.current > 0 ? durationRef.current : 0;
    const p = max > 0 ? Math.max(0, Math.min(1, t / max)) : 0;
    progressRef.current = p;
    if (currentTimeRef.current !== t) {
      currentTimeRef.current = t;
      // 按 40ms 节流刷新进度条与预览气泡（25fps 顺滑跟手），并驱动实时画面预览
      const now = Date.now();
      if (now - lastScrubRenderAtRef.current >= 40) {
        lastScrubRenderAtRef.current = now;
        lastRenderedTimeRef.current = t;
        setCurrentTime(t);
        setScrubUi({ active: true, deltaSec: Math.round(t - scrubStartSecRef.current) });
      }
      seekPreviewRef.current.updateSeekPreview(t);
    }
  }, [clampSeekTime]);

  // 🎯 核心 seek 执行体：拖动松手与「直接点击 / 无障碍调整」共用同一套 seek 语义。
  //    resumePlayback 决定是否按拖动前播放态恢复播放（直接 seek 不改变播放态）。
  const performSeek = useCallback((seconds: number, resumePlayback: boolean) => {
    if (!player) return;
    const newTime = clampSeekTime(seconds);
    currentTimeRef.current = newTime;
    lastRenderedTimeRef.current = newTime;
    setCurrentTime(newTime);
    // 📊 缓存判定：目标点落在缓存区外（且非本地视频）→ 立即弹「正在加载中」
    const isBuffered = isLocalMedia || (bufferedRef.current > 0 && newTime <= bufferedRef.current + 0.5);
    if (!isBuffered) setForceLoadingHint(true);
    // 全程唯一一次真实 seek + 合并为单条原子 FORCE_SYNC（附带 playing 意图，消除二次广播）
    const willPlay = Boolean(resumePlayback && wasPlayingRef.current);
    setPlayerCurrentTime(player, newTime);
    if (!isLocalMedia) {
      emitCommand('FORCE_SYNC', newTime, currentUrl, {
        playing: resumePlayback ? willPlay : Boolean(player.playing),
      });
    }

    // 🐞 松手后恢复播放：大跨度 seek 时 HLS 需重新拉流，紧跟 seek 的 play() 会被原生丢弃。
    //    采用「立即 play + readyToPlay 事件即刻续播 + 800ms 兜底重试」三保险，
    //    避免拉流超过 800ms 时卡在暂停态。
    if (willPlay) {
      pendingSeekResumeRef.current = !isBuffered;
      player.play(); setIsPlaying(true);
      if (resumeRetryTimer.current) clearTimeout(resumeRetryTimer.current);
      resumeRetryTimer.current = setTimeout(() => {
        if (!player) return;
        if (!wasPlayingRef.current) return;
        if (!player.playing) {
          player.play(); setIsPlaying(true);
        }
      }, 800);
    }
  }, [player, clampSeekTime, emitCommand, isLocalMedia, currentUrl]);

  const commitSeek = useCallback((seconds: number) => {
    if (!player) return;
    // 🛡️ P0 幂等保护：release 只执行一次真实 seek；重复 release / 未进入拖动时直接返回。
    if (!scrubActiveRef.current) return;
    scrubActiveRef.current = false;
    gestureLock.current = 'none';
    isScrubbing.current = false;
    seekPreviewRef.current.stopSeekPreview();
    setScrubUi(null);
    performSeek(seconds, true);
    // 🎚️ 解除拖动标记：放在 seek 之后，让轮询以新位置为基准重新计算漂移
    setScrubbing(false);
    showUI();
  }, [player, performSeek, setScrubbing, showUI]);

  // 🎯 直接 seek（无障碍进度调整 / 点击进度条）：不依赖拖动生命周期，
  //    保留非拖动 seek 入口，不改变当前播放/暂停态。
  const seekDirect = useCallback((seconds: number) => {
    if (!player) return;
    performSeek(seconds, false);
  }, [player, performSeek]);

  const cancelScrub = useCallback(() => {
    // 🛡️ P0 幂等保护：未进入拖动或已结束（release 已处理）时直接返回，
    //    避免 terminate 与 release 双触发导致重复恢复播放 / 残留拖动锁。
    if (!scrubActiveRef.current) return;
    scrubActiveRef.current = false;
    gestureLock.current = 'none';
    isScrubbing.current = false;
    seekPreviewRef.current.stopSeekPreview();
    setScrubUi(null);
    if (player && wasPlayingRef.current && !player.playing) {
      player.play();
      setIsPlaying(true);
    }
    // 🛡️ 无条件兜底解除拖动标记
    setScrubbing(false);
  }, [player, setScrubbing]);

  // ⏭️ 点击「跳过片头」（Sync Cinema V1.2：片头改为手动跳过）
  //    ═══════════════════════════════════════════════════════════════════
  //    语义：用户主动点击后，执行「一次」seek 到设置的片头结束位置。
  //      · 绝不自动 seek：只有本回调被点击时才跳；
  //      · 只跳一次：记录已点击 token（currentUrl），按钮随即隐藏；
  //      · 不点击 → 正常从头播放，不做任何干预；
  //      · 不影响历史续播位置：续播由上方续播 effect 单独负责；
  //      · 同步模式：与现有播放控制权限一致 —— 同步中点击时广播 SEEK，
  //        让对端同步到相同位置，避免单侧进度分叉。
  //    ═══════════════════════════════════════════════════════════════════
  const handleSkipIntro = useCallback(() => {
    if (!player) return;
    const target = skipSettings.introSeconds;
    if (!(target > 0)) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    // 标记本集片头已点击（隐藏按钮，避免重复触发）
    introClickedTokenRef.current = currentUrl;
    setIntroButtonVisible(false);
    try {
      setPlayerCurrentTime(player, target);
      // S-1 修复：同步模式下广播 FORCE_SYNC（useCinema 接收端已完整支持），
      // 确保对端立即同步跳过片头，避免单侧进度分叉。
      if (syncActive) emitCommand('FORCE_SYNC', target);
    } catch {
      // seek 失败：静默降级，保持原位置
    }
    showUI();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- emitCommand / showUI 为稳定引用
  }, [player, skipSettings, currentUrl, syncActive]);

  // ⏭️ 点击「跳过片尾」（Sync Cinema V1.1）
  //    ═══════════════════════════════════════════════════════════════════
  //    语义：手动结束本集，绝不自动跳集。
  //      · 标记本集为已完成（复用现有 markCompleted，与 playToEnd 一致）；
  //      · 记录已点击 token，避免重复触发；
  //      · 若有下一集 → 走现有 playNextEpisode（与自动连播同一路径，不新增同步逻辑）；
  //      · 若为最后一集 → 仅标记完成，停在片尾（不弹任何东西）。
  //    ⚠️ 不在此处写「下一集」的进度记录：markCompleted 只写当前集，
  //       下一集由播放器真正加载后由 useWatchProgressRecorder 正常采集。
  //    ⚠️ 同步模式：不绕过房间播放控制 —— 切集仍走 playNextEpisode（内部会广播），
  //       与「自动连播」完全一致，不会造成单侧进度分叉。
  //    ═══════════════════════════════════════════════════════════════════
  const indicatorClearTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flashIndicator = useCallback((message: string, durationMs = 2200) => {
    setIndicatorText(message);
    if (indicatorClearTimerRef.current) clearTimeout(indicatorClearTimerRef.current);
    indicatorClearTimerRef.current = setTimeout(() => {
      setIndicatorText((prev) => (prev === message ? '' : prev));
      indicatorClearTimerRef.current = null;
    }, durationMs);
  }, []);
  useEffect(() => () => {
    if (indicatorClearTimerRef.current) clearTimeout(indicatorClearTimerRef.current);
  }, []);

  // 🔔 双端断联 / 重连状态提示：仅响应房间连接状态跃迁，不影响任何视频播放与加载逻辑
  const [partnerTemporarilyOffline, setPartnerTemporarilyOffline] = useState(false);
  const prevRoomIdForNoticeRef = useRef<string | null>(roomId);
  const prevPartnerStatusNoticeRef = useRef<string>(safePartnerStatus);
  const hadPartnerJoinedRef = useRef<boolean>(partnerJoined);
  const lastPartnerNameRef = useRef<string>('');

  useEffect(() => {
    const remote = roomMembers.find((m) => !m.isSelf && m.name && m.name !== '房间成员');
    if (remote?.name) {
      lastPartnerNameRef.current = remote.name;
    }
  }, [roomMembers]);

  useEffect(() => {
    const scheduleNotice = (
      nextOffline: boolean | null,
      message?: string,
      durationMs: number = 2600,
    ) => {
      queueMicrotask(() => {
        if (nextOffline !== null) setPartnerTemporarilyOffline(nextOffline);
        if (message) flashIndicator(message, durationMs);
      });
    };

    if (prevRoomIdForNoticeRef.current !== roomId) {
      prevRoomIdForNoticeRef.current = roomId;
      prevPartnerStatusNoticeRef.current = safePartnerStatus;
      hadPartnerJoinedRef.current = partnerJoined;
      lastPartnerNameRef.current = '';
      scheduleNotice(false);
      return;
    }
    if (isLocalMedia || isOwnerMismatch) {
      prevPartnerStatusNoticeRef.current = safePartnerStatus;
      return;
    }

    const prevStatus = prevPartnerStatusNoticeRef.current;
    if (prevStatus === safePartnerStatus) return;
    prevPartnerStatusNoticeRef.current = safePartnerStatus;

    const partnerLabel = lastPartnerNameRef.current || '对方';
    const wasSelfDisconnected = prevStatus.includes('已断开');
    const isSelfDisconnected = safePartnerStatus.includes('已断开');

    if (isSelfDisconnected) {
      scheduleNotice(null, '网络已断开，正在尝试重连...', 3200);
      return;
    }
    if (safePartnerStatus === '放映已结束') {
      hadPartnerJoinedRef.current = false;
      scheduleNotice(false, '对方已结束本次放映', 3000);
      return;
    }
    if (wasSelfDisconnected) {
      if (safePartnerStatus === '对方已加入房间') {
        hadPartnerJoinedRef.current = true;
        scheduleNotice(false, '网络已恢复，已重新连接并同步', 2800);
      } else {
        scheduleNotice(null, '网络已恢复，等待对方加入', 2400);
      }
      return;
    }
    if (safePartnerStatus === '对方已加入房间') {
      const wasOffline =
        partnerTemporarilyOffline ||
        (hadPartnerJoinedRef.current && prevStatus === '等待对方加入...');
      hadPartnerJoinedRef.current = true;
      scheduleNotice(
        false,
        wasOffline ? `${partnerLabel} 已重新连接，同步已恢复` : `${partnerLabel} 已加入观影房间`,
        2600,
      );
      return;
    }
    if (prevStatus === '对方已加入房间' && safePartnerStatus === '等待对方加入...') {
      scheduleNotice(true, `${partnerLabel} 暂时断开了连接，等待重连...`, 3200);
    }
  }, [
    roomId,
    safePartnerStatus,
    partnerJoined,
    partnerTemporarilyOffline,
    isLocalMedia,
    isOwnerMismatch,
    flashIndicator,
  ]);

  const handleSkipOutro = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    const { index, total } = autoNextStateRef.current;
    // 选集列表尚未抓到：不静默吞点击、不隐藏按钮，主动补抓一次选集并给出提示
    if (total === 0 && episodePageUrl && !isLocalMedia) {
      flashIndicator('正在获取选集列表，请稍候再试');
      if (!snifferUrlRef.current) {
        snifferModeRef.current = 'list';
        setSnifferMode('list');
        snifferUrlRef.current = episodePageUrl;
        setSnifferUrl(episodePageUrl);
      }
      showUI();
      return;
    }
    // 标记本集片尾已点击（隐藏按钮，避免重复触发）
    outroClickedTokenRef.current = currentUrl;
    setOutroButtonVisible(false);
    // 标记本集已完成（复用现有安全完成流程）
    try { markCompleted(); } catch {}
    if (index >= 0 && index < total - 1) {
      // 🎯 切集前先落盘旧集最后一次有效进度（切集后进入暂停态，不再采样旧集）
      flushBeforeSwitch();
      playNextEpisode();
    } else if (total > 0 && index === total - 1) {
      flashIndicator('已是最后一集');
    }
    showUI();
  };

  // ⏭️ 打开「跳过片头/片尾」设置面板：用当前剧集设置回填输入框
  const openSkipSettings = useCallback(() => {
    Haptics.selectionAsync();
    const s = skipSettings;
    const intro = splitDuration(s.introSeconds);
    const outro = splitDuration(s.outroSeconds);
    setIntroEnabledInput(!!s.introEnabled);
    setIntroMinInput(s.introSeconds > 0 ? String(intro.minutes) : '');
    setIntroSecInput(s.introSeconds > 0 ? String(intro.seconds) : '');
    setOutroEnabledInput(!!s.outroEnabled);
    setOutroMinInput(s.outroSeconds > 0 ? String(outro.minutes) : '');
    setOutroSecInput(s.outroSeconds > 0 ? String(outro.seconds) : '');
    setSkipInputError('');
    setShowMoreMenu(false);
    setShowSkipSettings(true);
  }, [
    skipSettings,
    setIntroEnabledInput, setIntroMinInput, setIntroSecInput,
    setOutroEnabledInput, setOutroMinInput, setOutroSecInput,
    setSkipInputError, setShowMoreMenu, setShowSkipSettings,
  ]);

  // ⏭️ 保存「跳过片头/片尾」设置
  //    · 仅校验已启用的项；支持用户输入 >=60 秒自动进位到分钟（如 90 秒 → 1 分 30 秒），避免误判失灵；
  //    · 先完成状态保存与关闭，再收起键盘，防止 KeyboardAvoidingView 抢先位移吞掉点击事件。
  const handleSaveSkipSettings = () => {
    if (!currentShowKey) {
      setSkipInputError('无法识别当前剧集，设置无法保存');
      return;
    }
    const normalizeMinSec = (rawMin: string, rawSec: string) => {
      const mNum = Number((rawMin || '').replace(/\D/g, '') || '0');
      const sNum = Number((rawSec || '').replace(/\D/g, '') || '0');
      const extraMin = Math.floor(sNum / 60);
      return parseDurationInput(mNum + extraMin, sNum % 60);
    };
    const introParsed = introEnabledInput
      ? normalizeMinSec(introMinInput, introSecInput)
      : { ok: true, totalSeconds: skipSettings.introSeconds };
    if (!introParsed.ok) {
      setSkipInputError('片头时长输入无效');
      return;
    }
    const outroParsed = outroEnabledInput
      ? normalizeMinSec(outroMinInput, outroSecInput)
      : { ok: true, totalSeconds: skipSettings.outroSeconds };
    if (!outroParsed.ok) {
      setSkipInputError('片尾时长输入无效');
      return;
    }
    if (introEnabledInput && introParsed.totalSeconds <= 0) {
      setSkipInputError('启用片头跳过时，请填写大于 0 的时长');
      return;
    }
    if (outroEnabledInput && outroParsed.totalSeconds <= 0) {
      setSkipInputError('启用片尾提示时，请填写大于 0 的时长');
      return;
    }
    saveShowSettings(currentShowKey, {
      introEnabled: introEnabledInput,
      introSeconds: introParsed.totalSeconds,
      outroEnabled: outroEnabledInput,
      outroSeconds: outroParsed.totalSeconds,
    });
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    setSkipInputError('');
    setShowSkipSettings(false);
    Keyboard.dismiss();
    flashIndicator('已保存跳过设置');
  };

  // Playback-rate writes: iOS keeps rate intent separate from waiting events.
  // Android retains its existing write, pitch and scheduling path. Native iOS
  // rate transitions may still need a native build; no buffering-policy changes
  // or extra native commands are issued during the gesture itself.
  const pitchFixedRef = useRef(false);
  const applyPlaybackRate = useCallback((rate: number) => {
    if (!player) return;
    if (IS_IOS) { requestIOSRate(player, rate); return; }
    // 1) 幂等：值没变就什么都不做（关键，避免原生 didSet 无条件写 rate）
    if (player.playbackRate === rate) return;
    // 2) preservesPitch 默认就是 true，只有被外部改成 false 时才需要纠正一次
    if (!pitchFixedRef.current && player.preservesPitch !== true) {
      enableNativePitchPreservation(player);
      pitchFixedRef.current = true;
    }
    // 3) 只写速率，不附带 play()
    setNativePlaybackRate(player, rate);
  }, [player]);

  // ⏩ 延后一帧写速率：让 React 先把「2X 高亮」渲染出来，
  //    避免同一帧内「重渲染 + 原生写 rate」叠加导致掉帧。
  //    用 requestAnimationFrame 而非 setTimeout(0)，保证在下一帧绘制前执行。
  const applyPlaybackRateDeferred = useCallback((rate: number) => {
    if (!player) return;
    if (IS_IOS) { applyPlaybackRate(rate); return; }
    if (player.playbackRate === rate) return;
    requestAnimationFrame(() => {
      if (selectedRateRef.current === rate && !speedLongPressRef.current) applyPlaybackRate(rate);
    });
  }, [player, applyPlaybackRate]);

  // ⏩ 临时 2x 倍速（倍速按钮长按 + 视频右侧长按共用）
  //    delayMs：视频右侧长按区已在组件内做 250ms 判定，这里传 0 直接进入 2x，
  //    避免「250ms + 250ms」双重延迟导致长按反馈明显滞后。
  const startTemporarySpeed = useCallback((delayMs: number) => {
    if (!player) return;
    if (hideTimer.current) clearTimeout(hideTimer.current);
    speedLongPressRef.current = false;
    if (speedPressTimer.current) clearTimeout(speedPressTimer.current);
    const activate = () => {
      if (speedLongPressRef.current) return;
      rateBeforeHold.current = IS_IOS ? requestedIOSRate(player) : selectedRateRef.current;
      speedLongPressRef.current = true;
      // 呼出控制栏/功能菜单状态下长按倍速 → 立即自动淡出隐藏控制栏与浮层，避免遮挡画面且不再常驻
      if (controlsVisibleRef.current || moreMenuVisibleRef.current) {
        hideUI(true);
      }
      // 零重渲染命令式提示：避免触发 2600 行 CinemaScreen 同步重渲染与 AVPlayer 变速帧冲突
      speedBadgeRef.current?.show('2.0× 倍速播放中');
      applyPlaybackRate(2);
      if (!IS_IOS) Haptics.selectionAsync();
    };
    if (delayMs <= 0) activate();
    else speedPressTimer.current = setTimeout(activate, delayMs);
  }, [player, applyPlaybackRate, hideUI]);

  const onSpeedPressIn = useCallback(() => startTemporarySpeed(250), [startTemporarySpeed]);

  // 🎬 P2.UI §6：视频右侧长按（组件内已判定长按）→ 立即进入 2x
  const onVideoLongPressStart = useCallback(() => startTemporarySpeed(0), [startTemporarySpeed]);

  const finishSpeedGesture = () => {
    if (speedPressTimer.current) clearTimeout(speedPressTimer.current);
    speedPressTimer.current = null;
    const wasHolding = speedLongPressRef.current;
    speedLongPressRef.current = false;
    if (wasHolding) {
      speedBadgeRef.current?.hide();
      applyPlaybackRate(IS_IOS ? rateBeforeHold.current : selectedRateRef.current);
      if (!controlsVisibleRef.current) {
        // 长按期间已淡出隐藏控制层，松手后彻底卸载释放玻璃层
        setControlsVisible(false);
      } else if (!moreMenuVisibleRef.current && !isScrubbing.current) {
        if (hideTimer.current) clearTimeout(hideTimer.current);
        hideTimer.current = setTimeout(hideUI, 5000);
      }
    }
    return wasHolding;
  };

  const updateSelectedRate = (rate: number) => {
    selectedRateRef.current = rate;
    setSelectedRate(rate);
    speedLockedRef.current = rate === 2;
    setSpeedLocked(rate === 2);
    applyPlaybackRateDeferred(rate);
  };

  const onSpeedPressOut = () => {
    if (!player || finishSpeedGesture()) return;
    const next = speedLockedRef.current ? 1 : 2;
    if (!IS_IOS) Haptics.selectionAsync();
    updateSelectedRate(next);
    if (!IS_IOS && next === 2 && !player.playing) {
      player.play();
      setIsPlaying(true);
      emitCommand('PLAY', player.currentTime);
    }
    showUI();
  };

  useEffect(() => () => {
    if (speedPressTimer.current) clearTimeout(speedPressTimer.current);
    if (speedLongPressRef.current) {
      speedLongPressRef.current = false;
      applyPlaybackRate(IS_IOS ? rateBeforeHold.current : selectedRateRef.current);
    }
  }, [applyPlaybackRate]);

  const toggleFullscreenPanel = useCallback(
    (panel: 'speed' | 'more' | 'episodes' | 'invite') => {
      Haptics.selectionAsync();
      setShowFullscreenSpeed((prev) => (panel === 'speed' ? !prev : false));
      setShowMoreMenu((prev) => (panel === 'more' ? !prev : false));
      setShowEpisodeDrawer((prev) => (panel === 'episodes' ? !prev : false));
      setShowFullscreenInvite((prev) => (panel === 'invite' ? !prev : false));
    },
    [],
  );

  const onFullscreenSpeedPressOut = () => {
    if (!finishSpeedGesture()) toggleFullscreenPanel('speed');
  };

  const onSpeedPressCancel = () => {
    const wasHolding = finishSpeedGesture();
    if (!wasHolding && controlsVisibleRef.current) showUI();
  };

  const hideLockHint = useCallback(() => {
    if (lockHintTimerRef.current) {
      clearTimeout(lockHintTimerRef.current);
      lockHintTimerRef.current = null;
    }
    lockHintVisibleRef.current = false;
    Animated.timing(lockBtnOpacity, {
      toValue: 0,
      duration: 160,
      useNativeDriver: true,
      isInteraction: false,
    }).start(({ finished }) => {
      if (finished && !lockHintVisibleRef.current) {
        setLockHintVisible(false);
      }
    });
  }, [lockBtnOpacity]);

  const showLockHint = useCallback(() => {
    if (lockHintTimerRef.current) clearTimeout(lockHintTimerRef.current);
    lockHintVisibleRef.current = true;
    setLockHintVisible(true);
    Animated.timing(lockBtnOpacity, {
      toValue: 1,
      duration: 140,
      useNativeDriver: true,
      isInteraction: false,
    }).start();
    lockHintTimerRef.current = setTimeout(hideLockHint, 3000);
  }, [lockBtnOpacity, hideLockHint]);

  useLayoutEffect(() => {
    showLockHintRef.current = () => {
      showLockHint();
      flashIndicator('屏幕已锁定，请先点击左侧解锁', 1600);
    };
  });

  useEffect(() => () => {
    if (lockHintTimerRef.current) clearTimeout(lockHintTimerRef.current);
  }, []);

  // 退出全屏时自动复位锁屏状态，防止锁屏残留
  useEffect(() => {
    if (isImmersive) return;
    if (lockHintTimerRef.current) {
      clearTimeout(lockHintTimerRef.current);
      lockHintTimerRef.current = null;
    }
    isScreenLockedRef.current = false;
    lockHintVisibleRef.current = false;
    lockBtnOpacity.setValue(0);
    const t = setTimeout(() => {
      setIsScreenLocked(false);
      setLockHintVisible(false);
    }, 0);
    return () => clearTimeout(t);
  }, [isImmersive, lockBtnOpacity]);

  const toggleScreenLock = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    if (!isScreenLockedRef.current) {
      isScreenLockedRef.current = true;
      setIsScreenLocked(true);
      cleanupGestureRef.current();
      hideUI(true);
      showLockHint();
      flashIndicator('屏幕已锁定', 1500);
    } else {
      isScreenLockedRef.current = false;
      setIsScreenLocked(false);
      hideLockHint();
      showUI();
      flashIndicator('已解锁屏幕', 1400);
    }
  };

  const gestureHandlers: Parameters<typeof PanResponder.create>[0] = {
      onStartShouldSetPanResponder: () => !!safePlayer && !showInput && !showMoreMenu &&
        !showEpisodeDrawer && !showFullscreenSpeed && !showFullscreenInvite && !showSkipSettings,
      onPanResponderTerminationRequest: () => false,
      onPanResponderGrant: (evt) => {
        if (!safePlayer) return;
        if (immersiveRef.current && isScreenLockedRef.current) {
          gestureLock.current = 'none';
          longPressTriggered.current = false;
          longPressActive.current = false;
          clearLongPressTimer();
          return;
        }
        if (hideTimer.current) clearTimeout(hideTimer.current);
        // 🛡️ §9.2：每次新手势开始都彻底复位上一轮可能残留的手势状态，
        //    避免「快速连续操作」把上一轮的锁定/长按标记带进本轮。
        gestureLock.current = 'none';
        longPressTriggered.current = false;
        longPressActive.current = false;
        clearLongPressTimer();
        initialTime.current = player.currentTime;
        initialVolume.current = player.volume;
        // 🔊 手势开始时同步基准值，避免首次节流判定误跳过
        lastVolumeValue.current = player.volume;
        lastVolumeTime.current = 0;
        lastBrightnessTime.current = 0;
        const sequence = ++gestureSequence.current;
        Brightness.getBrightnessAsync().then(b => {
          if (gestureSequence.current === sequence && gestureLock.current === 'none' && !longPressTriggered.current) {
            initialBrightness.current = b;
          }
        }).catch(() => {});

        // ⏩ §19/§21：右侧 40% 区域启动 250ms 长按判定（与普通播放器一致）。
        //    长按成功后由本 responder 独占整个触摸序列。
        const w0 = fullscreenGestureSize.current.width || SCREEN_WIDTH;
        const h0 = fullscreenGestureSize.current.height || SCREEN_HEIGHT;
        gestureStart.current = { x: evt.nativeEvent.locationX, width: Math.max(1, w0), height: Math.max(1, h0) };
        const inRightZone = gestureStart.current.x >= w0 * 0.6;
        if (inRightZone) {
          longPressTimer.current = setTimeout(() => {
            longPressTriggered.current = true;
            longPressActive.current = true;
            // 🛡️ §9.2：长按成功即清空点按历史，避免松手被误判为「双击播放/暂停」。
            clearSingleTapTimer();
            lastTapTime.current = 0;
            onVideoLongPressStart();
          }, 250);
        }
      },
      onPanResponderMove: (evt, gestureState) => {
        if (!safePlayer) return;
        if (immersiveRef.current && isScreenLockedRef.current) return;
        // ⏩ §21：长按已触发 → 本次触摸序列由长按独占，任何移动/越界都不进入
        //    亮度/音量/进度/点按分支，保持 2x 与提示，直到松手或系统取消。
        if (longPressTriggered.current) return;
        const { dx, dy } = gestureState;
        const { x: x0, width: w, height: h } = gestureStart.current;

        // 移动超过长按判定阈值 → 取消长按定时器，转入正常滑动手势
        if (Math.abs(dx) > 10 || Math.abs(dy) > 10) {
          clearLongPressTimer();
        }

        if (gestureLock.current === 'none') {
          const absX = Math.abs(dx);
          const absY = Math.abs(dy);
          // 竖向亮度/音量降低至 12px 死区，滑动瞬间立即响应；横向快进保持 22px 防止误触
          if (absY >= 12 && absY > absX) {
            clearSingleTapTimer();
            lastTapTime.current = 0;
            gestureLock.current = x0 < w / 2 ? 'brightness' : 'volume';
          } else if (absX >= 22 && absX >= absY) {
            if (!Number.isFinite(player.duration) || player.duration <= 0) return;
            clearSingleTapTimer();
            lastTapTime.current = 0;
            gestureLock.current = 'horizontal';
            isScrubbing.current = true;
            scrubActiveRef.current = true;
            wasPlayingRef.current =
              player.playing ||
              pendingSeekResumeRef.current ||
              !userPausedRef.current ||
              (IS_IOS && isIOSRateTransitionActive(player));
            if (IS_IOS) cancelIOSRateTransition(player);
            if (wasPlayingRef.current) player.pause();
            setScrubbing(true);
            scrubStartSecRef.current = initialTime.current;
            setScrubUi({ active: true, deltaSec: 0 });
            seekPreviewRef.current.startSeekPreview(initialTime.current);
          } else { return; }
        }

        if (gestureLock.current === 'horizontal') {
          const deltaSec = (dx / w) * 180;
          const newTime = clampSeekTime(initialTime.current + deltaSec);
          previewScrub(newTime);
          // 进度条与顶部预览气泡直接随 newTime 实时更新，并由 useSeekFramePreview 推送实时画面预览

        } else if (gestureLock.current === 'brightness') {
          const delta = -(dy / h) * 1.5;
          const newB = Math.max(0, Math.min(1, initialBrightness.current + delta));
          finalGestureValue.current = newB;
          gestureHudRef.current?.show('brightness', newB);

          // 🍎 80ms 轻量硬件节流：兼顾跟手度与系统 Bridge 顺畅
          const now = Date.now();
          if (now - lastBrightnessTime.current >= 80) {
            Brightness.setBrightnessAsync(newB).catch(() => {});
            lastBrightnessTime.current = now;
          }

        } else if (gestureLock.current === 'volume') {
          const delta = -(dy / h) * 1.5;
          const newV = Math.max(0, Math.min(1, initialVolume.current + delta));
          finalGestureValue.current = newV;
          gestureHudRef.current?.show('volume', newV);

          // 🍎 60ms 轻量节流 + 1% 量化去重：流畅跟手且无音频破音
          const now = Date.now();
          if (now - lastVolumeTime.current >= 60) {
            const quantized = Math.round(newV * 100) / 100;
            if (quantized !== lastVolumeValue.current) {
              if (Math.abs(player.volume - quantized) > 0.0001) setPlayerVolume(player, quantized);
              lastVolumeValue.current = quantized;
            }
            lastVolumeTime.current = now;
          }
        }
      },
      onPanResponderRelease: (evt, gestureState) => {
        clearLongPressTimer();
        ++gestureSequence.current;
        if (!safePlayer) { gestureLock.current = 'none'; isScrubbing.current = false; setScrubbing(false); return; }
        // 🔒 锁屏防误触态：屏蔽全部播放/快进/音量/亮度/控制栏，仅单击显隐左侧解锁圆钮
        if (immersiveRef.current && isScreenLockedRef.current) {
          if (Math.abs(gestureState.dx) < 12 && Math.abs(gestureState.dy) < 12) {
            if (lockHintVisibleRef.current) hideLockHint();
            else showLockHint();
          }
          gestureLock.current = 'none';
          return;
        }
        // ⏩ §21：长按独占结束 → 恢复长按前实际速度、隐藏提示、解除锁定。
        //    不把松手误判为点按/滑动/进度调整。
        if (longPressTriggered.current) {
          longPressTriggered.current = false;
          longPressActive.current = false;
          onSpeedPressCancel();
          gestureLock.current = 'none';
          return;
        }
        lastIndicatorRef.current = '';
        setIndicatorText('');
        // 🎚️ 手势结束：收起竖向反馈条（无论哪个分支都必须收起）
        gestureHudRef.current?.hide();

        // 🔊 松手补写最终音量：节流窗口可能吞掉最后一帧，保证音量与指示器一致
        if (gestureLock.current === 'volume') {
          const finalV = Math.round(Math.max(0, Math.min(1, finalGestureValue.current)) * 100) / 100;
          if (finalV !== lastVolumeValue.current) {
            if (Math.abs(player.volume - finalV) > 0.0001) setPlayerVolume(player, finalV);
            lastVolumeValue.current = finalV;
          }
        }

        if (gestureLock.current === 'brightness') {
          Brightness.setBrightnessAsync(finalGestureValue.current).catch(() => {});
        }
        if (gestureLock.current === 'none') {
          if (Math.abs(gestureState.dx) < 10 && Math.abs(gestureState.dy) < 10) {
            handleVideoSurfaceTap();
          }
        } else if (gestureLock.current === 'horizontal') {
          seekPreviewRef.current.stopSeekPreview();
          setScrubUi(null);
          // 🎚️ 松手落位最终精确 seek 并恢复播放
          const targetTime = clampSeekTime(progressRef.current * durationRef.current);
          currentTimeRef.current = targetTime;
          lastRenderedTimeRef.current = targetTime;
          setCurrentTime(targetTime);
          if (IS_IOS) cancelIOSRateTransition(player);
          // 📊 与进度条拖动一致：目标落在缓存区外（且非本地视频）→ 立即弹「正在加载中」
          const isBuffered = isLocalMedia || (bufferedRef.current > 0 && targetTime <= bufferedRef.current + 0.5);
          if (!isBuffered) setForceLoadingHint(true);
          setPlayerCurrentTime(player, targetTime);
          if (!isLocalMedia) {
            emitCommand('FORCE_SYNC', targetTime, currentUrl, {
              playing: Boolean(wasPlayingRef.current),
            });
          }
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
          if (wasPlayingRef.current) {
            pendingSeekResumeRef.current = !isBuffered;
            player.play(); setIsPlaying(true);
            // 🐞 大跨度快进同样需要兜底重试（原因见进度条拖动分支）
            if (resumeRetryTimer.current) clearTimeout(resumeRetryTimer.current);
            resumeRetryTimer.current = setTimeout(() => {
              if (!player) return;
              if (!wasPlayingRef.current) return;
              if (!player.playing) { player.play(); setIsPlaying(true); }
            }, 800);
          }
          // 解除拖动标记：放在 seek 之后，让轮询以新位置为基准
          setScrubbing(false);
          if (controlsVisibleRef.current) showUI();
        }
        gestureLock.current = 'none';
        isScrubbing.current = false;
        // 🛡️ P0：释放拖动生命周期锁（幂等，任何分支结束都清空）。
        scrubActiveRef.current = false;
        // 🛡️ 无条件兜底：任何分支结束都必须解除拖动标记，
        //    否则 isScrubbingRef 卡在 true 会让同步漂移检测永久失效。
        setScrubbing(false);
      },
      // 🛡️ 手势被系统中断：兜底恢复播放并解除拖动标记
      onPanResponderTerminate: () => {
        clearLongPressTimer();
        clearSingleTapTimer();
        ++gestureSequence.current;
        // ⏩ §21：系统强制取消触摸 → 安全清理临时倍速与交互锁定，避免永久锁死。
        if (longPressTriggered.current) {
          longPressTriggered.current = false;
          longPressActive.current = false;
          onSpeedPressCancel();
        }
        if (gestureLock.current === 'horizontal') {
          seekPreviewRef.current.stopSeekPreview();
          setScrubUi(null);
          if (player && wasPlayingRef.current && !player.playing) {
            player.play();
            setIsPlaying(true);
          }
        }
        gestureLock.current = 'none';
        isScrubbing.current = false;
        // 🛡️ P0：系统取消同样释放拖动生命周期锁（幂等）。
        scrubActiveRef.current = false;
        if (safePlayer) previewScrub(safePlayer.currentTime);
        if (controlsVisibleRef.current) showUI();
        lastIndicatorRef.current = '';
        setIndicatorText('');
        // 🎚️ 手势中断：同样收起竖向反馈条
        gestureHudRef.current?.hide();
        // 🛡️ 无条件兜底解除拖动标记
        setScrubbing(false);
      }
  };
  // Keep the responder identity for an in-flight touch, but never retain the
  // first render's player, owner, callbacks or dimensions.
  const [gestureBridge] = useState<GestureBridge>(() => ({ handlers: null }));
  useLayoutEffect(() => { updateGestureBridge(gestureBridge, gestureHandlers); });
  const [screenPanResponder] = useState(() => createDelegatedPanResponder(gestureBridge));
  const cleanupGestureRef = useRef(() => {});
  useLayoutEffect(() => {
    cleanupGestureRef.current = () => {
      clearLongPressTimer();
      clearSingleTapTimer();
      longPressTriggered.current = false;
      longPressActive.current = false;
      ++gestureSequence.current;
      if (speedLongPressRef.current || speedPressTimer.current) finishSpeedGesture();
      if (scrubActiveRef.current) {
        seekPreviewRef.current.stopSeekPreview();
      }
      scrubActiveRef.current = false;
      gestureLock.current = 'none';
      isScrubbing.current = false;
      setScrubbing(false);
      setScrubUi(null);
      gestureHudRef.current?.hide();
      speedBadgeRef.current?.hide();
      lastIndicatorRef.current = '';
      setIndicatorText('');
    };
  });
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {
      if (state !== 'active') cleanupGestureRef.current();
    });
    return () => sub.remove();
  }, []);
  useEffect(() => { cleanupGestureRef.current(); }, [isImmersive, currentUrl, currentOwnerKey]);

  const handleSendDanmaku = () => {
    if (!inputText.trim()) { setShowInput(false); return; }
    emitDanmaku(inputText.trim(), '#0A84FF');
    setInputText(''); setShowInput(false); Keyboard.dismiss(); showUI();
  };

  // ============================================================
  // 📺 隐藏 WebView 嗅探：三种模式（state/ref 已提前声明于顶部）
  //    'list'    → 只抓选集列表（投屏后首次进入，不切集、不改播放）
  //    'switch'  → 抓列表 + 嗅探该集 m3u8 并切集播放
  //    'presniff'→ 临近片尾提前后台预嗅探下一集 m3u8，点击「跳过片尾」即秒切
  // ============================================================

  // 下一集提前静默预嗅探：由 500ms 轮询通过 ref 直接触发（即使全屏控制层隐藏也能准确预嗅探）
  useLayoutEffect(() => {
    preSniffTriggerRef.current = (cur: number, dur: number) => {
      if (isLocalMedia || !currentUrl || snifferUrlRef.current) return;
      if (currentEpisodeIndex < 0 || currentEpisodeIndex >= episodeList.length - 1) return;
      if (!Number.isFinite(dur) || dur <= 60) return;
      const nextEp = episodeList[currentEpisodeIndex + 1];
      if (!nextEp?.url) return;
      if (getPreSniffedEpisode(nextEp.url)) return;
      if (attemptedPreSniffUrlsRef.current.has(nextEp.url)) return;
      const outroSec = skipSettings.outroEnabled ? skipSettings.outroSeconds : 0;
      const triggerRemain = Math.max(120, outroSec + 90);
      if (dur - cur > triggerRemain) return;
      attemptedPreSniffUrlsRef.current.add(nextEp.url);
      snifferModeRef.current = 'presniff';
      setSnifferMode('presniff');
      snifferUrlRef.current = nextEp.url;
      setSnifferUrl(nextEp.url);
    };
  });

  // 监听切集请求 → 启动隐藏 WebView 嗅探新集（切集模式）
  //    🐞 修复「关闭影院后重新进入，约 10 秒后自动嗅探并播放上一次的视频」：
  //       请求来自全局 CinemaProvider，影院页卸载不会清空它。若上次在抓取完成前
  //       就关闭了影院，残留请求会在下次挂载时被重新消费 → 重新挂载隐藏 WebView
  //       → 15 秒兜底嗅探命中旧 m3u8 → 自动播放旧视频。
  //       这里加两道闸：① 无当前播放源（currentUrl 为空）时一律忽略；
  //                    ② 用 nonce 记录已消费的请求，同一请求绝不重复消费。
  useEffect(() => {
    if (!episodeSwitchRequest || !episodeSwitchRequest.url) return;
    // ① 没有正在播放的视频 → 说明影院已被关闭，残留请求必须丢弃
    if (!currentUrl) return;
    // ② 同一 nonce 全局只消费一次（防止从悬浮窗重新挂载时重复嗅探导致暂停中的视频自动起播）
    if (lastConsumedSwitchNonce === episodeSwitchRequest.nonce) return;
    lastConsumedSwitchNonce = episodeSwitchRequest.nonce;
    const switchUrl = episodeSwitchRequest.url;
    snifferModeRef.current = 'switch';
    snifferUrlRef.current = switchUrl;
    // 切集后重置 2X 锁定，避免新集仍以 2 倍速播放
    if (speedPressTimer.current) clearTimeout(speedPressTimer.current);
    speedPressTimer.current = null;
    speedLongPressRef.current = false;
    speedLockedRef.current = false;
    selectedRateRef.current = 1;
    // 同时把播放速率复位（新源默认 1.0x），避免继承上一集的 2x
    if (player) {
      if (IS_IOS) { cancelIOSRateTransition(player, true); requestIOSRate(player, 1); }
      else if (player.playbackRate !== 1.0) setNativePlaybackRate(player, 1.0);
    }
    queueMicrotask(() => {
      setSnifferMode('switch');
      setSnifferUrl(switchUrl);
      setSelectedRate(1);
      setSpeedLocked(false);
    });
  }, [episodeSwitchRequest, player, currentUrl]);

  // 监听首次抓取请求 → 优先轻量 HTTP 拉取选集（不挂载隐藏 WebView 与播放流竞争带宽），
  // 仅当纯 HTTP 返回空（如站点需 JS 挑战）时再降级挂载 HiddenSnifferWebView。
  useEffect(() => {
    if (!episodeListRequest || !episodeListRequest.url) return undefined;
    if (!currentUrl) return undefined;
    if (lastConsumedListNonce === episodeListRequest.nonce) return undefined;
    lastConsumedListNonce = episodeListRequest.nonce;
    const reqUrl = episodeListRequest.url;
    let cancelled = false;
    void fetchEpisodeListFast(reqUrl).then((fastEpisodes) => {
      if (cancelled) return;
      if (fastEpisodes.length > 0) {
        applyEpisodeList(fastEpisodes, reqUrl);
        return;
      }
      // 降级：站点需 JS 挑战时才挂载隐藏 WebView
      snifferModeRef.current = 'list';
      setSnifferMode('list');
      snifferUrlRef.current = reqUrl;
      setSnifferUrl(reqUrl);
    });
    return () => {
      cancelled = true;
    };
  }, [episodeListRequest, currentUrl, applyEpisodeList]);

  // 嗅探到 m3u8 → 直接播放（走 loadUrl，保持同步广播）
  //    ⚠️ 列表模式下忽略 m3u8，避免首次进入时误切集
  //    🎬 视频观看历史（V1）Case B：若存在待续播任务，必须先确认「同一媒体身份」
  //       才播放并 seek；身份不匹配则丢弃该待续播任务（绝不把第 8 集进度套到第 9 集）。
  const handleSnifferMediaFound = useCallback(
    (m3u8Url: string) => {
      if (!m3u8Url) return;
      if (snifferModeRef.current === 'presniff') {
        if (snifferUrlRef.current) {
          registerPreSniffedEpisode(snifferUrlRef.current, m3u8Url);
        }
        setSnifferUrl(null);
        snifferUrlRef.current = null;
        return;
      }
      if (snifferModeRef.current !== 'switch') return;
      setIsSwitchingEpisode(false);
      if (snifferUrlRef.current) {
        registerPreSniffedEpisode(snifferUrlRef.current, m3u8Url);
      }
      const pending = pendingResumeRef.current;
      if (pending) {
        const foundPage = snifferUrlRef.current || episodePageUrl || '';
        const foundTriple = parseEpisodeTriple(foundPage);
        const found = {
          mediaUrl: m3u8Url,
          pageUrl: foundPage,
          recordKey: buildRecordKey({ mediaUrl: m3u8Url, pageUrl: foundPage }),
          mediaKey: buildMediaKey({
            mediaUrl: m3u8Url,
            pageUrl: foundPage,
            episode: foundTriple || undefined,
          }),
        };
        if (isPendingResumeMatch(pending, found)) {
          loadUrl(m3u8Url, foundPage || null, { keepEpisodes: true });
        } else {
          updatePendingResumeStatus(pending.taskId, RESUME_TASK_STATUS.ABORTED);
          loadUrl(m3u8Url, foundPage || null, { keepEpisodes: true });
        }
      } else {
        loadUrl(m3u8Url, snifferUrlRef.current || episodePageUrl || null, { keepEpisodes: true });
      }
      // 关闭隐藏 WebView，释放资源
      setSnifferUrl(null);
      snifferUrlRef.current = null;
    },
    [loadUrl, episodePageUrl, updatePendingResumeStatus, registerPreSniffedEpisode, setIsSwitchingEpisode]
  );

  const handleSnifferTimeout = useCallback(() => {
    const mode = snifferModeRef.current;
    setSnifferUrl(null);
    snifferUrlRef.current = null;
    if (mode === 'switch') {
      setIsSwitchingEpisode(false);
      flashIndicator('解析下一集超时，请点击选集重试');
    }
  }, [setIsSwitchingEpisode, flashIndicator]);

  // 抓到选集列表 → 写入上下文
  //    列表模式：抓完即关闭隐藏 WebView（不切集）
  //    切集模式：保持挂载，继续等待该集 m3u8
  const handleSnifferEpisodeList = useCallback(
    (episodes: EpisodeItem[]) => {
      // 🐞 修复「iOS 选集一直显示正在获取选集…」：
      //    空列表时也必须调用 applyEpisodeList([])，它会清空「一次性」抓取请求
      //    （episodeListRequest / episodeListRequested），避免请求残留导致下次
      //    进入影院时复活。非空列表则正常写入选集上下文。
      applyEpisodeList(episodes, snifferUrlRef.current);
      if (snifferModeRef.current === 'list') {
        setSnifferUrl(null);
        snifferUrlRef.current = null;
      }
    },
    [applyEpisodeList]
  );

  const popoverOnDark = isImmersive || isDark;
  const moreMenuTextColor = popoverOnDark ? '#FFFFFF' : palette.textPrimary;
  const moreMenuMutedColor = popoverOnDark ? '#A1A1A6' : palette.textSecondary;
  const skipInputBg = popoverOnDark ? 'rgba(255,255,255,0.11)' : 'rgba(118,118,128,0.10)';
  const skipSectionBg = popoverOnDark ? 'rgba(255,255,255,0.07)' : 'rgba(118,118,128,0.07)';
  const skipBorderColor = popoverOnDark ? 'rgba(255,255,255,0.16)' : 'rgba(23,23,26,0.08)';
  const skipSwitchInactive = popoverOnDark ? 'rgba(120,120,128,0.42)' : '#e5e5ea';
  const skipCardWidth = Math.min(344, Math.max(268, SCREEN_WIDTH - Math.max(insets.left, insets.right) * 2 - 32));
  const mediaTitle = realShowTitle || deriveMediaTitle(episodePageUrl);
  const introLabel = skipSettings.introEnabled ? formatSkipDuration(skipSettings.introSeconds) : undefined;
  const outroLabel = skipSettings.outroEnabled ? formatSkipDuration(skipSettings.outroSeconds) : undefined;
  const toggleDanmaku = () => { Haptics.selectionAsync(); setDanmakuEnabled(value => !value); };
  const toggleAutoNext = () => {
    Haptics.selectionAsync();
    const next = !autoNextEnabledRef.current;
    autoNextEnabledRef.current = next;
    setAutoNextEnabled(next);
  };
  const openDanmakuInput = () => {
    setShowMoreMenu(false);
    setShowInput(true);
  };
  const handleResync = () => {
    if (isImmersive) showUI();
    if (isLocalMedia) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
      flashIndicator('本地离线视频不支持双人同步');
      return;
    }
    if (safePartnerStatus.includes('已断开')) {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      reconnectSyncRoom();
      flashIndicator('正在重新连接房间...');
      return;
    }
    if (!partnerJoined) {
      Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
      flashIndicator('等待对方加入房间');
      return;
    }
    if (!currentUrl) {
      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
      emitCommand('SYNC_REQUEST', 0, null);
      flashIndicator('已向对方请求同步当前进度');
      return;
    }
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy);
    const pos =
      typeof player?.currentTime === 'number' && Number.isFinite(player.currentTime) && player.currentTime >= 0
        ? player.currentTime
        : 0;
    emitCommand('FORCE_SYNC', pos, currentUrl, {
      playing: Boolean(player?.playing),
      title: realShowTitle || undefined,
    });
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    flashIndicator('已同步当前进度给对方');
  };
  const handleDownloadOffline = !isLocalMedia && currentUrl
    ? () => {
        setShowMoreMenu(false);
        if (!user?.id) {
          Alert.alert('无法下载', '请先登录后再离线下载视频');
          return;
        }
        Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
        void startOfflineDownload({
          ownerId: user.id,
          url: currentUrl,
          pageUrl: episodePageUrl,
          title: mediaTitle,
          episodeLabel: currentEpisodeLabel || undefined,
        })
          .then(() => {
            flashIndicator('已开始后台下载并转 MP4');
          })
          .catch((err) => {
            Alert.alert('下载失败', err instanceof Error ? err.message : '请稍后重试');
          });
      }
    : undefined;
  const loadingMessage = isSwitchingEpisode
    ? '正在解析下一集'
    : playerStatus === 'error'
      ? '播放中断'
      : '正在加载中';
  const isSpeedHud = indicatorText === '2× 倍速播放';
  const topHudOffset = isImmersive ? Math.max(insets.top + 16, 20) : 14;
  const skipSideInset = isImmersive ? Math.max(20, insets.right + 14) : 16;
  const closeSkipSettings = () => {
    Keyboard.dismiss();
    setSkipInputError('');
    setShowSkipSettings(false);
    if (isImmersive) showUI();
  };
  const videoFeedback = (
    <View style={StyleSheet.absoluteFill} pointerEvents="box-none">
      <View style={StyleSheet.absoluteFill} pointerEvents="none">
        {danmakuEnabled && safeDanmakuList.map(dm => (
          <DanmakuItem key={dm.id} text={dm.text} color={dm.color} screenWidth={SCREEN_WIDTH} screenHeight={SCREEN_HEIGHT} />
        ))}
        {/* ⏩ 零重渲染长按 2× 倍速顶部胶囊 */}
        <SpeedBadgeHud ref={speedBadgeRef} topOffset={topHudOffset} />
        {/* 💬 轻量状态提示胶囊（如已开始后台下载 / 已是最后一集） */}
        {indicatorText !== '' && (
          <View style={[styles.topHudHost, { top: topHudOffset }]} pointerEvents="none">
            <View style={styles.topHudPill}>
              {isSpeedHud && (
                <SemanticIcon name="fastForward" size={14} color="#409cff" />
              )}
              <Text style={[styles.topHudText, type('600')]}>
                {isSpeedHud ? '2.0× 倍速播放中' : indicatorText}
              </Text>
            </View>
          </View>
        )}
        {/* ⏯️ 双击播放 / 暂停中心磨砂状态微动效 */}
        {playToggleCue && (
          <View style={styles.playCueOverlay} pointerEvents="none">
            <Animated.View
              style={[
                styles.playCueCircle,
                {
                  opacity: playToggleCueOpacity,
                  transform: [{ scale: playToggleCueScale }],
                },
              ]}
            >
              <SemanticIcon
                name={playToggleCue === 'play' ? 'play' : 'pause'}
                size={24}
                color="#f5f5f7"
              />
            </Animated.View>
          </View>
        )}
      </View>
      {/* ⏳ 加载中 / 播放中断 现代磨砂胶囊 */}
      {(showLoadingHint || playerStatus === 'error') && (
        <View style={styles.loadingOverlay} pointerEvents={showRetryAction ? 'box-none' : 'none'}>
          <View style={showRetryAction ? styles.loadingCard : styles.loadingPill}>
            <View style={styles.loadingRow}>
              {playerStatus === 'error' ? (
                <SemanticIcon name="warning" size={16} color="#ff453a" />
              ) : (
                <ActivityIndicator size="small" color="#f5f5f7" />
              )}
              <Text style={[styles.loadingText, type('500')]}>{loadingMessage}</Text>
            </View>
            {showRetryAction && (
              <TouchableOpacity
                onPress={retryPlayback}
                activeOpacity={Platform.OS === 'android' ? 1 : 0.75}
                accessibilityRole="button"
                accessibilityLabel="重新加载视频"
                style={styles.retryPill}
              >
                <SemanticIcon name="refresh" size={13} color="#FFFFFF" />
                <Text style={[styles.retryPillText, type('600')]}>重新加载</Text>
              </TouchableOpacity>
            )}
          </View>
        </View>
      )}
      {introButtonVisible && !(isImmersive && isScreenLocked) && (
        <TouchableOpacity
          onPress={handleSkipIntro}
          activeOpacity={Platform.OS === 'android' ? 1 : 0.75}
          style={[
            styles.skipIntroBtn,
            { right: skipSideInset, bottom: isImmersive ? Math.max(insets.bottom + 76, 92) : 64 },
          ]}
        >
          <SemanticIcon name="skipForward" size={15} color="#409cff" />
          <Text style={[styles.skipOutroText, type('600')]}>跳过片头</Text>
        </TouchableOpacity>
      )}
      {outroButtonVisible && !(isImmersive && isScreenLocked) && (
        <TouchableOpacity
          onPress={handleSkipOutro}
          activeOpacity={Platform.OS === 'android' ? 1 : 0.75}
          style={[
            styles.skipOutroBtn,
            { right: skipSideInset, bottom: isImmersive ? Math.max(insets.bottom + 76, 92) : 64 },
          ]}
        >
          <SemanticIcon name="skipForward" size={15} color="#409cff" />
          <Text style={[styles.skipOutroText, type('600')]}>跳过片尾</Text>
        </TouchableOpacity>
      )}
      {/* 🎚️ 音量/亮度竖向反馈条：全屏与非全屏小窗口共用，左侧=亮度，右侧=音量 */}
      <GestureFeedbackHud ref={gestureHudRef} compact={!isImmersive} />
    </View>
  );

  // 🚀 性能优化：GlassSurface 在 iOS 与 Android 均不再采样 blurTarget，
  //    移除包裹 VideoView 的多余原生 BlurTargetView 合成层，全屏硬解更流畅。
  return (
    <View style={[styles.container, { backgroundColor: isImmersive ? '#000' : palette.background }]}>
      <View style={[styles.container, { backgroundColor: isImmersive ? '#000' : palette.background }]}>

      {/* 🕵️ 隐藏嗅探 WebView：用于选集抓取、切集与临近片尾预嗅探，1x1 透明 */}
      {snifferUrl ? (
        <HiddenSnifferWebView
          key={`${snifferMode}:${snifferUrl}`}
          url={snifferUrl}
          mode={snifferMode}
          onMediaFound={handleSnifferMediaFound}
          onEpisodeList={handleSnifferEpisodeList}
          onTimeout={handleSnifferTimeout}
        />
      ) : null}
      
      {!isImmersive && (
        // 🐞 P2.UI §4 修复「普通播放器整页未铺满 / 上下黑边」：
        //    旧实现用 SafeAreaView edges={['top','bottom']} 包裹播放器，
        //    而 CinemaOrdinaryPlayer 内部已用 useSafeAreaInsets() 自行计算
        //    top/bottom 内边距（top = geo.headerTop - insets.top）。
        //    两层安全区叠加 → 顶部多出一段空白，且 SafeAreaView 背景透明，
        //    露出根容器 palette.background，在深色/浅色下都表现为「黑边/灰边」。
        //    现改为普通 View（flex:1），由播放器自身背景铺满整屏并自行处理安全区。
        <View style={styles.safe}>
          <ExpoStatusBar style={isDark ? 'light' : 'dark'} />
          <CinemaOrdinaryPlayer
            isDark={isDark}
            player={safePlayer}
            playing={isPlaying}
            position={currentTime}
            duration={duration}
            buffered={bufferedTime}
            videoOverlay={videoFeedback}
            moreMenu={{
              visible: showMoreMenu,
              danmakuEnabled, autoNextEnabled, introLabel, outroLabel,
              onToggleDanmaku: toggleDanmaku, onToggleAutoNext: toggleAutoNext,
              onOpenSkipSettings: openSkipSettings, onOpenDanmakuInput: openDanmakuInput,
              onDownloadOffline: handleDownloadOffline,
              onClose: () => setShowMoreMenu(false),
            }}
            episodeDrawer={{ visible: showEpisodeDrawer, onClose: () => setShowEpisodeDrawer(false) }}
            episodeLabel={isLocalMedia ? '本地视频' : (currentEpisodeLabel || '第 1 集')}
            mediaTitle={mediaTitle}
            roomTitle={isLocalMedia ? '本地离线播放' : '双人观影'}
            roomSubtitle={
              isLocalMedia
                ? '无需联网 · 秒开秒拖'
                : safePartnerStatus.includes('已断开')
                  ? safePartnerStatus
                  : partnerJoined
                    ? '播放已同步'
                    : partnerTemporarilyOffline
                      ? '对方暂时断联，等待重连...'
                      : '等待对方加入'
            }
            connectionLabel={
              isLocalMedia
                ? '离线本地'
                : safePartnerStatus.includes('已断开')
                  ? '连接断开'
                  : partnerJoined
                    ? '连接正常'
                    : partnerTemporarilyOffline
                      ? '对方断联'
                      : '等待连接'
            }
            onlineLabel={`${roomMembers.length} 人在线`}
            connected={partnerJoined}
            statusTone={
              isLocalMedia
                ? 'online'
                : safePartnerStatus.includes('已断开') || partnerTemporarilyOffline
                  ? 'reconnecting'
                  : partnerJoined
                    ? 'online'
                    : 'waiting'
            }
            roomMembers={roomMembers}
            episodes={episodeList.map((ep, index) => ({ id: `${ep.episodeId ?? index}`, label: ep.label }))}
            currentEpisodeIndex={currentEpisodeIndex}
            speedLocked={speedLocked}
            onMinimize={() => { setIsMinimized(true); router.back(); }}
            onInvite={() => router.push({ pathname: '/invite_friend', params: { roomId: inviteRoomId } })}
            onTogglePlay={handleTogglePlay}
            onSeek={seekDirect}
            onScrubStart={beginScrub}
            onScrubPreview={previewScrub}
            onScrubEnd={commitSeek}
            onScrubCancel={cancelScrub}
            onResync={handleResync}
            onSelectEpisode={switchEpisode}
            onOpenAllEpisodes={() => {
              Haptics.selectionAsync();
              setShowMoreMenu(false);
              setShowEpisodeDrawer((prev) => !prev);
            }}
            onChangeMedia={() => {
              setShowMoreMenu(false);
              setShowEpisodeDrawer(false);
              handleQuickBackToBrowser();
            }}
            onSpeedPressIn={onSpeedPressIn}
            onSpeedPressOut={onSpeedPressOut}
            onSpeedPressCancel={onSpeedPressCancel}
            onOpenMore={() => {
              Haptics.selectionAsync();
              setShowEpisodeDrawer(false);
              setShowMoreMenu((prev) => !prev);
            }}
            onEnterFullscreen={() => {
              Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
              setShowMoreMenu(false);
              setShowEpisodeDrawer(false);
              setIsImmersive(true);
              showUI();
            }}
            // 🎬 全套视频画幅手势（与全屏完全一致：单击/双击播放暂停/横滑快进+16:9小窗预览/左亮度/右音量/右侧长按 2×）
            controlsVisible={controlsVisible}
            scrubbing={Boolean(scrubUi?.active)}
            scrubDeltaSec={scrubUi?.deltaSec}
            seekThumbnail={seekThumbnail}
            seekPreviewPlayer={seekPreviewPlayer}
            onVideoTap={handleVideoSurfaceTap}
            videoPanHandlers={screenPanResponder.panHandlers}
            onVideoSurfaceLayout={(layout) => { fullscreenGestureSize.current = layout; }}
            videoGestureLockScroll={Boolean(scrubUi?.active)}
            // ⏩ P2.UI §6：视频右侧长按临时 2x（复用倍速按钮的长按机制，松手恢复原倍速）
            onVideoLongPressStart={onVideoLongPressStart}
            onVideoLongPressEnd={onSpeedPressCancel}
            onVideoLongPressCancel={onSpeedPressCancel}
            blurTarget={blurTargetRef}
          />
        </View>
      )}

      {isImmersive && (
        <View style={StyleSheet.absoluteFill}>
          
          <VideoView style={StyleSheet.absoluteFill} player={safePlayer} {...{ allowsFullscreen: false }} nativeControls={false} contentFit="contain" />

          {/* ⏩ P2.UI §19/§21：全屏右侧长按临时 2x 已并入 screenPanResponder 统一状态机。
              旧独立长按区被本层覆盖导致触摸被抢占、长按永不触发，故移除。 */}
          <View style={StyleSheet.absoluteFill} onLayout={event => { fullscreenGestureSize.current = event.nativeEvent.layout; }} {...screenPanResponder.panHandlers} />
          {videoFeedback}

          {/* 🎛️ 全屏控制层（仅未锁屏且可见/淡出/快进过程中挂载；隐藏态彻底释放玻璃层保障满帧观影） */}
          {!isScreenLocked && (controlsVisible || Boolean(scrubUi?.active)) && (
            <CinemaFullscreenControls
              dark
              position={currentTime}
              duration={duration}
              buffered={bufferedTime}
              playing={isPlaying}
              mediaTitle={mediaTitle}
              episodeLabel={isLocalMedia ? '本地视频' : (currentEpisodeLabel || '第 1 集')}
              syncLabel={
                isLocalMedia
                  ? '本地离线播放'
                  : partnerTemporarilyOffline && !safePartnerStatus.includes('已断开') && !partnerJoined
                    ? '对方暂时断联，等待重连...'
                    : safePartnerStatus
              }
              connected={partnerJoined}
              rate={selectedRate}
              opacity={controlsOpacity}
              interactive={controlsVisible && !showInput}
              scrubbing={Boolean(scrubUi?.active)}
              scrubDeltaSec={scrubUi?.deltaSec}
              seekThumbnail={seekThumbnail}
              seekPreviewPlayer={seekPreviewPlayer}
              scrubOnly={!controlsVisible && Boolean(scrubUi?.active)}
              episodePanelOpen={showEpisodeDrawer}
              speedPanelOpen={showFullscreenSpeed}
              morePanelOpen={showMoreMenu}
              invitePanelOpen={showFullscreenInvite}
              onBack={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); setIsImmersive(false); }}
              onTogglePlay={handleTogglePlay}
              onSeek={seekDirect}
              onScrubStart={beginScrub}
              onScrubPreview={previewScrub}
              onScrubEnd={commitSeek}
              onScrubCancel={cancelScrub}
              onNextEpisode={switchNextEpisode}
              onResync={handleResync}
              onOpenDanmakuInput={openDanmakuInput}
              onSpeedPressIn={onSpeedPressIn}
              onSpeedPressOut={onFullscreenSpeedPressOut}
              onSpeedPressCancel={onSpeedPressCancel}
              onOpenSpeed={() => toggleFullscreenPanel('speed')}
              onOpenInvite={() => toggleFullscreenPanel('invite')}
              onOpenEpisodes={() => toggleFullscreenPanel('episodes')}
              onOpenMore={() => toggleFullscreenPanel('more')}
              onChangeMedia={handleQuickBackToBrowser}
              onExitFullscreen={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium); setIsImmersive(false); }}
              blurTarget={blurTargetRef}
            />
          )}

          {/* 🔒 全屏左侧垂直居中锁屏防误触按钮（未锁屏随控制层同步显隐；锁屏后轻触画面仅显现此解锁按钮，3秒自动隐藏） */}
          {(isScreenLocked ? lockHintVisible : (controlsVisible && !scrubUi?.active)) && (
            <Animated.View
              pointerEvents="box-none"
              style={[
                styles.fullscreenLockHost,
                {
                  left: Math.max(SCREEN_WIDTH < 580 ? 16 : 24, insets.left + 14),
                  opacity: isScreenLocked ? lockBtnOpacity : controlsOpacity,
                },
              ]}
            >
              <SpringGlassPressable
                onPress={toggleScreenLock}
                scaleTo={0.86}
                accessibilityRole="button"
                accessibilityLabel={isScreenLocked ? '解锁屏幕' : '锁定屏幕防误触'}
              >
                <GlassSurface
                  dark
                  radius={22}
                  interactive={false}
                  blurTarget={blurTargetRef}
                  style={styles.fullscreenLockBtn}
                >
                  <SemanticIcon
                    name={isScreenLocked ? 'lock' : 'lockOpen'}
                    size={20}
                    color={isScreenLocked ? '#409cff' : '#f5f5f7'}
                  />
                </GlassSurface>
              </SpringGlassPressable>
            </Animated.View>
          )}

        </View>
      )}

      {isImmersive && (
        <FullscreenSpeedPopover visible={showFullscreenSpeed} currentRate={selectedRate} blurTarget={blurTargetRef} onClose={() => setShowFullscreenSpeed(false)}
          onSelectRate={rate => { updateSelectedRate(rate); setShowFullscreenSpeed(false); showUI(); }} />
      )}
      {isImmersive && (
        <FullscreenMorePopover visible={showMoreMenu} blurTarget={blurTargetRef} danmakuEnabled={danmakuEnabled} autoNextEnabled={autoNextEnabled}
          introLabel={introLabel} outroLabel={outroLabel} onToggleDanmaku={toggleDanmaku} onToggleAutoNext={toggleAutoNext}
          onOpenSkipSettings={openSkipSettings} onDownloadOffline={handleDownloadOffline} onClose={() => setShowMoreMenu(false)} />
      )}
      {isImmersive && (
        <FullscreenEpisodesPopover visible={showEpisodeDrawer} episodes={episodeList} currentIndex={currentEpisodeIndex} mediaTitle={mediaTitle}
          blurTarget={blurTargetRef} onSelect={switchEpisode} onClose={() => setShowEpisodeDrawer(false)} />
      )}
      {isImmersive && (
        <FullscreenInviteOverlay visible={showFullscreenInvite} blurTarget={blurTargetRef} onClose={() => setShowFullscreenInvite(false)}>
          <CinemaInviteFriends roomId={inviteRoomId} dark fullscreen onClose={() => setShowFullscreenInvite(false)} />
        </FullscreenInviteOverlay>
      )}

      {/* ⏭️ 跳过片头 / 片尾设置面板（现代 Liquid Glass 卡片 + FigmaSwitch，适配全屏横屏与键盘） */}
      {skipPresence.present && (
        <View
          style={[
            styles.skipSettingsOverlay,
            { backgroundColor: popoverOnDark ? 'rgba(0,0,0,0.42)' : 'rgba(0,0,0,0.20)' },
          ]}
          pointerEvents={skipPresence.interactive ? 'auto' : 'none'}
          importantForAccessibility={skipPresence.interactive ? 'auto' : 'no-hide-descendants'}
        >
          <KeyboardAvoidingView
            behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
            style={styles.skipSettingsKbd}
            pointerEvents="box-none"
          >
            <ScrollView
              contentContainerStyle={[
                styles.skipSettingsScroll,
                {
                  paddingTop: Math.max(insets.top + 12, 20),
                  paddingBottom: Math.max(insets.bottom + 12, 20),
                },
              ]}
              keyboardShouldPersistTaps="always"
              showsVerticalScrollIndicator={false}
            >
              {/* 点击卡片外部任意空白区域 → 自动取消并关闭弹窗（放在 ScrollView 内底层，避免被 ScrollView 吞掉触摸） */}
              <Pressable
                style={StyleSheet.absoluteFill}
                onPress={closeSkipSettings}
                accessibilityRole="button"
                accessibilityLabel="点击外部取消并关闭跳过片头片尾设置"
              />
              <Animated.View
                style={{
                  width: skipCardWidth,
                  opacity: skipPresence.progress,
                  transform: [
                    {
                      scale: skipPresence.progress.interpolate({
                        inputRange: [0, 1],
                        outputRange: [0.95, 1],
                      }),
                    },
                    {
                      translateY: skipPresence.progress.interpolate({
                        inputRange: [0, 1],
                        outputRange: [12, 0],
                      }),
                    },
                  ],
                }}
              >
                <GlassSurface
                  dark={popoverOnDark}
                  radius={24}
                  interactive={false}
                  style={[styles.skipSettingsCard, { borderColor: skipBorderColor }]}
                >
                  <View style={styles.skipHeader}>
                    <View style={styles.skipHeaderText}>
                      <Text style={[styles.skipTitle, type('700'), { color: moreMenuTextColor }]}>
                        跳过片头 / 片尾
                      </Text>
                      <Text style={[styles.skipSubtitle, type('400'), { color: moreMenuMutedColor }]}>
                        {currentShowKey ? '设置将自动应用于本剧所有集数' : '当前剧集无法识别，暂不可保存'}
                      </Text>
                    </View>
                    <Pressable
                      onPress={closeSkipSettings}
                      accessibilityRole="button"
                      accessibilityLabel="关闭"
                      style={({ pressed }) => [
                        styles.skipCloseBtn,
                        { backgroundColor: skipInputBg },
                        pressed && Platform.OS === 'ios' && { opacity: 0.65 },
                      ]}
                    >
                      <SemanticIcon name="close" size={14} color={moreMenuMutedColor} />
                    </Pressable>
                  </View>

                  {/* 片头设置卡片 */}
                  <View style={[styles.skipSection, { backgroundColor: skipSectionBg }]}>
                    <View style={styles.skipSectionRow}>
                      <View style={styles.skipSectionTitleCol}>
                        <Text style={[styles.skipSectionTitle, type('600'), { color: moreMenuTextColor }]}>
                          跳过片头
                        </Text>
                        <Text style={[styles.skipSectionHint, type('400'), { color: moreMenuMutedColor }]}>
                          片头区间内显示跳过按钮
                        </Text>
                      </View>
                      <FigmaSwitch
                        value={introEnabledInput}
                        onValueChange={(next) => {
                          Haptics.selectionAsync();
                          setIntroEnabledInput(next);
                        }}
                        inactiveColor={skipSwitchInactive}
                        accessibilityLabel="开启跳过片头"
                      />
                    </View>
                    <View style={[styles.skipInputRow, !introEnabledInput && styles.skipInputRowDisabled]}>
                      <TextInput
                        style={[styles.skipInput, type('600'), { color: moreMenuTextColor, backgroundColor: skipInputBg }]}
                        keyboardType="number-pad"
                        placeholder="00"
                        placeholderTextColor={moreMenuMutedColor}
                        value={introMinInput}
                        onChangeText={(t) => {
                          setIntroMinInput(t.replace(/\D/g, ''));
                          if (skipInputError) setSkipInputError('');
                        }}
                        editable={introEnabledInput}
                        selectTextOnFocus
                      />
                      <Text style={[styles.skipUnit, type('500'), { color: moreMenuMutedColor }]}>分</Text>
                      <TextInput
                        style={[styles.skipInput, type('600'), { color: moreMenuTextColor, backgroundColor: skipInputBg }]}
                        keyboardType="number-pad"
                        placeholder="00"
                        placeholderTextColor={moreMenuMutedColor}
                        value={introSecInput}
                        onChangeText={(t) => {
                          setIntroSecInput(t.replace(/\D/g, ''));
                          if (skipInputError) setSkipInputError('');
                        }}
                        editable={introEnabledInput}
                        selectTextOnFocus
                      />
                      <Text style={[styles.skipUnit, type('500'), { color: moreMenuMutedColor }]}>秒</Text>
                    </View>
                  </View>

                  {/* 片尾设置卡片 */}
                  <View style={[styles.skipSection, { backgroundColor: skipSectionBg, marginTop: 10 }]}>
                    <View style={styles.skipSectionRow}>
                      <View style={styles.skipSectionTitleCol}>
                        <Text style={[styles.skipSectionTitle, type('600'), { color: moreMenuTextColor }]}>
                          片尾提示
                        </Text>
                        <Text style={[styles.skipSectionHint, type('400'), { color: moreMenuMutedColor }]}>
                          距结束剩余时长内提示切集
                        </Text>
                      </View>
                      <FigmaSwitch
                        value={outroEnabledInput}
                        onValueChange={(next) => {
                          Haptics.selectionAsync();
                          setOutroEnabledInput(next);
                        }}
                        inactiveColor={skipSwitchInactive}
                        accessibilityLabel="开启片尾提示"
                      />
                    </View>
                    <View style={[styles.skipInputRow, !outroEnabledInput && styles.skipInputRowDisabled]}>
                      <TextInput
                        style={[styles.skipInput, type('600'), { color: moreMenuTextColor, backgroundColor: skipInputBg }]}
                        keyboardType="number-pad"
                        placeholder="00"
                        placeholderTextColor={moreMenuMutedColor}
                        value={outroMinInput}
                        onChangeText={(t) => {
                          setOutroMinInput(t.replace(/\D/g, ''));
                          if (skipInputError) setSkipInputError('');
                        }}
                        editable={outroEnabledInput}
                        selectTextOnFocus
                      />
                      <Text style={[styles.skipUnit, type('500'), { color: moreMenuMutedColor }]}>分</Text>
                      <TextInput
                        style={[styles.skipInput, type('600'), { color: moreMenuTextColor, backgroundColor: skipInputBg }]}
                        keyboardType="number-pad"
                        placeholder="00"
                        placeholderTextColor={moreMenuMutedColor}
                        value={outroSecInput}
                        onChangeText={(t) => {
                          setOutroSecInput(t.replace(/\D/g, ''));
                          if (skipInputError) setSkipInputError('');
                        }}
                        editable={outroEnabledInput}
                        selectTextOnFocus
                      />
                      <Text style={[styles.skipUnit, type('500'), { color: moreMenuMutedColor }]}>秒</Text>
                    </View>
                  </View>

                  {syncActive && (
                    <View style={styles.skipNoticePill}>
                      <Text style={[styles.skipNoticeText, type('400')]}>
                        同步观影中点击「跳过片头」将同步双方进度
                      </Text>
                    </View>
                  )}
                  {skipInputError !== '' && (
                    <View style={styles.skipErrorPill}>
                      <Text style={[styles.skipErrorText, type('500')]}>{skipInputError}</Text>
                    </View>
                  )}

                  <View style={styles.skipActionsRow}>
                    <Pressable
                      onPress={closeSkipSettings}
                      accessibilityRole="button"
                      accessibilityLabel="取消"
                      style={({ pressed }) => [
                        styles.skipCancelBtn,
                        { backgroundColor: skipInputBg },
                        pressed && Platform.OS === 'ios' && { opacity: 0.7 },
                      ]}
                    >
                      <Text style={[styles.skipActionLabel, type('600'), { color: moreMenuTextColor }]}>
                        取消
                      </Text>
                    </Pressable>
                    <Pressable
                      onPress={handleSaveSkipSettings}
                      accessibilityRole="button"
                      accessibilityLabel="保存设置"
                      style={({ pressed }) => [
                        styles.skipSaveBtn,
                        { backgroundColor: popoverOnDark ? '#0A84FF' : '#007AFF' },
                        !currentShowKey && { opacity: 0.45 },
                        pressed && Platform.OS === 'ios' && { opacity: 0.78 },
                      ]}
                    >
                      <Text style={[styles.skipActionLabel, type('600'), { color: '#FFFFFF' }]}>
                        保存
                      </Text>
                    </Pressable>
                  </View>
                </GlassSurface>
              </Animated.View>
            </ScrollView>
          </KeyboardAvoidingView>
        </View>
      )}

      {inputPresence.present && (
        <KeyboardAvoidingView pointerEvents={inputPresence.interactive ? "auto" : "none"} importantForAccessibility={inputPresence.interactive ? "auto" : "no-hide-descendants"} behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.inputOverlay}>
          <TouchableOpacity activeOpacity={1} style={StyleSheet.absoluteFill} onPress={() => { setShowInput(false); Keyboard.dismiss(); if (isImmersive) showUI(); }} />
          <Animated.View style={{ opacity: inputPresence.progress, transform: [{ translateY: inputPresence.progress.interpolate({ inputRange: [0, 1], outputRange: [12, 0] }) }] }}>
          <GlassSurface dark={popoverOnDark} radius={20} blurTarget={blurTargetRef} style={[styles.inputRow, {
            marginBottom: Math.max(insets.bottom, 8),
            marginLeft: Math.max(insets.left, 16),
            marginRight: Math.max(insets.right, 16),
          }]}>
            <TextInput style={[styles.input, { backgroundColor: skipInputBg, color: moreMenuTextColor }]}
              autoFocus={showInput} editable={showInput} placeholder="发送弹幕" accessibilityLabel="发送弹幕" placeholderTextColor={moreMenuMutedColor}
              value={inputText} onChangeText={setInputText} onSubmitEditing={handleSendDanmaku} returnKeyType="send" />
            <TouchableOpacity activeOpacity={Platform.OS === 'android' ? 1 : 0.75} style={styles.sendBtn} accessibilityRole="button" accessibilityLabel="发送" onPress={handleSendDanmaku}>
              <SemanticIcon name="send" size={20} color="#FFF" />
            </TouchableOpacity>
          </GlassSurface>
          </Animated.View>
        </KeyboardAvoidingView>
      )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  safe: { flex: 1 },
  // 🔤 弹幕字重与现代影院磨砂胶囊 HUD（统一对齐 GestureFeedbackHud 与全屏控制层风格）
  danmakuText: { fontSize: 20, fontWeight: '900', lineHeight: 26, letterSpacing: 1 },
  topHudHost: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
    zIndex: 32,
  },
  topHudPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    backgroundColor: 'rgba(20, 22, 26, 0.78)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.16)',
    paddingHorizontal: 14,
    paddingVertical: 7,
    borderRadius: 18,
  },
  topHudText: {
    color: '#f5f5f7',
    fontSize: 13,
    lineHeight: 17,
    letterSpacing: 0.2,
  },
  playCueOverlay: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 33,
  },
  playCueCircle: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: 'rgba(20, 22, 26, 0.78)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.18)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  fullscreenLockHost: {
    position: 'absolute',
    top: '50%',
    marginTop: -22,
    zIndex: 36,
  },
  fullscreenLockBtn: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },

  // ⏳ 加载中 / 播放中断：铺满画幅居中，与音量/亮度条共用同款磨砂胶囊材质
  loadingOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: 'column',
    justifyContent: 'center',
    alignItems: 'center',
    zIndex: 20,
  },
  loadingPill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(20, 22, 26, 0.78)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.16)',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 22,
  },
  loadingCard: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(20, 22, 26, 0.82)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.16)',
    paddingHorizontal: 20,
    paddingVertical: 14,
    borderRadius: 20,
    minWidth: 152,
    gap: 10,
  },
  loadingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  loadingText: { color: '#f5f5f7', fontSize: 13, lineHeight: 18, letterSpacing: 0.2 },
  retryPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: '#0A84FF',
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 15,
  },
  retryPillText: { color: '#FFF', fontSize: 12, lineHeight: 16 },
  
  skipSettingsOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 50,
  },
  skipSettingsKbd: {
    flex: 1,
  },
  skipSettingsScroll: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 16,
  },
  skipSettingsCard: {
    paddingHorizontal: 18,
    paddingVertical: 18,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 16 },
    shadowOpacity: 0.28,
    shadowRadius: 30,
  },
  skipHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 12,
    marginBottom: 14,
  },
  skipHeaderText: {
    flex: 1,
    gap: 3,
  },
  skipTitle: {
    fontSize: 17,
    lineHeight: 22,
  },
  skipSubtitle: {
    fontSize: 12,
    lineHeight: 16,
  },
  skipCloseBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    alignItems: 'center',
    justifyContent: 'center',
  },
  skipSection: {
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 12,
    gap: 10,
  },
  skipSectionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  skipSectionTitleCol: {
    flex: 1,
    gap: 2,
  },
  skipSectionTitle: {
    fontSize: 15,
    lineHeight: 20,
  },
  skipSectionHint: {
    fontSize: 11,
    lineHeight: 15,
  },
  skipInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  skipInputRowDisabled: {
    opacity: 0.42,
  },
  skipUnit: {
    fontSize: 13,
    lineHeight: 18,
    marginHorizontal: 8,
  },
  skipNoticePill: {
    marginTop: 10,
    backgroundColor: 'rgba(255, 159, 10, 0.14)',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  skipNoticeText: {
    color: '#FF9F0A',
    fontSize: 12,
    lineHeight: 16,
  },
  skipErrorPill: {
    marginTop: 10,
    backgroundColor: 'rgba(255, 69, 58, 0.14)',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 8,
  },
  skipErrorText: {
    color: '#FF453A',
    fontSize: 12,
    lineHeight: 16,
  },
  skipActionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    marginTop: 16,
  },
  skipCancelBtn: {
    flex: 1,
    height: 42,
    borderRadius: 21,
    alignItems: 'center',
    justifyContent: 'center',
  },
  skipSaveBtn: {
    flex: 1,
    height: 42,
    borderRadius: 21,
    alignItems: 'center',
    justifyContent: 'center',
  },
  skipActionLabel: {
    fontSize: 15,
    lineHeight: 20,
  },
  inputOverlay: { position: 'absolute', width: '100%', height: '100%', justifyContent: 'flex-end', zIndex: 999 },
  inputRow: { flexDirection: 'row', alignItems: 'center', padding: 8 },
  input: { flex: 1, height: 44, borderRadius: 22, paddingHorizontal: 16, fontSize: 16 },
  sendBtn: { marginLeft: 16, width: 44, height: 44, borderRadius: 22, backgroundColor: '#0A84FF', justifyContent: 'center', alignItems: 'center' },

  // ⏭️ 跳过片头 / 片尾按钮：磨砂胶囊风格，避开刘海屏边缘
  skipIntroBtn: {
    position: 'absolute',
    right: 20,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(20, 22, 26, 0.80)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.18)',
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 20,
    zIndex: 30,
  },
  skipOutroBtn: {
    position: 'absolute',
    right: 20,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(20, 22, 26, 0.80)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.18)',
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 20,
    zIndex: 30,
  },
  skipOutroText: { color: '#f5f5f7', fontSize: 13, lineHeight: 17, marginLeft: 6 },
  // ⏭️ 跳过片头/片尾设置面板的数字输入框
  skipInput: {
    flex: 1,
    height: 38,
    borderRadius: 12,
    paddingHorizontal: 10,
    fontSize: 15,
    textAlign: 'center',
    fontVariant: ['tabular-nums'],
  },
});
// --- END OF FILE src/app/cinema.tsx ---