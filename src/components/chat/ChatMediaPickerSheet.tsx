import React, { memo, useCallback, useEffect, useMemo, useRef, useState, type ComponentRef } from 'react';
import {
  Alert,
  Animated,
  Easing,
  FlatList,
  Linking,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { Image } from 'expo-image';
import { useVideoPlayer, VideoView, type VideoPlayer } from 'expo-video';
import { Ionicons } from '@expo/vector-icons';
import * as MediaLibrary from 'expo-media-library/legacy';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useAppTheme } from '../../context/ThemeContext';
import { haptic } from '../../constants/haptics';
import { setPlayerCurrentTime } from '../../hooks/cinema/nativePlayerProps';
import GlassSurface from '../ui/GlassSurface';
import { SkeletonCrossfade } from '../ui/Skeleton';
import { MediaGridSkeleton } from '../ui/SkeletonPresets';
import { useSharedTypography } from '../ui/sharedTypography';
import { chatColors } from './chatDesign';

export interface PickedMediaAsset {
  uri: string;
  type: 'image' | 'video';
  width?: number;
  height?: number;
  duration?: number;
  fileName?: string;
  /** 是否勾选「原图」 */
  original?: boolean;
}

export type MediaPickerKind = 'all' | 'photo' | 'video';

export interface ChatMediaPickerSheetProps {
  visible: boolean;
  onClose: () => void;
  onSendAssets: (assets: PickedMediaAsset[]) => void;
  /** 可选：仅在相册权限被拒时的兼容兜底 */
  onFallbackSystemPicker?: () => void;
  /** 筛选媒体类型：默认 'all'（照片与视频） */
  mediaTypes?: MediaPickerKind;
  /** 最大可选数量：默认 9；设为 1 时为单选模式 */
  maxSelection?: number;
  /** 顶部标题覆盖 */
  title?: string;
  /** 右上角确认按钮文案前缀：默认 '发送' */
  confirmLabel?: string;
  /** 是否显示底部「原图」勾选项（默认除纯视频模式外均显示） */
  showOriginalToggle?: boolean;
  /** 是否以内联绝对定位层渲染（适合已处于另一个 Modal 内部时使用，避免 iOS 嵌套 Modal 冲突） */
  inline?: boolean;
}

interface CachedKindAssets {
  assets: MediaLibrary.Asset[];
  endCursor?: string;
  hasNextPage: boolean;
}

// 模块级按类型缓存：连续快速开关相册时首帧即有数据，杜绝二次打开读取空白
const cachedAssetsByKind: Partial<Record<MediaPickerKind, CachedKindAssets>> = {};

function formatVideoDuration(sec: number): string {
  const safe = Math.max(0, Math.round(sec || 0));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function resolveMediaTypes(kind: MediaPickerKind): MediaLibrary.MediaTypeValue[] {
  if (kind === 'photo') return [MediaLibrary.MediaType.photo];
  if (kind === 'video') return [MediaLibrary.MediaType.video];
  return [MediaLibrary.MediaType.photo, MediaLibrary.MediaType.video];
}

const ALL_MODAL_ORIENTATIONS: (
  | 'portrait'
  | 'portrait-upside-down'
  | 'landscape'
  | 'landscape-left'
  | 'landscape-right'
)[] = ['portrait', 'portrait-upside-down', 'landscape', 'landscape-left', 'landscape-right'];

async function ensureMediaPermission(): Promise<{ granted: boolean; limited: boolean }> {
  try {
    const current = await MediaLibrary.getPermissionsAsync();
    if (current.granted || current.status === 'granted' || current.accessPrivileges === 'limited') {
      return { granted: true, limited: current.accessPrivileges === 'limited' };
    }
    const requested = await MediaLibrary.requestPermissionsAsync();
    const ok = Boolean(
      requested.granted ||
        requested.status === 'granted' ||
        requested.accessPrivileges === 'limited',
    );
    return { granted: ok, limited: requested.accessPrivileges === 'limited' };
  } catch {
    return { granted: false, limited: false };
  }
}

// 统一的抽屉弹簧参数：展开、弹回、收回关闭全部共用同一套物理速度曲线（零过冲拖尾、120fps 纯原生驱动）
const SHEET_SPRING = {
  damping: 26,
  stiffness: 280,
  mass: 0.86,
  overshootClamping: true,
  restDisplacementThreshold: 1,
  restSpeedThreshold: 1,
  useNativeDriver: true,
} as const;

// ── 1. 抽屉拖动控制器（支持顶部栏 + 网格内顶部下拉收回，全程零 React 重渲染） ──
interface DragBridge {
  startY: number;
  currentY: number;
  expandedY: number;
  collapsedY: number;
  screenHeight: number;
  expanded: boolean;
  gridScrollY: number;
  snapTo: (target: 'expanded' | 'collapsed' | 'closed') => void;
}

function createSheetDragBundle(
  initial: Pick<DragBridge, 'expandedY' | 'collapsedY' | 'screenHeight'>,
  translateY: Animated.Value,
) {
  const bridge: DragBridge = {
    startY: initial.collapsedY,
    currentY: initial.screenHeight,
    expandedY: initial.expandedY,
    collapsedY: initial.collapsedY,
    screenHeight: initial.screenHeight,
    expanded: false,
    gridScrollY: 0,
    snapTo: () => {},
  };

  // 实时镜像当前 translateY，保证任意时刻中断弹簧开始拖动都没有异步回跳
  const listenerId = translateY.addListener(({ value }) => {
    if (Number.isFinite(value)) bridge.currentY = value;
  });

  const handleDragRelease = (gs: { dy: number; vy: number }) => {
    const midY = (bridge.expandedY + bridge.collapsedY) / 2;
    const cur = bridge.currentY;
    const vy = gs.vy;

    // 完全展开态：绝不再退回半展开；需较大下拉幅度（≥ 28% 屏高，或明确快速下滑 > 110px）才收回关闭
    if (bridge.expanded) {
      const closeDistance = Math.max(200, bridge.screenHeight * 0.28);
      if (cur > bridge.expandedY + closeDistance || (vy > 1.3 && gs.dy > 110)) {
        bridge.snapTo('closed');
      } else {
        bridge.snapTo('expanded');
      }
      return;
    }

    // 半展开态：上滑展开全屏，明显大幅下滑才关闭
    if (cur > bridge.collapsedY + 135 || (vy > 1.1 && gs.dy > 85)) {
      bridge.snapTo('closed');
      return;
    }
    if (vy < -0.32 || cur < midY) {
      bridge.snapTo('expanded');
      return;
    }
    bridge.snapTo('collapsed');
  };

  const panResponder = PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponder: (_, gs) =>
      Math.abs(gs.dy) > 5 && Math.abs(gs.dy) > Math.abs(gs.dx),
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: () => {
      translateY.stopAnimation();
      bridge.startY = bridge.currentY;
    },
    onPanResponderMove: (_, gs) => {
      const minY = bridge.expandedY;
      const maxY = bridge.screenHeight;
      const raw = bridge.startY + gs.dy;
      const next =
        raw < minY
          ? minY + (raw - minY) * 0.16
          : Math.min(maxY, raw);
      bridge.currentY = next;
      translateY.setValue(next);
    },
    onPanResponderRelease: (_, gs) => handleDragRelease(gs),
    onPanResponderTerminate: () => {
      bridge.snapTo(bridge.expanded ? 'expanded' : 'collapsed');
    },
  });

  // 网格内顶部回拉手势（Android 专用 1:1 跟手拉下；iOS 由原生 ScrollView 回弹协同实现，两端体验一致）
  const gridPanResponder = PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponder: (_, gs) =>
      Platform.OS !== 'ios' &&
      bridge.gridScrollY <= 2 &&
      gs.dy > 14 &&
      gs.dy > Math.abs(gs.dx) * 1.4,
    onPanResponderTerminationRequest: () => false,
    onPanResponderGrant: () => {
      translateY.stopAnimation();
      bridge.startY = bridge.currentY;
    },
    onPanResponderMove: (_, gs) => {
      const pull = Math.max(0, gs.dy - 14);
      const next = Math.min(bridge.screenHeight, bridge.startY + pull);
      bridge.currentY = next;
      translateY.setValue(next);
    },
    onPanResponderRelease: (_, gs) =>
      handleDragRelease({ dy: Math.max(0, gs.dy - 14), vy: gs.vy }),
    onPanResponderTerminate: () => {
      bridge.snapTo(bridge.expanded ? 'expanded' : 'collapsed');
    },
  });

  return {
    panHandlers: panResponder.panHandlers,
    gridPanHandlers: gridPanResponder.panHandlers,
    isExpanded: () => bridge.expanded,
    setGridScrollY: (y: number) => {
      bridge.gridScrollY = y;
    },
    setGeometry: (
      expandedY: number,
      collapsedY: number,
      screenHeight: number,
      snapTo: DragBridge['snapTo'],
    ) => {
      bridge.expandedY = expandedY;
      bridge.collapsedY = collapsedY;
      bridge.screenHeight = screenHeight;
      bridge.snapTo = snapTo;
    },
    setExpandedState: (expanded: boolean, currentY?: number) => {
      bridge.expanded = expanded;
      if (typeof currentY === 'number') bridge.currentY = currentY;
    },
    dispose: () => {
      translateY.removeListener(listenerId);
    },
  };
}

// ── 2. 高度优化的网格单项（React.memo + 同级非嵌套点击层，点击勾选 0 延迟） ──
interface MediaGridTileProps {
  asset: MediaLibrary.Asset;
  index: number;
  tileSize: number;
  badgeNumber: number; // 0 表示未选中，>=1 表示选中序号
  isSingle: boolean;
  accentColor: string;
  onPreviewIndex: (index: number) => void;
  onToggleSelect: (id: string) => void;
}

const MediaGridTile = memo(function MediaGridTile({
  asset,
  index,
  tileSize,
  badgeNumber,
  isSingle,
  accentColor,
  onPreviewIndex,
  onToggleSelect,
}: MediaGridTileProps) {
  const isSelected = badgeNumber > 0;
  const isVideo = asset.mediaType === 'video';

  return (
    <View style={[styles.tile, { width: tileSize, height: tileSize }]}>
      {/* 主体：点图片进全屏预览（与右上角勾选按钮为同级兄弟节点，消除 iOS 嵌套 Pressable 响应延迟） */}
      <Pressable
        onPress={() => onPreviewIndex(index)}
        accessibilityRole="button"
        accessibilityLabel="全屏预览"
        style={StyleSheet.absoluteFill}
      >
        <Image
          source={{ uri: asset.uri }}
          recyclingKey={asset.id}
          cachePolicy="memory-disk"
          contentFit="cover"
          transition={0}
          style={StyleSheet.absoluteFill}
        />
        {isSelected ? <View pointerEvents="none" style={styles.selectedScrim} /> : null}
        {isVideo ? (
          <View pointerEvents="none" style={styles.videoTag}>
            <Ionicons name="play" size={10} color="#ffffff" />
            <Text style={styles.videoTagText}>{formatVideoDuration(asset.duration)}</Text>
          </View>
        ) : null}
      </Pressable>

      {/* 右上角独立 38×38 勾选热区：零冲突、零延迟 */}
      <Pressable
        onPress={() => onToggleSelect(asset.id)}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: isSelected }}
        accessibilityLabel={isSelected ? '取消选择' : '选择'}
        style={styles.badgeHitArea}
      >
        <View
          style={[
            styles.badge,
            isSelected
              ? { backgroundColor: accentColor, borderColor: '#ffffff' }
              : styles.badgeUnselected,
          ]}
        >
          {isSelected ? (
            isSingle ? (
              <Ionicons name="checkmark" size={14} color="#ffffff" />
            ) : (
              <Text style={styles.badgeText}>{badgeNumber}</Text>
            )
          ) : null}
        </View>
      </Pressable>
    </View>
  );
});

// ── 3. 全屏预览单页（iOS 原生 ScrollView 丝滑捏合缩放 + Android 双指缩放/平移 + 双击放大） ──
interface AndroidZoomBridge {
  scale: number;
  offsetX: number;
  offsetY: number;
  pinchStartDist: number;
  pinchStartScale: number;
  panStartX: number;
  panStartY: number;
  isPinching: boolean;
  lastTapAt: number;
  tapTimer: ReturnType<typeof setTimeout> | null;
  width: number;
  height: number;
  onZoomChange: (zoomed: boolean) => void;
  onSingleTap: () => void;
}

function touchDistance(touches: readonly { pageX: number; pageY: number }[]): number {
  if (touches.length < 2) return 0;
  const dx = touches[0]!.pageX - touches[1]!.pageX;
  const dy = touches[0]!.pageY - touches[1]!.pageY;
  return Math.hypot(dx, dy);
}

function createAndroidZoomBundle(
  scaleAnim: Animated.Value,
  txAnim: Animated.Value,
  tyAnim: Animated.Value,
  width: number,
  height: number,
  onZoomChange: (zoomed: boolean) => void,
  onSingleTap: () => void,
) {
  const b: AndroidZoomBridge = {
    scale: 1,
    offsetX: 0,
    offsetY: 0,
    pinchStartDist: 0,
    pinchStartScale: 1,
    panStartX: 0,
    panStartY: 0,
    isPinching: false,
    lastTapAt: 0,
    tapTimer: null,
    width,
    height,
    onZoomChange,
    onSingleTap,
  };

  const clampPan = (x: number, y: number, s: number) => {
    const maxX = Math.max(0, ((s - 1) * b.width) / 2);
    const maxY = Math.max(0, ((s - 1) * b.height) / 2);
    return {
      x: Math.max(-maxX, Math.min(maxX, x)),
      y: Math.max(-maxY, Math.min(maxY, y)),
    };
  };

  const animateTo = (nextScale: number, nextX: number, nextY: number) => {
    b.scale = nextScale;
    b.offsetX = nextX;
    b.offsetY = nextY;
    b.onZoomChange(nextScale > 1.05);
    Animated.parallel([
      Animated.spring(scaleAnim, { toValue: nextScale, damping: 20, stiffness: 240, useNativeDriver: true }),
      Animated.spring(txAnim, { toValue: nextX, damping: 20, stiffness: 240, useNativeDriver: true }),
      Animated.spring(tyAnim, { toValue: nextY, damping: 20, stiffness: 240, useNativeDriver: true }),
    ]).start();
  };

  const panResponder = PanResponder.create({
    onStartShouldSetPanResponder: (evt) => evt.nativeEvent.touches.length >= 2,
    onMoveShouldSetPanResponder: (evt, gs) => {
      if (evt.nativeEvent.touches.length >= 2) return true;
      return b.scale > 1.05 && (Math.abs(gs.dx) > 4 || Math.abs(gs.dy) > 4);
    },
    onPanResponderGrant: (evt) => {
      const touches = evt.nativeEvent.touches;
      if (touches.length >= 2) {
        b.isPinching = true;
        b.pinchStartDist = Math.max(1, touchDistance(touches));
        b.pinchStartScale = b.scale;
      } else {
        b.isPinching = false;
        b.panStartX = b.offsetX;
        b.panStartY = b.offsetY;
      }
    },
    onPanResponderMove: (evt, gs) => {
      const touches = evt.nativeEvent.touches;
      if (touches.length >= 2) {
        if (!b.isPinching) {
          b.isPinching = true;
          b.pinchStartDist = Math.max(1, touchDistance(touches));
          b.pinchStartScale = b.scale;
        }
        const dist = touchDistance(touches);
        const nextScale = Math.max(0.85, Math.min(4, b.pinchStartScale * (dist / b.pinchStartDist)));
        b.scale = nextScale;
        scaleAnim.setValue(nextScale);
        b.onZoomChange(nextScale > 1.05);
      } else if (!b.isPinching && b.scale > 1.05) {
        const clamped = clampPan(b.panStartX + gs.dx, b.panStartY + gs.dy, b.scale);
        b.offsetX = clamped.x;
        b.offsetY = clamped.y;
        txAnim.setValue(clamped.x);
        tyAnim.setValue(clamped.y);
      }
    },
    onPanResponderRelease: () => {
      b.isPinching = false;
      if (b.scale < 1.05) {
        animateTo(1, 0, 0);
      } else {
        const clamped = clampPan(b.offsetX, b.offsetY, b.scale);
        animateTo(Math.min(4, b.scale), clamped.x, clamped.y);
      }
    },
    onPanResponderTerminate: () => {
      b.isPinching = false;
      if (b.scale < 1.05) animateTo(1, 0, 0);
    },
  });

  const handlePress = () => {
    const now = Date.now();
    if (now - b.lastTapAt < 250) {
      if (b.tapTimer) {
        clearTimeout(b.tapTimer);
        b.tapTimer = null;
      }
      if (b.scale > 1.05) {
        animateTo(1, 0, 0);
      } else {
        animateTo(2.5, 0, 0);
      }
    } else {
      b.tapTimer = setTimeout(() => {
        b.tapTimer = null;
        b.onSingleTap();
      }, 250);
    }
    b.lastTapAt = now;
  };

  return {
    panHandlers: panResponder.panHandlers,
    handlePress,
    reset: () => {
      if (b.tapTimer) {
        clearTimeout(b.tapTimer);
        b.tapTimer = null;
      }
      b.scale = 1;
      b.offsetX = 0;
      b.offsetY = 0;
      scaleAnim.setValue(1);
      txAnim.setValue(0);
      tyAnim.setValue(0);
    },
    sync: (w: number, h: number, onZ: (z: boolean) => void, onTap: () => void) => {
      b.width = w;
      b.height = h;
      b.onZoomChange = onZ;
      b.onSingleTap = onTap;
    },
  };
}

function setVideoPlayerMuted(player: VideoPlayer, muted: boolean) {
  player.muted = muted;
}

// ── 3a. 全屏视频真机预览播放器（仅当前页为视频时按需挂载，支持播放/暂停/拖动进度条/静音） ──
interface PickerVideoPreviewPlayerProps {
  asset: MediaLibrary.Asset;
  width: number;
  height: number;
  bottomOffset: number;
  chromeVisible: boolean;
  onScrubbingChange: (scrubbing: boolean) => void;
  onSingleTap: () => void;
}

const PickerVideoPreviewPlayer = memo(function PickerVideoPreviewPlayer({
  asset,
  width,
  height,
  bottomOffset,
  chromeVisible,
  onScrubbingChange,
  onSingleTap,
}: PickerVideoPreviewPlayerProps) {
  const [playableUri, setPlayableUri] = useState<string | null>(
    /^file:|^content:|^https?:/i.test(asset.uri) ? asset.uri : null,
  );
  const [playing, setPlaying] = useState(true);
  const [muted, setMuted] = useState(false);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(() => Math.max(0, asset.duration || 0));
  const [videoReady, setVideoReady] = useState(false);

  const trackWidthRef = useRef(1);
  const trackPageXRef = useRef(0);
  const trackRef = useRef<ComponentRef<typeof View>>(null);
  const scrubbingRef = useRef(false);
  const scrubWasPlayingRef = useRef(true);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      let resolved = asset.uri;
      try {
        const info = await MediaLibrary.getAssetInfoAsync(asset, {
          shouldDownloadFromNetwork: true,
        });
        if (info?.localUri) resolved = info.localUri;
      } catch {}
      if (!cancelled) setPlayableUri(resolved);
    })();
    return () => {
      cancelled = true;
    };
  }, [asset]);

  const player = useVideoPlayer(null, (p) => {
    p.loop = true;
    p.muted = false;
    p.audioMixingMode = 'mixWithOthers';
  });

  useEffect(() => {
    if (!player || !playableUri) return undefined;
    let alive = true;
    void (async () => {
      try {
        await player.replaceAsync(playableUri);
        if (!alive) return;
        player.play();
      } catch {}
    })();

    const statusSub = player.addListener('statusChange', (ev) => {
      if (ev.status === 'readyToPlay') {
        setVideoReady(true);
        try {
          const dur = Number(player.duration);
          if (Number.isFinite(dur) && dur > 0) setDuration(dur);
        } catch {}
      }
    });
    const playSub = player.addListener('playingChange', (ev) => {
      setPlaying(ev.isPlaying);
    });
    const timer = setInterval(() => {
      if (scrubbingRef.current) return;
      try {
        const cur = Number(player.currentTime);
        const dur = Number(player.duration);
        if (Number.isFinite(cur) && cur >= 0) setPosition(cur);
        if (Number.isFinite(dur) && dur > 0) setDuration(dur);
      } catch {}
    }, 200);

    return () => {
      alive = false;
      statusSub.remove();
      playSub.remove();
      clearInterval(timer);
    };
  }, [player, playableUri]);

  const togglePlay = useCallback(() => {
    haptic.light();
    if (!player) return;
    if (player.playing) {
      player.pause();
      setPlaying(false);
    } else {
      player.play();
      setPlaying(true);
    }
  }, [player]);

  const toggleMute = useCallback(() => {
    haptic.selection();
    setMuted((prev) => {
      const next = !prev;
      if (player) setVideoPlayerMuted(player, next);
      return next;
    });
  }, [player]);

  const seekToPageX = useCallback(
    (pageX: number, commit: boolean) => {
      const w = Math.max(1, trackWidthRef.current);
      const ratio = Math.max(0, Math.min(1, (pageX - trackPageXRef.current) / w));
      const target = ratio * Math.max(0, duration);
      setPosition(target);
      if (player && Number.isFinite(target)) {
        try {
          setPlayerCurrentTime(player, target);
          if (commit && scrubWasPlayingRef.current) {
            player.play();
            setPlaying(true);
          }
        } catch {}
      }
    },
    [duration, player],
  );

  const progress = duration > 0 ? Math.max(0, Math.min(1, position / duration)) : 0;

  return (
    <View style={{ width, height, backgroundColor: '#000000' }}>
      {/* 首帧解码完成前先展示本地缩略图，零黑屏闪烁 */}
      {!videoReady ? (
        <Image
          source={{ uri: asset.uri }}
          recyclingKey={`preview_vid_poster_${asset.id}`}
          cachePolicy="memory-disk"
          contentFit="contain"
          transition={0}
          style={StyleSheet.absoluteFill}
        />
      ) : null}

      {playableUri ? (
        <VideoView
          player={player}
          style={StyleSheet.absoluteFill}
          contentFit="contain"
          nativeControls={false}
        />
      ) : null}

      {/* 点击画面切换顶底栏；暂停态中央显示播放圆钮 */}
      <Pressable onPress={onSingleTap} style={StyleSheet.absoluteFill}>
        {!playing ? (
          <View style={styles.videoCenterOverlay} pointerEvents="box-none">
            <Pressable
              onPress={togglePlay}
              accessibilityRole="button"
              accessibilityLabel="播放视频"
              style={({ pressed }) => [styles.videoCenterPlayBtn, pressed && styles.pressed]}
            >
              <Ionicons name="play" size={30} color="#ffffff" style={{ marginLeft: 3 }} />
            </Pressable>
          </View>
        ) : null}
      </Pressable>

      {/* 视频预览进度控制条（悬浮于底部「原图 / 发送」栏上方） */}
      {chromeVisible ? (
        <View style={[styles.videoPreviewBar, { bottom: bottomOffset }]}>
          <Pressable
            onPress={togglePlay}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={playing ? '暂停视频' : '播放视频'}
            style={styles.videoControlIconBtn}
          >
            <Ionicons name={playing ? 'pause' : 'play'} size={18} color="#ffffff" />
          </Pressable>

          <Text style={styles.videoTimeLabel}>{formatVideoDuration(position)}</Text>

          <View
            ref={trackRef}
            style={styles.videoTrackHit}
            onLayout={(e) => {
              trackWidthRef.current = Math.max(1, e.nativeEvent.layout.width);
              trackRef.current?.measureInWindow((x) => {
                if (Number.isFinite(x)) trackPageXRef.current = x;
              });
            }}
            onStartShouldSetResponder={() => true}
            onMoveShouldSetResponder={() => true}
            onResponderGrant={(e) => {
              scrubbingRef.current = true;
              scrubWasPlayingRef.current = Boolean(player?.playing);
              try {
                player?.pause();
              } catch {}
              onScrubbingChange(true);
              const pageX = e.nativeEvent.pageX;
              trackRef.current?.measureInWindow((x) => {
                if (Number.isFinite(x)) trackPageXRef.current = x;
                seekToPageX(pageX, false);
              });
            }}
            onResponderMove={(e) => {
              seekToPageX(e.nativeEvent.pageX, false);
            }}
            onResponderRelease={(e) => {
              seekToPageX(e.nativeEvent.pageX, true);
              scrubbingRef.current = false;
              onScrubbingChange(false);
            }}
            onResponderTerminate={() => {
              scrubbingRef.current = false;
              onScrubbingChange(false);
            }}
          >
            <View style={styles.videoTrackBg}>
              <View style={[styles.videoTrackFill, { width: `${progress * 100}%` }]} />
            </View>
            <View style={[styles.videoTrackThumb, { left: `${progress * 100}%` }]} />
          </View>

          <Text style={styles.videoTimeLabel}>{formatVideoDuration(duration)}</Text>

          <Pressable
            onPress={toggleMute}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={muted ? '取消静音' : '静音'}
            style={styles.videoControlIconBtn}
          >
            <Ionicons name={muted ? 'volume-mute' : 'volume-high'} size={18} color="#ffffff" />
          </Pressable>
        </View>
      ) : null}
    </View>
  );
});

interface PickerPreviewPageProps {
  asset: MediaLibrary.Asset;
  width: number;
  height: number;
  bottomOffset: number;
  isActive: boolean;
  chromeVisible: boolean;
  onZoomChange: (zoomed: boolean) => void;
  onSingleTap: () => void;
}

const PickerPreviewPage = memo(function PickerPreviewPage({
  asset,
  width,
  height,
  bottomOffset,
  isActive,
  chromeVisible,
  onZoomChange,
  onSingleTap,
}: PickerPreviewPageProps) {
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const lastTapRef = useRef(0);
  const tapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const iosZoomedRef = useRef(false);

  const [scaleAnim] = useState(() => new Animated.Value(1));
  const [txAnim] = useState(() => new Animated.Value(0));
  const [tyAnim] = useState(() => new Animated.Value(0));
  const [androidZoom] = useState(() =>
    createAndroidZoomBundle(scaleAnim, txAnim, tyAnim, width, height, onZoomChange, onSingleTap),
  );

  useEffect(() => {
    androidZoom.sync(width, height, onZoomChange, onSingleTap);
  }, [androidZoom, width, height, onZoomChange, onSingleTap]);

  // 划走当前页时自动复位缩放
  useEffect(() => {
    if (!isActive) {
      if (Platform.OS === 'ios') {
        if (iosZoomedRef.current) {
          iosZoomedRef.current = false;
          scrollRef.current
            ?.getScrollResponder()
            ?.scrollResponderZoomTo({ x: 0, y: 0, width, height, animated: false });
        }
      } else {
        androidZoom.reset();
      }
    }
  }, [isActive, width, height, androidZoom]);

  useEffect(
    () => () => {
      if (tapTimerRef.current) clearTimeout(tapTimerRef.current);
      androidZoom.reset();
    },
    [androidZoom],
  );

  const handleIOSPress = () => {
    const now = Date.now();
    if (now - lastTapRef.current < 250) {
      if (tapTimerRef.current) {
        clearTimeout(tapTimerRef.current);
        tapTimerRef.current = null;
      }
      const responder = scrollRef.current?.getScrollResponder();
      if (iosZoomedRef.current) {
        responder?.scrollResponderZoomTo({ x: 0, y: 0, width, height, animated: true });
        iosZoomedRef.current = false;
        onZoomChange(false);
      } else {
        responder?.scrollResponderZoomTo({
          x: width * 0.25,
          y: height * 0.25,
          width: width * 0.5,
          height: height * 0.5,
          animated: true,
        });
        iosZoomedRef.current = true;
        onZoomChange(true);
      }
    } else {
      tapTimerRef.current = setTimeout(() => {
        tapTimerRef.current = null;
        onSingleTap();
      }, 250);
    }
    lastTapRef.current = now;
  };

  const isVideo = asset.mediaType === 'video';

  if (isVideo) {
    if (isActive) {
      return (
        <PickerVideoPreviewPlayer
          asset={asset}
          width={width}
          height={height}
          bottomOffset={bottomOffset}
          chromeVisible={chromeVisible}
          onScrubbingChange={onZoomChange}
          onSingleTap={onSingleTap}
        />
      );
    }
    return (
      <View style={{ width, height, backgroundColor: '#000000' }}>
        <Image
          source={{ uri: asset.uri }}
          recyclingKey={`preview_${asset.id}`}
          cachePolicy="memory-disk"
          contentFit="contain"
          transition={0}
          style={{ width, height }}
        />
        <View style={styles.videoCenterOverlay} pointerEvents="none">
          <View style={styles.videoCenterPlayBtn}>
            <Ionicons name="play" size={30} color="#ffffff" style={{ marginLeft: 3 }} />
          </View>
        </View>
      </View>
    );
  }

  if (Platform.OS === 'ios') {
    return (
      <View style={{ width, height, backgroundColor: '#000000' }}>
        <ScrollView
          ref={scrollRef}
          maximumZoomScale={4}
          minimumZoomScale={1}
          bouncesZoom
          centerContent
          showsHorizontalScrollIndicator={false}
          showsVerticalScrollIndicator={false}
          scrollEventThrottle={16}
          onScroll={(e) => {
            const z = (e.nativeEvent.zoomScale ?? 1) > 1.05;
            if (iosZoomedRef.current !== z) {
              iosZoomedRef.current = z;
              onZoomChange(z);
            }
          }}
          contentContainerStyle={{ width, height, alignItems: 'center', justifyContent: 'center' }}
        >
          <Pressable onPress={handleIOSPress} style={{ width, height }}>
            <Image
              source={{ uri: asset.uri }}
              recyclingKey={`preview_${asset.id}`}
              cachePolicy="memory-disk"
              contentFit="contain"
              transition={0}
              style={{ width, height }}
            />
          </Pressable>
        </ScrollView>
      </View>
    );
  }

  return (
    <View
      style={{ width, height, backgroundColor: '#000000', overflow: 'hidden' }}
      {...androidZoom.panHandlers}
    >
      <Pressable onPress={androidZoom.handlePress} style={{ width, height }}>
        <Animated.View
          style={{
            width,
            height,
            transform: [{ translateX: txAnim }, { translateY: tyAnim }, { scale: scaleAnim }],
          }}
        >
          <Image
            source={{ uri: asset.uri }}
            recyclingKey={`preview_${asset.id}`}
            cachePolicy="memory-disk"
            contentFit="contain"
            transition={0}
            style={{ width, height }}
          />
        </Animated.View>
      </Pressable>
    </View>
  );
});

/**
 * 全局自制相册媒体选择抽屉（还原 Figma `294:849` + `295:940`）：
 * - 纯原生线程 120fps 跟手拖动展开 / 收回 / 关闭（拖动与收回全程零重渲染）；
 * - 网格项 `React.memo` + 同级勾选热区，iOS / Android 点击零延迟；
 * - 支持全屏预览左右滑动翻页、双指捏合与双击放大缩小、以及勾选「原图」；
 * - 内置权限检查去重、按类型缓存与瞬态重试，连续打开秒出照片不空白。
 */
export default function ChatMediaPickerSheet({
  visible,
  onClose,
  onSendAssets,
  onFallbackSystemPicker,
  mediaTypes = 'all',
  maxSelection = 9,
  title,
  confirmLabel = '发送',
  showOriginalToggle,
  inline = false,
}: ChatMediaPickerSheetProps) {
  const { isDark } = useAppTheme();
  const palette = isDark ? chatColors.dark : chatColors.light;
  const font = useSharedTypography();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();

  const expandedY = Math.max(insets.top + 6, 16);
  const collapsedHeight = Math.min(height * 0.66, 560);
  const collapsedY = Math.max(expandedY + 96, Math.round(height - collapsedHeight));
  const sheetHeight = Math.max(320, height - expandedY);

  const [mounted, setMounted] = useState(visible);
  const [useOriginal, setUseOriginal] = useState(false);
  const [loading, setLoading] = useState(false);
  const [prevVisible, setPrevVisible] = useState(visible);
  const [assets, setAssets] = useState<MediaLibrary.Asset[]>(
    () => cachedAssetsByKind[mediaTypes]?.assets ?? [],
  );
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [previewIndex, setPreviewIndex] = useState<number | null>(null);
  const [previewZoomed, setPreviewZoomed] = useState(false);
  const [previewChromeVisible, setPreviewChromeVisible] = useState(true);
  const [previewAnim] = useState(() => new Animated.Value(0));
  const [previewChromeOpacity] = useState(() => new Animated.Value(1));
  const previewClosingRef = useRef(false);
  const [permissionDenied, setPermissionDenied] = useState(false);
  const [limitedAccess, setLimitedAccess] = useState(false);
  const [resolving, setResolving] = useState(false);

  const endCursorRef = useRef<string | undefined>(cachedAssetsByKind[mediaTypes]?.endCursor);
  const hasNextPageRef = useRef(Boolean(cachedAssetsByKind[mediaTypes]?.hasNextPage));
  const loadingMoreRef = useRef(false);
  const loadGenRef = useRef(0);
  const closingSelfRef = useRef(false);
  // iOS 网格内手指主动下拉跟踪（区分主动回拉与惯性回弹，绝不因惯性回弹误关）
  const iosGridDraggingRef = useRef(false);
  const iosGridPullRef = useRef(0);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  const [backdropOpacity] = useState(() => new Animated.Value(0));
  const [sheetTranslateY] = useState(() => new Animated.Value(height));
  const [dragCtrl] = useState(() =>
    createSheetDragBundle({ expandedY, collapsedY, screenHeight: height }, sheetTranslateY),
  );
  useEffect(() => () => dragCtrl.dispose(), [dragCtrl]);

  const columns = width >= 768 ? 5 : 4;
  const tileGap = 3;
  const tileSize = Math.floor((width - tileGap * (columns - 1)) / columns);
  const rowHeight = tileSize + tileGap;
  const effectiveMax = Math.max(1, maxSelection);
  const isSingle = effectiveMax === 1;
  const originalToggleVisible =
    typeof showOriginalToggle === 'boolean' ? showOriginalToggle : mediaTypes !== 'video';

  const resolvedTitle =
    title ?? (mediaTypes === 'photo' ? '选择照片' : mediaTypes === 'video' ? '选择视频' : '照片与视频');
  const emptyText =
    mediaTypes === 'photo'
      ? '相册暂无照片'
      : mediaTypes === 'video'
        ? '相册暂无视频'
        : '相册暂无照片或视频';

  const animateSnap = useCallback(
    (target: 'expanded' | 'collapsed' | 'closed') => {
      if (target === 'closed') {
        if (closingSelfRef.current) return;
        closingSelfRef.current = true;
        iosGridDraggingRef.current = false;
        iosGridPullRef.current = 0;
        haptic.light();
        dragCtrl.setExpandedState(false);
        backdropOpacity.stopAnimation();
        sheetTranslateY.stopAnimation();
        Animated.parallel([
          Animated.timing(backdropOpacity, {
            toValue: 0,
            duration: 240,
            easing: Easing.out(Easing.cubic),
            useNativeDriver: true,
          }),
          // 收回与展开使用完全相同的弹簧速度参数
          Animated.spring(sheetTranslateY, {
            toValue: height,
            ...SHEET_SPRING,
          }),
        ]).start(() => {
          setMounted(false);
          onCloseRef.current();
        });
        return;
      }

      const toVal = target === 'expanded' ? expandedY : collapsedY;
      const nextExpanded = target === 'expanded';
      if (dragCtrl.isExpanded() !== nextExpanded) {
        haptic.light();
      }
      dragCtrl.setExpandedState(nextExpanded);
      sheetTranslateY.stopAnimation();
      Animated.spring(sheetTranslateY, {
        toValue: toVal,
        ...SHEET_SPRING,
      }).start();
    },
    [backdropOpacity, sheetTranslateY, height, expandedY, collapsedY, dragCtrl],
  );

  useEffect(() => {
    dragCtrl.setGeometry(expandedY, collapsedY, height, animateSnap);
  }, [dragCtrl, expandedY, collapsedY, height, animateSnap]);

  // 渲染期同步打开状态：缓存命中则秒出，未命中则首帧直接出骨架不闪空态
  if (visible !== prevVisible) {
    setPrevVisible(visible);
    if (visible) {
      const cached = cachedAssetsByKind[mediaTypes];
      setMounted(true);
      setSelectedIds([]);
      setPreviewIndex(null);
      setPreviewZoomed(false);
      setPreviewChromeVisible(true);
      setUseOriginal(false);
      setPermissionDenied(false);
      setLimitedAccess(false);
      if (cached && cached.assets.length > 0) {
        setAssets(cached.assets);
        setLoading(false);
      } else {
        setAssets([]);
        setLoading(true);
      }
    }
  }

  // 进场 / 外部关闭动画（避免与 animateSnap('closed') 重复播放二次动画）
  useEffect(() => {
    if (visible) {
      closingSelfRef.current = false;
      dragCtrl.setExpandedState(false, collapsedY);
      backdropOpacity.stopAnimation();
      sheetTranslateY.stopAnimation();
      backdropOpacity.setValue(0);
      sheetTranslateY.setValue(height);

      Animated.parallel([
        Animated.timing(backdropOpacity, {
          toValue: 1,
          duration: 240,
          easing: Easing.out(Easing.cubic),
          useNativeDriver: true,
        }),
        Animated.spring(sheetTranslateY, {
          toValue: collapsedY,
          ...SHEET_SPRING,
        }),
      ]).start();
      return undefined;
    }

    if (!mounted || closingSelfRef.current) return undefined;
    let alive = true;
    Animated.parallel([
      Animated.timing(backdropOpacity, {
        toValue: 0,
        duration: 240,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }),
      Animated.spring(sheetTranslateY, {
        toValue: height,
        ...SHEET_SPRING,
      }),
    ]).start(() => {
      if (alive) setMounted(false);
    });
    return () => {
      alive = false;
    };
  }, [visible, mounted, height, collapsedY, backdropOpacity, sheetTranslateY, dragCtrl]);

  const fetchFirstPage = useCallback(
    async (gen: number) => {
      const hasCached = Boolean(cachedAssetsByKind[mediaTypes]?.assets.length);
      try {
        const perm = await ensureMediaPermission();
        if (loadGenRef.current !== gen) return;
        setLimitedAccess(perm.limited);
        if (!perm.granted) {
          setPermissionDenied(true);
          if (!hasCached) setAssets([]);
          setLoading(false);
          return;
        }
        setPermissionDenied(false);

        const loadOnce = () =>
          MediaLibrary.getAssetsAsync({
            first: 36,
            mediaType: resolveMediaTypes(mediaTypes),
            sortBy: [[MediaLibrary.SortBy.creationTime, false]],
          });

        let page: MediaLibrary.PagedInfo<MediaLibrary.Asset>;
        try {
          page = await loadOnce();
        } catch {
          await new Promise((r) => setTimeout(r, 220));
          if (loadGenRef.current !== gen) return;
          page = await loadOnce();
        }

        if (loadGenRef.current !== gen) return;
        const list = page.assets || [];
        endCursorRef.current = page.endCursor;
        hasNextPageRef.current = Boolean(page.hasNextPage);
        const prevList = cachedAssetsByKind[mediaTypes]?.assets;
        const isIdentical =
          Boolean(prevList) &&
          prevList!.length === list.length &&
          prevList!.slice(0, 12).every((a, i) => a.id === list[i]?.id);
        cachedAssetsByKind[mediaTypes] = {
          assets: list,
          endCursor: page.endCursor,
          hasNextPage: Boolean(page.hasNextPage),
        };
        if (!isIdentical) {
          setAssets(list);
        }
        setLoading(false);
      } catch {
        if (loadGenRef.current !== gen) return;
        setLoading(false);
      }
    },
    [mediaTypes],
  );

  useEffect(() => {
    if (!visible) return;
    loadingMoreRef.current = false;
    const cached = cachedAssetsByKind[mediaTypes];
    endCursorRef.current = cached?.endCursor;
    hasNextPageRef.current = Boolean(cached?.hasNextPage);

    const gen = loadGenRef.current + 1;
    loadGenRef.current = gen;

    // 无论首次打开还是缓存打开，都先让 230ms 进场弹簧动画满帧跑完，再发起原生相册读取，彻底消除首次点击卡顿
    const refreshTimer = setTimeout(() => {
      if (loadGenRef.current === gen) void fetchFirstPage(gen);
    }, 230);
    return () => {
      clearTimeout(refreshTimer);
      loadGenRef.current += 1;
    };
  }, [visible, mediaTypes, fetchFirstPage]);

  const handleLoadMore = useCallback(async () => {
    if (!hasNextPageRef.current || loadingMoreRef.current || !endCursorRef.current) return;
    loadingMoreRef.current = true;
    const gen = loadGenRef.current;
    try {
      const page = await MediaLibrary.getAssetsAsync({
        first: 80,
        after: endCursorRef.current,
        mediaType: resolveMediaTypes(mediaTypes),
        sortBy: [[MediaLibrary.SortBy.creationTime, false]],
      });
      if (loadGenRef.current !== gen) return;
      endCursorRef.current = page.endCursor;
      hasNextPageRef.current = Boolean(page.hasNextPage);
      if (page.assets?.length) {
        setAssets((prev) => {
          const existing = new Set(prev.map((a) => a.id));
          const extra = page.assets.filter((a) => !existing.has(a.id));
          const merged = extra.length ? [...prev, ...extra] : prev;
          cachedAssetsByKind[mediaTypes] = {
            assets: merged,
            endCursor: page.endCursor,
            hasNextPage: Boolean(page.hasNextPage),
          };
          return merged;
        });
      }
    } catch {
      hasNextPageRef.current = false;
    } finally {
      loadingMoreRef.current = false;
    }
  }, [mediaTypes]);

  const handleGridScrollBeginDrag = useCallback(() => {
    iosGridDraggingRef.current = true;
    iosGridPullRef.current = 0;
  }, []);

  const handleGridScroll = useCallback(
    (e: NativeSyntheticEvent<NativeScrollEvent>) => {
      const y = e.nativeEvent.contentOffset.y;
      dragCtrl.setGridScrollY(y);
      // 半展开态向上浏览网格 → 自动丝滑展开全屏
      if (!dragCtrl.isExpanded() && y > 28) {
        animateSnap('expanded');
        return;
      }
      // iOS 网格内手指主动在顶部往下回拉时，整个抽屉实时跟手下移；惯性回弹（手指已松开）完全忽略
      if (Platform.OS === 'ios' && iosGridDraggingRef.current && !closingSelfRef.current) {
        const baseY = dragCtrl.isExpanded() ? expandedY : collapsedY;
        if (y < 0) {
          const pull = Math.abs(y);
          iosGridPullRef.current = pull;
          sheetTranslateY.setValue(Math.min(height, baseY + pull * 1.35));
        } else if (iosGridPullRef.current > 0) {
          iosGridPullRef.current = 0;
          sheetTranslateY.setValue(baseY);
        }
      }
    },
    [dragCtrl, animateSnap, expandedY, collapsedY, height, sheetTranslateY],
  );

  const handleGridScrollEndDrag = useCallback(() => {
    const wasDragging = iosGridDraggingRef.current;
    const pull = iosGridPullRef.current;
    iosGridDraggingRef.current = false;
    iosGridPullRef.current = 0;
    if (Platform.OS !== 'ios' || !wasDragging || pull <= 0 || closingSelfRef.current) return;

    // iOS 列表回弹系数约 0.55×，y = -115 ≈ 真实手指下拉 ~210px（约屏高 25%），大幅回拉才关闭，小幅回拉平滑弹回
    const closePullThreshold = dragCtrl.isExpanded()
      ? Math.max(115, height * 0.135)
      : Math.max(85, height * 0.1);
    if (pull >= closePullThreshold) {
      animateSnap('closed');
    } else {
      animateSnap(dragCtrl.isExpanded() ? 'expanded' : 'collapsed');
    }
  }, [dragCtrl, height, animateSnap]);

  const toggleSelect = useCallback(
    (id: string) => {
      haptic.selection();
      setSelectedIds((prev) => {
        if (prev.includes(id)) return prev.filter((x) => x !== id);
        if (isSingle) return [id];
        if (prev.length >= effectiveMax) return prev;
        return [...prev, id];
      });
    },
    [isSingle, effectiveMax],
  );

  const openPreviewAt = useCallback(
    (index: number) => {
      haptic.light();
      previewClosingRef.current = false;
      setPreviewZoomed(false);
      setPreviewChromeVisible(true);
      previewChromeOpacity.setValue(1);
      previewAnim.stopAnimation();
      previewAnim.setValue(0);
      setPreviewIndex(index);
      Animated.timing(previewAnim, {
        toValue: 1,
        duration: 210,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }).start();
    },
    [previewAnim, previewChromeOpacity],
  );

  const closePreview = useCallback(() => {
    if (previewClosingRef.current) return;
    previewClosingRef.current = true;
    haptic.light();
    previewAnim.stopAnimation();
    Animated.timing(previewAnim, {
      toValue: 0,
      duration: 175,
      easing: Easing.in(Easing.cubic),
      useNativeDriver: true,
    }).start(() => {
      previewClosingRef.current = false;
      setPreviewZoomed(false);
      setPreviewIndex(null);
    });
  }, [previewAnim]);

  const togglePreviewChrome = useCallback(() => {
    setPreviewChromeVisible((prev) => {
      const next = !prev;
      previewChromeOpacity.stopAnimation();
      Animated.timing(previewChromeOpacity, {
        toValue: next ? 1 : 0,
        duration: 160,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }).start();
      return next;
    });
  }, [previewChromeOpacity]);

  const selectedBadgeMap = useMemo(() => {
    const map = new Map<string, number>();
    selectedIds.forEach((id, i) => map.set(id, i + 1));
    return map;
  }, [selectedIds]);

  const renderGridItem = useCallback(
    ({ item, index }: { item: MediaLibrary.Asset; index: number }) => (
      <MediaGridTile
        asset={item}
        index={index}
        tileSize={tileSize}
        badgeNumber={selectedBadgeMap.get(item.id) ?? 0}
        isSingle={isSingle}
        accentColor={palette.accent}
        onPreviewIndex={openPreviewAt}
        onToggleSelect={toggleSelect}
      />
    ),
    [tileSize, selectedBadgeMap, isSingle, palette.accent, openPreviewAt, toggleSelect],
  );

  // 注意：React Native 多列 FlatList（numColumns > 1）的 getItemLayout 接收的是「行索引」，
  //       必须按 rowHeight * rowIndex 计算，不能再除以 columns（否则相邻 4 行 offset 相同导致乱序闪烁）
  const getGridItemLayout = useCallback(
    (_: ArrayLike<MediaLibrary.Asset> | null | undefined, index: number) => ({
      length: rowHeight,
      offset: rowHeight * index,
      index,
    }),
    [rowHeight],
  );

  const videoPreviewBottomOffset = Math.max(insets.bottom + 72, 82);

  const renderPreviewItem = useCallback(
    ({ item, index }: { item: MediaLibrary.Asset; index: number }) => (
      <PickerPreviewPage
        asset={item}
        width={width}
        height={height}
        bottomOffset={videoPreviewBottomOffset}
        isActive={previewIndex === index}
        chromeVisible={previewChromeVisible}
        onZoomChange={setPreviewZoomed}
        onSingleTap={togglePreviewChrome}
      />
    ),
    [width, height, videoPreviewBottomOffset, previewIndex, previewChromeVisible, togglePreviewChrome],
  );

  const getPreviewItemLayout = useCallback(
    (_: ArrayLike<MediaLibrary.Asset> | null | undefined, index: number) => ({
      length: width,
      offset: width * index,
      index,
    }),
    [width],
  );

  const handleConfirmIds = async (targetIds: string[]) => {
    if (!targetIds.length || resolving) return;
    setResolving(true);
    haptic.medium();
    try {
      const picked: PickedMediaAsset[] = [];
      let failedIcloudCount = 0;
      for (const id of targetIds) {
        const asset = assets.find((a) => a.id === id);
        if (!asset) continue;
        let uri = asset.uri;
        try {
          const info = await MediaLibrary.getAssetInfoAsync(asset, {
            shouldDownloadFromNetwork: true,
          });
          if (info?.localUri) uri = info.localUri;
        } catch {}
        if (/^ph:\/\//i.test(uri)) {
          failedIcloudCount += 1;
          continue;
        }
        picked.push({
          uri,
          type: asset.mediaType === 'video' ? 'video' : 'image',
          width: asset.width,
          height: asset.height,
          duration: asset.duration,
          fileName: asset.filename,
          original: useOriginal,
        });
      }
      if (failedIcloudCount > 0 && picked.length === 0) {
        Alert.alert('iCloud 媒体未下载', '所选照片/视频尚未从 iCloud 下载到本机，请检查网络后重试。');
        return;
      }
      setPreviewIndex(null);
      closingSelfRef.current = true;
      setMounted(false);
      onCloseRef.current();
      if (picked.length > 0) onSendAssets(picked);
    } finally {
      setResolving(false);
    }
  };

  const handleConfirmSend = () => {
    void handleConfirmIds(selectedIds);
  };

  if (!mounted) return null;

  const confirmBtnText = resolving
    ? '处理中'
    : selectedIds.length > 0
      ? isSingle
        ? confirmLabel
        : `${confirmLabel} (${selectedIds.length})`
      : confirmLabel;

  const currentPreviewAsset =
    previewIndex !== null && previewIndex >= 0 && previewIndex < assets.length
      ? assets[previewIndex]!
      : null;

  // 原图底栏随打开/关闭平滑同步位移，在半屏与全屏之间拖动时稳稳贴合屏幕底部可见（纯原生驱动）
  const footerTranslateY = sheetTranslateY.interpolate({
    inputRange: [expandedY, collapsedY, height],
    outputRange: [0, 0, Math.max(120, height - collapsedY)],
    extrapolate: 'clamp',
  });

  const sheetContent = (
    <View style={[styles.root, inline && styles.inlineRoot]} pointerEvents="box-none">
      <Animated.View
        pointerEvents="none"
        style={[styles.backdropTint, { opacity: backdropOpacity }]}
      />
      <Pressable
        style={StyleSheet.absoluteFill}
        onPress={() => animateSnap('closed')}
        accessibilityRole="button"
        accessibilityLabel="关闭相册选择"
      />
      <Animated.View
        style={[
          styles.sheet,
          {
            height: sheetHeight,
            backgroundColor: palette.pageBg,
            paddingBottom: Math.max(insets.bottom, 10),
            transform: [{ translateY: sheetTranslateY }],
          },
        ]}
      >
        {/* 可拖动抓手 + 顶部标题栏：半屏上滑展开全屏，全屏后需大幅下拉顶部栏或点取消才退出 */}
        <View {...dragCtrl.panHandlers} style={styles.dragZone}>
          <Pressable
            onPress={() => {
              if (!dragCtrl.isExpanded()) animateSnap('expanded');
            }}
            style={styles.grabberWrap}
            accessibilityRole="button"
            accessibilityLabel="展开相册"
          >
            <View style={[styles.grabber, { backgroundColor: palette.mutedText }]} />
          </Pressable>

          <View style={[styles.header, { borderBottomColor: palette.divider }]}>
            <Pressable
              onPress={() => animateSnap('closed')}
              style={({ pressed }) => [styles.headerSideBtn, pressed && styles.pressed]}
            >
              <Text style={[styles.cancelText, font('400'), { color: palette.primaryText }]}>
                取消
              </Text>
            </Pressable>

            <Pressable
              onPress={() => {
                if (!dragCtrl.isExpanded()) animateSnap('expanded');
              }}
              style={styles.titleBtn}
            >
              <Text style={[styles.titleText, font('600'), { color: palette.primaryText }]}>
                {resolvedTitle}
              </Text>
            </Pressable>

            <Pressable
              disabled={selectedIds.length === 0 || resolving}
              onPress={handleConfirmSend}
              style={({ pressed }) => [
                styles.sendPill,
                {
                  backgroundColor:
                    selectedIds.length > 0 ? palette.accent : palette.divider,
                },
                pressed && styles.pressed,
              ]}
            >
              <Text
                style={[
                  styles.sendText,
                  font('600'),
                  { color: selectedIds.length > 0 ? '#ffffff' : palette.mutedText },
                ]}
              >
                {confirmBtnText}
              </Text>
            </Pressable>
          </View>
        </View>

        <View style={styles.bodyFlex} {...dragCtrl.gridPanHandlers}>
        {limitedAccess && !permissionDenied && onFallbackSystemPicker ? (
          <View style={[styles.limitedBanner, { borderBottomColor: palette.divider }]}>
            <Text style={[styles.limitedBannerText, font('400'), { color: palette.secondaryText }]} numberOfLines={1}>
              仅授权部分照片，也可使用系统相册
            </Text>
            <Pressable
              onPress={() => {
                haptic.light();
                closingSelfRef.current = true;
                setMounted(false);
                onClose();
                setTimeout(() => {
                  onFallbackSystemPicker();
                }, Platform.OS === 'ios' ? 360 : 60);
              }}
              style={({ pressed }) => [pressed && styles.pressed]}
            >
              <Text style={[styles.limitedBannerBtn, font('600'), { color: palette.accent }]}>系统相册</Text>
            </Pressable>
          </View>
        ) : null}
        <SkeletonCrossfade
          loading={loading}
          delayMs={0}
          fadeMs={160}
          style={styles.bodyFlex}
          skeleton={<MediaGridSkeleton columns={columns} rows={5} dark={isDark} />}
        >
          {permissionDenied || assets.length === 0 ? (
            <View style={styles.center}>
              <Ionicons name="images-outline" size={40} color={palette.mutedText} />
              <Text style={[styles.emptyTitle, font('500'), { color: palette.primaryText }]}>
                {permissionDenied ? '未获得相册访问权限' : emptyText}
              </Text>
              {permissionDenied ? (
                <View style={{ alignItems: 'center', gap: 10 }}>
                  <Pressable
                    onPress={() => {
                      haptic.light();
                      if (onFallbackSystemPicker) {
                        closingSelfRef.current = true;
                        setMounted(false);
                        onClose();
                        // 等待当前 Modal 完成退场再拉起系统相册，规避 iOS 18/26 双 Modal 丢弃问题
                        setTimeout(() => {
                          onFallbackSystemPicker();
                        }, Platform.OS === 'ios' ? 360 : 60);
                      } else {
                        void Linking.openSettings();
                      }
                    }}
                    style={({ pressed }) => [pressed && styles.pressed]}
                  >
                    <GlassSurface dark={isDark} radius={22} style={styles.fallbackBtn}>
                      <Text style={[styles.fallbackText, font('600'), { color: palette.accent }]}>
                        {onFallbackSystemPicker ? '使用系统相册选择' : '前往系统设置开启权限'}
                      </Text>
                    </GlassSurface>
                  </Pressable>
                  {onFallbackSystemPicker ? (
                    <Pressable
                      onPress={() => {
                        haptic.light();
                        void Linking.openSettings();
                      }}
                      style={({ pressed }) => [pressed && styles.pressed, { paddingVertical: 6, paddingHorizontal: 12 }]}
                    >
                      <Text style={[styles.fallbackText, font('500'), { color: palette.secondaryText, fontSize: 13 }]}>
                        前往系统设置开启完整相册权限
                      </Text>
                    </Pressable>
                  ) : null}
                </View>
              ) : (
                <View style={{ alignItems: 'center', gap: 10 }}>
                  {onFallbackSystemPicker ? (
                    <Pressable
                      onPress={() => {
                        haptic.light();
                        closingSelfRef.current = true;
                        setMounted(false);
                        onClose();
                        setTimeout(() => {
                          onFallbackSystemPicker();
                        }, Platform.OS === 'ios' ? 360 : 60);
                      }}
                      style={({ pressed }) => [pressed && styles.pressed]}
                    >
                      <GlassSurface dark={isDark} radius={22} style={styles.fallbackBtn}>
                        <Text style={[styles.fallbackText, font('600'), { color: palette.accent }]}>
                          使用系统相册选择
                        </Text>
                      </GlassSurface>
                    </Pressable>
                  ) : null}
                  <Pressable
                    onPress={() => {
                      haptic.light();
                      setLoading(true);
                      const gen = loadGenRef.current + 1;
                      loadGenRef.current = gen;
                      void fetchFirstPage(gen);
                    }}
                    style={({ pressed }) => [pressed && styles.pressed]}
                  >
                    <GlassSurface dark={isDark} radius={22} style={styles.fallbackBtn}>
                      <Text style={[styles.fallbackText, font('600'), { color: onFallbackSystemPicker ? palette.secondaryText : palette.accent }]}>
                        重新读取相册
                      </Text>
                    </GlassSurface>
                  </Pressable>
                </View>
              )}
            </View>
          ) : (
            <FlatList
              data={assets}
              extraData={{ selectedIds, isDark }}
              key={columns}
              numColumns={columns}
              keyExtractor={(item) => item.id}
              renderItem={renderGridItem}
              getItemLayout={getGridItemLayout}
              initialNumToRender={12}
              maxToRenderPerBatch={8}
              windowSize={3}
              onScrollBeginDrag={handleGridScrollBeginDrag}
              onScroll={handleGridScroll}
              onScrollEndDrag={handleGridScrollEndDrag}
              scrollEventThrottle={16}
              columnWrapperStyle={{ gap: tileGap }}
              contentContainerStyle={{
                gap: tileGap,
                paddingBottom: originalToggleVisible ? collapsedY - expandedY + 72 : collapsedY - expandedY + 24,
              }}
              showsVerticalScrollIndicator={false}
              onEndReached={handleLoadMore}
              onEndReachedThreshold={0.4}
            />
          )}
        </SkeletonCrossfade>
        </View>
      </Animated.View>

      {/* 底部工具栏：原图勾选（半屏与全屏均贴底可见，随抽屉开关纯原生同步滑入滑出） */}
      {originalToggleVisible ? (
        <Animated.View
          style={[
            styles.footerBar,
            {
              backgroundColor: palette.pageBg,
              borderTopColor: palette.divider,
              paddingBottom: Math.max(insets.bottom + 4, 12),
              transform: [{ translateY: footerTranslateY }],
            },
          ]}
        >
          <Pressable
            onPress={() => {
              haptic.selection();
              setUseOriginal((prev) => !prev);
            }}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: useOriginal }}
            accessibilityLabel="发送原图"
            style={({ pressed }) => [styles.originalToggle, pressed && styles.pressed]}
          >
            <View
              style={[
                styles.originalCheck,
                useOriginal
                  ? { backgroundColor: palette.accent, borderColor: palette.accent }
                  : { borderColor: palette.secondaryText },
              ]}
            >
              {useOriginal ? <Ionicons name="checkmark" size={12} color="#ffffff" /> : null}
            </View>
            <Text
              style={[
                styles.originalLabel,
                font(useOriginal ? '600' : '500'),
                { color: useOriginal ? palette.accent : palette.primaryText },
              ]}
            >
              原图
            </Text>
          </Pressable>
        </Animated.View>
      ) : null}

      {/* 发送前全屏画廊预览：支持左右滑动翻页 + 双指/双击放大缩小 + 实时勾选 + 原图 */}
      {currentPreviewAsset !== null && previewIndex !== null ? (() => {
        const previewBadgeNum = selectedBadgeMap.get(currentPreviewAsset.id) ?? 0;
        const previewSelected = previewBadgeNum > 0;
        const previewSendIds = selectedIds.length > 0 ? selectedIds : [currentPreviewAsset.id];
        const previewBtnText = resolving
          ? '处理中'
          : !isSingle && selectedIds.length > 0
            ? `${confirmLabel} (${selectedIds.length})`
            : confirmLabel;

        const previewScale = previewAnim.interpolate({
          inputRange: [0, 1],
          outputRange: [0.92, 1],
        });

        return (
          <Animated.View
            style={[
              styles.previewOverlay,
              {
                opacity: previewAnim,
                transform: [{ scale: previewScale }],
              },
            ]}
          >
            <FlatList
              data={assets}
              horizontal
              pagingEnabled
              scrollEnabled={!previewZoomed}
              initialScrollIndex={previewIndex}
              getItemLayout={getPreviewItemLayout}
              keyExtractor={(item) => item.id}
              renderItem={renderPreviewItem}
              showsHorizontalScrollIndicator={false}
              windowSize={3}
              initialNumToRender={1}
              maxToRenderPerBatch={2}
              onMomentumScrollEnd={(e) => {
                const nextIdx = Math.round(e.nativeEvent.contentOffset.x / Math.max(1, width));
                if (nextIdx >= 0 && nextIdx < assets.length && nextIdx !== previewIndex) {
                  setPreviewZoomed(false);
                  setPreviewIndex(nextIdx);
                }
              }}
            />

            <Animated.View
              pointerEvents={previewChromeVisible ? 'auto' : 'none'}
              style={[
                styles.previewTopBar,
                {
                  paddingTop: Math.max(insets.top + 8, 18),
                  opacity: previewChromeOpacity,
                },
              ]}
            >
              <Pressable
                onPress={closePreview}
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel="返回相册网格"
                style={({ pressed }) => [pressed && styles.pressed]}
              >
                <GlassSurface dark radius={22} style={styles.previewBackBtn}>
                  <Ionicons name="chevron-back" size={20} color="#ffffff" />
                </GlassSurface>
              </Pressable>

              <Text style={[styles.previewCounter, font('500')]}>
                {previewIndex + 1} / {assets.length}
              </Text>

              <Pressable
                onPress={() => toggleSelect(currentPreviewAsset.id)}
                hitSlop={10}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: previewSelected }}
                accessibilityLabel={previewSelected ? '取消选择当前项' : '选择当前项'}
                style={styles.previewSelectBtn}
              >
                <View
                  style={[
                    styles.previewBadge,
                    previewSelected
                      ? { backgroundColor: palette.accent, borderColor: '#ffffff' }
                      : styles.badgeUnselected,
                  ]}
                >
                  {previewSelected ? (
                    isSingle ? (
                      <Ionicons name="checkmark" size={16} color="#ffffff" />
                    ) : (
                      <Text style={[styles.previewBadgeText, font('700')]}>
                        {previewBadgeNum}
                      </Text>
                    )
                  ) : null}
                </View>
              </Pressable>
            </Animated.View>

            <Animated.View
              pointerEvents={previewChromeVisible ? 'auto' : 'none'}
              style={[
                styles.previewBottomHost,
                {
                  bottom: Math.max(insets.bottom + 12, 24),
                  opacity: previewChromeOpacity,
                },
              ]}
            >
              <GlassSurface dark radius={28} style={styles.previewBottomGlass}>
                {originalToggleVisible ? (
                  <Pressable
                    onPress={() => {
                      haptic.selection();
                      setUseOriginal((prev) => !prev);
                    }}
                    accessibilityRole="checkbox"
                    accessibilityState={{ checked: useOriginal }}
                    accessibilityLabel="发送原图"
                    style={({ pressed }) => [styles.originalToggle, pressed && styles.pressed]}
                  >
                    <View
                      style={[
                        styles.originalCheck,
                        useOriginal
                          ? { backgroundColor: palette.accent, borderColor: palette.accent }
                          : { borderColor: 'rgba(255,255,255,0.75)' },
                      ]}
                    >
                      {useOriginal ? <Ionicons name="checkmark" size={12} color="#ffffff" /> : null}
                    </View>
                    <Text
                      style={[
                        styles.originalLabel,
                        font(useOriginal ? '600' : '500'),
                        { color: useOriginal ? '#409cff' : '#F5F5F7' },
                      ]}
                    >
                      原图
                    </Text>
                  </Pressable>
                ) : (
                  <View />
                )}

                <Pressable
                  disabled={resolving}
                  onPress={() => void handleConfirmIds(previewSendIds)}
                  style={({ pressed }) => [
                    styles.previewSendPill,
                    { backgroundColor: palette.accent },
                    pressed && styles.pressed,
                  ]}
                >
                  <Text style={[styles.sendText, font('600'), { color: '#ffffff' }]}>
                    {previewBtnText}
                  </Text>
                </Pressable>
              </GlassSurface>
            </Animated.View>
          </Animated.View>
        );
      })() : null}
    </View>
  );

  if (inline) return sheetContent;

  return (
    <Modal
      visible={mounted}
      transparent
      presentationStyle="overFullScreen"
      supportedOrientations={ALL_MODAL_ORIENTATIONS}
      animationType="none"
      statusBarTranslucent
      navigationBarTranslucent
      onRequestClose={() => {
        if (previewIndex !== null) {
          closePreview();
          return;
        }
        animateSnap('closed');
      }}
    >
      {sheetContent}
    </Modal>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
  },
  inlineRoot: {
    ...StyleSheet.absoluteFill,
    zIndex: 100,
  },
  backdropTint: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(0,0,0,0.36)',
  },
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: 0,
    borderTopLeftRadius: 26,
    borderTopRightRadius: 26,
    overflow: 'hidden',
  },
  dragZone: {
    paddingTop: 8,
  },
  grabberWrap: {
    alignItems: 'center',
    paddingVertical: 6,
  },
  limitedBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 12,
  },
  limitedBannerText: { flex: 1, fontSize: 13 },
  limitedBannerBtn: { fontSize: 13 },
  grabber: {
    width: 40,
    height: 4.5,
    borderRadius: 2.25,
    opacity: 0.45,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 16,
    paddingBottom: 12,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerSideBtn: { paddingVertical: 6, minWidth: 56 },
  cancelText: { fontSize: 16 },
  titleBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 4,
  },
  titleText: { fontSize: 16 },
  sendPill: {
    height: 34,
    paddingHorizontal: 14,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
    minWidth: 68,
  },
  sendText: { fontSize: 14 },
  bodyFlex: { flex: 1 },
  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 14,
    paddingHorizontal: 24,
  },
  emptyTitle: { fontSize: 15 },
  fallbackBtn: {
    height: 44,
    paddingHorizontal: 22,
    alignItems: 'center',
    justifyContent: 'center',
  },
  fallbackText: { fontSize: 15 },
  tile: {
    position: 'relative',
    backgroundColor: '#1e1e22',
    overflow: 'hidden',
  },
  selectedScrim: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(0,0,0,0.22)',
  },
  badgeHitArea: {
    position: 'absolute',
    top: 0,
    right: 0,
    width: 38,
    height: 38,
    alignItems: 'flex-end',
    justifyContent: 'flex-start',
    paddingTop: 6,
    paddingRight: 6,
  },
  badge: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  badgeUnselected: {
    backgroundColor: 'rgba(0,0,0,0.28)',
    borderColor: 'rgba(255,255,255,0.85)',
  },
  badgeText: {
    color: '#ffffff',
    fontSize: 12,
    fontWeight: '700',
  },
  videoTag: {
    position: 'absolute',
    left: 5,
    bottom: 5,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    backgroundColor: 'rgba(0,0,0,0.58)',
    paddingHorizontal: 5,
    paddingVertical: 2,
    borderRadius: 6,
  },
  videoTagText: {
    color: '#ffffff',
    fontSize: 10,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
  },
  footerBar: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    zIndex: 20,
    paddingHorizontal: 20,
    paddingTop: 10,
    borderTopWidth: StyleSheet.hairlineWidth,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
  },
  originalToggle: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 6,
    paddingHorizontal: 14,
  },
  originalCheck: {
    width: 19,
    height: 19,
    borderRadius: 9.5,
    borderWidth: 1.5,
    alignItems: 'center',
    justifyContent: 'center',
  },
  originalLabel: {
    fontSize: 15,
  },
  previewOverlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: '#000000',
    zIndex: 40,
  },
  previewTopBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 20,
    paddingBottom: 12,
  },
  previewCounter: {
    color: '#F5F5F7',
    fontSize: 15,
    fontVariant: ['tabular-nums'],
  },
  previewBackBtn: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  previewSelectBtn: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  previewBadge: {
    width: 26,
    height: 26,
    borderRadius: 13,
    borderWidth: 1.8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  previewBadgeText: {
    color: '#ffffff',
    fontSize: 13,
  },
  videoCenterOverlay: {
    ...StyleSheet.absoluteFill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  videoCenterPlayBtn: {
    width: 64,
    height: 64,
    borderRadius: 32,
    backgroundColor: 'rgba(28,28,32,0.68)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255,255,255,0.28)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  videoPreviewBar: {
    position: 'absolute',
    left: 16,
    right: 16,
    height: 44,
    borderRadius: 22,
    paddingHorizontal: 12,
    backgroundColor: 'rgba(24,24,28,0.74)',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  videoControlIconBtn: {
    width: 28,
    height: 28,
    alignItems: 'center',
    justifyContent: 'center',
  },
  videoTimeLabel: {
    color: 'rgba(255,255,255,0.9)',
    fontSize: 12,
    fontWeight: '500',
    fontVariant: ['tabular-nums'],
    minWidth: 34,
    textAlign: 'center',
  },
  videoTrackHit: {
    flex: 1,
    height: 28,
    justifyContent: 'center',
    position: 'relative',
  },
  videoTrackBg: {
    height: 3.5,
    borderRadius: 2,
    backgroundColor: 'rgba(255,255,255,0.28)',
    overflow: 'hidden',
  },
  videoTrackFill: {
    height: '100%',
    backgroundColor: '#ffffff',
    borderRadius: 2,
  },
  videoTrackThumb: {
    position: 'absolute',
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: '#ffffff',
    marginLeft: -6,
  },
  previewBottomHost: {
    position: 'absolute',
    left: 20,
    right: 20,
    alignItems: 'center',
  },
  previewBottomGlass: {
    width: '100%',
    maxWidth: 460,
    height: 56,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingLeft: 18,
    paddingRight: 10,
  },
  previewSendPill: {
    height: 36,
    minWidth: 88,
    paddingHorizontal: 18,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pressed: Platform.OS === 'ios' ? { opacity: 0.7 } : {},
});
