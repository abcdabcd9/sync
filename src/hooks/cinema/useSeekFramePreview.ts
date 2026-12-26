import { useCallback, useEffect, useRef, useState } from 'react';
import type { VideoPlayer, VideoThumbnail } from 'expo-video';
import { setPlayerCurrentTime, setPlayerScrubbingMode } from './nativePlayerProps';

const THUMB_BUCKET_SEC = 2;
const THUMB_THROTTLE_MS = 120;
const LIVE_SEEK_THROTTLE_MS = 160;
const MAX_CACHED_THUMBS = 24;

/**
 * 实时快进画面预览控制器：
 * - 本地视频 / MP4：优先调用 expo-video 原生 `generateThumbnailsAsync` 生成真实帧缩略图（2s 分桶缓存），
 *   渲染在进度条滑块上方的 16:9 悬浮预览小窗；
 * - HLS (.m3u8) 在线流（iOS AVAssetImageGenerator 不支持远程 m3u8 抽帧）：自动降级并启用
 *   iOS Apple QA1820 / Android ExoPlayer 原生 `scrubbingModeEnabled` 追帧模式，
 *   滑动期间节流推送实时关键帧到主画幅，实现「所拖即所见」且绝不堆积多余 seek。
 */
export function useSeekFramePreview(
  player: VideoPlayer | null,
  sourceKey: string | null,
) {
  const [thumbnail, setThumbnail] = useState<VideoThumbnail | null>(null);

  const thumbCacheRef = useRef<Map<number, VideoThumbnail>>(new Map());
  const thumbSupportedRef = useRef(true);
  const thumbInFlightRef = useRef(false);
  const lastThumbAtRef = useRef(0);
  const lastLiveSeekAtRef = useRef(0);
  const pendingThumbSecRef = useRef<number | null>(null);
  const scrubbingActiveRef = useRef(false);
  const generationRef = useRef(0);

  // 切换视频源时清空旧视频的缩略图缓存并重置支持标记
  useEffect(() => {
    generationRef.current += 1;
    thumbCacheRef.current.clear();
    thumbSupportedRef.current = true;
    thumbInFlightRef.current = false;
    pendingThumbSecRef.current = null;
    const t = setTimeout(() => setThumbnail(null), 0);
    return () => clearTimeout(t);
  }, [sourceKey]);

  const requestThumbnail = useCallback(
    function fetchThumb(seconds: number) {
      if (!player || !thumbSupportedRef.current) return;
      const bucket = Math.max(0, Math.round(seconds / THUMB_BUCKET_SEC) * THUMB_BUCKET_SEC);
      const cached = thumbCacheRef.current.get(bucket);
      if (cached) {
        setThumbnail(cached);
        return;
      }
      if (typeof player.generateThumbnailsAsync !== 'function') {
        thumbSupportedRef.current = false;
        return;
      }
      const now = Date.now();
      if (thumbInFlightRef.current || now - lastThumbAtRef.current < THUMB_THROTTLE_MS) {
        pendingThumbSecRef.current = seconds;
        return;
      }

      thumbInFlightRef.current = true;
      lastThumbAtRef.current = now;
      pendingThumbSecRef.current = null;
      const gen = generationRef.current;

      void player
        .generateThumbnailsAsync([bucket], { maxWidth: 288, maxHeight: 162 })
        .then((list) => {
          if (gen !== generationRef.current) return;
          const img = Array.isArray(list) ? list[0] : null;
          if (img) {
            const cache = thumbCacheRef.current;
            cache.set(bucket, img);
            if (cache.size > MAX_CACHED_THUMBS) {
              const oldest = cache.keys().next().value;
              if (typeof oldest === 'number') cache.delete(oldest);
            }
            if (scrubbingActiveRef.current) {
              setThumbnail(img);
            }
          } else {
            // 空结果通常表示当前 HLS 流不支持 AVAssetImageGenerator
            thumbSupportedRef.current = false;
          }
        })
        .catch(() => {
          // HLS (.m3u8) 在 iOS 上会抛错，静默标记后直接走主画幅原生追帧模式
          if (gen === generationRef.current) {
            thumbSupportedRef.current = false;
          }
        })
        .finally(() => {
          thumbInFlightRef.current = false;
          if (
            gen === generationRef.current &&
            scrubbingActiveRef.current &&
            thumbSupportedRef.current &&
            pendingThumbSecRef.current !== null
          ) {
            const nextSec = pendingThumbSecRef.current;
            pendingThumbSecRef.current = null;
            fetchThumb(nextSec);
          }
        });
    },
    [player],
  );

  const startSeekPreview = useCallback(() => {
    scrubbingActiveRef.current = true;
    lastLiveSeekAtRef.current = 0;
    if (!player) return;
    // 开启两端原生追帧模式（iOS Apple QA1820 chaseTime / Android ExoPlayer ScrubbingMode）
    try {
      setPlayerScrubbingMode(player, {
        scrubbingModeEnabled: true,
        increaseCodecOperatingRate: true,
        enableDynamicScheduling: true,
        useDecodeOnlyFlag: true,
        allowSkippingMediaCodecFlush: true,
      });
    } catch {}
  }, [player]);

  const updateSeekPreview = useCallback(
    (seconds: number) => {
      if (!player || !scrubbingActiveRef.current) return;
      if (thumbSupportedRef.current) {
        requestThumbnail(seconds);
      }
      // 同步节流推送原生 chase-seek，使 HLS 与本地视频在拖动时主画幅实时显示目标时刻画面
      const now = Date.now();
      if (now - lastLiveSeekAtRef.current >= LIVE_SEEK_THROTTLE_MS) {
        lastLiveSeekAtRef.current = now;
        try {
          setPlayerCurrentTime(player, seconds);
        } catch {}
      }
    },
    [player, requestThumbnail],
  );

  const stopSeekPreview = useCallback(() => {
    scrubbingActiveRef.current = false;
    pendingThumbSecRef.current = null;
    setThumbnail(null);
    if (!player) return;
    try {
      setPlayerScrubbingMode(player, { scrubbingModeEnabled: false });
    } catch {}
  }, [player]);

  return {
    thumbnail,
    startSeekPreview,
    updateSeekPreview,
    stopSeekPreview,
  };
}
