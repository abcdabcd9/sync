import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { createVideoPlayer, type VideoPlayer, type VideoThumbnail } from 'expo-video';
import { configurePreviewPlayer, setPlayerCurrentTime } from './nativePlayerProps';
import { buildPlaybackSource, isLocalMediaUri } from './videoSource';

const THUMB_BUCKET_SEC = 2;
const THUMB_THROTTLE_MS = 110;
const PREVIEW_SEEK_THROTTLE_MS = 140;
const MAX_CACHED_THUMBS = 24;
const PREVIEW_IDLE_RELEASE_MS = 25_000;

function isLikelyHlsUrl(url: string | null | undefined): boolean {
  if (!url) return false;
  return /\.m3u8(?:[?#]|$)/i.test(url) || /\/hls\//i.test(url);
}

/**
 * 独立小窗快进画面预览控制器（绝不修改主观看画幅的播放进度与画面）：
 * - 本地视频 / MP4：优先调用 `player.generateThumbnailsAsync` 在后台离屏抽帧（不移动主播放器进度），
 *   渲染到进度条上方的小方框内；
 * - 在线 HLS (.m3u8) 或不支持离屏抽帧的流：懒创建一个独立的静音暂停副播放器 `previewPlayer`
 *   （极小 1s 缓冲 + mixWithOthers 不打断音频 + 2s 关键帧快速容差 + 原生 scrubbingModeEnabled），
 *   仅渲染在进度条上方的小方框 `<VideoView>` 中，主观看画面全程保持静止不受任何影响；
 * - 松手空闲 25 秒、切集或退出影院时自动释放副播放器，正常观影期间零内存与带宽占用。
 */
export function useSeekFramePreview(
  mainPlayer: VideoPlayer | null,
  sourceUrl: string | null,
  pageUrl?: string | null,
) {
  const [thumbnail, setThumbnail] = useState<VideoThumbnail | null>(null);
  const [previewPlayer, setPreviewPlayer] = useState<VideoPlayer | null>(null);

  const thumbCacheRef = useRef<Map<number, VideoThumbnail>>(new Map());
  const thumbSupportedRef = useRef(true);
  const thumbInFlightRef = useRef(false);
  const lastThumbAtRef = useRef(0);
  const pendingThumbSecRef = useRef<number | null>(null);

  const previewPlayerRef = useRef<VideoPlayer | null>(null);
  const lastPreviewSeekAtRef = useRef(0);
  const pendingPreviewSecRef = useRef<number | null>(null);
  const previewSeekTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const idleReleaseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const scrubbingActiveRef = useRef(false);
  const generationRef = useRef(0);

  const clearPreviewTimers = useCallback(() => {
    if (previewSeekTimerRef.current) {
      clearTimeout(previewSeekTimerRef.current);
      previewSeekTimerRef.current = null;
    }
    if (idleReleaseTimerRef.current) {
      clearTimeout(idleReleaseTimerRef.current);
      idleReleaseTimerRef.current = null;
    }
  }, []);

  const releasePreviewPlayer = useCallback(() => {
    clearPreviewTimers();
    pendingPreviewSecRef.current = null;
    const p = previewPlayerRef.current;
    previewPlayerRef.current = null;
    if (p) {
      try {
        p.pause();
        p.release();
      } catch {}
    }
    setPreviewPlayer(null);
  }, [clearPreviewTimers]);

  // 切集 / 换源 / 卸载时清空缩略图缓存并释放副播放器
  useEffect(() => {
    generationRef.current += 1;
    thumbCacheRef.current.clear();
    // HLS (.m3u8) 在 iOS/Android 上 AVAssetImageGenerator 基本不可用，直接跳过抽帧走独立小窗副播放器
    const useDirectPreview = Boolean(sourceUrl) && !isLocalMediaUri(sourceUrl) && isLikelyHlsUrl(sourceUrl);
    thumbSupportedRef.current = !useDirectPreview;
    thumbInFlightRef.current = false;
    pendingThumbSecRef.current = null;

    clearPreviewTimers();
    const oldPlayer = previewPlayerRef.current;
    previewPlayerRef.current = null;
    if (oldPlayer) {
      try {
        oldPlayer.pause();
        oldPlayer.release();
      } catch {}
    }

    const t = setTimeout(() => {
      setThumbnail(null);
      setPreviewPlayer(null);
    }, 0);
    return () => {
      clearTimeout(t);
    };
  }, [sourceUrl, clearPreviewTimers]);

  useEffect(() => () => {
    clearPreviewTimers();
    const p = previewPlayerRef.current;
    previewPlayerRef.current = null;
    if (p) {
      try {
        p.pause();
        p.release();
      } catch {}
    }
  }, [clearPreviewTimers]);

  const ensurePreviewPlayer = useCallback(
    (initialSec?: number) => {
      if (!sourceUrl) return null;
      if (idleReleaseTimerRef.current) {
        clearTimeout(idleReleaseTimerRef.current);
        idleReleaseTimerRef.current = null;
      }
      if (previewPlayerRef.current) return previewPlayerRef.current;
      try {
        const source = buildPlaybackSource(sourceUrl, pageUrl ?? null, Platform.OS);
        const created = createVideoPlayer(source);
        configurePreviewPlayer(created);
        if (typeof initialSec === 'number' && Number.isFinite(initialSec) && initialSec >= 0) {
          setPlayerCurrentTime(created, initialSec);
        }
        previewPlayerRef.current = created;
        setPreviewPlayer(created);
        return created;
      } catch {
        return null;
      }
    },
    [sourceUrl, pageUrl],
  );

  const seekPreviewPlayer = useCallback((seconds: number) => {
    const p = previewPlayerRef.current;
    if (!p || !Number.isFinite(seconds)) return;
    const clamped = Math.max(0, seconds);
    const now = Date.now();
    const elapsed = now - lastPreviewSeekAtRef.current;
    if (elapsed >= PREVIEW_SEEK_THROTTLE_MS) {
      lastPreviewSeekAtRef.current = now;
      pendingPreviewSecRef.current = null;
      try {
        if (p.playing) p.pause();
        setPlayerCurrentTime(p, clamped);
      } catch {}
      return;
    }
    // 节流窗口内记录最新目标点，窗口到期自动补发，避免手指停住时画面停在上一帧
    pendingPreviewSecRef.current = clamped;
    if (!previewSeekTimerRef.current) {
      previewSeekTimerRef.current = setTimeout(() => {
        previewSeekTimerRef.current = null;
        if (!scrubbingActiveRef.current) return;
        const next = pendingPreviewSecRef.current;
        pendingPreviewSecRef.current = null;
        const activePlayer = previewPlayerRef.current;
        if (activePlayer && next !== null) {
          lastPreviewSeekAtRef.current = Date.now();
          try {
            if (activePlayer.playing) activePlayer.pause();
            setPlayerCurrentTime(activePlayer, next);
          } catch {}
        }
      }, Math.max(20, PREVIEW_SEEK_THROTTLE_MS - elapsed));
    }
  }, []);

  const requestThumbnail = useCallback(
    function fetchThumb(seconds: number) {
      if (!mainPlayer || !thumbSupportedRef.current) return;
      const bucket = Math.max(0, Math.round(seconds / THUMB_BUCKET_SEC) * THUMB_BUCKET_SEC);
      const cached = thumbCacheRef.current.get(bucket);
      if (cached) {
        setThumbnail(cached);
        return;
      }
      if (typeof mainPlayer.generateThumbnailsAsync !== 'function') {
        thumbSupportedRef.current = false;
        const p = ensurePreviewPlayer(seconds);
        if (p) seekPreviewPlayer(seconds);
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

      void mainPlayer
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
            // 当前流不支持离屏抽帧 → 自动无缝切换到小方框独立副播放器
            thumbSupportedRef.current = false;
            if (scrubbingActiveRef.current) {
              const p = ensurePreviewPlayer(seconds);
              if (p) seekPreviewPlayer(seconds);
            }
          }
        })
        .catch(() => {
          if (gen !== generationRef.current) return;
          thumbSupportedRef.current = false;
          if (scrubbingActiveRef.current) {
            const p = ensurePreviewPlayer(seconds);
            if (p) seekPreviewPlayer(seconds);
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
    [mainPlayer, ensurePreviewPlayer, seekPreviewPlayer],
  );

  const startSeekPreview = useCallback(
    (initialSec?: number) => {
      scrubbingActiveRef.current = true;
      lastPreviewSeekAtRef.current = 0;
      if (idleReleaseTimerRef.current) {
        clearTimeout(idleReleaseTimerRef.current);
        idleReleaseTimerRef.current = null;
      }
      if (!thumbSupportedRef.current) {
        ensurePreviewPlayer(initialSec);
      } else if (typeof initialSec === 'number' && Number.isFinite(initialSec)) {
        requestThumbnail(initialSec);
      }
    },
    [ensurePreviewPlayer, requestThumbnail],
  );

  const updateSeekPreview = useCallback(
    (seconds: number) => {
      if (!scrubbingActiveRef.current) return;
      if (thumbSupportedRef.current) {
        requestThumbnail(seconds);
      } else {
        const p = ensurePreviewPlayer(seconds);
        if (p) seekPreviewPlayer(seconds);
      }
    },
    [requestThumbnail, ensurePreviewPlayer, seekPreviewPlayer],
  );

  const stopSeekPreview = useCallback(() => {
    scrubbingActiveRef.current = false;
    pendingThumbSecRef.current = null;
    pendingPreviewSecRef.current = null;
    if (previewSeekTimerRef.current) {
      clearTimeout(previewSeekTimerRef.current);
      previewSeekTimerRef.current = null;
    }
    setThumbnail(null);
    const p = previewPlayerRef.current;
    if (p) {
      try {
        p.pause();
      } catch {}
      if (idleReleaseTimerRef.current) clearTimeout(idleReleaseTimerRef.current);
      idleReleaseTimerRef.current = setTimeout(() => {
        if (!scrubbingActiveRef.current) {
          releasePreviewPlayer();
        }
      }, PREVIEW_IDLE_RELEASE_MS);
    }
  }, [releasePreviewPlayer]);

  return {
    thumbnail,
    previewPlayer,
    startSeekPreview,
    updateSeekPreview,
    stopSeekPreview,
  };
}
