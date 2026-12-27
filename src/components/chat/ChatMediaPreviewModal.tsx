import React, { memo, useCallback, useEffect, useRef, useState, type ComponentRef } from 'react';
import {
  Animated,
  Easing,
  FlatList,
  Modal,
  PanResponder,
  Platform,
  Pressable,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { Image } from 'expo-image';
import { useVideoPlayer, VideoView, type VideoPlayer } from 'expo-video';
import { Ionicons } from '@expo/vector-icons';
import { Asset, requestPermissionsAsync } from 'expo-media-library';
import { File, Paths } from 'expo-file-system';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import type { BubbleMessage } from '../MessageBubble';
import { haptic } from '../../constants/haptics';
import { setPlayerCurrentTime } from '../../hooks/cinema/nativePlayerProps';
import {
  buildPublicStorageUrl,
  getMemoryCachedSignedUrl,
  useSignedMediaUrl,
} from '../../hooks/chat/useSignedMediaUrl';
import {
  downloadToSandbox,
  getMemoryLocalMedia,
  isLocalUri,
  normalizeFileUri,
  resolveLocalMedia,
} from '../../services/mediaCache';
import { useSharedTypography } from '../ui/sharedTypography';

function formatClock(sec: number): string {
  const safe = Math.max(0, Math.round(sec || 0));
  const m = Math.floor(safe / 60);
  const s = safe % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}

function setVideoPlayerMuted(player: VideoPlayer, muted: boolean) {
  player.muted = muted;
}

function inferFileExt(url: string, fallback = 'jpg'): string {
  try {
    const pathOnly = url.split('?')[0]!.split('#')[0]!;
    const raw = pathOnly.split('/').pop() || '';
    const ext = raw.includes('.') ? raw.split('.').pop()!.toLowerCase() : '';
    if (ext && /^[a-z0-9]{2,5}$/.test(ext)) return ext;
  } catch {}
  return fallback;
}

async function saveMediaToAlbum(
  url: string | null,
  fallbackExt: 'jpg' | 'mp4',
  onToast: (msg: string) => void,
) {
  try {
    if (!url) {
      onToast('媒体地址无效');
      return;
    }
    if (url.includes('.m3u8')) {
      onToast('流媒体暂不支持直接保存到相册');
      return;
    }
    haptic.medium();
    const { status } = await requestPermissionsAsync();
    if (status !== 'granted') {
      onToast('相册权限被拒绝');
      return;
    }

    let localUri = url;
    let tempFile: File | null = null;
    if (/^https?:\/\//i.test(url)) {
      const ext = inferFileExt(url, fallbackExt);
      const target = new File(Paths.cache, `chat_save_${Date.now()}.${ext}`);
      tempFile = await File.downloadFileAsync(url, target, { idempotent: true });
      localUri = tempFile.uri;
    }

    await Asset.create(localUri);
    if (tempFile) {
      try {
        tempFile.delete();
      } catch {}
    }
    haptic.success();
    onToast('已保存到系统相册');
  } catch {
    haptic.error();
    onToast('保存失败，请稍后重试');
  }
}

// ── Android 双指缩放 / 平移 / 双击缩放控制器（与自制相册预览一致） ──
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
  return Math.hypot(
    touches[0]!.pageX - touches[1]!.pageX,
    touches[0]!.pageY - touches[1]!.pageY,
  );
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

// ── 聊天视频全屏预览播放器（完全对齐自制相册全屏预览 UI） ──
interface ChatVideoPreviewPageProps {
  url: string;
  posterUrl: string | null;
  width: number;
  height: number;
  bottomOffset: number;
  chromeVisible: boolean;
  onScrubbingChange: (scrubbing: boolean) => void;
  onSingleTap: () => void;
}

const ChatVideoPreviewPage = memo(function ChatVideoPreviewPage({
  url,
  posterUrl,
  width,
  height,
  bottomOffset,
  chromeVisible,
  onScrubbingChange,
  onSingleTap,
}: ChatVideoPreviewPageProps) {
  const [playing, setPlaying] = useState(true);
  const [muted, setMuted] = useState(false);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(0);
  const [videoReady, setVideoReady] = useState(false);

  const trackWidthRef = useRef(1);
  const trackPageXRef = useRef(0);
  const trackRef = useRef<ComponentRef<typeof View>>(null);
  const scrubbingRef = useRef(false);
  const scrubWasPlayingRef = useRef(true);

  const player = useVideoPlayer(null, (p) => {
    p.loop = true;
    p.muted = false;
  });

  useEffect(() => {
    if (!player || !url) return undefined;
    let alive = true;
    void (async () => {
      try {
        await player.replaceAsync(url);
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
  }, [player, url]);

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
      {!videoReady && posterUrl ? (
        <Image
          source={{ uri: posterUrl }}
          cachePolicy="memory-disk"
          contentFit="contain"
          transition={0}
          style={StyleSheet.absoluteFill}
        />
      ) : null}

      <VideoView
        player={player}
        style={StyleSheet.absoluteFill}
        contentFit="contain"
        nativeControls={false}
      />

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

          <Text style={styles.videoTimeLabel}>{formatClock(position)}</Text>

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

          <Text style={styles.videoTimeLabel}>{formatClock(duration)}</Text>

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

// ── 聊天图片全屏预览页（iOS 原生 ScrollView 缩放 + Android 双指缩放 + 0ms 占位层） ──
interface ChatImagePreviewPageProps {
  url: string;
  placeholderUrl: string | null;
  width: number;
  height: number;
  isActive: boolean;
  onZoomChange: (zoomed: boolean) => void;
  onSingleTap: () => void;
}

const ChatImagePreviewPage = memo(function ChatImagePreviewPage({
  url,
  placeholderUrl,
  width,
  height,
  isActive,
  onZoomChange,
  onSingleTap,
}: ChatImagePreviewPageProps) {
  const scrollRef = useRef<ComponentRef<typeof ScrollView>>(null);
  const lastTapRef = useRef(0);
  const tapTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const iosZoomedRef = useRef(false);
  const [highResLoaded, setHighResLoaded] = useState(false);

  const [scaleAnim] = useState(() => new Animated.Value(1));
  const [txAnim] = useState(() => new Animated.Value(0));
  const [tyAnim] = useState(() => new Animated.Value(0));
  const [androidZoom] = useState(() =>
    createAndroidZoomBundle(scaleAnim, txAnim, tyAnim, width, height, onZoomChange, onSingleTap),
  );

  useEffect(() => {
    androidZoom.sync(width, height, onZoomChange, onSingleTap);
  }, [androidZoom, width, height, onZoomChange, onSingleTap]);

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

  const showPlaceholder = Boolean(placeholderUrl && placeholderUrl !== url && !highResLoaded);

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
            {showPlaceholder ? (
              <Image
                source={{ uri: placeholderUrl! }}
                cachePolicy="memory-disk"
                contentFit="contain"
                transition={0}
                style={StyleSheet.absoluteFill}
              />
            ) : null}
            <Image
              source={{ uri: url }}
              cachePolicy="memory-disk"
              contentFit="contain"
              transition={0}
              onLoad={() => setHighResLoaded(true)}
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
          {showPlaceholder ? (
            <Image
              source={{ uri: placeholderUrl! }}
              cachePolicy="memory-disk"
              contentFit="contain"
              transition={0}
              style={StyleSheet.absoluteFill}
            />
          ) : null}
          <Image
            source={{ uri: url }}
            cachePolicy="memory-disk"
            contentFit="contain"
            transition={0}
            onLoad={() => setHighResLoaded(true)}
            style={{ width, height }}
          />
        </Animated.View>
      </Pressable>
    </View>
  );
});

// ── 单条聊天媒体解析页（本地沙盒优先 + 0ms 签名缓存 + 视频静默离线落盘） ──
interface ChatMediaPreviewItemProps {
  item: BubbleMessage;
  width: number;
  height: number;
  bottomOffset: number;
  isActive: boolean;
  chromeVisible: boolean;
  onZoomChange: (zoomed: boolean) => void;
  onSingleTap: () => void;
  onResolvedDownloadUri: (id: string, uri: string | null, kind: 'image' | 'video') => void;
}

const ChatMediaPreviewItem = memo(function ChatMediaPreviewItem({
  item,
  width,
  height,
  bottomOffset,
  isActive,
  chromeVisible,
  onZoomChange,
  onSingleTap,
  onResolvedDownloadUri,
}: ChatMediaPreviewItemProps) {
  const { url: signedMediaUrl } = useSignedMediaUrl(item.mediaUrl);
  const { url: signedThumbUrl } = useSignedMediaUrl(item.thumbnailUrl);

  const mediaKind = item.type === 'video' ? 'video' : 'image';
  const [sandboxUri, setSandboxUri] = useState(() => getMemoryLocalMedia(item.id, mediaKind));
  const [sandboxThumbUri, setSandboxThumbUri] = useState(() => getMemoryLocalMedia(item.id, 'thumb'));
  const [offlineVideoUri, setOfflineVideoUri] = useState<string | null>(null);

  useEffect(() => {
    if (!item.id) return undefined;
    let cancelled = false;
    if (!sandboxUri) {
      resolveLocalMedia(item.id, mediaKind)
        .then((uri) => {
          if (!cancelled && uri) setSandboxUri(uri);
        })
        .catch(() => {});
    }
    if (!sandboxThumbUri) {
      resolveLocalMedia(item.id, 'thumb')
        .then((uri) => {
          if (!cancelled && uri) setSandboxThumbUri(uri);
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [item.id, mediaKind, sandboxUri, sandboxThumbUri]);

  const instantUrl =
    getMemoryCachedSignedUrl(item.mediaUrl) ||
    getMemoryCachedSignedUrl(item.thumbnailUrl) ||
    getMemoryCachedSignedUrl(item.uri) ||
    getMemoryCachedSignedUrl(item.url);

  const rawLocalPath = sandboxUri || item.localUri || item.uri || null;
  const isLocalFile = isLocalUri(rawLocalPath);
  const localSandboxPath = isLocalFile ? normalizeFileUri(rawLocalPath) : null;

  const cloudMediaUri =
    signedMediaUrl ||
    instantUrl ||
    buildPublicStorageUrl(item.mediaUrl) ||
    (isLocalUri(item.mediaUrl) ? null : item.mediaUrl) ||
    null;

  const primaryUri = isLocalFile ? localSandboxPath : cloudMediaUri;

  useEffect(() => {
    if (item.type !== 'video' || !item.id || isLocalFile || !isActive) return undefined;
    if (!cloudMediaUri || !/^https?:\/\//i.test(cloudMediaUri)) return undefined;

    let cancelled = false;
    downloadToSandbox(cloudMediaUri, item.id, 'video')
      .then((localUri) => {
        if (cancelled || !localUri) return;
        const normalized = normalizeFileUri(localUri);
        if (normalized) setOfflineVideoUri(normalized);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [item.type, item.id, isActive, isLocalFile, cloudMediaUri]);

  const videoPlayUri = isLocalFile ? localSandboxPath : offlineVideoUri || cloudMediaUri;

  const rawThumbPath = sandboxThumbUri || item.localThumbUri || null;
  const placeholderUrl =
    (isLocalUri(rawThumbPath) ? normalizeFileUri(rawThumbPath) : null) ||
    (isLocalFile ? localSandboxPath : null) ||
    instantUrl ||
    signedThumbUrl ||
    buildPublicStorageUrl(item.thumbnailUrl) ||
    (isLocalUri(item.thumbnailUrl) ? null : item.thumbnailUrl) ||
    null;

  const instantPoster = placeholderUrl || primaryUri;
  const resolvedSaveUri = item.type === 'video' ? videoPlayUri : primaryUri;

  useEffect(() => {
    if (isActive && item.id) {
      onResolvedDownloadUri(item.id, resolvedSaveUri, mediaKind);
    }
  }, [isActive, item.id, resolvedSaveUri, mediaKind, onResolvedDownloadUri]);

  if (item.type === 'video') {
    if (isActive && videoPlayUri) {
      return (
        <ChatVideoPreviewPage
          url={videoPlayUri}
          posterUrl={instantPoster}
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
        {instantPoster ? (
          <Image
            source={{ uri: instantPoster }}
            cachePolicy="memory-disk"
            contentFit="contain"
            transition={0}
            style={{ width, height }}
          />
        ) : null}
        <View style={styles.videoCenterOverlay} pointerEvents="none">
          <View style={styles.videoCenterPlayBtn}>
            <Ionicons name="play" size={30} color="#ffffff" style={{ marginLeft: 3 }} />
          </View>
        </View>
      </View>
    );
  }

  if (!primaryUri) {
    return <View style={{ width, height, backgroundColor: '#000000' }} />;
  }

  return (
    <ChatImagePreviewPage
      url={primaryUri}
      placeholderUrl={instantPoster}
      width={width}
      height={height}
      isActive={isActive}
      onZoomChange={onZoomChange}
      onSingleTap={onSingleTap}
    />
  );
});

export interface ChatMediaPreviewModalProps {
  visible: boolean;
  mediaList: BubbleMessage[];
  initialIndex: number;
  onClose: () => void;
}

/**
 * 聊天图片 / 视频全屏预览画廊（完全复用自制相册的全屏预览视觉、缩放、翻页、动画与视频播放控制条）：
 * - 进退场 210ms / 175ms 原生缩放淡入淡出，彻底取代旧版预览器；
 * - 支持左右滑动翻阅会话内全部图片与视频、iOS 原生 / Android 双指缩放、双击 1×↔2.5× 缩放；
 * - 视频页直接支持播放/暂停、进度条拖动跳转、静音切换与首帧零黑屏；
 * - 顶栏提供返回、页码计数与一键保存到相册。
 */
export default function ChatMediaPreviewModal({
  visible,
  mediaList,
  initialIndex,
  onClose,
}: ChatMediaPreviewModalProps) {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const font = useSharedTypography();

  const safeInitial = Math.max(0, Math.min(initialIndex, Math.max(0, mediaList.length - 1)));
  const [mounted, setMounted] = useState(visible);
  const [prevVisible, setPrevVisible] = useState(visible);
  const [currentIndex, setCurrentIndex] = useState(safeInitial);
  const [scrollLocked, setScrollLocked] = useState(false);
  const [chromeVisible, setChromeVisible] = useState(true);
  const [toastMsg, setToastMsg] = useState('');

  const [openAnim] = useState(() => new Animated.Value(0));
  const [chromeOpacity] = useState(() => new Animated.Value(1));
  const closingRef = useRef(false);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const resolvedUriMapRef = useRef<Map<string, { uri: string | null; kind: 'image' | 'video' }>>(
    new Map(),
  );

  if (visible !== prevVisible) {
    setPrevVisible(visible);
    if (visible) {
      setMounted(true);
      setCurrentIndex(safeInitial);
      setScrollLocked(false);
      setChromeVisible(true);
      setToastMsg('');
    }
  }

  useEffect(() => {
    if (visible) {
      closingRef.current = false;
      chromeOpacity.setValue(1);
      openAnim.stopAnimation();
      openAnim.setValue(0);
      Animated.timing(openAnim, {
        toValue: 1,
        duration: 210,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }).start();
      return undefined;
    }

    if (!mounted || closingRef.current) return undefined;
    let alive = true;
    Animated.timing(openAnim, {
      toValue: 0,
      duration: 175,
      easing: Easing.in(Easing.cubic),
      useNativeDriver: true,
    }).start(() => {
      if (alive) setMounted(false);
    });
    return () => {
      alive = false;
    };
  }, [visible, mounted, openAnim, chromeOpacity]);

  useEffect(
    () => () => {
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    },
    [],
  );

  const showToast = useCallback((msg: string) => {
    setToastMsg(msg);
    if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    toastTimerRef.current = setTimeout(() => setToastMsg(''), 2000);
  }, []);

  const handleRequestClose = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    haptic.light();
    openAnim.stopAnimation();
    Animated.timing(openAnim, {
      toValue: 0,
      duration: 175,
      easing: Easing.in(Easing.cubic),
      useNativeDriver: true,
    }).start(() => {
      setMounted(false);
      onClose();
    });
  }, [openAnim, onClose]);

  const toggleChrome = useCallback(() => {
    setChromeVisible((prev) => {
      const next = !prev;
      chromeOpacity.stopAnimation();
      Animated.timing(chromeOpacity, {
        toValue: next ? 1 : 0,
        duration: 160,
        easing: Easing.out(Easing.cubic),
        useNativeDriver: true,
      }).start();
      return next;
    });
  }, [chromeOpacity]);

  const handleResolvedDownloadUri = useCallback(
    (id: string, uri: string | null, kind: 'image' | 'video') => {
      resolvedUriMapRef.current.set(id, { uri, kind });
    },
    [],
  );

  const handleSaveCurrent = useCallback(() => {
    const current = mediaList[currentIndex];
    if (!current) return;
    const entry = resolvedUriMapRef.current.get(current.id);
    const uri = entry?.uri || current.localUri || current.mediaUrl || null;
    const ext = (entry?.kind || current.type) === 'video' ? 'mp4' : 'jpg';
    void saveMediaToAlbum(uri, ext, showToast);
  }, [mediaList, currentIndex, showToast]);

  const videoBottomOffset = Math.max(insets.bottom + 24, 34);

  const renderItem = useCallback(
    ({ item, index }: { item: BubbleMessage; index: number }) => (
      <ChatMediaPreviewItem
        item={item}
        width={width}
        height={height}
        bottomOffset={videoBottomOffset}
        isActive={index === currentIndex}
        chromeVisible={chromeVisible}
        onZoomChange={setScrollLocked}
        onSingleTap={toggleChrome}
        onResolvedDownloadUri={handleResolvedDownloadUri}
      />
    ),
    [
      width,
      height,
      videoBottomOffset,
      currentIndex,
      chromeVisible,
      toggleChrome,
      handleResolvedDownloadUri,
    ],
  );

  const getItemLayout = useCallback(
    (_: ArrayLike<BubbleMessage> | null | undefined, index: number) => ({
      length: width,
      offset: width * index,
      index,
    }),
    [width],
  );

  if (!mounted || mediaList.length === 0) return null;

  const previewScale = openAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0.92, 1],
  });

  return (
    <Modal
      visible={mounted}
      transparent
      animationType="none"
      statusBarTranslucent
      onRequestClose={handleRequestClose}
    >
      <StatusBar barStyle="light-content" />
      <Animated.View
        style={[
          styles.overlay,
          {
            opacity: openAnim,
            transform: [{ scale: previewScale }],
          },
        ]}
      >
        <FlatList
          data={mediaList}
          horizontal
          pagingEnabled
          scrollEnabled={!scrollLocked}
          initialScrollIndex={safeInitial}
          getItemLayout={getItemLayout}
          keyExtractor={(item, idx) => item.id || String(idx)}
          renderItem={renderItem}
          showsHorizontalScrollIndicator={false}
          windowSize={3}
          initialNumToRender={1}
          maxToRenderPerBatch={2}
          onMomentumScrollEnd={(e) => {
            const nextIdx = Math.round(e.nativeEvent.contentOffset.x / Math.max(1, width));
            if (nextIdx >= 0 && nextIdx < mediaList.length && nextIdx !== currentIndex) {
              setScrollLocked(false);
              setCurrentIndex(nextIdx);
            }
          }}
        />

        {/* 顶部栏：与自制相册全屏预览统一 */}
        <Animated.View
          pointerEvents={chromeVisible ? 'auto' : 'none'}
          style={[
            styles.topBar,
            {
              paddingTop: Math.max(insets.top + 8, 18),
              opacity: chromeOpacity,
            },
          ]}
        >
          <Pressable
            onPress={handleRequestClose}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel="关闭预览"
            style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
          >
            <Ionicons name="chevron-back" size={24} color="#ffffff" />
          </Pressable>

          {mediaList.length > 1 ? (
            <Text style={[styles.counter, font('500')]}>
              {currentIndex + 1} / {mediaList.length}
            </Text>
          ) : (
            <View />
          )}

          <Pressable
            onPress={handleSaveCurrent}
            hitSlop={10}
            accessibilityRole="button"
            accessibilityLabel="保存到相册"
            style={({ pressed }) => [styles.iconBtn, pressed && styles.pressed]}
          >
            <Ionicons name="download-outline" size={22} color="#ffffff" />
          </Pressable>
        </Animated.View>

        {toastMsg ? (
          <View style={styles.toastPill} pointerEvents="none">
            <Text style={[styles.toastText, font('500')]}>{toastMsg}</Text>
          </View>
        ) : null}
      </Animated.View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: '#000000',
  },
  topBar: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingBottom: 12,
    backgroundColor: 'rgba(0,0,0,0.44)',
  },
  iconBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    alignItems: 'center',
    justifyContent: 'center',
  },
  counter: {
    color: '#ffffff',
    fontSize: 15,
    fontVariant: ['tabular-nums'],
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
  toastPill: {
    position: 'absolute',
    bottom: 110,
    alignSelf: 'center',
    backgroundColor: 'rgba(32,32,36,0.9)',
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 20,
  },
  toastText: {
    color: '#ffffff',
    fontSize: 14,
  },
  pressed: Platform.OS === 'ios' ? { opacity: 0.7 } : {},
});
