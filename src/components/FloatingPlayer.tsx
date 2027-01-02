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
import SpringGlassPressable from './ui/SpringGlassPressable';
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
  const [failedPosterUrl, setFailedPosterUrl] = useState<string | null>(null);
  const retriedPageRef = useRef<string | null>(null);

  useEffect(() => {
    const sub = DeviceEventEmitter.addListener('SYNC_NETWORK_RECONNECTED', () => {
      setFailedPosterUrl(null);
      retriedPageRef.current = null;
    });
    return () => sub.remove();
  }, []);
  const activePosterUrl =
    !isLocalMedia && isUsablePosterUrl(resolvedPosterUrl) && failedPosterUrl !== resolvedPosterUrl
      ? resolvedPosterUrl
      : '';
  const router = useRouter();
  const pathname = usePathname();
  const insets = useSafeAreaInsets();
  const { width: winWidth, height: winHeight } = useWindowDimensions();

  const cardWidth = Math.min(362, Math.max(240, winWidth - 32));
  // 贴边半隐藏胶囊宽 68px，中心距边缘 10px → 屏内露出精确 44px（与原长度一致）、24px 贴边隐藏
  const dockOffset = winWidth / 2 - 10;
  const safeTop = Math.max(insets.top, Platform.OS === 'ios' ? 44 : 24);
  const safeBottom = Math.max(insets.bottom, Platform.OS === 'ios' ? 34 : 24);
  const dynamicBottom = safeBottom + 64 + 16;
  const minPanY = Math.min(0, -(winHeight - dynamicBottom - 60 - (safeTop + 8)));
  const maxPanY = Math.max(0, dynamicBottom - Math.max(insets.bottom + 12, 16));

  const [visibilityAnim] = useState(() => new Animated.Value(0));
  const [scaleAnim] = useState(() => new Animated.Value(1));
  const [panX] = useState(() => new Animated.Value(0));
  const [panY] = useState(() => new Animated.Value(0));
  const [dockAnim] = useState(() => new Animated.Value(0));

  const [dockSide, setDockSide] = useState<'none' | 'left' | 'right'>('none');
  const [forceHide, setForceHide] = useState(false);
  const prevDockOffsetRef = useRef(dockOffset);
  const lastPanXRef = useRef(0);
  const lastPanYRef = useRef(0);
  const dragStartYRef = useRef(0);

  // 仅在窗口尺寸/方向真正变化时同步贴边坐标与安全区夹紧，避免打断弹簧动画
  useEffect(() => {
    if (prevDockOffsetRef.current !== dockOffset) {
      prevDockOffsetRef.current = dockOffset;
      if (dockSide === 'left') {
        lastPanXRef.current = -dockOffset;
        panX.setValue(-dockOffset);
      } else if (dockSide === 'right') {
        lastPanXRef.current = dockOffset;
        panX.setValue(dockOffset);
      }
    }
    const clampedY = Math.max(minPanY, Math.min(maxPanY, lastPanYRef.current));
    if (clampedY !== lastPanYRef.current) {
      lastPanYRef.current = clampedY;
      panY.setValue(clampedY);
    }
  }, [dockSide, dockOffset, minPanY, maxPanY, panX, panY]);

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
      const anim = Animated.timing(visibilityAnim, {
        toValue: 0,
        duration: 180,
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
      Animated.spring(visibilityAnim, {
        toValue: 1,
        friction: 8,
        tension: 56,
        useNativeDriver: true,
      }).start();
    }
    return undefined;
  }, [isHidden, rendered, currentUrl, visibilityAnim]);

  const snapToDock = useCallback((side: 'left' | 'right', silent = false) => {
    const targetX = side === 'left' ? -dockOffset : dockOffset;
    lastPanXRef.current = targetX;
    setDockSide(side);
    if (!silent) haptic.light();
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

  const snapToCenter = useCallback((silent = false) => {
    lastPanXRef.current = 0;
    setDockSide('none');
    if (!silent) haptic.medium();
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
    const baseOffsetX = dockSide === 'left' ? -dockOffset : dockSide === 'right' ? dockOffset : 0;
    const isAnyDrag = (_: unknown, gestureState: { dx: number; dy: number }) =>
      Math.abs(gestureState.dx) > 6 || Math.abs(gestureState.dy) > 6;

    const settleDrag = (dx: number, dy: number, vx: number, vy: number) => {
      Animated.spring(scaleAnim, { toValue: 1, useNativeDriver: true }).start();

      // 1) 纵向自由落位：展开态与收起态均可在整屏安全区内任意停靠，带轻量惯性回弹
      const rawY = Number.isFinite(dy) ? dragStartYRef.current + dy : lastPanYRef.current;
      const targetY = Math.max(minPanY, Math.min(maxPanY, rawY + (Number.isFinite(vy) ? vy * 55 : 0)));
      lastPanYRef.current = targetY;
      Animated.spring(panY, {
        toValue: targetY,
        ...SPRING.snap,
        useNativeDriver: true,
      }).start();

      // 2) 横向判定：纯上下拖动保持当前展开/贴边状态，不误触收起或展开
      const absDx = Math.abs(dx);
      const absDy = Math.abs(dy);
      if (absDy > absDx * 1.35 && absDx < 36) {
        if (dockSide === 'left') snapToDock('left', true);
        else if (dockSide === 'right') snapToDock('right', true);
        else snapToCenter(true);
        return;
      }

      const currentX = Number.isFinite(dx) && dx !== 0 ? baseOffsetX + dx : lastPanXRef.current;
      if (dockSide === 'left') {
        if (currentX > dockOffset * 0.35) snapToDock('right');
        else if (currentX > -dockOffset + 44 || vx > 0.35) snapToCenter();
        else snapToDock('left', true);
        return;
      }
      if (dockSide === 'right') {
        if (currentX < -dockOffset * 0.35) snapToDock('left');
        else if (currentX < dockOffset - 44 || vx < -0.35) snapToCenter();
        else snapToDock('right', true);
        return;
      }
      if (currentX < -58 || vx < -0.38) snapToDock('left');
      else if (currentX > 58 || vx > 0.38) snapToDock('right');
      else snapToCenter(true);
    };

    updateFloatingDragBridge(dragBridge, {
      onMoveShouldSetPanResponderCapture: isAnyDrag,
      onMoveShouldSetPanResponder: isAnyDrag,
      onPanResponderGrant: () => {
        panX.stopAnimation();
        panY.stopAnimation();
        dragStartYRef.current = lastPanYRef.current;
      },
      onPanResponderMove: (_, gestureState) => {
        const nextY = Math.max(minPanY, Math.min(maxPanY, dragStartYRef.current + gestureState.dy));
        lastPanYRef.current = nextY;
        panY.setValue(nextY);

        const nextX = Math.max(-dockOffset, Math.min(dockOffset, gestureState.dx + baseOffsetX));
        lastPanXRef.current = nextX;
        panX.setValue(nextX);
      },
      onPanResponderRelease: (_, gestureState) => {
        settleDrag(gestureState.dx, gestureState.dy, gestureState.vx, gestureState.vy);
      },
      onPanResponderTerminate: (_, gestureState) => {
        settleDrag(gestureState.dx, gestureState.dy, gestureState.vx, gestureState.vy);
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

  const accentColor = isDark ? '#0a84ff' : '#007aff';

  const slideOffset = visibilityAnim.interpolate({ inputRange: [0, 1], outputRange: [28, 0] });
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
          opacity: visibilityAnim,
          transform: [
            { translateY: Animated.add(slideOffset, panY) },
            { translateX: panX },
          ],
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
                  cachePolicy="memory-disk"
                  transition={0}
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
              <View style={styles.subtitleRow}>
                {episodePrefix ? (
                  <Text
                    numberOfLines={1}
                    style={[styles.subtitle, type('400'), { color: palette.secondaryText }]}
                  >
                    {episodePrefix}
                  </Text>
                ) : null}
                <Text
                  numberOfLines={1}
                  style={[styles.subtitle, type('400'), { color: palette.secondaryText }]}
                >
                  {statusText}
                </Text>
              </View>
            </View>
            <SpringGlassPressable
              onPress={() => {
                if (dockSide === 'none') togglePlay();
              }}
              scaleTo={0.86}
              accessibilityRole="button"
              accessibilityLabel={isPlaying ? '暂停播放' : '继续播放'}
              contentStyle={styles.actionBtn}
            >
              <SemanticIcon
                name={isPlaying ? 'pause' : 'play'}
                size={20}
                color={accentColor}
              />
            </SpringGlassPressable>
            <SpringGlassPressable
              onPress={() => {
                if (dockSide === 'none') closePlayer();
              }}
              scaleTo={0.86}
              accessibilityRole="button"
              accessibilityLabel="关闭放映厅"
              contentStyle={styles.actionBtn}
            >
              <SemanticIcon name="close" size={18} color={palette.secondaryText} />
            </SpringGlassPressable>
          </GlassSurface>
        </Pressable>
      </Animated.View>

      {/* 贴边收起半隐藏玻璃胶囊 + 蓝色音浪 */}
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
          onPress={() => snapToCenter()}
          accessibilityRole="button"
          accessibilityLabel="展开悬浮播放器"
          style={styles.dockHitArea}
        >
          <GlassSurface
            dark={isDark}
            radius={26}
            interactive={false}
            style={[
              styles.dockPill,
              dockSide === 'left' ? styles.dockPillLeft : styles.dockPillRight,
            ]}
          >
            <View style={styles.waveBars}>
              <View style={[styles.waveBar, { height: 7, backgroundColor: accentColor }]} />
              <View style={[styles.waveBar, { height: 15, backgroundColor: accentColor }]} />
              <View style={[styles.waveBar, { height: 11, backgroundColor: accentColor }]} />
              <View style={[styles.waveBar, { height: 6, backgroundColor: accentColor }]} />
            </View>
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
  subtitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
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
    paddingVertical: 8,
  },
  dockPill: {
    width: 68,
    height: 52,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.1,
    shadowRadius: 10,
    elevation: 6,
  },
  dockPillLeft: {
    paddingLeft: 24,
  },
  dockPillRight: {
    paddingRight: 24,
  },
  waveBars: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
  },
  waveBar: {
    width: 2.5,
    borderRadius: 1.25,
  },
  pressed: Platform.OS === 'ios' ? { opacity: 0.65 } : {},
});
