// --- START OF FILE src/components/ui/MediaControlBar.tsx ---
import { useCallback, useState } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import GlassButton from './GlassButton';
import { glassControlColors, glassControlMetrics } from './glassControls';

export interface MediaControlBarProps {
  playing: boolean;
  /** 当前播放位置（秒） */
  position: number;
  /** 总时长（秒），<=0 表示未知（直播/加载中） */
  duration: number;
  dark?: boolean;
  /** 是否显示选集按钮 */
  showEpisodes?: boolean;
  /** 是否显示全屏切换按钮 */
  showFullscreen?: boolean;
  fullscreen?: boolean;
  onTogglePlay: () => void;
  onSeek?: (seconds: number) => void;
  onOpenEpisodes?: () => void;
  onToggleFullscreen?: () => void;
  style?: StyleProp<ViewStyle>;
}

function formatTime(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return '00:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = h > 0 ? String(m).padStart(2, '0') : String(m);
  const ss = String(s).padStart(2, '0');
  return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

/**
 * 统一媒体控制条：播放/暂停、进度条（点击 seek）、时间、选集、全屏。
 * 仅负责交互与展示，播放状态由调用方持有（P0/P1 播放器状态所有权不变）。
 */
export default function MediaControlBar({
  playing,
  position,
  duration,
  dark = true,
  showEpisodes = false,
  showFullscreen = false,
  fullscreen = false,
  onTogglePlay,
  onSeek,
  onOpenEpisodes,
  onToggleFullscreen,
  style,
}: MediaControlBarProps) {
  const palette = dark ? glassControlColors.dark : glassControlColors.light;
  const [trackWidth, setTrackWidth] = useState(0);

  const hasDuration = Number.isFinite(duration) && duration > 0;
  const progress = hasDuration ? Math.min(Math.max(position / duration, 0), 1) : 0;

  // 进度条几何/配色按设计源区分普通模式与全屏模式（`37:450` / `84:452`）。
  const trackMetrics = fullscreen
    ? glassControlMetrics.progressTrackFullscreen
    : glassControlMetrics.progressTrackOrdinary;
  const thumbMetrics = fullscreen
    ? glassControlMetrics.progressThumbFullscreen
    : { size: 16, radius: 8 };
  const trackColor = fullscreen
    ? palette.progressTrackFullscreen
    : palette.progressTrack;
  const watchedColor = fullscreen
    ? palette.progressWatchedFullscreen
    : palette.progressWatched;
  const thumbColor = fullscreen
    ? palette.progressThumbFullscreen
    : palette.progressWatched;

  const handleLayout = useCallback((e: LayoutChangeEvent) => {
    setTrackWidth(e.nativeEvent.layout.width);
  }, []);

  const handleSeekPress = useCallback(
    (e: GestureResponderEvent) => {
      if (!hasDuration || !onSeek || trackWidth <= 0) return;
      const ratio = Math.min(Math.max(e.nativeEvent.locationX / trackWidth, 0), 1);
      onSeek(ratio * duration);
    },
    [hasDuration, onSeek, trackWidth, duration],
  );

  return (
    <View style={[styles.root, style]}>
      <View style={styles.trackRow}>
        <Text style={[styles.time, { color: palette.secondaryText }]}>
          {formatTime(progress * (hasDuration ? duration : 0))}
        </Text>
        <Pressable
          style={styles.trackTouch}
          onLayout={handleLayout}
          onPress={handleSeekPress}
          disabled={!hasDuration || !onSeek}
          accessibilityRole="adjustable"
          accessibilityLabel="播放进度"
        >
          <View
            style={[
              styles.track,
              {
                height: trackMetrics.height,
                borderRadius: trackMetrics.radius,
                backgroundColor: trackColor,
              },
            ]}
          >
            <View
              style={[
                styles.fill,
                {
                  width: `${progress * 100}%`,
                  height: trackMetrics.height,
                  borderRadius: trackMetrics.radius,
                  backgroundColor: watchedColor,
                },
              ]}
            />
            {trackWidth > 0 ? (
              <View
                style={[
                  styles.thumb,
                  {
                    width: thumbMetrics.size,
                    height: thumbMetrics.size,
                    borderRadius: thumbMetrics.radius,
                    left: Math.max(0, progress * trackWidth - thumbMetrics.size / 2),
                    backgroundColor: thumbColor,
                  },
                ]}
              />
            ) : null}
          </View>
        </Pressable>
        <Text style={[styles.time, { color: palette.secondaryText }]}>
          {hasDuration ? formatTime(duration) : '--:--'}
        </Text>
      </View>

      <View style={styles.controls}>
        <GlassButton
          shape="circle"
          size="md"
          dark={dark}
          icon={playing ? 'pause' : 'play'}
          onPress={onTogglePlay}
          accessibilityLabel={playing ? '暂停' : '播放'}
        />
        <View style={styles.spacer} />
        {showEpisodes ? (
          <GlassButton
            shape="circle"
            size="md"
            dark={dark}
            icon="list"
            onPress={onOpenEpisodes}
            accessibilityLabel="选集"
            style={styles.actionGap}
          />
        ) : null}
        {showFullscreen ? (
          <GlassButton
            shape="circle"
            size="md"
            dark={dark}
            icon={fullscreen ? 'contract' : 'expand'}
            onPress={onToggleFullscreen}
            accessibilityLabel={fullscreen ? '退出全屏' : '全屏'}
            style={styles.actionGap}
          />
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    width: '100%',
  },
  trackRow: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  time: {
    fontSize: 11,
    fontVariant: ['tabular-nums'],
    minWidth: 40,
    textAlign: 'center',
  },
  trackTouch: {
    flex: 1,
    height: 28,
    justifyContent: 'center',
    marginHorizontal: 8,
  },
  track: {
    justifyContent: 'center',
  },
  fill: {},
  thumb: {
    position: 'absolute',
  },
  controls: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 8,
  },
  spacer: {
    flex: 1,
  },
  actionGap: {
    marginLeft: 10,
  },
});
// --- END OF FILE src/components/ui/MediaControlBar.tsx ---
