import React from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import type { VideoThumbnail } from 'expo-video';
import { LinearGradient } from 'expo-linear-gradient';
import SemanticIcon from '../ui/SemanticIcon';
import { useSharedTypography } from '../ui/sharedTypography';

export interface SeekPreviewBubbleProps {
  /** 当前目标时间（秒） */
  targetTime: number;
  /** 视频总时长（秒） */
  duration: number;
  /** 相对于开始拖动时的偏移秒数（可选） */
  deltaSec?: number;
  /** 进度条总宽度（px），用于让气泡精准跟随滑块并夹紧不越界 */
  trackWidth: number;
  /** 原生视频帧缩略图（MP4 / 本地视频可用，HLS 时主画幅实时追帧则不显示冗余黑框） */
  thumbnail?: VideoThumbnail | null;
  /** 是否处于紧凑模式（普通竖屏画幅内空间较小） */
  compact?: boolean;
}

function formatClock(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '00:00';
  const total = Math.floor(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * 进度条滑块上方跟随式快进/快退预览气泡（Apple TV / 主流影视播放器风格）：
 * - 有原生帧缩略图时：16:9 圆角画框 + 底部时间叠加 + 偏移角标；
 * - 流媒体追帧模式时：精炼液态暗色时间胶囊（主画幅同步实时刷新目标画面）；
 * - 自动按 trackWidth 左右夹紧，永不裁切出屏。
 */
export default function SeekPreviewBubble({
  targetTime,
  duration,
  deltaSec,
  trackWidth,
  thumbnail,
  compact = false,
}: SeekPreviewBubbleProps) {
  const type = useSharedTypography();
  if (trackWidth <= 0 || !Number.isFinite(duration) || duration <= 0) return null;

  const ratio = Math.max(0, Math.min(1, targetTime / duration));
  const hasThumb = Boolean(thumbnail);
  const cardWidth = hasThumb ? (compact ? 124 : 152) : (compact ? 128 : 148);
  const thumbHeight = compact ? 70 : 86;

  const anchorX = trackWidth * ratio;
  const clampedLeft = Math.max(0, Math.min(trackWidth - cardWidth, anchorX - cardWidth / 2));
  const pointerLeft = Math.max(12, Math.min(cardWidth - 18, anchorX - clampedLeft - 5));

  const showDelta = typeof deltaSec === 'number' && Number.isFinite(deltaSec) && deltaSec !== 0;
  const deltaText = showDelta ? `${deltaSec > 0 ? '+' : ''}${Math.round(deltaSec)}s` : '';

  return (
    <View
      pointerEvents="none"
      style={[
        styles.anchor,
        {
          left: clampedLeft,
          width: cardWidth,
          bottom: compact ? 24 : 28,
        },
      ]}
    >
      {hasThumb ? (
        <View style={styles.thumbCard}>
          <View style={[styles.thumbFrame, { height: thumbHeight }]}>
            <Image
              source={thumbnail!}
              contentFit="cover"
              style={StyleSheet.absoluteFill}
            />
            <LinearGradient
              pointerEvents="none"
              colors={['rgba(0,0,0,0)', 'rgba(0,0,0,0.72)']}
              style={styles.thumbScrim}
            />
            <View style={styles.thumbOverlayRow}>
              <Text style={[styles.thumbTime, type('600')]}>
                {formatClock(targetTime)}
              </Text>
              {showDelta && (
                <Text style={[styles.thumbDelta, type('600')]}>
                  {deltaText}
                </Text>
              )}
            </View>
          </View>
        </View>
      ) : (
        <View style={styles.pill}>
          {showDelta && (
            <SemanticIcon
              name={deltaSec! >= 0 ? 'fastForward' : 'rewind'}
              size={12}
              color="#409cff"
            />
          )}
          <Text style={[styles.pillTime, type('600')]}>
            {formatClock(targetTime)}
          </Text>
          <Text style={[styles.pillTotal, type('400')]}>
            / {formatClock(duration)}
          </Text>
          {showDelta && (
            <Text style={[styles.pillDelta, type('600')]}>
              {deltaText}
            </Text>
          )}
        </View>
      )}
      <View style={[styles.pointer, { left: pointerLeft }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  anchor: {
    position: 'absolute',
    zIndex: 40,
  },
  thumbCard: {
    borderRadius: 12,
    overflow: 'hidden',
    backgroundColor: '#121418',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.24)',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.42,
    shadowRadius: 16,
    elevation: 10,
  },
  thumbFrame: {
    width: '100%',
    justifyContent: 'flex-end',
  },
  thumbScrim: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    height: 36,
  },
  thumbOverlayRow: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'space-between',
    paddingHorizontal: 8,
    paddingBottom: 6,
  },
  thumbTime: {
    color: '#ffffff',
    fontSize: 12,
    lineHeight: 16,
    fontVariant: ['tabular-nums'],
  },
  thumbDelta: {
    color: '#409cff',
    fontSize: 11,
    lineHeight: 15,
    fontVariant: ['tabular-nums'],
  },
  pill: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    backgroundColor: 'rgba(20, 22, 26, 0.86)',
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.18)',
    borderRadius: 16,
    paddingHorizontal: 10,
    paddingVertical: 6,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.32,
    shadowRadius: 12,
    elevation: 8,
  },
  pillTime: {
    color: '#ffffff',
    fontSize: 13,
    lineHeight: 17,
    fontVariant: ['tabular-nums'],
  },
  pillTotal: {
    color: 'rgba(255, 255, 255, 0.56)',
    fontSize: 11,
    lineHeight: 15,
    fontVariant: ['tabular-nums'],
  },
  pillDelta: {
    color: '#409cff',
    fontSize: 11,
    lineHeight: 15,
    fontVariant: ['tabular-nums'],
  },
  pointer: {
    position: 'absolute',
    bottom: -4,
    width: 8,
    height: 8,
    backgroundColor: 'rgba(20, 22, 26, 0.86)',
    borderRightWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.18)',
    transform: [{ rotate: '45deg' }],
  },
});
