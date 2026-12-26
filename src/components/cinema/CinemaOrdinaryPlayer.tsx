import React, { type ComponentRef, type ReactNode, type RefObject } from 'react';
import {
  Animated,
  Image,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
  type GestureResponderHandlers,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { VideoView, type VideoPlayer, type VideoThumbnail } from 'expo-video';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import EpisodeChip from '../ui/EpisodeChip';
import GlassSurface from '../ui/GlassSurface';
import SemanticIcon from '../ui/SemanticIcon';
import { getDeviceLayout } from '../ui/adaptiveLayout';
import { glassControlColors, glassControlType, typeStyle } from '../ui/glassControls';
import { useSharedTypography } from '../ui/sharedTypography';
import EpisodeDrawer, { formatEpisodeChipLabel } from './EpisodeDrawer';
import OrdinaryMorePopover, { type OrdinaryMoreMenu } from './OrdinaryMorePopover';
import PlaybackSpeedButton from './PlaybackSpeedButton';
import SeekPreviewBubble from './SeekPreviewBubble';
import {
  getOrdinaryLayoutGeometry,
  ordinaryDarkChipSelection,
  ordinarySurfaceColors,
} from './cinemaOrdinaryDesign';

export interface CinemaRoomMember {
  id: string;
  name: string;
  avatarUrl: string | null;
  isSelf: boolean;
}

export interface CinemaOrdinaryPlayerProps {
  isDark: boolean;
  player: VideoPlayer | null;
  playing: boolean;
  position: number;
  duration: number;
  buffered?: number;
  videoOverlay?: ReactNode;
  episodeLabel: string;
  mediaTitle: string;
  roomTitle: string;
  roomSubtitle: string;
  connectionLabel: string;
  onlineLabel: string;
  connected: boolean;
  roomMembers: CinemaRoomMember[];
  episodes: { id: string; label: string }[];
  currentEpisodeIndex: number;
  speedLocked: boolean;
  onMinimize: () => void;
  onInvite: () => void;
  onTogglePlay: () => void;
  onNextEpisode?: () => void;
  onSeek: (seconds: number) => void;
  onScrubStart?: () => void;
  onScrubPreview?: (seconds: number) => void;
  onScrubEnd?: (seconds: number) => void;
  onScrubCancel?: () => void;
  onResync: () => void;
  onSelectEpisode: (index: number) => void;
  onOpenAllEpisodes: () => void;
  onChangeMedia: () => void;
  onSpeedPressIn: () => void;
  onSpeedPressOut: () => void;
  onSpeedPressCancel: () => void;
  onOpenMore: () => void;
  moreMenu?: OrdinaryMoreMenu;
  episodeDrawer?: { onClose: () => void; visible?: boolean };
  onEnterFullscreen: () => void;
  controlsVisible?: boolean;
  scrubbing?: boolean;
  scrubDeltaSec?: number;
  seekThumbnail?: VideoThumbnail | null;
  seekPreviewPlayer?: VideoPlayer | null;
  onVideoTap?: () => void;
  onVideoLongPressStart?: () => void;
  onVideoLongPressEnd?: () => void;
  onVideoLongPressCancel?: () => void;
  /** 统一播放器全套手势处理器（双击播放/暂停、横滑快进、左亮度、右音量、右侧长按 2×） */
  videoPanHandlers?: GestureResponderHandlers;
  /** 视频画幅尺寸回传，供手势处理器按画幅比例计算灵敏度 */
  onVideoSurfaceLayout?: (layout: { width: number; height: number }) => void;
  /** 画面手势进行中临时锁定外层页面滚动，防止上下调节亮度/音量时页面跟着滚动 */
  videoGestureLockScroll?: boolean;
  blurTarget?: RefObject<ComponentRef<typeof View> | null>;
  style?: StyleProp<ViewStyle>;
}

const HEADER_BAR_HEIGHT = 50;

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '00:00';
  const total = Math.floor(seconds);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * 普通模式播放器（Figma `02 · 普通模式播放器`：`37:404` / `46:572` / `58:739` / `58:799` / `80:779` / `80:921`）。
 * 完整支持手机单列、iPad 竖屏多行选集、iPad 横屏左右分栏、真实成员头像（R3-05）、幂等拖动进度条与右侧长按 2×。
 */
export default function CinemaOrdinaryPlayer({
  isDark,
  player,
  playing,
  position,
  duration,
  buffered,
  videoOverlay,
  episodeLabel,
  mediaTitle,
  roomTitle,
  roomSubtitle,
  connectionLabel,
  onlineLabel,
  connected,
  roomMembers,
  episodes,
  currentEpisodeIndex,
  speedLocked,
  onMinimize,
  onInvite,
  onTogglePlay,
  onNextEpisode,
  onSeek,
  onScrubStart,
  onScrubPreview,
  onScrubEnd,
  onScrubCancel,
  onResync,
  onSelectEpisode,
  onOpenAllEpisodes,
  onChangeMedia,
  onSpeedPressIn,
  onSpeedPressOut,
  onSpeedPressCancel,
  onOpenMore,
  moreMenu,
  episodeDrawer,
  onEnterFullscreen,
  controlsVisible = true,
  scrubbing = false,
  scrubDeltaSec,
  seekThumbnail,
  seekPreviewPlayer,
  onVideoTap,
  onVideoLongPressStart,
  onVideoLongPressEnd,
  onVideoLongPressCancel,
  videoPanHandlers,
  onVideoSurfaceLayout,
  videoGestureLockScroll = false,
  blurTarget,
  style,
}: CinemaOrdinaryPlayerProps) {
  const palette = isDark ? glassControlColors.dark : glassControlColors.light;
  const surface = isDark ? ordinarySurfaceColors.dark : ordinarySurfaceColors.light;
  const type = useSharedTypography();
  const insets = useSafeAreaInsets();
  const { width: winWidth, height: winHeight } = useWindowDimensions();

  const deviceLayout = getDeviceLayout(winWidth, winHeight);
  const geo = getOrdinaryLayoutGeometry(deviceLayout);
  const horizontalInset = Math.max(geo.inset, insets.left, insets.right);
  const availableWidth = Math.max(240, winWidth - horizontalInset * 2);
  const toolbarWidth = Math.min(geo.toolbarWidth ?? availableWidth, availableWidth);
  const top = Math.max(geo.headerTop, insets.top + 8);
  const bottom = Math.max(geo.toolbarBottom, insets.bottom + 12);
  const moreBottom = Math.min(
    bottom + geo.toolbarHeight + geo.more.toolbarGap,
    Math.max(0, winHeight - insets.top - insets.bottom - geo.more.height - 8),
  );

  const hasDuration = Number.isFinite(duration) && duration > 0;
  const progress = hasDuration ? Math.min(Math.max(position / duration, 0), 1) : 0;
  const bufferedProgress =
    hasDuration && buffered != null && Number.isFinite(buffered)
      ? Math.min(Math.max(buffered / duration, progress), 1)
      : progress;

  // 进度条幂等拖动锁（与 p0_cinema_scrub_loop 契约一致）
  const [trackWidth, setTrackWidth] = React.useState(0);
  const trackPageX = React.useRef(0);
  const scrubGrantedRef = React.useRef(false);
  const videoWidthRef = React.useRef(0);
  const pageScrollRef = React.useRef<ComponentRef<typeof ScrollView>>(null);
  // 触摸落在画幅内时同步锁定外层 ScrollView（零延迟，防止首帧竖向滑动被页面滚动抢走）
  const lockPageScroll = React.useCallback((locked: boolean) => {
    try {
      pageScrollRef.current?.setNativeProps({ scrollEnabled: !locked });
    } catch {}
  }, []);

  const [bottomBarOpacity] = React.useState(() => new Animated.Value(controlsVisible || scrubbing ? 1 : 0));
  React.useEffect(() => {
    if (scrubbing) {
      bottomBarOpacity.stopAnimation();
      bottomBarOpacity.setValue(1);
      return;
    }
    Animated.timing(bottomBarOpacity, {
      toValue: controlsVisible ? 1 : 0,
      duration: controlsVisible ? 180 : 220,
      useNativeDriver: true,
    }).start();
  }, [scrubbing, controlsVisible, bottomBarOpacity]);

  // 视频右侧 40% 长按临时 2×
  const longPressTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const longPressActive = React.useRef(false);
  const gestureOrigin = React.useRef({ x: 0, y: 0 });
  const gestureMoved = React.useRef(false);
  const clearLongPressTimer = () => {
    if (longPressTimer.current) {
      clearTimeout(longPressTimer.current);
      longPressTimer.current = null;
    }
  };
  React.useEffect(() => () => clearLongPressTimer(), []);

  const timeAt = (pageX: number) =>
    trackWidth > 0 ? Math.min(Math.max((pageX - trackPageX.current) / trackWidth, 0), 1) * duration : 0;

  const chipRail = React.useRef<ComponentRef<typeof ScrollView>>(null);
  const chipStride = geo.chip.width + geo.chip.gap;
  const leadingCount = Math.max(
    0,
    Math.min(
      currentEpisodeIndex - Math.floor(geo.chip.columns / 2),
      episodes.length - geo.chip.columns,
    ),
  );
  React.useEffect(() => {
    if (deviceLayout === 'compact') {
      chipRail.current?.scrollTo({ x: leadingCount * chipStride, animated: false });
    }
  }, [deviceLayout, leadingCount, chipStride, episodes.length]);

  const accentColor = isDark ? '#409cff' : '#007aff';
  const selectionColors = isDark
    ? { background: ordinaryDarkChipSelection.surface, text: ordinaryDarkChipSelection.text }
    : undefined;
  const thumbSize = scrubbing ? 14 : 10;
  const thumbOffset =
    trackWidth > 0
      ? Math.max(0, Math.min(trackWidth - thumbSize, trackWidth * progress - thumbSize / 2))
      : 0;

  // ── 1. 顶部栏（最小化 / 放映厅 / 邀请好友） ──
  const headerBlock = (
    <View style={styles.header} testID="ordinary-header">
      <Pressable onPress={onMinimize} accessibilityRole="button" accessibilityLabel="最小化">
        <GlassSurface dark={isDark} radius={25} blurTarget={blurTarget} style={styles.headerBtn}>
          <SemanticIcon name="chevronDown" size={22} color={palette.primaryText} />
        </GlassSurface>
      </Pressable>
      <Text
        style={[
          typeStyle(glassControlType.headerTitle),
          type('700'),
          { color: palette.primaryText },
        ]}
      >
        放映厅
      </Text>
      <Pressable onPress={onInvite} accessibilityRole="button" accessibilityLabel="邀请好友">
        <GlassSurface dark={isDark} radius={25} blurTarget={blurTarget} style={styles.headerBtn}>
          <SemanticIcon name="invitePerson" size={22} color={palette.primaryText} />
        </GlassSurface>
      </Pressable>
    </View>
  );

  // ── 2. 视频画幅 + 淡入淡出控制层 + 幂等进度条 ──
  const videoBlock = (
    <View
      testID="ordinary-video"
      style={[
        styles.videoSurface,
        {
          aspectRatio: geo.videoAspect,
          borderRadius: geo.videoRadius,
          maxHeight: geo.videoMaxHeight,
        },
      ]}
      onLayout={(event) => {
        const { width, height } = event.nativeEvent.layout;
        videoWidthRef.current = width;
        onVideoSurfaceLayout?.({ width, height });
      }}
    >
      {player ? (
        <VideoView
          style={StyleSheet.absoluteFill}
          player={player}
          {...{ allowsFullscreen: false }}
          nativeControls={false}
          contentFit="contain"
        />
      ) : null}

      {/* 全幅手势层：优先接入与全屏一致的统一手势（单击/双击/横滑快进/左亮度/右音量/右侧长按 2×） */}
      {videoPanHandlers ? (
        <View
          style={StyleSheet.absoluteFill}
          onTouchStart={() => lockPageScroll(true)}
          onTouchEnd={() => lockPageScroll(false)}
          onTouchCancel={() => lockPageScroll(false)}
          {...videoPanHandlers}
        />
      ) : (
        <View
          style={StyleSheet.absoluteFill}
          onStartShouldSetResponder={() => true}
          onMoveShouldSetResponder={() => false}
          onResponderGrant={({ nativeEvent }) => {
            longPressActive.current = false;
            gestureMoved.current = false;
            gestureOrigin.current = { x: nativeEvent.pageX, y: nativeEvent.pageY };
            clearLongPressTimer();
            const inRightZone = nativeEvent.locationX >= videoWidthRef.current * 0.6;
            if (!inRightZone) return;
            longPressTimer.current = setTimeout(() => {
              longPressActive.current = true;
              onVideoLongPressStart?.();
            }, 250);
          }}
          onResponderMove={({ nativeEvent }) => {
            if (longPressActive.current) return;
            if (
              Math.abs(nativeEvent.pageX - gestureOrigin.current.x) > 10 ||
              Math.abs(nativeEvent.pageY - gestureOrigin.current.y) > 10
            ) {
              gestureMoved.current = true;
              clearLongPressTimer();
            }
          }}
          onResponderRelease={() => {
            clearLongPressTimer();
            if (longPressActive.current) {
              longPressActive.current = false;
              onVideoLongPressEnd?.();
            } else if (!gestureMoved.current) {
              onVideoTap?.();
            }
          }}
          onResponderTerminate={() => {
            clearLongPressTimer();
            if (longPressActive.current) {
              longPressActive.current = false;
              onVideoLongPressCancel?.();
            }
          }}
        />
      )}

      {videoOverlay}

      {/* 底部控制层：与全屏模式保持同一套 Liquid Glass 视觉（时间 + 白色进度条/拇指 + 底部播放/下一集玻璃胶囊；快进态自动收起按钮行突出 16:9 预览小方框） */}
      <Animated.View
        pointerEvents={controlsVisible || scrubbing ? 'box-none' : 'none'}
        style={[
          StyleSheet.absoluteFill,
          styles.controlsLayer,
          { opacity: bottomBarOpacity },
        ]}
      >
        <LinearGradient
          pointerEvents="none"
          colors={['rgba(0,0,0,0)', 'rgba(0,0,0,0.68)']}
          style={scrubbing ? styles.videoScrimCompact : styles.videoScrim}
        />

        <View style={styles.videoBottom}>
          <View style={styles.videoTimeRow}>
            <Text style={[styles.videoTime, type('500')]}>{formatTime(position)}</Text>
            <Text style={[styles.videoTime, type('500')]}>{formatTime(duration)}</Text>
          </View>

          <View
            style={styles.trackTouch}
            accessible
            accessibilityRole="adjustable"
            accessibilityLabel="播放进度"
            accessibilityValue={{
              min: 0,
              max: Math.round(duration),
              now: Math.round(position),
            }}
            accessibilityActions={[
              { name: 'increment', label: '快进 10 秒' },
              { name: 'decrement', label: '快退 10 秒' },
            ]}
            onAccessibilityAction={({ nativeEvent: { actionName } }) => {
              if (!hasDuration) return;
              if (actionName === 'increment' || actionName === 'decrement') {
                onSeek(Math.max(0, Math.min(duration, position + (actionName === 'increment' ? 10 : -10))));
              }
            }}
            onLayout={({ nativeEvent }) => {
              setTrackWidth(nativeEvent.layout.width);
            }}
            onStartShouldSetResponder={() => hasDuration}
            onMoveShouldSetResponder={() => hasDuration}
            onResponderGrant={({ nativeEvent }) => {
              if (!hasDuration || trackWidth <= 0) return;
              if (scrubGrantedRef.current) return;
              scrubGrantedRef.current = true;
              trackPageX.current = nativeEvent.pageX - nativeEvent.locationX;
              onScrubStart?.();
              onScrubPreview?.(timeAt(nativeEvent.pageX));
            }}
            onResponderMove={({ nativeEvent }) => {
              if (!scrubGrantedRef.current || !hasDuration || trackWidth <= 0) return;
              onScrubPreview?.(timeAt(nativeEvent.pageX));
            }}
            onResponderRelease={({ nativeEvent }) => {
              if (!scrubGrantedRef.current) return;
              scrubGrantedRef.current = false;
              const target = timeAt(nativeEvent.pageX);
              if (onScrubEnd) onScrubEnd(target);
              else onSeek(target);
            }}
            onResponderTerminate={() => {
              if (!scrubGrantedRef.current) return;
              scrubGrantedRef.current = false;
              onScrubCancel?.();
            }}
            onResponderTerminationRequest={() => false}
          >
            <View
              pointerEvents="none"
              style={[
                styles.trackBar,
                scrubbing && styles.trackBarActive,
                { backgroundColor: palette.progressTrackFullscreen || 'rgba(255,255,255,0.22)' },
              ]}
            >
              <View
                style={[
                  styles.trackBuffered,
                  {
                    width: `${Math.round(bufferedProgress * 100)}%`,
                    backgroundColor: palette.progressBufferedFullscreen || 'rgba(255,255,255,0.38)',
                  },
                ]}
              />
              <View
                style={[
                  styles.trackWatched,
                  {
                    width: `${Math.round(progress * 100)}%`,
                    backgroundColor: palette.progressWatchedFullscreen || '#f5f5f7',
                  },
                ]}
              />
            </View>
            {trackWidth > 0 && (
              <View
                pointerEvents="none"
                style={[
                  styles.scrubThumb,
                  {
                    left: thumbOffset,
                    width: thumbSize,
                    height: thumbSize,
                    borderRadius: thumbSize / 2,
                    top: (22 - thumbSize) / 2,
                    backgroundColor: palette.progressThumbFullscreen || '#ffffff',
                  },
                  scrubbing && styles.scrubThumbActive,
                ]}
              />
            )}
            {scrubbing && trackWidth > 0 && (
              <SeekPreviewBubble
                compact
                targetTime={position}
                duration={duration}
                deltaSec={scrubDeltaSec}
                trackWidth={trackWidth}
                thumbnail={seekThumbnail}
                previewPlayer={seekPreviewPlayer}
              />
            )}
          </View>

          {!scrubbing && controlsVisible && (
            <View style={styles.videoActionsRow}>
              <GlassSurface
                dark
                radius={17}
                interactive={false}
                blurTarget={blurTarget}
                style={[
                  styles.videoPlaybackPill,
                  !onNextEpisode && styles.videoPlaybackPillSingle,
                ]}
              >
                <Pressable
                  onPress={onTogglePlay}
                  accessibilityRole="button"
                  accessibilityLabel={playing ? '暂停' : '播放'}
                  style={({ pressed }) => [styles.videoPillBtn, pressed && styles.pressed]}
                >
                  <SemanticIcon name={playing ? 'pause' : 'play'} size={16} color="#f5f5f7" />
                </Pressable>
                {onNextEpisode && (
                  <Pressable
                    onPress={onNextEpisode}
                    accessibilityRole="button"
                    accessibilityLabel="下一集"
                    style={({ pressed }) => [styles.videoPillBtn, pressed && styles.pressed]}
                  >
                    <SemanticIcon name="skipForward" size={16} color="#f5f5f7" />
                  </Pressable>
                )}
              </GlassSurface>

              <Pressable
                onPress={onEnterFullscreen}
                accessibilityRole="button"
                accessibilityLabel="全屏"
                style={({ pressed }) => [pressed && styles.pressed]}
              >
                <GlassSurface
                  dark
                  radius={17}
                  interactive={false}
                  blurTarget={blurTarget}
                  style={styles.videoCircleBtn}
                >
                  <SemanticIcon name="viewfinder" size={16} color="#f5f5f7" />
                </GlassSurface>
              </Pressable>
            </View>
          )}
        </View>
      </Animated.View>
    </View>
  );

  // ── 3. 影片标题与当前集数 ──
  const metaBlock = (
    <View style={[styles.metaBlock, { marginTop: geo.gap.videoToMeta }]}>
      <Text
        numberOfLines={1}
        style={[typeStyle(glassControlType.mediaTitle), type('700'), { color: palette.primaryText }]}
      >
        {mediaTitle}
      </Text>
      <Text
        numberOfLines={1}
        style={[
          typeStyle(glassControlType.mediaEpisode),
          type('400'),
          styles.episodeSubtitle,
          { color: palette.secondaryText },
        ]}
      >
        {episodeLabel}
      </Text>
    </View>
  );

  // ── 4. 双人观影房间状态卡（R3-05：真实成员头像 + 降级占位） ──
  const renderMemberAvatar = (member: CinemaRoomMember, index: number) => {
    const initial = member.name.trim().slice(0, 1).toUpperCase();
    const bgColor = index === 0 ? palette.roomAvatarS : palette.roomAvatarA;
    const isUnknownRemote = !member.isSelf && !member.avatarUrl && member.name === '房间成员';
    return (
      <View
        key={member.id}
        style={[
          styles.roomAvatar,
          index > 0 && styles.roomAvatarOverlap,
          {
            backgroundColor: bgColor,
            borderColor: surface.cardBg,
          },
        ]}
      >
        {member.avatarUrl ? (
          <Image source={{ uri: member.avatarUrl }} style={StyleSheet.absoluteFill} />
        ) : isUnknownRemote ? (
          <SemanticIcon name="person" size={18} color="#ffffff" />
        ) : (
          <Text style={[styles.roomAvatarText, type('600')]}>{initial || 'S'}</Text>
        )}
      </View>
    );
  };

  const roomCard = (
    <View
      testID="ordinary-room-card"
      style={[
        styles.roomCard,
        {
          backgroundColor: surface.cardBg,
          marginTop: geo.split ? 0 : geo.gap.metaToRoom,
        },
      ]}
    >
      <View style={styles.roomTopRow}>
        <View style={styles.roomAvatarStack}>
          {roomMembers.length > 0 ? (
            roomMembers.slice(0, 2).map((member, index) => renderMemberAvatar(member, index))
          ) : (
            <View style={[styles.roomAvatar, { backgroundColor: palette.roomAvatarS, borderColor: surface.cardBg }]}>
              <SemanticIcon name="person" size={18} color="#ffffff" />
            </View>
          )}
        </View>
        <View style={styles.roomTitleCol}>
          <Text
            numberOfLines={1}
            style={[typeStyle(glassControlType.roomTitle), type('700'), { color: palette.primaryText }]}
          >
            {roomTitle}
          </Text>
          <Text
            numberOfLines={1}
            style={[typeStyle(glassControlType.roomSubtitle), type('400'), { color: palette.secondaryText }]}
          >
            {roomSubtitle}
          </Text>
        </View>
        <Pressable
          onPress={onResync}
          accessibilityRole="button"
          accessibilityLabel="重新同步"
          style={({ pressed }) => [
            styles.resyncBtn,
            { backgroundColor: surface.resyncBg },
            pressed && styles.pressed,
          ]}
        >
          <Text style={[typeStyle(glassControlType.resyncLabel), type('500'), { color: palette.primaryText }]}>
            重新同步
          </Text>
        </Pressable>
      </View>

      <View style={[styles.roomDivider, { backgroundColor: surface.divider }]} />

      <View style={styles.roomBottomRow}>
        <View style={styles.statusGroup}>
          <View
            style={[
              styles.statusDot,
              { backgroundColor: connected ? palette.statusOnline : palette.secondaryText },
            ]}
          />
          <Text style={[typeStyle(glassControlType.roomMeta), type('400'), { color: palette.secondaryText }]}>
            {connectionLabel}
          </Text>
        </View>
        <Text style={[typeStyle(glassControlType.roomMeta), type('400'), { color: palette.secondaryText }]}>
          {onlineLabel}
        </Text>
      </View>
    </View>
  );

  // ── 5. 选集区（手机横向滚动 / 平板多行网格） ──
  const visibleEpisodes =
    deviceLayout === 'compact' ? episodes : episodes.slice(0, geo.chip.maxVisible);

  const episodesBlock = (
    <View style={[styles.episodesSection, { marginTop: geo.gap.roomToEpisodes }]}>
      <View style={styles.episodesHeader}>
        <Text style={[typeStyle(glassControlType.sectionTitle), type('700'), { color: palette.primaryText }]}>
          选集
        </Text>
        <Pressable
          onPress={onOpenAllEpisodes}
          accessibilityRole="button"
          accessibilityLabel="全部选集"
          style={({ pressed }) => [styles.allEpisodesLink, pressed && styles.pressed]}
        >
          <Text style={[typeStyle(glassControlType.sectionLink), type('500'), { color: palette.secondaryText }]}>
            全部选集
          </Text>
          <SemanticIcon name="chevronRight" size={11} color={palette.secondaryText} />
        </Pressable>
      </View>

      {episodes.length === 0 ? (
        <View style={[styles.emptyEpisodes, { backgroundColor: surface.cardBg }]}>
          <Text style={[styles.emptyEpisodesText, type('400'), { color: palette.secondaryText }]}>
            当前为单集影片或正在获取选集
          </Text>
        </View>
      ) : deviceLayout === 'compact' ? (
        <ScrollView
          ref={chipRail}
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ gap: geo.chip.gap }}
        >
          {episodes.map((ep, index) => (
            <EpisodeChip
              key={`${ep.id}-${index}`}
              label={formatEpisodeChipLabel(ep.label, index)}
              accessibilityLabel={ep.label || `第 ${index + 1} 集`}
              dark={isDark}
              selected={index === currentEpisodeIndex}
              selectionColors={selectionColors}
              size={{ width: geo.chip.width, height: geo.chip.height }}
              onPress={() => onSelectEpisode(index)}
            />
          ))}
        </ScrollView>
      ) : (
        <View style={[styles.episodesGrid, { gap: geo.chip.gap }]}>
          {visibleEpisodes.map((ep, index) => (
            <EpisodeChip
              key={`${ep.id}-${index}`}
              label={formatEpisodeChipLabel(ep.label, index)}
              accessibilityLabel={ep.label || `第 ${index + 1} 集`}
              dark={isDark}
              selected={index === currentEpisodeIndex}
              selectionColors={selectionColors}
              size={{ width: geo.chip.width, height: geo.chip.height }}
              onPress={() => onSelectEpisode(index)}
            />
          ))}
        </View>
      )}
    </View>
  );

  // ── 6. 底部 Liquid Glass 悬浮工具栏（换片 / 倍速 / 全屏 / 更多） ──
  const bottomToolbar = (
    <View
      testID="ordinary-toolbar"
      pointerEvents="box-none"
      style={[styles.toolbarHost, { bottom }]}
    >
      <GlassSurface
        dark={isDark}
        radius={32}
        interactive={false}
        blurTarget={blurTarget}
        style={[
          styles.toolbarPill,
          { width: toolbarWidth, height: geo.toolbarHeight },
        ]}
      >
        <Pressable
          onPress={onChangeMedia}
          accessibilityRole="button"
          accessibilityLabel="换片"
          style={({ pressed }) => [styles.toolbarItem, pressed && styles.pressed]}
        >
          <SemanticIcon name="cinema" size={21} color={palette.primaryText} />
          <Text style={[typeStyle(glassControlType.playbackActionLabel), type('500'), { color: palette.primaryText }]}>
            换片
          </Text>
        </Pressable>

        <PlaybackSpeedButton
          testID="ordinary-speed-btn"
          accessibilityLabel={speedLocked ? '2 倍速已锁定' : '倍速'}
          accessibilityHint="短按切换 2 倍速，长按临时 2 倍速"
          onSpeedPressIn={onSpeedPressIn}
          onSpeedPressOut={onSpeedPressOut}
          onSpeedPressCancel={onSpeedPressCancel}
          style={styles.toolbarItem}
        >
          <SemanticIcon
            name="speed"
            size={21}
            color={speedLocked ? accentColor : palette.primaryText}
          />
          <Text
            style={[
              typeStyle(glassControlType.playbackActionLabel),
              type('500'),
              { color: speedLocked ? accentColor : palette.primaryText },
            ]}
          >
            {speedLocked ? '2.0×' : '倍速'}
          </Text>
        </PlaybackSpeedButton>

        <Pressable
          onPress={onEnterFullscreen}
          accessibilityRole="button"
          accessibilityLabel="全屏"
          style={({ pressed }) => [styles.toolbarItem, pressed && styles.pressed]}
        >
          <SemanticIcon name="viewfinder" size={21} color={palette.primaryText} />
          <Text style={[typeStyle(glassControlType.playbackActionLabel), type('500'), { color: palette.primaryText }]}>
            全屏
          </Text>
        </Pressable>

        <Pressable
          onPress={onOpenMore}
          accessibilityRole="button"
          accessibilityLabel="更多"
          accessibilityState={{ expanded: !!moreMenu?.visible }}
          style={({ pressed }) => [styles.toolbarItem, pressed && styles.pressed]}
        >
          <SemanticIcon
            name="ellipsisCircle"
            size={21}
            color={moreMenu?.visible ? accentColor : palette.primaryText}
          />
          <Text
            style={[
              typeStyle(glassControlType.playbackActionLabel),
              type('500'),
              { color: moreMenu?.visible ? accentColor : palette.primaryText },
            ]}
          >
            更多
          </Text>
        </Pressable>
      </GlassSurface>
    </View>
  );

  return (
    <View style={[styles.root, { backgroundColor: surface.pageBg }, style]}>
      <ScrollView
        ref={pageScrollRef}
        scrollEnabled={!videoGestureLockScroll}
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{
          paddingTop: top,
          paddingHorizontal: horizontalInset,
          paddingBottom: bottom + geo.toolbarHeight + 28,
        }}
      >
        {headerBlock}

        {geo.split ? (
          <View style={[styles.splitRow, { marginTop: geo.gap.headerToVideo, gap: geo.splitGap }]}>
            <View style={styles.splitLeft}>
              {videoBlock}
              {metaBlock}
            </View>
            <View style={{ width: geo.rightColumnWidth }}>
              {roomCard}
              {episodesBlock}
            </View>
          </View>
        ) : (
          <View style={{ marginTop: geo.gap.headerToVideo }}>
            {videoBlock}
            {metaBlock}
            {roomCard}
            {episodesBlock}
          </View>
        )}
      </ScrollView>

      {bottomToolbar}

      {moreMenu && (
        <OrdinaryMorePopover
          dark={isDark}
          menu={moreMenu}
          width={geo.more.width}
          rightInset={Math.max(horizontalInset, (winWidth - toolbarWidth) / 2)}
          bottomOffset={moreBottom}
          blurTarget={blurTarget}
        />
      )}

      {episodeDrawer && (
        <View style={styles.drawerOverlay} pointerEvents="box-none">
          <EpisodeDrawer
            visible={!!episodeDrawer.visible}
            dark={isDark}
            mediaTitle={mediaTitle}
            currentEpisodeLabel={episodeLabel}
            episodes={episodes}
            currentIndex={currentEpisodeIndex}
            bottomOffset={Math.max(geo.sheet.bottom, insets.bottom + 8)}
            rightInset={horizontalInset}
            availableWidth={availableWidth}
            blurTarget={blurTarget}
            onSelect={onSelectEpisode}
            onClose={episodeDrawer.onClose}
          />
        </View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  pressed: { opacity: 0.7 },
  header: {
    height: HEADER_BAR_HEIGHT,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  headerBtn: {
    width: 50,
    height: 50,
    alignItems: 'center',
    justifyContent: 'center',
  },
  splitRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
  },
  splitLeft: {
    flex: 1,
  },
  videoSurface: {
    width: '100%',
    backgroundColor: '#111318',
    overflow: 'hidden',
  },
  controlsLayer: {
    justifyContent: 'flex-end',
  },
  videoScrim: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: '58%',
  },
  videoScrimCompact: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: '44%',
  },
  videoBottom: {
    paddingHorizontal: 14,
    paddingBottom: 10,
    overflow: 'visible',
  },
  videoTimeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 2,
  },
  videoTime: {
    color: '#e5e5ea',
    fontSize: 11,
    lineHeight: 15,
    fontVariant: ['tabular-nums'],
  },
  trackTouch: {
    height: 22,
    justifyContent: 'center',
    overflow: 'visible',
  },
  trackBar: {
    width: '100%',
    height: 3,
    borderRadius: 1.5,
    overflow: 'hidden',
  },
  trackBarActive: {
    height: 5,
    borderRadius: 2.5,
  },
  trackBuffered: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    borderRadius: 2.5,
  },
  trackWatched: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    borderRadius: 2.5,
  },
  scrubThumb: {
    position: 'absolute',
    width: 10,
    height: 10,
    borderRadius: 5,
    top: 6,
    backgroundColor: '#ffffff',
  },
  scrubThumbActive: {
    shadowColor: '#ffffff',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.65,
    shadowRadius: 5,
    elevation: 4,
  },
  videoActionsRow: {
    marginTop: 6,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  videoPlaybackPill: {
    height: 34,
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 4,
    gap: 2,
  },
  videoPlaybackPillSingle: {
    paddingHorizontal: 0,
  },
  videoPillBtn: {
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
  },
  videoCircleBtn: {
    width: 34,
    height: 34,
    alignItems: 'center',
    justifyContent: 'center',
  },
  metaBlock: {
    gap: 4,
  },
  episodeSubtitle: {
    marginTop: 2,
  },
  roomCard: {
    borderRadius: 22,
    paddingHorizontal: 16,
    paddingVertical: 14,
  },
  roomTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  roomAvatarStack: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  roomAvatar: {
    width: 38,
    height: 38,
    borderRadius: 19,
    borderWidth: 2,
    alignItems: 'center',
    justifyContent: 'center',
    overflow: 'hidden',
  },
  roomAvatarOverlap: {
    marginLeft: -10,
  },
  roomAvatarText: {
    color: '#ffffff',
    fontSize: 15,
    lineHeight: 19,
  },
  roomTitleCol: {
    flex: 1,
    gap: 2,
  },
  resyncBtn: {
    minWidth: 88,
    height: 34,
    paddingHorizontal: 14,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  roomDivider: {
    height: StyleSheet.hairlineWidth,
    marginVertical: 12,
  },
  roomBottomRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  statusGroup: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  episodesSection: {
    gap: 14,
  },
  episodesHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  allEpisodesLink: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingVertical: 4,
    paddingLeft: 8,
  },
  episodesGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
  },
  emptyEpisodes: {
    borderRadius: 14,
    paddingVertical: 16,
    paddingHorizontal: 14,
    alignItems: 'center',
  },
  emptyEpisodesText: {
    fontSize: 13,
    lineHeight: 18,
  },
  toolbarHost: {
    position: 'absolute',
    left: 0,
    right: 0,
    alignItems: 'center',
    zIndex: 25,
  },
  drawerOverlay: {
    ...StyleSheet.absoluteFill,
    zIndex: 35,
  },
  toolbarPill: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 6,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 10 },
    shadowOpacity: 0.14,
    shadowRadius: 24,
    elevation: 8,
  },
  toolbarItem: {
    flex: 1,
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 3,
  },
});
