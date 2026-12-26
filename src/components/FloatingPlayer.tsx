import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  Animated,
  DeviceEventEmitter,
  PanResponder,
  Platform,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { Image } from 'expo-image';
import { usePathname, useRouter } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { haptic } from '../constants/haptics';
import { SPRING } from '../constants/motion';
import { useAppTheme } from '../context/ThemeContext';
import { useCinema } from '../hooks/useCinema';
import { useOwnerKey } from '../hooks/useOwnerKey';
import {
  buildPosterImageHeaders,
  isUsablePosterUrl,
  useWebMediaInfo,
} from '../services/cinema/webPosterResolver';
import GlassSurface from './ui/GlassSurface';
import SemanticIcon from './ui/SemanticIcon';
import { glassControlColors } from './ui/glassControls';
import { useSharedTypography } from './ui/sharedTypography';

/**
 * 影院全局最小化悬浮窗（P2.UI Liquid Glass 重建）。
 * - 使用动态 useWindowDimensions()，平板旋转/分屏下贴边偏移始终精准；
 * - 统一 GlassSurface + SemanticIcon + useSharedTypography；
 * - 完整保留 CLIENT-02 身份切换防护、hideFloatingPlayer 广播隐藏与路由实例复用。
 */
export default function FloatingPlayer() {
  const {
    currentUrl,
    customTitle,
    episodePageUrl,
    currentEpisodeLabel,
    isLocalMedia,
    closePlayer,
    isPlaying,
    togglePlay,
    isMinimized,
    setIsMinimized,
    player,
    ownerKey: cinemaOwnerKey,
  } = useCinema()!;

  const { ownerKey: currentOwnerKey } = useOwnerKey();
  const isOwnerMismatch = cinemaOwnerKey !== currentOwnerKey;

  useEffect(() => {
    if (!isOwnerMismatch) return;
    try {
      player?.pause?.();
    } catch {}
  }, [isOwnerMismatch, player]);

  // 未播放或身份切换期间不挂载路由/窗口/手势/动画监听，避免日常每次切页触发无谓重渲染
  if (isOwnerMismatch || !currentUrl) return null;

  return (
    <FloatingPlayerContent
      currentUrl={currentUrl}
      customTitle={customTitle}
      episodePageUrl={episodePageUrl}
      currentEpisodeLabel={currentEpisodeLabel}
      isLocalMedia={isLocalMedia}
      closePlayer={closePlayer}
      isPlaying={isPlaying}
      togglePlay={togglePlay}
      isMinimized={isMinimized}
      setIsMinimized={setIsMinimized}
    />
  );
}

interface FloatingPlayerContentProps {
  currentUrl: string;
  customTitle: string | null;
  episodePageUrl: string | null;
  currentEpisodeLabel: string;
  isLocalMedia: boolean;
  closePlayer: () => void;
  isPlaying: boolean;
  togglePlay: () => void;
  isMinimized: boolean;
  setIsMinimized: (v: boolean) => void;
}

interface FloatingDragBridge {
  handlers: Parameters<typeof PanResponder.create>[0] | null;
}

function updateFloatingDragBridge(
  bridge: FloatingDragBridge,
  handlers: Parameters<typeof PanResponder.create>[0],
) {
  bridge.handlers = handlers;
}

function createFloatingPanResponder(bridge: FloatingDragBridge) {
  return PanResponder.create({
    onStartShouldSetPanResponder: () => false,
    onMoveShouldSetPanResponderCapture: (...args) =>
      bridge.handlers?.onMoveShouldSetPanResponderCapture?.(...args) ?? false,
    onMoveShouldSetPanResponder: (...args) =>
      bridge.handlers?.onMoveShouldSetPanResponder?.(...args) ?? false,
    onPanResponderTerminationRequest: () => false,
    onShouldBlockNativeResponder: () => true,
    onPanResponderGrant: (...args) => {
      bridge.handlers?.onPanResponderGrant?.(...args);
    },
    onPanResponderMove: (...args) => {
      bridge.handlers?.onPanResponderMove?.(...args);
    },
    onPanResponderRelease: (...args) => {
      bridge.handlers?.onPanResponderRelease?.(...args);
    },
    onPanResponderTerminate: (...args) => {
      bridge.handlers?.onPanResponderTerminate?.(...args);
    },
  });
}

function FloatingPlayerContent({
  currentUrl,
  customTitle,
  episodePageUrl,
  currentEpisodeLabel,
  isLocalMedia,
  closePlayer,
  isPlaying,
  togglePlay,
  isMinimized,
  setIsMinimized,
}: FloatingPlayerContentProps) {
  const { isDark } = useAppTheme();
  const palette = isDark ? glassControlColors.dark : glassControlColors.light;
  const type = useSharedTypography();
  const { title: resolvedWebTitle, posterUrl: resolvedPosterUrl, retryPoster } = useWebMediaInfo(
    isLocalMedia ? null : episodePageUrl,
    isLocalMedia ? null : customTitle,
  );
  const displayTitle =
    (isLocalMedia ? customTitle?.trim() : (resolvedWebTitle || customTitle?.trim())) ||
    '同步放映厅';
  const statusText = isPlaying ? '正在播放' : '已暂停';
  const episodePrefix = isLocalMedia ? '本地视频' : (currentEpisodeLabel?.trim() || '');
  const subtitleText = episodePrefix ? `${episodePrefix} · ${statusText}` : statusText;
  const [failedPosterUrl, setFailedPosterUrl] = useState<string | null>(null);
  const retriedPageRef = useRef<string | null>(null);
  const activePosterUrl =
    !isLocalMedia && isUsablePosterUrl(resolvedPosterUrl) && failedPosterUrl !== resolvedPosterUrl
      ? resolvedPosterUrl
      : '';
  const router = useRouter();
  const pathname = usePathname();
  const insets = useSafeAreaInsets();
  const { width: winWidth } = useWindowDimensions();

  const cardWidth = Math.min(362, Math.max(240, winWidth - 32));
  const dockOffset = winWidth / 2 - 24;

  const [slideAnim] = useState(() => new Animated.Value(200));
  const [scaleAnim] = useState(() => new Animated.Value(1));
  const [panX] = useState(() => new Animated.Value(0));
  const [dockAnim] = useState(() => new Animated.Value(0));

  const [dockSide, setDockSide] = useState<'none' | 'left' | 'right'>('none');
  const [forceHide, setForceHide] = useState(false);
  const prevDockOffsetRef = useRef(dockOffset);
  const lastPanXRef = useRef(0);

  // 仅在窗口宽度/方向真正变化时同步贴边坐标，避免在 snapToDock 切换 dockSide 时打断弹簧动画
  useEffect(() => {
    if (prevDockOffsetRef.current === dockOffset) return;
    prevDockOffsetRef.current = dockOffset;
    if (dockSide === 'left') {
      lastPanXRef.current = -dockOffset;
      panX.setValue(-dockOffset);
    } else if (dockSide === 'right') {
      lastPanXRef.current = dockOffset;
      panX.setValue(dockOffset);
    }
  }, [dockSide, dockOffset, panX]);

  useEffect(() => {
    const sub = DeviceEventEmitter.addListener('hideFloatingPlayer', (hide: boolean) => {
      setForceHide(hide);
    });
    return () => sub.remove();
  }, []);

  const isCinemaRoute = pathname === '/cinema' || pathname.startsWith('/cinema/');
  const isHidden = (isCinemaRoute && !isMinimized) || forceHide;
  const [rendered, setRendered] = useState(!isHidden);
  const [prevHidden, setPrevHidden] = useState(isHidden);
  if (isHidden !== prevHidden) {
    setPrevHidden(isHidden);
    if (!isHidden) setRendered(true);
  }

  useEffect(() => {
    if (isCinemaRoute && isMinimized) {
      const timer = setTimeout(() => setIsMinimized(false), 0);
      return () => clearTimeout(timer);
    }
    return undefined;
  }, [isCinemaRoute, isMinimized, setIsMinimized]);

  useEffect(() => {
    if (isHidden) {
      if (!rendered) return undefined;
      let alive = true;
      const anim = Animated.timing(slideAnim, {
        toValue: 200,
        duration: 200,
        useNativeDriver: true,
      });
      anim.start(({ finished }) => {
        if (alive && finished) setRendered(false);
      });
      return () => {
        alive = false;
        anim.stop();
      };
    } else if (currentUrl) {
      Animated.spring(slideAnim, {
        toValue: 0,
        friction: 8,
        tension: 52,
        useNativeDriver: true,
      }).start();
    }
    return undefined;
  }, [isHidden, rendered, currentUrl, slideAnim]);

  const snapToDock = useCallback((side: 'left' | 'right') => {
    const targetX = side === 'left' ? -dockOffset : dockOffset;
    lastPanXRef.current = targetX;
    setDockSide(side);
    haptic.light();
    Animated.parallel([
      Animated.spring(panX, {
        toValue: targetX,
        ...SPRING.snap,
        useNativeDriver: true,
      }),
      Animated.timing(dockAnim, {
        toValue: 1,
        duration: 180,
        useNativeDriver: true,
      }),
    ]).start();
  }, [dockOffset, panX, dockAnim]);

  const snapToCenter = useCallback(() => {
    lastPanXRef.current = 0;
    setDockSide('none');
    haptic.medium();
    Animated.parallel([
      Animated.spring(panX, {
        toValue: 0,
        ...SPRING.snap,
        useNativeDriver: true,
      }),
      Animated.timing(dockAnim, {
        toValue: 0,
        duration: 180,
        useNativeDriver: true,
      }),
    ]).start();
  }, [panX, dockAnim]);

  const [dragBridge] = useState<FloatingDragBridge>(() => ({ handlers: null }));
  const [panResponder] = useState(() => createFloatingPanResponder(dragBridge));

  useLayoutEffect(() => {
    const baseOffset = dockSide === 'left' ? -dockOffset : dockSide === 'right' ? dockOffset : 0;
    const isHorizontalDrag = (_: unknown, gestureState: { dx: number; dy: number }) =>
      Math.abs(gestureState.dx) > 8 && Math.abs(gestureState.dx) > Math.abs(gestureState.dy);

    const settleDrag = (dx: number, vx: number) => {
      Animated.spring(scaleAnim, { toValue: 1, useNativeDriver: true }).start();
      const currentX = Number.isFinite(dx) && dx !== 0 ? baseOffset + dx : lastPanXRef.current;
      if (dockSide === 'left') {
        if (currentX > -dockOffset + 40 || vx > 0.3) snapToCenter();
        else snapToDock('left');
        return;
      }
      if (dockSide === 'right') {
        if (currentX < dockOffset - 40 || vx < -0.3) snapToCenter();
        else snapToDock('right');
        return;
      }
      if (currentX < -55 || vx < -0.35) snapToDock('left');
      else if (currentX > 55 || vx > 0.35) snapToDock('right');
      else snapToCenter();
    };

    updateFloatingDragBridge(dragBridge, {
      onMoveShouldSetPanResponderCapture: isHorizontalDrag,
      onMoveShouldSetPanResponder: isHorizontalDrag,
      onPanResponderGrant: () => {
        panX.stopAnimation();
      },
      onPanResponderMove: (_, gestureState) => {
        const nextX = Math.max(-dockOffset, Math.min(dockOffset, gestureState.dx + baseOffset));
        lastPanXRef.current = nextX;
        panX.setValue(nextX);
      },
      onPanResponderRelease: (_, gestureState) => {
        settleDrag(gestureState.dx, gestureState.vx);
      },
      onPanResponderTerminate: (_, gestureState) => {
        settleDrag(gestureState.dx, gestureState.vx);
      },
    });
  });

  const handleMaximize = () => {
    if (dockSide !== 'none') return;
    haptic.medium();
    setIsMinimized(false);
    lastPanXRef.current = 0;
    panX.setValue(0);
    dockAnim.setValue(0);
    setDockSide('none');
    if (!isCinemaRoute) {
      router.push('/cinema');
    }
  };

  if (!rendered) return null;

  const safeBottom = Math.max(insets.bottom, Platform.OS === 'ios' ? 34 : 24);
  const dynamicBottom = safeBottom + 64 + 16;
  const accentColor = isDark ? '#409cff' : '#007aff';

  const mainOpacity = dockAnim.interpolate({ inputRange: [0, 1], outputRange: [1, 0] });
  const arrowOpacity = dockAnim.interpolate({ inputRange: [0, 1], outputRange: [0, 1] });
  const mainScale = dockAnim.interpolate({ inputRange: [0, 1], outputRange: [1, 0.72] });
  const arrowScale = dockAnim.interpolate({ inputRange: [0, 1], outputRange: [0.72, 1] });

  return (
    <Animated.View
      {...panResponder.panHandlers}
      pointerEvents="box-none"
      style={[
        styles.container,
        {
          bottom: dynamicBottom,
          transform: [{ translateY: slideAnim }, { translateX: panX }],
        },
      ]}
    >
      {/* 主悬浮条 */}
      <Animated.View
        pointerEvents={dockSide === 'none' ? 'box-none' : 'none'}
        style={[
          styles.layer,
          {
            opacity: mainOpacity,
            transform: [{ scale: Animated.multiply(scaleAnim, mainScale) }],
          },
        ]}
      >
        <Pressable
          disabled={dockSide !== 'none'}
          onPressIn={() =>
            Animated.spring(scaleAnim, { toValue: 0.96, useNativeDriver: true }).start()
          }
          onPressOut={() =>
            Animated.spring(scaleAnim, { toValue: 1, useNativeDriver: true }).start()
          }
          onPress={handleMaximize}
          accessibilityRole="button"
          accessibilityLabel="返回同步放映厅"
        >
          <GlassSurface
            dark={isDark}
            radius={30}
            interactive={false}
            style={[styles.card, { width: cardWidth }]}
          >
            {activePosterUrl ? (
              <View
                style={[
                  styles.posterWrap,
                  {
                    borderColor: isDark
                      ? 'rgba(255,255,255,0.16)'
                      : 'rgba(23,23,26,0.10)',
                  },
                ]}
              >
                <Image
                  source={{
                    uri: activePosterUrl,
                    headers: buildPosterImageHeaders(episodePageUrl),
                  }}
                  contentFit="cover"
                  transition={160}
                  style={StyleSheet.absoluteFill}
                  onError={() => {
                    setFailedPosterUrl(activePosterUrl);
                    if (episodePageUrl && retriedPageRef.current !== episodePageUrl) {
                      retriedPageRef.current = episodePageUrl;
                      retryPoster();
                    }
                  }}
                />
              </View>
            ) : (
              <View style={[styles.badgeIcon, { backgroundColor: accentColor }]}>
                <SemanticIcon name="cinema" size={18} color="#ffffff" />
              </View>
            )}
            <View style={styles.textWrap}>
              <Text
                numberOfLines={1}
                style={[styles.title, type('600'), { color: palette.primaryText }]}
              >
                {displayTitle}
              </Text>
              <Text
                numberOfLines={1}
                style={[styles.subtitle, type('400'), { color: palette.secondaryText }]}
              >
                {subtitleText}
              </Text>
            </View>
            <Pressable
              onPress={() => {
                if (dockSide === 'none') togglePlay();
              }}
              accessibilityRole="button"
              accessibilityLabel={isPlaying ? '暂停播放' : '继续播放'}
              style={({ pressed }) => [styles.actionBtn, pressed && styles.pressed]}
            >
              <SemanticIcon
                name={isPlaying ? 'pause' : 'play'}
                size={20}
                color={accentColor}
              />
            </Pressable>
            <Pressable
              onPress={() => {
                if (dockSide === 'none') closePlayer();
              }}
              accessibilityRole="button"
              accessibilityLabel="关闭放映厅"
              style={({ pressed }) => [styles.actionBtn, pressed && styles.pressed]}
            >
              <SemanticIcon name="close" size={18} color={palette.secondaryText} />
            </Pressable>
          </GlassSurface>
        </Pressable>
      </Animated.View>

      {/* 贴边收起胶囊 */}
      <Animated.View
        pointerEvents={dockSide === 'none' ? 'none' : 'box-none'}
        style={[
          styles.layer,
          {
            opacity: arrowOpacity,
            transform: [{ scale: arrowScale }],
          },
        ]}
      >
        <Pressable
          disabled={dockSide === 'none'}
          onPress={snapToCenter}
          accessibilityRole="button"
          accessibilityLabel="展开悬浮播放器"
          style={styles.dockHitArea}
        >
          <GlassSurface dark={isDark} radius={22} interactive={false} style={styles.dockPill}>
            <SemanticIcon
              name={dockSide === 'left' ? 'chevronRight' : 'chevronBack'}
              size={20}
              color={palette.primaryText}
            />
          </GlassSurface>
        </Pressable>
      </Animated.View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  container: {
    position: 'absolute',
    left: 0,
    right: 0,
    height: 60,
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 999,
  },
  layer: {
    position: 'absolute',
    alignItems: 'center',
    justifyContent: 'center',
  },
  card: {
    height: 60,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 12,
    gap: 10,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.16,
    shadowRadius: 24,
    elevation: 10,
  },
  badgeIcon: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  posterWrap: {
    width: 36,
    height: 44,
    borderRadius: 9,
    overflow: 'hidden',
    backgroundColor: '#1c1e24',
    borderWidth: StyleSheet.hairlineWidth,
    flexShrink: 0,
  },
  textWrap: {
    flex: 1,
    gap: 2,
  },
  title: {
    fontSize: 15,
    lineHeight: 20,
  },
  subtitle: {
    fontSize: 12,
    lineHeight: 16,
  },
  actionBtn: {
    width: 36,
    height: 36,
    borderRadius: 18,
    alignItems: 'center',
    justifyContent: 'center',
  },
  dockHitArea: {
    padding: 8,
  },
  dockPill: {
    width: 44,
    height: 52,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.18,
    shadowRadius: 14,
    elevation: 8,
  },
  pressed: { opacity: 0.65 },
});
