import React, { useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { Image } from 'expo-image';
import { VideoView, type VideoPlayer, type VideoThumbnail } from 'expo-video';
import SemanticIcon from '../ui/SemanticIcon';
import { useSharedTypography } from '../ui/sharedTypography';

export interface SeekPreviewBubbleProps {
  /** 当前目标时间（秒） */
  targetTime: number;
  /** 视频总时长（秒） */
  duration: number;
  /** 相对于开始拖动时的偏移秒数（可选） */
  deltaSec?: number;
  /** 进度条总宽度（px），用于让预览卡片精准跟随滑块并夹紧不越界 */
  trackWidth: number;
  /** 原生离屏帧缩略图（本地视频 / MP4 优先使用） */
  thumbnail?: VideoThumbnail | null;
  /** 独立静音副播放器（在线 HLS 流在小方框内实时展示目标画面，不触碰主观看画面） */
  previewPlayer?: VideoPlayer | null;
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
 * 进度条滑块上方跟随式快进预览小方框（主流影视播放器风格）：
 * - 上方为 16:9 圆角画面小方框，独立渲染目标时刻视频帧（绝不修改主观看画面）；
 * - 下方紧贴数字时间条（当前目标时刻 / 总时长 + 快进偏移秒数）与滑块指向箭头；
 * - 自动按 trackWidth 左右夹紧，不会裁切出屏。
 */
export default function SeekPreviewBubble({
  targetTime,
  duration,
  deltaSec,
  trackWidth,
  thumbnail,
  previewPlayer,
  compact = false,
}: SeekPreviewBubbleProps) {
  const type = useSharedTypography();
  const [frameReady, setFrameReady] = useState(false);
  const [trackedPlayer, setTrackedPlayer] = useState(previewPlayer);
  if (previewPlayer !== trackedPlayer) {
    setTrackedPlayer(previewPlayer);
    setFrameReady(false);
  }

  if (trackWidth <= 0 || !Number.isFinite(duration) || duration <= 0) return null;

  const ratio = Math.max(0, Math.min(1, targetTime / duration));
  const cardWidth = compact ? 132 : 164;
  const frameHeight = compact ? 74 : 92;

  const anchorX = trackWidth * ratio;
  const clampedLeft = Math.max(0, Math.min(trackWidth - cardWidth, anchorX - cardWidth / 2));
  const pointerLeft = Math.max(14, Math.min(cardWidth - 20, anchorX - clampedLeft - 5));

  const showDelta = typeof deltaSec === 'number' && Number.isFinite(deltaSec) && deltaSec !== 0;
  const deltaText = showDelta ? `${deltaSec > 0 ? '+' : ''}${Math.round(deltaSec)}s` : '';
  const hasThumb = Boolean(thumbnail);
  const showSpinner = !hasThumb && (!previewPlayer || !frameReady);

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
      <View style={styles.card}>
        {/* 上方 16:9 画面预览小方框 */}
        <View style={[styles.frameBox, { height: frameHeight }]}>
          {hasThumb ? (
            <Image
              source={thumbnail!}
              contentFit="cover"
              style={StyleSheet.absoluteFill}
            />
          ) : previewPlayer ? (
            <VideoView
              player={previewPlayer}
              style={StyleSheet.absoluteFill}
              nativeControls={false}
              contentFit="cover"
              surfaceType="textureView"
              useExoShutter={false}
              allowsVideoFrameAnalysis={false}
              allowsPictureInPicture={false}
              onFirstFrameRender={() => setFrameReady(true)}
            />
          ) : null}

          {showSpinner && (
            <View style={styles.loadingMask}>
              <ActivityIndicator size="small" color="rgba(255,255,255,0.72)" />
            </View>
          )}
        </View>

        {/* 下方数字时间条 */}
        <View style={styles.timeStrip}>
          {showDelta && (
            <SemanticIcon
              name={deltaSec! >= 0 ? 'fastForward' : 'rewind'}
              size={11}
              color="#409cff"
            />
          )}
          <Text style={[styles.timeNow, type('600')]}>
            {formatClock(targetTime)}
          </Text>
          {!compact && (
            <Text style={[styles.timeTotal, type('400')]}>
              / {formatClock(duration)}
            </Text>
          )}
          {showDelta && (
            <Text style={[styles.timeDelta, type('600')]}>
              {deltaText}
            </Text>
          )}
        </View>
      </View>
      <View style={[styles.pointer, { left: pointerLeft }]} />
    </View>
  );
}

const styles = StyleSheet.create({
  anchor: {
    position: 'absolute',
    zIndex: 40,
  },
  card: {
    borderRadius: 12,
    overflow: 'hidden',
    backgroundColor: 'rgba(18, 20, 24, 0.92)',
    borderWidth: 1,
    borderColor: 'rgba(255, 255, 255, 0.22)',
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 8 },
    shadowOpacity: 0.44,
    shadowRadius: 16,
    elevation: 10,
  },
  frameBox: {
    width: '100%',
    backgroundColor: '#0e1014',
    overflow: 'hidden',
  },
  loadingMask: {
    ...StyleSheet.absoluteFill,
    backgroundColor: 'rgba(14, 16, 20, 0.72)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  timeStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 4,
    paddingHorizontal: 8,
    paddingVertical: 6,
    backgroundColor: 'rgba(20, 22, 26, 0.90)',
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: 'rgba(255, 255, 255, 0.12)',
  },
  timeNow: {
    color: '#ffffff',
    fontSize: 12,
    lineHeight: 16,
    fontVariant: ['tabular-nums'],
  },
  timeTotal: {
    color: 'rgba(255, 255, 255, 0.56)',
    fontSize: 11,
    lineHeight: 15,
    fontVariant: ['tabular-nums'],
  },
  timeDelta: {
    color: '#409cff',
    fontSize: 11,
    lineHeight: 15,
    fontVariant: ['tabular-nums'],
  },
  pointer: {
    width: 10,
    height: 10,
    marginTop: -5,
    backgroundColor: 'rgba(20, 22, 26, 0.92)',
    borderRightWidth: StyleSheet.hairlineWidth,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderColor: 'rgba(255, 255, 255, 0.22)',
    transform: [{ rotate: '45deg' }],
  },
});
