// --- START OF FILE src/app/cinema.tsx ---
import type { VideoPlayer } from 'expo-video';
import type { PendingResumeTask } from '../context/BrowserSessionContext';
import type { EpisodeItem } from '../types/cinema';
import type { CinemaParams } from '../types/navigation';
import React, { useState, useEffect, useRef, useCallback } from 'react';
import { View, Text, StyleSheet, TouchableOpacity, Platform, useWindowDimensions, PanResponder, Animated, TextInput, KeyboardAvoidingView, Keyboard, TouchableWithoutFeedback, Dimensions, StatusBar, BackHandler, ActivityIndicator } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { Ionicons } from '@expo/vector-icons';
import * as Haptics from 'expo-haptics';
import * as Crypto from 'expo-crypto';
import { BlurView } from 'expo-blur';
import { useRouter, useLocalSearchParams, useNavigation } from 'expo-router';
import { VideoView } from 'expo-video';
// ⏳ useEvent：订阅 expo-video 播放器事件（用于读取 status 判断是否正在加载）
// 🐞 useEventListener：回调式订阅（playToEnd 无参数，useEvent 返回值恒为 undefined，无法用作触发信号）
import { useEvent, useEventListener } from 'expo';
import * as Brightness from 'expo-brightness';
import * as ScreenOrientation from 'expo-screen-orientation';
// 💡 屏幕常亮：播放中禁止息屏（expo-keep-awake 是 expo 自带模块，无需额外安装）
import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { useAppTheme } from '../context/ThemeContext';
import { useCinema } from '../hooks/useCinema';
import { useAuth } from '../hooks/useAuth';
import { useOwnerKey } from '../hooks/useOwnerKey';
import { useBrowserSession } from '../context/BrowserSessionContext';
import EpisodeDrawer from '../components/cinema/EpisodeDrawer';
import HiddenSnifferWebView from '../components/cinema/HiddenSnifferWebView';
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

const IS_ANDROID = Platform.OS === 'android';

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
type GestureHud = { type: 'brightness' | 'volume'; value: number };

let lastCinemaRoom: RememberedCinemaRoom = { ownerKey: null, roomId: null };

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
function setNativePlaybackRate(player: VideoPlayer, rate: number) {
  player.playbackRate = rate;
}

function enableNativePitchPreservation(player: VideoPlayer) {
  player.preservesPitch = true;
}

const DanmakuItem = React.memo<{ text: string; color: string; screenWidth: number }>(({ text, color, screenWidth }) => {
  const translateX = useRef(new Animated.Value(screenWidth)).current;
  const [top] = useState(() => Math.random() * (Dimensions.get('window').height * 0.15) + 10); 

  useEffect(() => {
    Animated.timing(translateX, { toValue: -screenWidth, duration: 6000 + Math.random() * 2000, useNativeDriver: true }).start();
  }, [screenWidth]);

  return (
    <Animated.View style={[{ position: 'absolute', top, transform: [{ translateX }] }]} pointerEvents="none">
      <Text style={[styles.danmakuText, { color, textShadowColor: 'rgba(0,0,0,0.85)', textShadowOffset: { width: 1, height: 1 }, textShadowRadius: 3 }]}>{text}</Text>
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
  
  const {
    player, partnerStatus, emitCommand, setIsMinimized, cinemaRoomId, setCinemaRoomId, danmakuList, emitDanmaku,
    loadUrl, currentUrl,
    // 🎚️ 拖动进度条开关（拖动期间屏蔽同步漂移检测）
    setScrubbing,
    // 📺 选集
    episodeList, currentEpisodeIndex, episodeSwitchRequest, requestEpisode, applyEpisodeList,
    episodeListRequest,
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

  const [isImmersive, setIsImmersive] = useState(false);

  // 🧰 全屏顶栏「更多工具」工具栏：点击 ⋯ 向左滑出，包含「返回浏览器」等换片入口
  const [toolbarVisible, setToolbarVisible] = useState(false);
  // 🧰 工具栏展开态镜像：供 showUI / hideUI 等非渲染路径同步读取，避免闭包过期
  const toolbarVisibleRef = useRef(false);
  const toolbarAnim = useRef(new Animated.Value(0)).current;

  // 📺 选集悬浮窗开关
  const [showEpisodeDrawer, setShowEpisodeDrawer] = useState(false);
  
  const [controlsVisible, setControlsVisible] = useState(true);
  const controlsVisibleRef = useRef(true); 
  const controlsOpacity = useRef(new Animated.Value(1)).current;
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  
  const [progress, setProgress] = useState(0);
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
  //    useEvent 会在 statusChange 事件到达时自动触发重渲染，无需轮询。
  const playerStatusEvent = useEvent(player, 'statusChange', { status: player?.status ?? 'idle' });
  const playerStatus = playerStatusEvent?.status ?? 'idle';
  // 🕒 延迟显示：短于 400ms 的加载（例如 2X 切换时的瞬时缓冲）不弹提示，
  //    否则提示会一闪而过，反而显得界面在抖动。
  //    实现上只用一个「已确认加载」的标记：定时器到点才置 true，
  //    状态离开 loading 时由 effect 的清理函数取消定时器，
  //    渲染时再用 playerStatus === 'loading' 兜底判断，
  //    这样 effect 体内不会同步 setState（避免级联渲染告警）。
  const [loadingConfirmed, setLoadingConfirmed] = useState(false);
  useEffect(() => {
    if (playerStatus !== 'loading') return undefined;
    const timer = setTimeout(() => setLoadingConfirmed(true), 400);
    return () => {
      clearTimeout(timer);
      setLoadingConfirmed(false);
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
  const showLoadingHint = playerStatus === 'loading' && (loadingConfirmed || forceLoadingHint);

  const [inputText, setInputText] = useState('');
  const [showInput, setShowInput] = useState(false);
  const [indicatorText, setIndicatorText] = useState('');

  // 💬 弹幕开关：默认开启（保持原有行为不变），关闭后不再渲染任何弹幕
  const [danmakuEnabled, setDanmakuEnabled] = useState(true);

  // 📺 自动连播开关：默认开启（保持原有行为不变）。
  //    关闭后片尾不再自动跳集，用户仍可用「下一集」按钮手动切换。
  const [autoNextEnabled, setAutoNextEnabled] = useState(true);
  const autoNextEnabledRef = useRef(true);

  // 🎚️ 音量/亮度手势的竖向反馈条：{ type: 'volume' | 'brightness', value: 0~1 }
  //    仅在手势进行中显示，松手/中断后置 null。纯展示层，不拦截手势。
  const [gestureHud, setGestureHud] = useState<GestureHud | null>(null);

  // 🧰 底栏「更多」菜单：把弹幕输入 / 2X / 选集 / 弹幕开关收进一个弹出层，
  //    解决底栏图标过多过杂的问题。纯 UI 状态，不改变任何功能逻辑。
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  // 菜单展开态镜像：供 showUI 等非渲染路径同步读取，避免闭包过期
  const moreMenuVisibleRef = useRef(false);
  useEffect(() => { moreMenuVisibleRef.current = showMoreMenu; }, [showMoreMenu]);

  // ⏩ 2X 锁定状态：点按锁定 2 倍速，再点取消（长按仍为临时快进）
  const [speedLocked, setSpeedLocked] = useState(false);
  const speedLockedRef = useRef(false);
  // 长按判定：按住超过该时长视为「长按快进」，否则视为「点按锁定」
  const speedPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const speedLongPressRef = useRef(false);

  const initialVolume = useRef(0.5);
  const initialBrightness = useRef(0.5);
  const initialTime = useRef(0);
  const initialTrackX = useRef(0);
  const trackWidthRef = useRef(1);
  const isScrubbing = useRef(false);
  const wasPlayingRef = useRef(false);
  const lastTapTime = useRef(0);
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
      setActiveRoomId(null);
      setRoomBinding((previous) => resolveOwnedCinemaRoomBinding({
        roomBinding: previous,
        currentOwnerKey,
        newUuid: () => Crypto.randomUUID(),
      }));
      return;
    }
    // 只允许此路由最初所属身份消费既有邀请参数；换账号后旧 params
    // 不再自动被重用。如 B 收到新邀请，应通过新导航进入房间。
    const targetRoom = initialRouteOwnerKeyRef.current === currentOwnerKey && routeRoomId
      ? routeRoomId
      : roomId;
    lastCinemaRoom = { ownerKey: currentOwnerKey, roomId: targetRoom };
    if (targetRoom !== cinemaRoomId) setCinemaRoomId(targetRoom);
    setActiveRoomId(targetRoom);
    (async () => { await Brightness.requestPermissionsAsync(); })();
  }, [routeRoomId, roomId, cinemaRoomId, setCinemaRoomId, currentOwnerKey]);

  useEffect(() => {
    if (isImmersive) {
      ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.LANDSCAPE);
      if (IS_ANDROID) StatusBar.setHidden(true, 'fade');
    }
    // 🍎 修复：仅在组件卸载时才重置方向，避免 isImmersive 变化导致的频繁翻转闪烁
    return () => {
      ScreenOrientation.lockAsync(ScreenOrientation.OrientationLock.PORTRAIT_UP);
      if (IS_ANDROID) StatusBar.setHidden(false, 'fade');
    };
  }, [isImmersive]);

  // 📱 返回拦截（分层返回）—— 安卓返回键/全面屏左右滑动 + iOS 原生右滑手势 统一语义：
  //    旧行为：全屏时直接 pop 掉 /cinema 路由 → 回到 /browser 里第一集的 /play/ 页面，
  //            用户看到「退到第一集的导航界面」，且播放器被销毁。
  //    新行为（与页面内返回按钮语义一致）：
  //      1) 全屏播放中 → 只退出全屏（回到 2 级放映厅，不离开影院）
  //      2) 选集抽屉打开 → 只关闭抽屉
  //      3) 非全屏 → 最小化到悬浮窗，并真正退出影院路由（回到大厅/上一页）
  //    用 ref 读取最新状态，避免 effect 因状态变化反复解绑/重绑导致连按漏手势。
  const backStateRef = useRef({ isImmersive: false, showEpisodeDrawer: false });
  useEffect(() => {
    backStateRef.current = { isImmersive, showEpisodeDrawer };
  }, [isImmersive, showEpisodeDrawer]);

  // 分层返回的统一处理：返回 true 表示「已消费，不离开影院路由」
  const handleLayeredBack = useCallback(() => {
    const { isImmersive: immersive, showEpisodeDrawer: drawerOpen } = backStateRef.current;
    if (immersive) {
      // 全屏 → 退出全屏，停留在 2 级放映厅
      setIsImmersive(false);
      return true;
    }
    if (drawerOpen) {
      // 关闭抽屉并恢复播放条（直接操作状态，避免前向引用 showUI）
      setShowEpisodeDrawer(false);
      setControlsVisible(true);
      controlsVisibleRef.current = true;
      Animated.timing(controlsOpacity, { toValue: 1, duration: 200, useNativeDriver: true }).start();
      return true;
    }
    // 非全屏 → 最小化到悬浮窗（保留播放进度），并真正退出影院路由回到大厅
    setIsMinimized(true);
    router.back();
    return true;
  }, [setIsMinimized, controlsOpacity, router]);

  // 🧰 工具栏展开 / 收起（向左滑出动画）
  const handleToggleToolbar = useCallback(() => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setToolbarVisible((prev) => {
      const next = !prev;
      toolbarVisibleRef.current = next;
      Animated.timing(toolbarAnim, {
        toValue: next ? 1 : 0,
        duration: 180,
        useNativeDriver: true,
      }).start();
      // 🧰 展开时暂停自动隐藏（showUI 会跳过计时）；收起后恢复 5 秒自动隐藏
      if (hideTimer.current) clearTimeout(hideTimer.current);
      if (!next) hideTimer.current = setTimeout(hideUI, 5000);
      return next;
    });
  }, [toolbarAnim]);

  // 🌐 全屏顶栏「快速返回浏览器」：换片专用，与「退出」语义区分
  //    1) 最小化到悬浮窗 → 当前视频继续播放，进度不丢
  //    2) 退出全屏 → 恢复竖屏与状态栏
  //    3) 回到浏览器：影院是从浏览器 router.replace('/cinema') 进来的，
  //       栈里影院已替换掉浏览器，router.back() 会直接回到空间页（用户反馈的「回首页」）。
  //       因此这里用 replace 回到浏览器，保证一定落在浏览器页。
  //    ⚠️ 不调用 closePlayer，避免播放进度丢失
  const handleQuickBackToBrowser = useCallback(() => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    setToolbarVisible(false);
    toolbarVisibleRef.current = false;
    toolbarAnim.setValue(0);
    setIsMinimized(true);
    setIsImmersive(false);
    // 🐞 修复「点浏览器后回到空间首页，而不是浏览器页」：
    //    影院是从浏览器 router.replace('/cinema') 进来的，栈里浏览器已被替换掉，
    //    此时栈为 (tabs) → /cinema。canGoBack() 因下面还有 (tabs) 而返回 true，
    //    于是 router.back() 回到了空间页 —— 这正是用户看到的「只能回到空间首页」。
    //    改用 dismissTo('/browser')：栈中存在 /browser 时回退复用（保留网页状态），
    //    不存在时自动 replace 到 /browser，两种情况都保证落在浏览器页。
    //    极端情况下（dismissTo 不可用）兜底 replace，绝不 back() 到空间页。
    try {
      router.dismissTo('/browser');
    } catch {
      router.replace('/browser');
    }
  }, [setIsMinimized, router, toolbarAnim]);

  // 🤖 安卓：系统返回键 / 全面屏左右滑动返回手势
  useEffect(() => {
    if (Platform.OS !== 'android') return undefined;
    const subscription = BackHandler.addEventListener('hardwareBackPress', handleLayeredBack);
    return () => subscription.remove();
  }, [handleLayeredBack]);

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
      const { isImmersive: immersive, showEpisodeDrawer: drawerOpen } = backStateRef.current;
      if (immersive || drawerOpen) {
        // 全屏 / 抽屉打开：禁止离开影院路由，改为执行分层返回
        // （全屏 → 退出全屏；抽屉 → 关闭抽屉），手势自动回弹
        e.preventDefault();
        handleLayeredBack();
        return;
      }
      // 非全屏：放行离开影院，但必须先标记最小化，让悬浮窗在离开后出现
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
  useEffect(() => {
    let interval: ReturnType<typeof setInterval> | undefined;
    if (player) {
      // 立即同步一次（不等 500ms），避免重新挂载后出现「进度条空一帧」
      const syncOnce = () => {
        if (isScrubbing.current || gestureLock.current !== 'none') return;
        const cur = player.currentTime || 0;
        const dur = player.duration || 1;
        setCurrentTime(cur);
        setDuration(dur); durationRef.current = dur;
        setProgress(cur / dur); progressRef.current = cur / dur;
        setIsPlaying(player.playing);
      };
      syncOnce();
      interval = setInterval(() => {
        if (!isScrubbing.current && gestureLock.current === 'none') {
          const cur = player.currentTime || 0;
          const dur = player.duration || 1;
          setCurrentTime(cur);
          setDuration(dur); durationRef.current = dur;
          setProgress(cur / dur); progressRef.current = cur / dur;
          setIsPlaying(player.playing);

          // 📊 缓存进度：复用同一个 500ms 轮询，不新增定时器。
          //    -1（无媒体）/ 0（当前点未缓存）统一归一化为 0 → 不画缓存条。
          //    变化不足 0.5s 时不 setState，避免无谓重渲染。
          //    ⚠️ 拖动期间（isScrubbing）整个分支被跳过，缓存条不会跟着手指乱跳。
          let buf = 0;
          try {
            const raw = player.bufferedPosition;
            if (typeof raw === 'number' && isFinite(raw) && raw > 0) {
              buf = Math.min(raw, dur);
            }
          } catch {
            buf = 0;
          }
          if (Math.abs(buf - bufferedRef.current) > 0.5 || (buf === 0 && bufferedRef.current !== 0)) {
            bufferedRef.current = buf;
            setBufferedTime(buf);
          }
        }
      }, 500);
    }
    return () => clearInterval(interval);
  }, [player]);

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

  // ⏭️ Sync Cinema V1.1：自定义跳过片头 / 片尾
  //    · 设置按 owner（user.id）+ 剧集标识（showKey）隔离持久化；
  //    · showKey 由播放页 URL 的剧集三元组（vodId + sourceId）推导，同剧所有集共享；
  //    · 无法确定剧集（showKey 为 null）时安全降级：不持久化、不自动跳过。
  const { getShowSettings, saveShowSettings } = useSkipIntroOutro(user?.id ?? null, authEpoch);
  const currentShowKey = buildShowKey(episodePageUrl || '');
  const skipSettings = getShowSettings(currentShowKey);
  // 🧠 片头按钮：记录本次加载是否已点击过「跳过片头」，避免重复触发
  const introClickedTokenRef = useRef<string | null>(null);
  // 🧠 片尾按钮：记录本次加载是否已点击过「跳过片尾」，避免重复触发
  const outroClickedTokenRef = useRef<string | null>(null);
  // 🧠 双人同步模式判定：partnerStatus 含「对方」表示房间内有另一人
  const syncActive = typeof partnerStatus === 'string' && partnerStatus.includes('对方');
  // 🧠 片头按钮可见性（由 500ms 轮询驱动 currentTime/duration 变化后重算）
  const [introButtonVisible, setIntroButtonVisible] = useState(false);
  // 🧠 片尾按钮可见性（由 500ms 轮询驱动 currentTime/duration 变化后重算）
  const [outroButtonVisible, setOutroButtonVisible] = useState(false);
  // 🧠 设置面板开关（在「更多」菜单中打开）
  const [showSkipSettings, setShowSkipSettings] = useState(false);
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

  // ⏭️ 片头按钮可见性（Sync Cinema V1.2：片头改为手动跳过）
  //    与片尾按钮完全对称：只决定「是否展示按钮」，绝不自动 seek。
  //    用户点击后由 handleSkipIntro 执行一次 seek 到 introSeconds。
  //    · 切集：currentUrl 变化 → 已点击 token 失效 → 按新集实际进度重新评估；
  //    · 已越过片头区间 → 自动隐藏；
  //    · 历史续播位置由续播 effect 单独处理，本按钮不影响历史播放位置。
  useEffect(() => {
    const decision = decideIntroButton({
      settings: skipSettings,
      currentTime,
      duration,
    });
    // 已点击过本集片头 → 不再展示（避免重复触发）
    const clicked = introClickedTokenRef.current === currentUrl;
    setIntroButtonVisible(decision.visible && !clicked);
  }, [skipSettings, currentTime, duration, currentUrl]);

  // ⏭️ 片尾按钮可见性（Sync Cinema V1.1）
  //    由 currentTime / duration 变化驱动重算。只决定「是否展示按钮」，
  //    绝不自动跳集 —— 点击行为由 handleSkipOutro 走「结束本集」流程。
  useEffect(() => {
    const decision = decideOutroButton({
      settings: skipSettings,
      currentTime,
      duration,
    });
    // 已点击过本集片尾 → 不再展示（避免重复触发）
    const clicked = outroClickedTokenRef.current === currentUrl;
    setOutroButtonVisible(decision.visible && !clicked);
  }, [skipSettings, currentTime, duration, currentUrl]);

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

  // 📺 播放结束自动下一集：
  //    - 用 useEventListener 回调式订阅 expo-video 的 playToEnd（播放到片尾时触发一次）
  //      🐞 不能用 useEvent：playToEnd 事件没有参数，useEvent 的返回值恒为 undefined，
  //         写成 `if (!playToEndEvent) return` 会导致 effect 永远提前返回 → 自动连播完全失效。
  //    - 仅在「有下一集」时自动切换；最后一集播完保持原样（停在片尾），不弹任何东西
  //    - 切换走已有的 playNextEpisode → requestEpisode → 隐藏 WebView 重新嗅探，
  //      不新增任何播放/同步逻辑，避免与现有同步机制冲突
  //    - 用 ref 做一次性防抖：playToEnd 在个别机型上可能连发，避免连续跳两集
  const autoNextGuardRef = useRef(false);
  // 回调里读取最新的选集状态，避免闭包过期（useEventListener 内部已用 ref 保存最新回调）
  const autoNextStateRef = useRef({ index: -1, total: 0 });
  useEffect(() => {
    autoNextStateRef.current = { index: currentEpisodeIndex, total: episodeList.length };
  }, [currentEpisodeIndex, episodeList.length]);

  useEventListener(player, 'playToEnd', () => {
    // 🎬 视频观看历史（V1）：播放结束 → 立即写入「已完成」状态
    //    （无论是否自动连播，当前这一集都应标记为看完）
    try { markCompleted(); } catch {}
    if (autoNextGuardRef.current) return;
    // 📺 自动连播开关关闭时，片尾不做任何动作（用户可手动点「下一集」）
    if (!autoNextEnabledRef.current) return;
    const { index, total } = autoNextStateRef.current;
    // 边界判断：只有确实存在下一集才自动切换
    if (index < 0 || index >= total - 1) return;
    autoNextGuardRef.current = true;
    // 🎯 切集前先落盘旧集最后一次有效进度（切集后进入暂停态，不再采样旧集）
    flushBeforeSwitch();
    playNextEpisode();
    // 800ms 后解锁：足够覆盖一次切集请求，又不会长期锁死后续的片尾事件
    setTimeout(() => { autoNextGuardRef.current = false; }, 800);
  });

  const showUI = () => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    setControlsVisible(true); controlsVisibleRef.current = true;
    Animated.timing(controlsOpacity, { toValue: 1, duration: 200, useNativeDriver: true }).start();
    // 🧰 工具栏展开时不启动自动隐藏：用户正在挑选「同步 / 浏览器」按钮，
    //    5 秒后突然整层消失会打断操作。收起工具栏后由 handleToggleToolbar 重新计时。
    if (toolbarVisibleRef.current) return;
    // 🧰 「更多」菜单展开时同样不自动隐藏，否则菜单会跟着底栏一起消失
    if (moreMenuVisibleRef.current) return;
    hideTimer.current = setTimeout(hideUI, 5000);
  };

  const hideUI = () => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    // 🧰 隐藏控制层时同步收起工具栏，避免工具栏残留在画面上
    setToolbarVisible(false);
    toolbarVisibleRef.current = false;
    toolbarAnim.setValue(0);
    // 🧰 同时收起「更多」菜单，避免菜单悬空在无底栏的画面上
    setShowMoreMenu(false);
    Animated.timing(controlsOpacity, { toValue: 0, duration: 300, useNativeDriver: true }).start(() => {
      setControlsVisible(false); controlsVisibleRef.current = false;
    });
  };

  const handleTogglePlay = () => {
    if (!player) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    // 🐞 用户手动暂停/播放时，取消 seek 后的兜底重试，
    //    否则「拖完立刻点暂停」会在 800ms 后被强行恢复播放。
    if (resumeRetryTimer.current) { clearTimeout(resumeRetryTimer.current); resumeRetryTimer.current = null; }
    wasPlayingRef.current = !isPlaying;
    if (isPlaying) {
      player.pause(); setIsPlaying(false); emitCommand('PAUSE', player.currentTime);
    } else {
      player.play(); setIsPlaying(true); emitCommand('PLAY', player.currentTime);
    }
    showUI();
  };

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
      player.currentTime = target;
      // 同步模式：广播 SEEK，让对端跳到相同位置（与现有同步控制权限一致）
      if (syncActive) emitCommand('SEEK', target);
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
  const handleSkipOutro = () => {
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    // 标记本集片尾已点击（隐藏按钮，避免重复触发）
    outroClickedTokenRef.current = currentUrl;
    setOutroButtonVisible(false);
    // 标记本集已完成（复用现有安全完成流程）
    try { markCompleted(); } catch {}
    // 有下一集 → 走现有切集路径（与自动连播一致，内部已做边界判断与同步广播）
    const { index, total } = autoNextStateRef.current;
    if (index >= 0 && index < total - 1) {
      // 🎯 切集前先落盘旧集最后一次有效进度（切集后进入暂停态，不再采样旧集）
      flushBeforeSwitch();
      playNextEpisode();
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
  //    · 自由输入分钟 + 秒，经 parseDurationInput 校验换算；
  //    · 任一非法 → 显示错误、不保存；
  //    · 无法确定剧集（showKey 为 null）→ 提示无法保存（安全降级）。
  const handleSaveSkipSettings = () => {
    if (!currentShowKey) {
      setSkipInputError('无法识别当前剧集，设置无法保存');
      return;
    }
    const introParsed = parseDurationInput(introMinInput, introSecInput);
    if (!introParsed.ok) {
      setSkipInputError('片头时长输入无效（秒需小于 60，且不能为负）');
      return;
    }
    const outroParsed = parseDurationInput(outroMinInput, outroSecInput);
    if (!outroParsed.ok) {
      setSkipInputError('片尾时长输入无效（秒需小于 60，且不能为负）');
      return;
    }
    if (introEnabledInput && introParsed.totalSeconds <= 0) {
      setSkipInputError('启用片头跳过时，时长必须大于 0');
      return;
    }
    if (outroEnabledInput && outroParsed.totalSeconds <= 0) {
      setSkipInputError('启用片尾跳过时，时长必须大于 0');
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
  };

  // ⏩ 统一设置播放速率（幂等，且绝不触发多余的原生写入）
  //
  //    🐞 修复「点按 2X / 长按 2X / 结束 2X 时画面停顿一下」：
  //    根因在 expo-video 原生实现里 ——
  //      · iOS  VideoPlayer.swift 的 `playbackRate.didSet` 会【无条件】执行
  //        `ref.rate = playbackRate`，即使新旧值相同。写 rate 会让 AVPlayer 的
  //        timeControlStatus 短暂进入 .waitingToPlayAtSpecifiedRate，
  //        VideoPlayerObserver 随即把 status 置为 .loading → 画面卡一帧到几百毫秒。
  //      · Android VideoModule.kt 的 playbackRate setter 每次都新建
  //        PlaybackParameters 并赋给 ExoPlayer，会重建音频 SonicAudioProcessor
  //        并重新评估缓冲 → 短暂 STATE_BUFFERING。
  //      · iOS `preservesPitch.didSet` 会重设 audioTimePitchAlgorithm
  //        (.spectral ↔ .varispeed)，这是更重的音频管线重建。
  //    因此这里做三件事：
  //      1) 速率相同 → 直接 return，一次原生写入都不发（旧实现已做，保留）。
  //      2) preservesPitch 只在【确实为 false】时才写，且只写一次（用 ref 记住），
  //         避免每次切速率都重建音频管线。
  //      3) 不再在改速率后调用 play() —— 播放中改速率本来就会继续播；
  //         暂停态改速率也不需要自动起播（由调用方显式决定），
  //         避免「改速率 + play()」两次原生调用叠加造成二次卡顿。
  //
  //    🐞 第二版修复「点按 2X 时【按下】和【松手】各卡顿一次」：
  //    按下卡顿来自 onResponderGrant 里的 Haptics.impactAsync(Heavy)。
  //    iOS 上 Heavy 触感会触发 CoreHaptics 引擎启动（首次约 30~80ms），
  //    且与 AVPlayer 的音频会话争抢，表现为按下瞬间画面顿一下。
  //    松手卡顿来自松手时连续三次原生调用：setSpeedLocked(重渲染) +
  //    playbackRate 写入 + Haptics(Light)。这里把触感降级为 Selection
  //    （最轻、无引擎启动开销），并把速率写入延后到下一帧，
  //    让「按钮高亮」先渲染完成，避免同一帧内 JS 渲染与原生写速率叠加。
  const pitchFixedRef = useRef(false);
  const applyPlaybackRate = useCallback((rate: number) => {
    if (!player) return;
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
    if (player.playbackRate === rate) return;
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => applyPlaybackRate(rate));
    } else {
      setTimeout(() => applyPlaybackRate(rate), 16);
    }
  }, [player, applyPlaybackRate]);

  const formatTime = (sec: number) => {
  // 🍎 如果是直播流（无穷大或无效），直接显示 LIVE！
  if (!isFinite(sec) || sec <= 0) return 'LIVE'; 
  
  const m = Math.floor(sec / 60).toString().padStart(2, '0');
  const s = Math.floor(sec % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
};

  // 🎚️ 进度条拖动（方案 A：拖动期间只更新 UI，松手才真正 seek 一次）
  //    旧实现每 150ms 写一次 player.currentTime，对 HLS 而言每次都是一次完整的
  //    网络 seek（重新拉取 ts 分片 + 解析），拖动 3 秒会产生约 20 次 seek 请求，
  //    播放器永远追不上 → 表现为「拖动后加载极慢 / 转圈」。
  //    新实现：拖动中只改本地进度状态（画面停在拖动前的帧），松手时一次性 seek，
  //    网络 seek 次数从 ~20 次降到 1 次。
  const seekPanResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onPanResponderGrant: () => {
        if (!player) return;
        if (hideTimer.current) clearTimeout(hideTimer.current);
        gestureLock.current = 'horizontal';
        isScrubbing.current = true;
        // 🎚️ 通知同步层：拖动期间屏蔽漂移检测，避免把用户 seek 误判为播放漂移
        setScrubbing(true);
        // 🐞 必须读 player.playing 实时值，不能读 isPlaying state：
        //    拖动期间 500ms 轮询被 isScrubbing 跳过，state 可能已过期（例如刚被同步层
        //    暂停/恢复过），导致松手后误判为「本来就没在播」→ 大跨度拖动后停在暂停态。
        wasPlayingRef.current = player.playing;
        initialTrackX.current = progressRef.current * trackWidthRef.current;
        // 拖动期间暂停，释放解码器，避免「边播边 seek」双重负载
        if (player.playing) player.pause();
      },
      onPanResponderMove: (evt, gestureState) => {
        if (!player) return;
        let p = (initialTrackX.current + gestureState.dx) / trackWidthRef.current;
        p = Math.max(0, Math.min(1, p));
        progressRef.current = p; setProgress(p);
        // 仅更新 UI 时间显示，绝不写 player.currentTime
        setCurrentTime(p * durationRef.current);
      },
      onPanResponderRelease: () => {
        if (!player) return;
        gestureLock.current = 'none';
        isScrubbing.current = false;
        
        const newTime = progressRef.current * durationRef.current;
        // 📊 缓存判定：目标点落在缓存区外 → 必然要拉流，立即弹「正在加载中」；
        //    落在缓存区内 → 大概率很快，不强制弹（仍走 400ms 延迟兜底）。
        //    注意 bufferedRef 在拖动期间不刷新，这里读到的是「按下前」的缓存位置，
        //    正是我们需要的基准（拖动本身不会改变缓存）。
        const isBuffered = bufferedRef.current > 0 && newTime <= bufferedRef.current + 0.5;
        if (!isBuffered) setForceLoadingHint(true);
        // 全程唯一一次真实 seek
        player.currentTime = newTime;
        emitCommand('FORCE_SYNC', newTime);
        
        // 🐞 松手后恢复播放：大跨度 seek（跨很多分钟）时 HLS 需要重新拉取分片，
        //    紧跟 seek 同步调用 play() 会被原生侧丢弃（player 仍在 buffering），
        //    表现为「拖远了就停在暂停态」。这里改为「立即 play + 800ms 兜底重试」，
        //    重试时若用户已手动暂停（wasPlayingRef 被置 false）则不再强行播放。
        if (wasPlayingRef.current) {
          player.play(); setIsPlaying(true); emitCommand('PLAY', newTime);
          if (resumeRetryTimer.current) clearTimeout(resumeRetryTimer.current);
          resumeRetryTimer.current = setTimeout(() => {
            if (!player) return;
            if (!wasPlayingRef.current) return;
            if (!player.playing) {
              player.play(); setIsPlaying(true);
            }
          }, 800);
        }
        // 🎚️ 解除拖动标记：放在 seek 之后，让轮询以新位置为基准重新计算漂移
        setScrubbing(false);
        showUI();
      },
      // 🛡️ 手势被系统中断（来电 / 下拉通知 / 切后台）：必须兜底恢复播放，
      //    否则 player 会一直停在 Grant 里 pause() 的暂停状态。
      onPanResponderTerminate: () => {
        gestureLock.current = 'none';
        isScrubbing.current = false;
        if (player && wasPlayingRef.current && !player.playing) {
          player.play();
          setIsPlaying(true);
        }
        // 🛡️ 无条件兜底解除拖动标记
        setScrubbing(false);
      },
      // 🛡️ 手势被其他组件抢走（如父级 ScrollView）：同样需要兜底
      onPanResponderTerminationRequest: () => true
    })
  ).current;

  const screenPanResponder = useRef(
    PanResponder.create({
      onStartShouldSetPanResponder: () => true,
      onPanResponderGrant: (evt) => {
        if (!player) return;
        if (hideTimer.current) clearTimeout(hideTimer.current);
        gestureLock.current = 'none';
        initialTime.current = player.currentTime;
        initialVolume.current = player.volume;
        // 🔊 手势开始时同步基准值，避免首次节流判定误跳过
        lastVolumeValue.current = player.volume;
        lastVolumeTime.current = 0;
        try { Brightness.getBrightnessAsync().then(b => initialBrightness.current = b); } catch {}
      },
      onPanResponderMove: (evt, gestureState) => {
        if (!player) return;
        const { dx, dy, x0 } = gestureState;
        const w = Dimensions.get('window').width;
        const h = Dimensions.get('window').height;

        if (gestureLock.current === 'none') {
          if (Math.abs(dx) > 30 || Math.abs(dy) > 30) {
            if (Math.abs(dx) > Math.abs(dy)) {
              gestureLock.current = 'horizontal';
              // 🐞 与进度条拖动一致：读 player.playing 实时值，避免 state 过期导致松手不恢复播放
              wasPlayingRef.current = player.playing;
              // 🎚️ 进入横向快进：通知同步层屏蔽漂移检测
              setScrubbing(true);
            } else {
              gestureLock.current = x0 < w / 2 ? 'brightness' : 'volume';
            }
          } else { return; }
        }

        if (gestureLock.current === 'horizontal') {
          const deltaSec = (dx / w) * 180;
          const newTime = Math.max(0, Math.min(initialTime.current + deltaSec, durationRef.current));
          setCurrentTime(newTime);
          progressRef.current = newTime / durationRef.current; setProgress(progressRef.current);
          setIndicatorText(`${deltaSec > 0 ? '快进' : '快退'}至 ${formatTime(newTime)}`);
          // 🎚️ 方案 A：滑动过程中只更新 UI 与指示器，不写 player.currentTime。
          //    真正的 seek 统一在 onPanResponderRelease 的 horizontal 分支执行一次，
          //    避免 HLS 在滑动期间被反复打断导致加载极慢。

        } else if (gestureLock.current === 'brightness') {
          const delta = -(dy / h) * 1.5;
          let newB = Math.max(0, Math.min(1, initialBrightness.current + delta));
          // 🎚️ 竖向反馈条已包含图标 + 百分比，屏幕中间的指示块不再重复显示
          setGestureHud({ type: 'brightness', value: newB });

          // 🍎 核心修复：对系统硬件 API 增加 150ms 节流阀，解除 Bridge 大塞车
          const now = Date.now();
          if (now - lastBrightnessTime.current > 150) {
            Brightness.setSystemBrightnessAsync(newB).catch(()=>{});
            lastBrightnessTime.current = now;
          }

        } else if (gestureLock.current === 'volume') {
          const delta = -(dy / h) * 1.5;
          let newV = Math.max(0, Math.min(1, initialVolume.current + delta));
          // 🎚️ 竖向反馈条已包含图标 + 百分比，屏幕中间的指示块不再重复显示
          setGestureHud({ type: 'volume', value: newV });

          // 🍎 与亮度分支一致：150ms 节流 + 1% 量化去重
          //    每帧直接写 player.volume 会让原生音频管线反复重建 → 断续 / 破音
          const now = Date.now();
          if (now - lastVolumeTime.current > 150) {
            const quantized = Math.round(newV * 100) / 100;
            if (quantized !== lastVolumeValue.current) {
              player.volume = quantized;
              lastVolumeValue.current = quantized;
            }
            lastVolumeTime.current = now;
          }
        }
      },
      onPanResponderRelease: (evt, gestureState) => {
        if (!player) return;
        setIndicatorText('');
        // 🎚️ 手势结束：收起竖向反馈条（无论哪个分支都必须收起）
        setGestureHud(null);

        // 🔊 松手补写最终音量：节流窗口可能吞掉最后一帧，保证音量与指示器一致
        if (gestureLock.current === 'volume') {
          const finalV = Math.round(Math.max(0, Math.min(1, player.volume)) * 100) / 100;
          if (finalV !== lastVolumeValue.current) {
            player.volume = finalV;
            lastVolumeValue.current = finalV;
          }
        }

        if (gestureLock.current === 'none') {
          if (Math.abs(gestureState.dx) < 30 && Math.abs(gestureState.dy) < 30) {
            const now = Date.now();
            if (now - lastTapTime.current < 300) { handleTogglePlay(); lastTapTime.current = 0; } 
            else { controlsVisibleRef.current ? hideUI() : showUI(); lastTapTime.current = now; }
          }
        } else if (gestureLock.current === 'horizontal') {
          // 🎚️ 方案 A：滑动全程唯一一次真实 seek
          const targetTime = progressRef.current * durationRef.current;
          // 📊 与进度条拖动一致：目标落在缓存区外 → 立即弹「正在加载中」
          const isBuffered = bufferedRef.current > 0 && targetTime <= bufferedRef.current + 0.5;
          if (!isBuffered) setForceLoadingHint(true);
          player.currentTime = targetTime;
          emitCommand('FORCE_SYNC', targetTime);
          Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
          if (wasPlayingRef.current) {
            player.play(); setIsPlaying(true); emitCommand('PLAY', targetTime);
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
          showUI();
        }
        gestureLock.current = 'none';
        // 🛡️ 无条件兜底：任何分支结束都必须解除拖动标记，
        //    否则 isScrubbingRef 卡在 true 会让同步漂移检测永久失效。
        setScrubbing(false);
      },
      // 🛡️ 手势被系统中断：兜底恢复播放并解除拖动标记
      onPanResponderTerminate: () => {
        if (gestureLock.current === 'horizontal') {
          if (player && wasPlayingRef.current && !player.playing) {
            player.play();
            setIsPlaying(true);
          }
        }
        gestureLock.current = 'none';
        setIndicatorText('');
        // 🎚️ 手势中断：同样收起竖向反馈条
        setGestureHud(null);
        // 🛡️ 无条件兜底解除拖动标记
        setScrubbing(false);
      }
    })
  ).current;

  const handleSendDanmaku = () => {
    if (!inputText.trim()) { setShowInput(false); return; }
    emitDanmaku(inputText.trim(), '#0A84FF');
    setInputText(''); setShowInput(false); Keyboard.dismiss(); showUI();
  };

  // ============================================================
  // 📺 隐藏 WebView 嗅探：两种模式
  //    'list'  → 只抓选集列表（投屏后首次进入，不切集、不改播放）
  //    'switch'→ 抓列表 + 嗅探该集 m3u8 并切集播放
  // ============================================================
  const [snifferUrl, setSnifferUrl] = useState<string | null>(null);
  const snifferUrlRef = useRef<string | null>(null);
  const snifferModeRef = useRef<'switch' | 'list'>('switch');
  // 🐞 用 state 传递 mode 给 HiddenSnifferWebView：
  //    ref 变化不触发重渲染，渲染期读 ref.current 既有时序风险也会触发 lint 告警。
  //    与 snifferUrl 同步 setState，保证 WebView 挂载时拿到的 mode 一定正确。
  const [snifferMode, setSnifferMode] = useState<'switch' | 'list'>('switch');

  // 监听切集请求 → 启动隐藏 WebView 嗅探新集（切集模式）
  //    🐞 修复「关闭影院后重新进入，约 10 秒后自动嗅探并播放上一次的视频」：
  //       请求来自全局 CinemaProvider，影院页卸载不会清空它。若上次在抓取完成前
  //       就关闭了影院，残留请求会在下次挂载时被重新消费 → 重新挂载隐藏 WebView
  //       → 15 秒兜底嗅探命中旧 m3u8 → 自动播放旧视频。
  //       这里加两道闸：① 无当前播放源（currentUrl 为空）时一律忽略；
  //                    ② 用 nonce 记录已消费的请求，同一请求绝不重复消费。
  const consumedSwitchNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!episodeSwitchRequest || !episodeSwitchRequest.url) return;
    // ① 没有正在播放的视频 → 说明影院已被关闭，残留请求必须丢弃
    if (!currentUrl) return;
    // ② 同一 nonce 只消费一次（防止重渲染 / 重新挂载重复触发）
    if (consumedSwitchNonceRef.current === episodeSwitchRequest.nonce) return;
    consumedSwitchNonceRef.current = episodeSwitchRequest.nonce;
    snifferModeRef.current = 'switch';
    setSnifferMode('switch');
    snifferUrlRef.current = episodeSwitchRequest.url;
    setSnifferUrl(episodeSwitchRequest.url);
    // 切集后重置 2X 锁定，避免新集仍以 2 倍速播放
    speedLockedRef.current = false;
    setSpeedLocked(false);
    // 同时把播放速率复位（新源默认 1.0x），避免继承上一集的 2x
    if (player && player.playbackRate !== 1.0) setNativePlaybackRate(player, 1.0);
  }, [episodeSwitchRequest, player, currentUrl]);

  // 监听首次抓取请求 → 只抓选集列表（列表模式，不切集）
  //    🐞 同上：无播放源时忽略 + nonce 去重，避免残留请求在重新进入影院时复活
  const consumedListNonceRef = useRef<number | null>(null);
  useEffect(() => {
    if (!episodeListRequest || !episodeListRequest.url) return;
    if (!currentUrl) return;
    if (consumedListNonceRef.current === episodeListRequest.nonce) return;
    consumedListNonceRef.current = episodeListRequest.nonce;
    snifferModeRef.current = 'list';
    setSnifferMode('list');
    snifferUrlRef.current = episodeListRequest.url;
    setSnifferUrl(episodeListRequest.url);
  }, [episodeListRequest, currentUrl]);

  // 嗅探到 m3u8 → 直接播放（走 loadUrl，保持同步广播）
  //    ⚠️ 列表模式下忽略 m3u8，避免首次进入时误切集
  //    🎬 视频观看历史（V1）Case B：若存在待续播任务，必须先确认「同一媒体身份」
  //       才播放并 seek；身份不匹配则丢弃该待续播任务（绝不把第 8 集进度套到第 9 集）。
  const handleSnifferMediaFound = useCallback(
    (m3u8Url: string) => {
      if (!m3u8Url) return;
      if (snifferModeRef.current !== 'switch') return;
      const pending = pendingResumeRef.current;
      if (pending) {
        // 用「新嗅探到的片源 + 当前播放页」构造 found，做身份校验
        //    🛡️ P0-3：必须带上 episode 三元组，使 mediaKey 走 `ep:site:vod:src:ep`
        //       分支，才能与历史记录的 mediaKey 精确对齐
        //       （避免同站不同集 / 跨站同集号碰撞）。
        //    🐞 最终收口（媒体身份语义统一）：
        //       仅靠 mediaKey 时，若播放页 URL 不含 /play/x-y-z.html（例如站点改版、
        //       或嗅探页是 iframe 内页），mediaKey 退化为 m:<直链>，与历史记录的
        //       ep: 身份永不相等 → 换 CDN 后无法续播。现在额外提供 recordKey
        //       （与 CDN 无关的「哪一集」身份），由 isPendingResumeMatch 三层判定。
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
          // ✅ 身份匹配：播放新片源，保留 pendingResume 交给 Case A 续播 effect
          //    （effect 会在 readyToPlay + 身份复核通过后 seek 并消费）
          loadUrl(m3u8Url, foundPage || null);
          //    ⚠️ 不在此处 consume，交由 seek effect 在 seek 成功后消费
        } else {
          // ❌ 身份不匹配：作废待续播任务，正常播放（不 seek）
          //    用 taskId 精确作废，避免误清掉期间新写入的任务
          updatePendingResumeStatus(pending.taskId, RESUME_TASK_STATUS.ABORTED);
          loadUrl(m3u8Url);
        }
      } else {
        loadUrl(m3u8Url);
      }
      // 关闭隐藏 WebView，释放资源
      setSnifferUrl(null);
      snifferUrlRef.current = null;
    },
    [loadUrl, episodePageUrl, updatePendingResumeStatus]
  );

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

  return (
    <View style={[styles.container, { backgroundColor: palette.background }]}>

      {/* 🕵️ 隐藏嗅探 WebView：仅在切集时挂载，1x1 透明，不影响任何原有操作 */}
      {snifferUrl ? (
        <HiddenSnifferWebView
          key={snifferUrl}
          url={snifferUrl}
          mode={snifferMode}
          onMediaFound={handleSnifferMediaFound}
          onEpisodeList={handleSnifferEpisodeList}
        />
      ) : null}
      
      {!isImmersive && (
        <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
          <View style={styles.navBar}>
            <TouchableOpacity style={styles.backBtn} onPress={() => { setIsMinimized(true); router.back(); }}>
              <Ionicons name="chevron-down" size={28} color={palette.textPrimary} />
            </TouchableOpacity>
            <View style={[styles.statusPill, { backgroundColor: safePartnerStatus.includes('对方') ? (isDark ? 'rgba(52,199,89,0.15)' : 'rgba(52,199,89,0.1)') : (isDark ? 'rgba(255,255,255,0.06)' : 'rgba(0,0,0,0.04)') }]}>
              <View style={[styles.statusDot, { backgroundColor: safePartnerStatus.includes('对方') ? '#34C759' : palette.textSecondary }]} />
              <Text style={[styles.statusText, { color: safePartnerStatus.includes('对方') ? (isDark ? '#34C759' : '#248A3D') : palette.textSecondary }]}>{safePartnerStatus}</Text>
            </View>
            <TouchableOpacity style={styles.inviteBtn} onPress={() => router.push({ pathname: '/invite_friend', params: { roomId: roomId ? activeRoomId : null } })}>
              <Ionicons name="paper-plane" size={24} color={palette.primary} />
            </TouchableOpacity>
          </View>

          <View style={styles.cinemaWrapper}>
            <VideoView style={styles.video} player={safePlayer} {...{ allowsFullscreen: false }} nativeControls={true} contentFit="contain" />
          </View>

          <View style={styles.controlPanelWrapper}>
            <BlurView tint={isDark ? "dark" : "light"} intensity={90} style={[styles.controlPanel, { borderColor: palette.cardBorder, maxWidth: 600, alignSelf: 'center', width: '100%' }]}>
              <View style={[styles.panelHeader, { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 16 }]}>
                <View style={{ width: 24 }} />
                <Text style={[styles.panelTitle, { color: palette.textSecondary }]}>SharePlay 同步控制</Text>
                <TouchableOpacity onPress={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium); setIsImmersive(true); showUI(); }} style={{ flexDirection: 'row', alignItems: 'center', padding: 4 }}>
                  <Ionicons name="expand" size={20} color={palette.primary} />
                </TouchableOpacity>
              </View>
              <View style={styles.btnRow}>
                <TouchableOpacity style={styles.actionBtnColumn} onPress={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); player?.pause(); setIsPlaying(false); emitCommand('PAUSE', player?.currentTime || 0); }} activeOpacity={0.7}>
                  <View style={styles.iconFixedWrapper}><View style={[styles.iconCircle, { backgroundColor: palette.separator }]}><Ionicons name="pause" size={22} color={palette.textPrimary} /></View></View>
                  <Text style={[styles.btnText, { color: palette.textPrimary }]}>暂停</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.actionBtnColumn} onPress={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy); emitCommand('FORCE_SYNC', player?.currentTime || 0); Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success); }} activeOpacity={0.6}>
                  <View style={styles.iconFixedWrapper}><Ionicons name="sync" size={36} color={palette.primary} /></View>
                  <Text style={[styles.syncText, { color: palette.textSecondary }]}>强制对齐</Text>
                </TouchableOpacity>
                <TouchableOpacity style={styles.actionBtnColumn} onPress={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); player?.play(); setIsPlaying(true); emitCommand('PLAY', player?.currentTime || 0); }} activeOpacity={0.7}>
                  <View style={styles.iconFixedWrapper}><View style={[styles.iconCircle, { backgroundColor: palette.primary }]}><Ionicons name="play" size={22} color="#FFFFFF" style={{ marginLeft: 4 }} /></View></View>
                  <Text style={[styles.btnText, { color: palette.textPrimary }]}>播放</Text>
                </TouchableOpacity>
              </View>
            </BlurView>
          </View>
        </SafeAreaView>
      )}

      {isImmersive && (
        <View style={[StyleSheet.absoluteFill, { backgroundColor: '#000', zIndex: 9999 }]}>
          
          <VideoView style={StyleSheet.absoluteFill} player={safePlayer} {...{ allowsFullscreen: false }} nativeControls={false} contentFit="contain" />

          {/* 💬 弹幕层：受 danmakuEnabled 开关控制，关闭时整层不渲染（不影响已收到的数据） */}
          <View style={StyleSheet.absoluteFill} pointerEvents="none">
            {danmakuEnabled && safeDanmakuList.map((dm) => (
              <DanmakuItem key={dm.id} text={dm.text} color={dm.color} screenWidth={SCREEN_WIDTH} />
            ))}
          </View>

          {/* ⏳ 加载提示：屏幕正中央，纯展示层（pointerEvents="none" 不拦截任何手势） */}
          {showLoadingHint && (
            <View style={styles.loadingOverlay} pointerEvents="none">
              <View style={styles.loadingBox}>
                <ActivityIndicator size="large" color="#FFFFFF" />
                <Text style={styles.loadingText}>正在加载中</Text>
              </View>
            </View>
          )}

          <View style={StyleSheet.absoluteFill} {...screenPanResponder.panHandlers}>
            <View style={{ flex: 1, justifyContent: 'center' }}>
              {indicatorText !== '' && (
                <View style={styles.indicatorBox}><Text style={styles.indicatorText}>{indicatorText}</Text></View>
              )}
            </View>
          </View>

          {/* 🎚️ 音量/亮度竖向反馈条：左侧=亮度，右侧=音量，纯展示不拦截手势 */}
          {gestureHud && (
            <View
              style={[
                styles.gestureHudWrap,
                gestureHud.type === 'brightness' ? styles.gestureHudLeft : styles.gestureHudRight,
              ]}
              pointerEvents="none"
            >
              <Ionicons
                name={gestureHud.type === 'brightness' ? 'sunny' : 'volume-high'}
                size={20}
                color="rgba(255,255,255,0.9)"
                style={{ marginBottom: 10 }}
              />
              <View style={styles.gestureHudTrack}>
                <View style={[styles.gestureHudFill, { height: `${Math.round(gestureHud.value * 100)}%` }]} />
              </View>
              <Text style={styles.gestureHudText}>{Math.round(gestureHud.value * 100)}%</Text>
            </View>
          )}

          <Animated.View style={[styles.immersiveTopBar, {
            opacity: controlsOpacity,
            paddingTop: IS_ANDROID ? 16 : Math.max(insets.top, 16),
            paddingLeft: Math.max(insets.left || 0, 32),
            paddingRight: Math.max(insets.right || 0, 32)
          }]} pointerEvents={controlsVisible ? 'auto' : 'none'}>
            {/* 左侧固定宽度容器：保证中间状态栏绝对居中 */}
            <View style={styles.immersiveTopSide}>
              <TouchableOpacity style={styles.immersiveIconBtn} onPress={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light); setIsImmersive(false); }}>
                <Ionicons name="arrow-back" size={IS_ANDROID ? 24 : 26} color="#FFF" />
              </TouchableOpacity>
            </View>

            <View style={styles.immersiveStatusPill}>
              <View style={[styles.immersiveStatusDot, { backgroundColor: safePartnerStatus.includes('对方') ? '#34C759' : '#8E8E93' }]} />
              <Text style={styles.immersiveStatusText}>{safePartnerStatus}</Text>
            </View>

            {/* 右侧固定宽度容器：⋯ 更多工具，点击展开/收起下方工具栏（同步 + 浏览器） */}
            <View style={[styles.immersiveTopSide, styles.immersiveTopSideRight]}>
              <TouchableOpacity style={styles.immersiveIconBtn} onPress={handleToggleToolbar}>
                <Ionicons name="ellipsis-horizontal" size={IS_ANDROID ? 22 : 24} color="#FFF" />
              </TouchableOpacity>
            </View>
          </Animated.View>

          {/* 🧰 工具栏：从 ⋯ 下方向左滑出，不占用中间状态栏位置 */}
          <Animated.View
            style={[
              styles.immersiveToolbar,
              {
                // 跟随控制层一起淡出，避免隐藏 UI 后工具栏残留
                opacity: Animated.multiply(toolbarAnim, controlsOpacity),
                paddingTop: IS_ANDROID ? 16 : Math.max(insets.top, 16),
                paddingRight: Math.max(insets.right || 0, 32),
                transform: [
                  {
                    translateX: toolbarAnim.interpolate({
                      inputRange: [0, 1],
                      outputRange: [24, 0],
                    }),
                  },
                ],
              },
            ]}
            pointerEvents={toolbarVisible && controlsVisible ? 'auto' : 'none'}
          >
            <TouchableOpacity
              style={styles.immersiveToolbarBtn}
              onPress={() => { Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Heavy); emitCommand('FORCE_SYNC', player?.currentTime || 0); }}
            >
              <Ionicons name="sync" size={IS_ANDROID ? 22 : 24} color="#34C759" />
            </TouchableOpacity>
            <TouchableOpacity style={[styles.immersiveToolbarBtn, styles.immersiveToolbarGap]} onPress={handleQuickBackToBrowser}>
              <Ionicons name="globe-outline" size={IS_ANDROID ? 22 : 24} color="#FFF" />
            </TouchableOpacity>
          </Animated.View>

          {/* ⏭️ 跳过片头按钮：处于片头区间时显示，手动点击跳过一次（绝不自动跳） */}
          {introButtonVisible && (
            <TouchableOpacity
              onPress={handleSkipIntro}
              style={[styles.skipIntroBtn, { bottom: Math.max(insets.bottom + 76, 92) }]}
              activeOpacity={0.85}
            >
              <Ionicons name="play-skip-forward" size={18} color="#FFF" />
              <Text style={styles.skipOutroText}>跳过片头</Text>
            </TouchableOpacity>
          )}

          {/* ⏭️ 跳过片尾按钮：进入片尾窗口时显示，手动点击结束本集（绝不自动跳集） */}
          {outroButtonVisible && (
            <TouchableOpacity
              onPress={handleSkipOutro}
              style={[styles.skipOutroBtn, { bottom: Math.max(insets.bottom + 76, 92) }]}
              activeOpacity={0.85}
            >
              <Ionicons name="play-skip-forward" size={18} color="#FFF" />
              <Text style={styles.skipOutroText}>跳过片尾</Text>
            </TouchableOpacity>
          )}

          <Animated.View style={[styles.immersiveBottomBar, {
            opacity: controlsOpacity,
            paddingBottom: Math.max(insets.bottom + 8, 24),
            paddingLeft: Math.max(insets.left || 0, 16),
            paddingRight: Math.max(insets.right || 0, 16)
          }]} pointerEvents={controlsVisible ? 'auto' : 'none'}>
            <BlurView intensity={80} tint="dark" style={[styles.glassDock, IS_ANDROID && { height: 50, paddingHorizontal: 12 }]}>
              
              <TouchableOpacity onPress={handleTogglePlay} style={styles.playBtn}>
                <Ionicons name={isPlaying ? "pause" : "play"} size={IS_ANDROID ? 22 : 26} color="#FFF" />
              </TouchableOpacity>
              
              <Text style={styles.timeText}>{formatTime(currentTime)}</Text>
              
              <View style={styles.progressTrackContainer} onLayout={(e) => { trackWidthRef.current = e.nativeEvent.layout.width || 1; }} {...seekPanResponder.panHandlers}>
                <View style={styles.progressTrack}>
                  {/* 📊 缓存条：从当前播放点画到已缓存点（前向缓存）。
                      仅当 bufferedTime 有效且确实领先当前进度时才渲染，
                      避免出现「缓存条从 0 开始」或「负宽度」的错误视觉。
                      层级在 progressFill 之下，不遮挡蓝色已播放条。 */}
                  {bufferedTime > 0 && duration > 0 && bufferedTime > currentTime + 0.2 && (
                    <View
                      style={[
                        styles.progressBuffered,
                        {
                          left: `${progress * 100}%`,
                          width: `${Math.max(0, Math.min(1, bufferedTime / duration) - progress) * 100}%`,
                        },
                      ]}
                    />
                  )}
                  <View style={[styles.progressFill, { width: `${progress * 100}%` }]} />
                  <View style={[styles.progressThumb, { left: `${progress * 100}%` }]} />
                </View>
              </View>
              
              <Text style={styles.timeText}>{formatTime(duration)}</Text>

              {/* 💬 发送弹幕（从「更多」菜单移回底栏） */}
              <TouchableOpacity onPress={() => { setShowInput(true); setControlsVisible(false); }} style={styles.dockIconBtn}>
                <Ionicons name="chatbox-ellipses" size={IS_ANDROID ? 20 : 24} color="#FFF" />
              </TouchableOpacity>

              {/* ⏩ 2X 倍速（从「更多」菜单移回底栏）：点按锁定/取消，长按临时快进 */}
              <View
                onStartShouldSetResponder={() => true}
                onResponderGrant={() => {
                  if (!player) return;
                  Haptics.selectionAsync();
                  speedLongPressRef.current = false;
                  if (speedPressTimer.current) clearTimeout(speedPressTimer.current);
                  speedPressTimer.current = setTimeout(() => {
                    speedLongPressRef.current = true;
                    if (!player) return;
                    applyPlaybackRate(2.0);
                    setIndicatorText('▶▶ 2.0x 快进中');
                    if (hideTimer.current) clearTimeout(hideTimer.current);
                    hideTimer.current = setTimeout(hideUI, 1000);
                  }, 250);
                }}
                onResponderRelease={() => {
                  if (!player) return;
                  if (speedPressTimer.current) { clearTimeout(speedPressTimer.current); speedPressTimer.current = null; }

                  if (speedLongPressRef.current) {
                    speedLongPressRef.current = false;
                    if (!speedLockedRef.current) {
                      applyPlaybackRate(1.0);
                      setIndicatorText('');
                      showUI();
                    }
                    return;
                  }

                  Haptics.selectionAsync();
                  const next = !speedLockedRef.current;
                  speedLockedRef.current = next;
                  setSpeedLocked(next);
                  applyPlaybackRateDeferred(next ? 2.0 : 1.0);
                  if (next && !player.playing) {
                    player.play();
                    setIsPlaying(true);
                    emitCommand('PLAY', player.currentTime);
                  }
                  showUI();
                }}
                onResponderTerminate={() => {
                  if (!player) return;
                  if (speedPressTimer.current) { clearTimeout(speedPressTimer.current); speedPressTimer.current = null; }
                  if (speedLongPressRef.current) {
                    speedLongPressRef.current = false;
                    if (!speedLockedRef.current) {
                      applyPlaybackRate(1.0);
                      setIndicatorText('');
                      showUI();
                    }
                  }
                }}
                style={[styles.dockIconBtn, speedLocked && styles.dockIconBtnActive]}
              >
                <Text style={[styles.speedBtnText, speedLocked && styles.speedBtnTextActive]}>2X</Text>
              </View>

              {/* 🧰 更多：仅保留「选集 / 弹幕开关 / 自动连播」三项 */}
              <TouchableOpacity
                onPress={() => {
                  Haptics.selectionAsync();
                  setShowMoreMenu((v) => !v);
                  showUI();
                }}
                style={styles.dockIconBtn}
              >
                <Ionicons name="ellipsis-horizontal" size={IS_ANDROID ? 20 : 24} color="#FFF" />
              </TouchableOpacity>
              
            </BlurView>
          </Animated.View>

          {/* 🧰 更多菜单：从底栏上方弹出，点击遮罩关闭 */}
          {showMoreMenu && (
            <View style={styles.moreMenuOverlay}>
              <TouchableOpacity
                style={StyleSheet.absoluteFill}
                activeOpacity={1}
                onPress={() => setShowMoreMenu(false)}
              />
              <View style={[styles.moreMenu, { paddingBottom: Math.max(insets.bottom + 8, 24) }]}>
                <BlurView intensity={80} tint="dark" style={styles.moreMenuCard}>
                  {/* 📺 选集 */}
                  <TouchableOpacity
                    style={styles.moreMenuItem}
                    onPress={() => {
                      Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
                      setShowMoreMenu(false);
                      setShowEpisodeDrawer(true);
                      hideUI();
                    }}
                  >
                    <Ionicons name="list" size={22} color="#FFF" />
                    <Text style={styles.moreMenuLabel}>选集</Text>
                  </TouchableOpacity>

                  {/* 💬 弹幕开关 */}
                  <TouchableOpacity
                    style={styles.moreMenuItem}
                    onPress={() => {
                      Haptics.selectionAsync();
                      setDanmakuEnabled((v) => !v);
                    }}
                  >
                    <Ionicons
                      name={danmakuEnabled ? 'chatbubbles' : 'chatbubbles-outline'}
                      size={22}
                      color={danmakuEnabled ? '#FFF' : 'rgba(255,255,255,0.45)'}
                    />
                    <Text style={styles.moreMenuLabel}>
                      {danmakuEnabled ? '弹幕已开启' : '弹幕已关闭'}
                    </Text>
                  </TouchableOpacity>

                  {/* 📺 自动连播开关 */}
                  <TouchableOpacity
                    style={styles.moreMenuItem}
                    onPress={() => {
                      Haptics.selectionAsync();
                      setAutoNextEnabled((v) => {
                        autoNextEnabledRef.current = !v;
                        return !v;
                      });
                    }}
                  >
                    <Ionicons
                      name={autoNextEnabled ? 'infinite' : 'remove-circle-outline'}
                      size={22}
                      color={autoNextEnabled ? '#FFF' : 'rgba(255,255,255,0.45)'}
                    />
                    <Text style={styles.moreMenuLabel}>
                      {autoNextEnabled ? '自动连播已开启' : '自动连播已关闭'}
                    </Text>
                  </TouchableOpacity>

                  {/* ⏭️ 跳过片头 / 片尾设置 */}
                  <TouchableOpacity
                    style={styles.moreMenuItem}
                    onPress={openSkipSettings}
                  >
                    <Ionicons
                      name="play-skip-forward"
                      size={22}
                      color={(skipSettings.introEnabled || skipSettings.outroEnabled) ? '#FFF' : 'rgba(255,255,255,0.45)'}
                    />
                    <Text style={styles.moreMenuLabel}>
                      {skipSettings.introEnabled
                        ? `片头跳过 ${formatSkipDuration(skipSettings.introSeconds)}`
                        : (skipSettings.outroEnabled
                          ? `片尾跳过 ${formatSkipDuration(skipSettings.outroSeconds)}`
                          : '跳过片头 / 片尾')}
                    </Text>
                  </TouchableOpacity>
                </BlurView>
              </View>
            </View>
          )}

          {/* ⏭️ 跳过片头/片尾设置面板（自由输入分钟 + 秒） */}
          {showSkipSettings && (
            <View style={styles.moreMenuOverlay}>
              <TouchableOpacity
                style={StyleSheet.absoluteFill}
                activeOpacity={1}
                onPress={() => { setShowSkipSettings(false); showUI(); }}
              />
              <KeyboardAvoidingView
                behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
                style={[styles.moreMenu, { paddingBottom: Math.max(insets.bottom + 8, 24) }]}
              >
                <BlurView intensity={80} tint="dark" style={[styles.moreMenuCard, { paddingHorizontal: 20, paddingVertical: 16 }]}>
                  <Text style={{ color: '#FFF', fontSize: 16, fontWeight: '700', marginBottom: 4 }}>跳过片头 / 片尾</Text>
                  <Text style={{ color: 'rgba(255,255,255,0.55)', fontSize: 12, marginBottom: 16 }}>
                    {currentShowKey ? '设置对本剧所有集生效' : '当前剧集无法识别，设置无法保存'}
                  </Text>

                  {/* 片头 */}
                  <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 8 }}>
                    <TouchableOpacity
                      onPress={() => { Haptics.selectionAsync(); setIntroEnabledInput((v) => !v); }}
                      style={{ flexDirection: 'row', alignItems: 'center', flex: 1 }}
                    >
                      <Ionicons
                        name={introEnabledInput ? 'checkbox' : 'square-outline'}
                        size={22}
                        color={introEnabledInput ? '#34C759' : 'rgba(255,255,255,0.5)'}
                      />
                      <Text style={{ color: '#FFF', fontSize: 14, marginLeft: 8 }}>跳过片头</Text>
                    </TouchableOpacity>
                  </View>
                  <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 16 }}>
                    <TextInput
                      style={styles.skipInput}
                      keyboardType="number-pad"
                      placeholder="分"
                      placeholderTextColor="#8E8E93"
                      value={introMinInput}
                      onChangeText={setIntroMinInput}
                      editable={introEnabledInput}
                    />
                    <Text style={{ color: 'rgba(255,255,255,0.7)', marginHorizontal: 8 }}>分</Text>
                    <TextInput
                      style={styles.skipInput}
                      keyboardType="number-pad"
                      placeholder="秒"
                      placeholderTextColor="#8E8E93"
                      value={introSecInput}
                      onChangeText={setIntroSecInput}
                      editable={introEnabledInput}
                    />
                    <Text style={{ color: 'rgba(255,255,255,0.7)', marginLeft: 8 }}>秒</Text>
                  </View>

                  {/* 片尾 */}
                  <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 8 }}>
                    <TouchableOpacity
                      onPress={() => { Haptics.selectionAsync(); setOutroEnabledInput((v) => !v); }}
                      style={{ flexDirection: 'row', alignItems: 'center', flex: 1 }}
                    >
                      <Ionicons
                        name={outroEnabledInput ? 'checkbox' : 'square-outline'}
                        size={22}
                        color={outroEnabledInput ? '#34C759' : 'rgba(255,255,255,0.5)'}
                      />
                      <Text style={{ color: '#FFF', fontSize: 14, marginLeft: 8 }}>片尾提示（剩余时长）</Text>
                    </TouchableOpacity>
                  </View>
                  <View style={{ flexDirection: 'row', alignItems: 'center', marginBottom: 16 }}>
                    <TextInput
                      style={styles.skipInput}
                      keyboardType="number-pad"
                      placeholder="分"
                      placeholderTextColor="#8E8E93"
                      value={outroMinInput}
                      onChangeText={setOutroMinInput}
                      editable={outroEnabledInput}
                    />
                    <Text style={{ color: 'rgba(255,255,255,0.7)', marginHorizontal: 8 }}>分</Text>
                    <TextInput
                      style={styles.skipInput}
                      keyboardType="number-pad"
                      placeholder="秒"
                      placeholderTextColor="#8E8E93"
                      value={outroSecInput}
                      onChangeText={setOutroSecInput}
                      editable={outroEnabledInput}
                    />
                    <Text style={{ color: 'rgba(255,255,255,0.7)', marginLeft: 8 }}>秒</Text>
                  </View>

                  {syncActive && (
                    <Text style={{ color: '#FF9F0A', fontSize: 12, marginBottom: 12 }}>
                      同步观影中：点击「跳过片头」会同步双方进度，避免进度分叉
                    </Text>
                  )}
                  {skipInputError !== '' && (
                    <Text style={{ color: '#FF453A', fontSize: 12, marginBottom: 12 }}>{skipInputError}</Text>
                  )}

                  <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
                    <TouchableOpacity
                      onPress={() => { setShowSkipSettings(false); showUI(); }}
                      style={{ paddingHorizontal: 16, paddingVertical: 10, marginRight: 8 }}
                    >
                      <Text style={{ color: 'rgba(255,255,255,0.7)', fontSize: 14 }}>取消</Text>
                    </TouchableOpacity>
                    <TouchableOpacity
                      onPress={handleSaveSkipSettings}
                      style={{ paddingHorizontal: 20, paddingVertical: 10, backgroundColor: '#0A84FF', borderRadius: 10 }}
                    >
                      <Text style={{ color: '#FFF', fontSize: 14, fontWeight: '600' }}>保存</Text>
                    </TouchableOpacity>
                  </View>
                </BlurView>
              </KeyboardAvoidingView>
            </View>
          )}

          {/* 📺 选集悬浮窗（从右滑入，约 30% 屏宽，半透明） */}
          <EpisodeDrawer
            visible={showEpisodeDrawer}
            episodes={episodeList}
            currentIndex={currentEpisodeIndex}
            onSelect={(index) => {
              setShowEpisodeDrawer(false);
              // 🎯 手动换集前先落盘旧集最后一次有效进度（切集后进入暂停态）
              flushBeforeSwitch();
              requestEpisode(index);
            }}
            onClose={() => setShowEpisodeDrawer(false)}
            palette={palette}
            isDark={isDark}
            topInset={insets.top}
            bottomInset={insets.bottom}
          />

          {showInput && (
            <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : 'height'} style={styles.inputOverlay}>
              <TouchableOpacity style={StyleSheet.absoluteFill} onPress={() => { setShowInput(false); Keyboard.dismiss(); showUI(); }} />
              <View style={[styles.inputRow, { 
                paddingBottom: Math.max(insets.bottom, 16),
                paddingLeft: Math.max(insets.left || 0, 24),
                paddingRight: Math.max(insets.right || 0, 24)
              }]}>
                <TextInput style={styles.input} autoFocus placeholder="发送弹幕..." placeholderTextColor="#8E8E93" value={inputText} onChangeText={setInputText} onSubmitEditing={handleSendDanmaku} returnKeyType="send" />
                <TouchableOpacity style={styles.sendBtn} onPress={handleSendDanmaku}>
                  <Ionicons name="arrow-up" size={20} color="#FFF" />
                </TouchableOpacity>
              </View>
            </KeyboardAvoidingView>
          )}

        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 }, 
  safe: { flex: 1 }, 
  navBar: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', height: 50, paddingHorizontal: 16 }, 
  backBtn: { width: 50, alignItems: 'flex-start', justifyContent: 'center' }, 
  statusPill: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 8, borderRadius: 20 }, 
  statusDot: { width: 8, height: 8, borderRadius: 4, marginRight: 8 }, 
  statusText: { fontSize: 13, fontWeight: '600' }, 
  inviteBtn: { width: 50, alignItems: 'flex-end', justifyContent: 'center' }, 
  cinemaWrapper: { flex: 1, justifyContent: 'center', paddingHorizontal: IS_ANDROID ? 16 : 0 }, 
  video: { width: '100%', aspectRatio: 16/9, backgroundColor: '#000000', borderRadius: IS_ANDROID ? 16 : 0 }, 
  controlPanelWrapper: { paddingHorizontal: 16, paddingBottom: IS_ANDROID ? 48 : 32, width: '100%' }, 
  controlPanel: { borderRadius: IS_ANDROID ? 24 : 32, padding: IS_ANDROID ? 20 : 24, overflow: 'hidden', borderWidth: 1 }, 
  panelHeader: { alignItems: 'center', marginBottom: IS_ANDROID ? 16 : 24 }, 
  panelTitle: { fontSize: 12, fontWeight: '600', textTransform: 'uppercase', letterSpacing: 1 }, 
  btnRow: { flexDirection: 'row', alignItems: 'flex-start', justifyContent: 'space-around', paddingHorizontal: 8 }, 
  actionBtnColumn: { alignItems: 'center', width: 80 }, 
  iconFixedWrapper: { width: IS_ANDROID ? 56 : 64, height: IS_ANDROID ? 56 : 64, justifyContent: 'center', alignItems: 'center', marginBottom: 10 }, 
  iconCircle: { width: '100%', height: '100%', borderRadius: IS_ANDROID ? 28 : 32, justifyContent: 'center', alignItems: 'center' }, 
  btnText: { fontSize: IS_ANDROID ? 14 : 15, fontWeight: '600' }, 
  syncText: { fontSize: 12, fontWeight: '600', marginTop: 2 },

  danmakuText: { fontSize: 20, fontWeight: '900', letterSpacing: 1 },
  indicatorBox: { position: 'absolute', top: '45%', alignSelf: 'center', backgroundColor: 'rgba(0,0,0,0.7)', paddingHorizontal: 24, paddingVertical: 16, borderRadius: 20 },
  indicatorText: { color: '#FFF', fontSize: 20, fontWeight: 'bold' },

  // ⏳ 加载提示：铺满全屏并绝对居中（横竖屏都居中），纯展示不拦截手势
  //    🐞 修复「提示跑到屏幕最上方」：
  //    父容器是 `StyleSheet.absoluteFill` 的 View，但该父级没有显式定位基准，
  //    在部分 RN 版本下 absoluteFillObject 展开后缺少 top/left 的可靠基准，
  //    导致 flex 居中失效、内容贴顶。这里显式写死 top/left/right/bottom: 0，
  //    并补上 flexDirection: 'column'，保证垂直方向也参与居中计算。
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
  loadingBox: {
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.65)',
    paddingHorizontal: 28,
    paddingVertical: 22,
    borderRadius: 18,
    minWidth: 140,
  },
  loadingText: { color: '#FFF', fontSize: 15, fontWeight: '600', marginTop: 12, letterSpacing: 0.5 },
  
  immersiveTopBar: { position: 'absolute', top: 0, width: '100%', flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', zIndex: 10 },
  // 顶栏左右两侧固定宽度，保证中间状态栏绝对居中
  immersiveTopSide: { width: 44, alignItems: 'flex-start', justifyContent: 'center' },
  immersiveTopSideRight: { alignItems: 'flex-end' },
  // 统一气泡尺寸：与顶栏图标按钮完全一致（padding 10 + 图标 22/24）
  immersiveIconBtn: { padding: 10, backgroundColor: 'rgba(0,0,0,0.4)', borderRadius: 24 },
  // 🧰 工具栏：定位在顶栏下方、右侧对齐，纵向排列（同步在上、浏览器在下）
  immersiveToolbar: {
    position: 'absolute',
    top: 0,
    right: 0,
    marginTop: IS_ANDROID ? 56 : 60,
    flexDirection: 'column',
    alignItems: 'flex-end',
    zIndex: 11,
  },
  immersiveToolbarGap: { marginTop: 10 },
  // 与 immersiveIconBtn 完全相同的尺寸，保证气泡大小一致
  immersiveToolbarBtn: {
    padding: 10,
    backgroundColor: 'rgba(0,0,0,0.4)',
    borderRadius: 24,
  },
  immersiveStatusPill: { flexDirection: 'row', alignItems: 'center', backgroundColor: 'rgba(0,0,0,0.5)', paddingHorizontal: 16, paddingVertical: 8, borderRadius: 20, borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' },
  immersiveStatusDot: { width: 8, height: 8, borderRadius: 4, marginRight: 8 },
  immersiveStatusText: { color: '#FFF', fontSize: 13, fontWeight: '600' },
  
  immersiveBottomBar: { position: 'absolute', bottom: 0, width: '100%', alignItems: 'center', zIndex: 10 },
  glassDock: { flexDirection: 'row', alignItems: 'center', width: '92%', height: 64, borderRadius: 32, paddingHorizontal: 20, overflow: 'hidden', borderWidth: 1, borderColor: 'rgba(255,255,255,0.1)' },
  playBtn: { marginRight: 16, padding: 4 },
  timeText: { color: '#FFF', fontSize: 13, fontVariant: ['tabular-nums'], fontWeight: '600' },
  
  progressTrackContainer: { flex: 1, height: 40, justifyContent: 'center', marginHorizontal: 16 },
  progressTrack: { height: 4, backgroundColor: 'rgba(255,255,255,0.2)', borderRadius: 2, position: 'relative', justifyContent: 'center' },
  // 📊 缓存条：比轨道亮、比蓝色已播放条暗，视觉上明确区分「已缓存但未播放」
  progressBuffered: { position: 'absolute', height: '100%', backgroundColor: 'rgba(255,255,255,0.35)', borderRadius: 2 },
  progressFill: { position: 'absolute', left: 0, height: '100%', backgroundColor: '#0A84FF', borderRadius: 2 },
  progressThumb: { position: 'absolute', width: 16, height: 16, backgroundColor: '#FFF', borderRadius: 8, marginLeft: -8, shadowColor: '#000', shadowOffset: { width: 0, height: 2 }, shadowOpacity: 0.6, elevation: 5 },
  
  // 🎚️ 音量/亮度竖向反馈条：纯展示层，绝对定位在屏幕两侧中部
  //    宽度固定 56，高度 180，内部 track 撑满剩余空间
  gestureHudWrap: {
    position: 'absolute',
    top: '50%',
    marginTop: -110,
    width: 56,
    height: 220,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.55)',
    borderRadius: 28,
    paddingVertical: 14,
    zIndex: 30,
  },
  gestureHudLeft: { left: 24 },
  gestureHudRight: { right: 24 },
  gestureHudTrack: {
    flex: 1,
    width: 6,
    backgroundColor: 'rgba(255,255,255,0.25)',
    borderRadius: 3,
    overflow: 'hidden',
    justifyContent: 'flex-end',
  },
  gestureHudFill: {
    width: '100%',
    backgroundColor: '#FFF',
    borderRadius: 3,
  },
  gestureHudText: {
    color: '#FFF',
    fontSize: 12,
    fontWeight: '700',
    marginTop: 8,
    fontVariant: ['tabular-nums'],
  },

  // 🧰 更多菜单：底栏上方弹出的卡片，纯展示层
  moreMenuOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 40,
    justifyContent: 'flex-end',
    alignItems: 'flex-end',
  },
  moreMenu: {
    paddingHorizontal: 16,
    paddingRight: 24,
    marginBottom: 76,
  },
  moreMenuCard: {
    minWidth: 210,
    borderRadius: 18,
    paddingVertical: 8,
    paddingHorizontal: 8,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.12)',
  },
  moreMenuItem: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 12,
    paddingHorizontal: 12,
    borderRadius: 12,
  },
  moreMenuLabel: {
    color: '#FFF',
    fontSize: 14,
    fontWeight: '600',
    marginLeft: 12,
  },
  danmakuBtn: { marginLeft: 10, padding: 8, backgroundColor: 'rgba(255,255,255,0.15)', borderRadius: 20 },
  // 播放条右侧图标按钮：与最左侧播放按钮一致，无气泡背景
  dockIconBtn: { marginLeft: 10, padding: 4 },
  // 2X 锁定态：仅用文字高亮提示，不额外加气泡
  dockIconBtnActive: {},
  speedBtnText: { color: '#FFF', fontWeight: '800', fontSize: 16, fontStyle: 'italic' },
  speedBtnTextActive: { color: '#0A84FF' },

  inputOverlay: { position: 'absolute', width: '100%', height: '100%', justifyContent: 'flex-end', zIndex: 999 },
  inputRow: { flexDirection: 'row', alignItems: 'center', backgroundColor: 'rgba(28,28,30,0.95)', paddingTop: 16 },
  input: { flex: 1, height: 44, backgroundColor: '#3A3A3C', borderRadius: 22, paddingHorizontal: 20, color: '#FFF', fontSize: 16 },
  sendBtn: { marginLeft: 16, width: 44, height: 44, borderRadius: 22, backgroundColor: '#0A84FF', justifyContent: 'center', alignItems: 'center' },

  // ⏭️ 跳过片头按钮：悬浮在底栏上方，不遮挡核心控制（与片尾按钮对称）
  skipIntroBtn: {
    position: 'absolute',
    right: 20,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(10,132,255,0.92)',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 22,
    zIndex: 30,
  },
  // ⏭️ 跳过片尾按钮：悬浮在底栏上方，不遮挡核心控制
  skipOutroBtn: {
    position: 'absolute',
    right: 20,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(10,132,255,0.92)',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 22,
    zIndex: 30,
  },
  skipOutroText: { color: '#FFF', fontSize: 14, fontWeight: '700', marginLeft: 6 },
  // ⏭️ 跳过片头/片尾设置面板的数字输入框
  skipInput: {
    flex: 1,
    height: 40,
    backgroundColor: 'rgba(255,255,255,0.12)',
    borderRadius: 10,
    paddingHorizontal: 12,
    color: '#FFF',
    fontSize: 16,
    textAlign: 'center',
  },
});
// --- END OF FILE src/app/cinema.tsx ---