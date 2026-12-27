import React, { useRef, useState, type ComponentRef, type RefObject } from 'react';
import {
  Animated,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { LinearGradient } from 'expo-linear-gradient';
import type { VideoPlayer, VideoThumbnail } from 'expo-video';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import GlassSurface from '../ui/GlassSurface';
import SemanticIcon from '../ui/SemanticIcon';
import SpringGlassPressable from '../ui/SpringGlassPressable';
import { glassControlColors, glassControlType, typeStyle } from '../ui/glassControls';
import { useSharedTypography } from '../ui/sharedTypography';
import { formatEpisodeChipLabel } from './EpisodeDrawer';
import PlaybackSpeedButton from './PlaybackSpeedButton';
import SeekPreviewBubble from './SeekPreviewBubble';
import { fullscreenGeometry } from './cinemaFullscreenDesign';

export interface CinemaFullscreenControlsProps {
  dark?: boolean;
  position: number;
  duration: number;
  buffered?: number;
  playing: boolean;
  mediaTitle: string;
  episodeLabel: string;
  syncLabel: string;
  connected: boolean;
  rate: number;
  opacity?: Animated.Value;
  interactive?: boolean;
  episodePanelOpen?: boolean;
  speedPanelOpen?: boolean;
  morePanelOpen?: boolean;
  invitePanelOpen?: boolean;
  /** 是否正在拖动进度条 / 横向快进（用于展开进度条与渲染实时画面预览气泡） */
  scrubbing?: boolean;
  /** 当前拖动相对起点的偏移秒数 */
  scrubDeltaSec?: number;
  /** 实时帧缩略图（本地/MP4 离屏抽帧） */
  seekThumbnail?: VideoThumbnail | null;
  /** 独立小方框预览副播放器（HLS 实时帧，不触碰主画面） */
  seekPreviewPlayer?: VideoPlayer | null;
  /** 控制层隐藏状态下横向快进时仅显示底部精简进度条与预览，不弹出顶栏和工具按钮 */
  scrubOnly?: boolean;
  onBack: () => void;
  onTogglePlay: () => void;
  onSeek?: (seconds: number) => void;
  onScrubStart?: () => void;
  onScrubPreview?: (seconds: number) => void;
  onScrubEnd?: (seconds: number) => void;
  onScrubCancel?: () => void;
  onNextEpisode: () => void;
  onResync: () => void;
  onOpenDanmakuInput: () => void;
  onSpeedPressIn: () => void;
  onSpeedPressOut: () => void;
  onSpeedPressCancel: () => void;
  onOpenSpeed: () => void;
  onOpenInvite: () => void;
  onOpenEpisodes: () => void;
  onOpenMore: () => void;
  onChangeMedia: () => void;
  onExitFullscreen: () => void;
  blurTarget?: RefObject<ComponentRef<typeof View> | null>;
}

function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '00:00';
  const total = Math.floor(seconds);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * 全屏播放器控制层（Figma `03 · 全屏播放器`：`84:418` Phone 横屏 / `111:966` Tablet 横屏）。
 * - 顶栏：返回玻璃圆钮（短按退全屏 / 长按换片）+ 影片名称与集数独立图层 + 同步状态点；右侧共享玻璃胶囊（同步 + 邀请）
 * - 底栏：左右时间 + 3px 进度/缓冲条 + 10px 拇指（幂等 scrubGrantedRef 保护）
 * - 底部 4 组 Liquid Glass 胶囊：播放/下一集、发送弹幕、倍速/选集/更多、退出全屏
 */
export default function CinemaFullscreenControls({
  dark = true,
  position,
  duration,
  buffered,
  playing,
  mediaTitle,
  episodeLabel,
  syncLabel,
  connected,
  rate,
  opacity,
  interactive = true,
  episodePanelOpen = false,
  speedPanelOpen = false,
  morePanelOpen = false,
  invitePanelOpen = false,
  scrubbing = false,
  scrubDeltaSec,
  seekThumbnail,
  seekPreviewPlayer,
  scrubOnly = false,
  onBack,
  onTogglePlay,
  onSeek,
  onScrubStart,
  onScrubPreview,
  onScrubEnd,
  onScrubCancel,
  onNextEpisode,
  onResync,
  onOpenDanmakuInput,
  onSpeedPressIn,
  onSpeedPressOut,
  onSpeedPressCancel,
  onOpenSpeed,
  onOpenInvite,
  onOpenEpisodes,
  onOpenMore,
  onChangeMedia,
  onExitFullscreen,
  blurTarget,
}: CinemaFullscreenControlsProps) {
  const palette = dark ? glassControlColors.dark : glassControlColors.light;
  const type = useSharedTypography();
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const geo = fullscreenGeometry(width, height);

  const [trackWidth, setTrackWidth] = useState(0);
  const trackPageX = useRef(0);
  const scrubGrantedRef = useRef(false);

  const hasDuration = Number.isFinite(duration) && duration > 0;
  const progress = hasDuration ? Math.min(Math.max(position / duration, 0), 1) : 0;
  const bufferedProgress =
    hasDuration && buffered != null && Number.isFinite(buffered)
      ? Math.min(Math.max(buffered / duration, progress), 1)
      : progress;

  const seekTimeAt = (pageX: number) =>
    trackWidth > 0 ? Math.min(Math.max((pageX - trackPageX.current) / trackWidth, 0), 1) * duration : 0;

  const isNarrow = width < 580;
  const sideInset = Math.max(geo.edge, insets.left + 12, insets.right + 12);
  const topInset = Math.max(geo.headerTop, insets.top + 8);
  const bottomInset = Math.max(geo.actionsBottom, insets.bottom + 12);
  const availableRowWidth = Math.max(240, width - sideInset * 2);
  const landscapeDanmakuWidth = Math.min(
    geo.danmakuWidth,
    Math.max(96, availableRowWidth - 100 - 150 - 40 - 36),
  );
  const chipNum = formatEpisodeChipLabel(episodeLabel, 0);
  const displayEpisode = episodeLabel?.trim() || `第${chipNum}集`;
  const thumbSize = scrubbing ? 14 : 10;
  const thumbOffset =
    trackWidth > 0
      ? Math.max(0, Math.min(trackWidth - thumbSize, trackWidth * progress - thumbSize / 2))
      : 0;

  return (
    <Animated.View
      testID="fullscreen-controls"
      pointerEvents={interactive && !scrubOnly ? 'box-none' : 'none'}
      importantForAccessibility={interactive && !scrubOnly ? 'auto' : 'no-hide-descendants'}
      style={[
        StyleSheet.absoluteFill,
        styles.overlay,
        !scrubOnly && opacity ? { opacity } : null,
      ]}
    >
      {/* 上下微渐变衬底，保证任何明亮画面下文字与图标可读 */}
      {!scrubOnly && (
        <LinearGradient
          pointerEvents="none"
          colors={['rgba(0,0,0,0.58)', 'rgba(0,0,0,0)']}
          style={styles.topScrim}
        />
      )}
      <LinearGradient
        pointerEvents="none"
        colors={['rgba(0,0,0,0)', 'rgba(0,0,0,0.68)']}
        style={scrubOnly ? styles.bottomScrimCompact : styles.bottomScrim}
      />

      {/* 顶栏（仅非 scrubOnly 态渲染） */}
      {!scrubOnly && (
      <View
        style={[
          styles.topBar,
          isNarrow && styles.topBarNarrow,
          { top: topInset, left: sideInset, right: sideInset },
        ]}
      >
        <View style={[styles.topLeft, isNarrow && styles.topLeftNarrow]}>
          <SpringGlassPressable
            onPress={onBack}
            onLongPress={onChangeMedia}
            scaleTo={0.88}
            accessibilityRole="button"
            accessibilityLabel="退出全屏"
            accessibilityHint="长按返回浏览器换片"
            accessibilityActions={[{ name: 'changeMedia', label: '返回浏览器换片' }]}
            onAccessibilityAction={({ nativeEvent }) => {
              if (nativeEvent.actionName === 'changeMedia') onChangeMedia();
            }}
          >
            <GlassSurface dark radius={20} interactive={false} blurTarget={blurTarget} style={[styles.circleBtn, isNarrow && styles.circleBtnNarrow]}>
              <SemanticIcon name="chevronBack" size={isNarrow ? 18 : 20} color="#f5f5f7" />
            </GlassSurface>
          </SpringGlassPressable>

          <View style={styles.titleBlock}>
            <View style={styles.titleRow}>
              <Text
                numberOfLines={1}
                style={[
                  typeStyle(glassControlType.fullscreenMediaTitle),
                  type('700'),
                  styles.mediaTitle,
                ]}
              >
                {mediaTitle}
              </Text>
              <Text
                numberOfLines={1}
                style={[
                  typeStyle(glassControlType.fullscreenEpisodeLabel),
                  type('700'),
                  styles.episodeTitle,
                ]}
              >
                {displayEpisode}
              </Text>
            </View>
            <View style={styles.syncRow}>
              <View
                style={[
                  styles.syncDot,
                  { backgroundColor: connected ? '#34c759' : '#8e8e93' },
                ]}
              />
              <Text
                numberOfLines={1}
                style={[
                  typeStyle(glassControlType.fullscreenSyncLabel),
                  type('400'),
                  styles.syncText,
                ]}
              >
                {syncLabel}
              </Text>
            </View>
          </View>
        </View>

        <GlassSurface dark radius={20} interactive={false} blurTarget={blurTarget} style={[styles.headerActionsPill, isNarrow && styles.headerActionsPillNarrow]}>
          <SpringGlassPressable
            onPress={onResync}
            scaleTo={0.86}
            accessibilityRole="button"
            accessibilityLabel="重新同步"
            contentStyle={isNarrow ? styles.pillIconBtnNarrow : styles.pillIconBtn}
          >
            <SemanticIcon name="sync" size={20} color="#f5f5f7" />
          </SpringGlassPressable>
          <SpringGlassPressable
            onPress={onOpenInvite}
            scaleTo={0.86}
            accessibilityRole="button"
            accessibilityLabel="邀请好友"
            accessibilityState={{ expanded: invitePanelOpen }}
            contentStyle={isNarrow ? styles.pillIconBtnNarrow : styles.pillIconBtn}
          >
            <SemanticIcon
              name="invitePerson"
              size={20}
              color={invitePanelOpen ? '#409cff' : '#f5f5f7'}
            />
          </SpringGlassPressable>
        </GlassSurface>
      </View>
      )}

      {/* 底栏：进度条 + 跟随式预览气泡 + 4 组玻璃控制胶囊 */}
      <View
        style={[
          styles.bottomArea,
          { left: sideInset, right: sideInset, bottom: bottomInset },
        ]}
      >
        <View style={styles.timeRow}>
          <Text style={[typeStyle(glassControlType.fullscreenTime), type('400'), styles.timeText]}>
            {formatClock(position)}
          </Text>
          {!episodePanelOpen && (
            <Text style={[typeStyle(glassControlType.fullscreenTime), type('400'), styles.timeText]}>
              {formatClock(duration)}
            </Text>
          )}
        </View>

        {/* 全屏进度条（幂等 scrubGrantedRef） */}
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
            if (!hasDuration || !onSeek) return;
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
            onScrubPreview?.(seekTimeAt(nativeEvent.pageX));
          }}
          onResponderMove={({ nativeEvent }) => {
            if (!scrubGrantedRef.current || !hasDuration || trackWidth <= 0) return;
            onScrubPreview?.(seekTimeAt(nativeEvent.pageX));
          }}
          onResponderRelease={({ nativeEvent }) => {
            if (!scrubGrantedRef.current) return;
            scrubGrantedRef.current = false;
            const target = seekTimeAt(nativeEvent.pageX);
            if (onScrubEnd) onScrubEnd(target);
            else onSeek?.(target);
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
                styles.trackFill,
                {
                  width: `${Math.round(bufferedProgress * 100)}%`,
                  backgroundColor: palette.progressBufferedFullscreen || 'rgba(255,255,255,0.38)',
                },
              ]}
            />
            <View
              style={[
                styles.trackFill,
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
                styles.thumb,
                {
                  left: thumbOffset,
                  width: thumbSize,
                  height: thumbSize,
                  borderRadius: thumbSize / 2,
                  top: (22 - thumbSize) / 2,
                  backgroundColor: palette.progressThumbFullscreen || '#ffffff',
                },
                scrubbing && styles.thumbActive,
              ]}
            />
          )}
          {scrubbing && trackWidth > 0 && (
            <SeekPreviewBubble
              targetTime={position}
              duration={duration}
              deltaSec={scrubDeltaSec}
              trackWidth={trackWidth}
              thumbnail={seekThumbnail}
              previewPlayer={seekPreviewPlayer}
            />
          )}
        </View>

        {/* 底部控制行（仅非 scrubOnly 态渲染；竖屏窄屏自动切换两行排布，绝不溢出屏幕） */}
        {!scrubOnly && (
          isNarrow ? (
            <View style={styles.actionsNarrowWrap}>
              <SpringGlassPressable
                onPress={onOpenDanmakuInput}
                scaleTo={0.97}
                accessibilityRole="button"
                accessibilityLabel="发送弹幕"
              >
                <GlassSurface
                  dark
                  radius={19}
                  interactive={false}
                  blurTarget={blurTarget}
                  style={styles.danmakuPillNarrow}
                >
                  <Text
                    numberOfLines={1}
                    style={[
                      typeStyle(glassControlType.fullscreenDanmuPlaceholder),
                      type('400'),
                      styles.danmakuPlaceholder,
                    ]}
                  >
                    发送弹幕
                  </Text>
                </GlassSurface>
              </SpringGlassPressable>

              <View style={styles.actionsRowNarrow}>
                <GlassSurface dark radius={19} interactive={false} blurTarget={blurTarget} style={styles.playbackPillNarrow}>
                  <SpringGlassPressable
                    onPress={onTogglePlay}
                    scaleTo={0.86}
                    accessibilityRole="button"
                    accessibilityLabel={playing ? '暂停' : '播放'}
                    contentStyle={styles.pillIconBtnNarrow}
                  >
                    <SemanticIcon name={playing ? 'pause' : 'play'} size={18} color="#f5f5f7" />
                  </SpringGlassPressable>
                  <SpringGlassPressable
                    onPress={onNextEpisode}
                    scaleTo={0.86}
                    accessibilityRole="button"
                    accessibilityLabel="下一集"
                    contentStyle={styles.pillIconBtnNarrow}
                  >
                    <SemanticIcon name="skipForward" size={18} color="#f5f5f7" />
                  </SpringGlassPressable>
                </GlassSurface>

                <View style={styles.actionsRightNarrow}>
                  <GlassSurface dark radius={19} interactive={false} blurTarget={blurTarget} style={styles.toolsPillNarrow}>
                    <PlaybackSpeedButton
                      testID="fullscreen-speed-btn"
                      accessibilityLabel={`播放倍速，当前 ${rate} 倍`}
                      accessibilityHint="短按选择倍速，长按临时 2 倍速"
                      onSpeedPressIn={onSpeedPressIn}
                      onSpeedPressOut={onSpeedPressOut}
                      onSpeedPressCancel={onSpeedPressCancel}
                      onActivate={onOpenSpeed}
                      style={styles.pillIconBtnNarrow}
                    >
                      <SemanticIcon
                        name="speed"
                        size={19}
                        color={speedPanelOpen || rate !== 1 ? '#409cff' : '#f5f5f7'}
                      />
                    </PlaybackSpeedButton>

                    <SpringGlassPressable
                      onPress={onOpenEpisodes}
                      scaleTo={0.86}
                      accessibilityRole="button"
                      accessibilityLabel="全部选集"
                      accessibilityState={{ expanded: episodePanelOpen }}
                      contentStyle={styles.pillIconBtnNarrow}
                    >
                      <SemanticIcon
                        name="list"
                        size={19}
                        color={episodePanelOpen ? '#409cff' : '#f5f5f7'}
                      />
                    </SpringGlassPressable>

                    <SpringGlassPressable
                      onPress={onOpenMore}
                      scaleTo={0.86}
                      accessibilityRole="button"
                      accessibilityLabel="更多设置"
                      accessibilityState={{ expanded: morePanelOpen }}
                      contentStyle={styles.pillIconBtnNarrow}
                    >
                      <SemanticIcon
                        name="ellipsis"
                        size={19}
                        color={morePanelOpen ? '#409cff' : '#f5f5f7'}
                      />
                    </SpringGlassPressable>
                  </GlassSurface>

                  <SpringGlassPressable
                    onPress={onExitFullscreen}
                    scaleTo={0.88}
                    accessibilityRole="button"
                    accessibilityLabel="退出全屏"
                  >
                    <GlassSurface dark radius={19} interactive={false} blurTarget={blurTarget} style={styles.circleBtnNarrow}>
                      <SemanticIcon name="contract" size={18} color="#f5f5f7" />
                    </GlassSurface>
                  </SpringGlassPressable>
                </View>
              </View>
            </View>
          ) : (
        <View style={styles.actionsRow}>
          <View style={styles.actionsLeft}>
            <GlassSurface dark radius={20} interactive={false} blurTarget={blurTarget} style={styles.playbackPill}>
              <SpringGlassPressable
                onPress={onTogglePlay}
                scaleTo={0.86}
                accessibilityRole="button"
                accessibilityLabel={playing ? '暂停' : '播放'}
                contentStyle={styles.pillIconBtn}
              >
                <SemanticIcon name={playing ? 'pause' : 'play'} size={19} color="#f5f5f7" />
              </SpringGlassPressable>
              <SpringGlassPressable
                onPress={onNextEpisode}
                scaleTo={0.86}
                accessibilityRole="button"
                accessibilityLabel="下一集"
                contentStyle={styles.pillIconBtn}
              >
                <SemanticIcon name="skipForward" size={19} color="#f5f5f7" />
              </SpringGlassPressable>
            </GlassSurface>

            <SpringGlassPressable
              onPress={onOpenDanmakuInput}
              scaleTo={0.95}
              accessibilityRole="button"
              accessibilityLabel="发送弹幕"
            >
              <GlassSurface
                dark
                radius={20}
                interactive={false}
                blurTarget={blurTarget}
                style={[styles.danmakuPill, { width: landscapeDanmakuWidth }]}
              >
                <Text
                  numberOfLines={1}
                  style={[
                    typeStyle(glassControlType.fullscreenDanmuPlaceholder),
                    type('400'),
                    styles.danmakuPlaceholder,
                  ]}
                >
                  发送弹幕
                </Text>
              </GlassSurface>
            </SpringGlassPressable>
          </View>

          <View style={styles.actionsRight}>
            <GlassSurface dark radius={20} interactive={false} blurTarget={blurTarget} style={styles.toolsPill}>
              <PlaybackSpeedButton
                testID="fullscreen-speed-btn"
                accessibilityLabel={`播放倍速，当前 ${rate} 倍`}
                accessibilityHint="短按选择倍速，长按临时 2 倍速"
                onSpeedPressIn={onSpeedPressIn}
                onSpeedPressOut={onSpeedPressOut}
                onSpeedPressCancel={onSpeedPressCancel}
                onActivate={onOpenSpeed}
                style={styles.pillIconBtn}
              >
                <SemanticIcon
                  name="speed"
                  size={20}
                  color={speedPanelOpen || rate !== 1 ? '#409cff' : '#f5f5f7'}
                />
              </PlaybackSpeedButton>

              <SpringGlassPressable
                onPress={onOpenEpisodes}
                scaleTo={0.86}
                accessibilityRole="button"
                accessibilityLabel="全部选集"
                accessibilityState={{ expanded: episodePanelOpen }}
                contentStyle={styles.pillIconBtn}
              >
                <SemanticIcon
                  name="list"
                  size={20}
                  color={episodePanelOpen ? '#409cff' : '#f5f5f7'}
                />
              </SpringGlassPressable>

              <SpringGlassPressable
                onPress={onOpenMore}
                scaleTo={0.86}
                accessibilityRole="button"
                accessibilityLabel="更多设置"
                accessibilityState={{ expanded: morePanelOpen }}
                contentStyle={styles.pillIconBtn}
              >
                <SemanticIcon
                  name="ellipsis"
                  size={20}
                  color={morePanelOpen ? '#409cff' : '#f5f5f7'}
                />
              </SpringGlassPressable>
            </GlassSurface>

            <SpringGlassPressable
              onPress={onExitFullscreen}
              scaleTo={0.88}
              accessibilityRole="button"
              accessibilityLabel="退出全屏"
            >
              <GlassSurface dark radius={20} interactive={false} blurTarget={blurTarget} style={styles.circleBtn}>
                <SemanticIcon name="contract" size={20} color="#f5f5f7" />
              </GlassSurface>
            </SpringGlassPressable>
          </View>
        </View>
          )
        )}
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    zIndex: 25,
  },
  topScrim: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    height: 112,
  },
  bottomScrim: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    height: 148,
  },
  bottomScrimCompact: {
    position: 'absolute',
    bottom: 0,
    left: 0,
    right: 0,
    height: 112,
  },
  topBar: {
    position: 'absolute',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 16,
  },
  topBarNarrow: {
    gap: 10,
  },
  topLeft: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
  topLeftNarrow: {
    gap: 10,
  },
  circleBtn: {
    width: 40,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
  circleBtnNarrow: {
    width: 38,
    height: 38,
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleBlock: {
    flex: 1,
    minWidth: 0,
    gap: 3,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    gap: 10,
  },
  mediaTitle: {
    color: '#f5f5f7',
    flexShrink: 1,
  },
  episodeTitle: {
    color: '#f5f5f7',
    flexShrink: 0,
  },
  syncRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  syncDot: {
    width: 5,
    height: 5,
    borderRadius: 2.5,
  },
  syncText: {
    color: '#d1d1d6',
  },
  headerActionsPill: {
    width: 100,
    height: 40,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-evenly',
  },
  headerActionsPillNarrow: {
    width: 84,
    height: 38,
  },
  bottomArea: {
    position: 'absolute',
    gap: 10,
  },
  timeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  timeText: {
    color: '#e5e5ea',
  },
  trackTouch: {
    height: 22,
    justifyContent: 'center',
  },
  trackBar: {
    height: 3,
    borderRadius: 1.5,
    overflow: 'hidden',
  },
  trackBarActive: {
    height: 5,
    borderRadius: 2.5,
  },
  trackFill: {
    position: 'absolute',
    left: 0,
    top: 0,
    bottom: 0,
    borderRadius: 2.5,
  },
  thumb: {
    position: 'absolute',
    width: 10,
    height: 10,
    borderRadius: 5,
    top: 6,
  },
  thumbActive: {
    shadowColor: '#ffffff',
    shadowOffset: { width: 0, height: 0 },
    shadowOpacity: 0.65,
    shadowRadius: 6,
    elevation: 4,
  },
  actionsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 12,
  },
  actionsLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  actionsRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  playbackPill: {
    width: 100,
    height: 40,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-evenly',
  },
  danmakuPill: {
    height: 40,
    paddingHorizontal: 18,
    justifyContent: 'center',
  },
  danmakuPlaceholder: {
    color: '#d1d1d6',
  },
  toolsPill: {
    width: 150,
    height: 40,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-evenly',
  },
  actionsNarrowWrap: {
    gap: 10,
  },
  danmakuPillNarrow: {
    width: '100%',
    height: 38,
    paddingHorizontal: 16,
    justifyContent: 'center',
  },
  actionsRowNarrow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  actionsRightNarrow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  playbackPillNarrow: {
    width: 88,
    height: 38,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-evenly',
  },
  toolsPillNarrow: {
    width: 128,
    height: 38,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-evenly',
  },
  pillIconBtnNarrow: {
    width: 38,
    height: 38,
    alignItems: 'center',
    justifyContent: 'center',
  },
  pillIconBtn: {
    width: 44,
    height: 40,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
