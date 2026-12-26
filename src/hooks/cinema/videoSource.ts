// --- START OF FILE src/hooks/cinema/videoSource.ts ---
// 🎬 播放源构造（P1.4 R4 有界解耦）
//
// 从 `src/hooks/useCinema.js` 原样提取的**纯函数**与常量：
//   · 无 Hook 调用、无 state、无 ref、无定时器、无 I/O；
//   · 唯一「副作用」是 `new URL(referer).origin` 的纯计算（异常被 try/catch 吞掉）。
//
// 提取目的：让防盗链头部构造逻辑可被独立测试，同时保持 `useCinema` 内调用表达式逐字不变。
// 行为契约（迁移前后必须完全一致）：
//   · 空 url → null
//   · 非 http(s) url → 原样返回（string）
//   · http(s) url → { uri, headers: { 'User-Agent': MOBILE_UA, [Referer], [Origin] } }
//   · referer 非 http(s) → 不附加 Referer / Origin

import type { ContentType, VideoSourceObject } from 'expo-video';

/**
 * iOS 防盗链修复用的移动端 UA。
 *
 * 背景：m3u8 在 WebView 里能播（带 Referer / Cookie），但 expo-video 的原生播放器
 * （iOS AVPlayer）直接请求时不带 Referer，被 CDN 以 HTTP 403 Forbidden 拒绝
 * （CoreMediaErrorDomain -12660）。这里把播放源包装成 VideoSourceObject，
 * 附带 Referer（剧集播放页）与移动 UA，让原生播放器请求带上与 WebView 一致的头部。
 */
export const MOBILE_UA =
  'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

/**
 * 随视频请求发送的头部集合。
 */
export interface VideoSourceHeaders {
  'User-Agent': string;
  [key: string]: string;
}

/** `buildVideoSource` 对 http(s) 源返回的对象形态（与 expo-video `VideoSourceObject` 兼容）。 */
export interface VideoSourceResult {
  uri: string;
  headers: VideoSourceHeaders;
}

/** 结合平台与格式推断后的增强播放源对象（供原生播放器稳定缓冲与缓存使用）。 */
export interface PlaybackSourceResult extends VideoSourceResult {
  contentType?: ContentType;
  useCaching?: boolean;
}

const HLS_URL_RE = /(?:\.m3u8(?:[?#]|$)|[/?&=]m3u8(?:[/?&#=]|$))/i;
const PROGRESSIVE_URL_RE = /\.(?:mp4|mov|m4v|webm|mkv)(?:[?#]|$)/i;

/**
 * 判断媒体链接是否为本地文件路径（`file://` / `content://` / `ph://` / 绝对路径）。
 */
export function isLocalMediaUri(url: string | null | undefined): boolean {
  if (!url) return false;
  return !/^https?:/i.test(url.trim());
}

/**
 * 推断远程视频源的 ContentType，避免无后缀 HLS 链接被误判为 progressive。
 */
export function inferVideoContentType(url: string): ContentType {
  if (HLS_URL_RE.test(url)) return 'hls';
  if (PROGRESSIVE_URL_RE.test(url)) return 'progressive';
  return 'auto';
}

/**
 * 构造带防盗链头部的播放源（保持既有返回契约不变）。
 *
 * @param url 媒体地址（可为 null / undefined / 空串 / 非 http(s)）
 * @param referer 剧集播放页地址（用于 Referer / Origin）
 * @returns `null`（空 url）| 原样 url（非 http(s)）| `{ uri, headers }`（http(s)）
 */
export function buildVideoSource(
  url: string | null | undefined,
  referer: string | null | undefined,
): string | null | VideoSourceResult {
  if (!url) return null;
  // 仅对 http(s) 媒体源附加头部；本地/空源原样返回
  if (!/^https?:/i.test(url)) return url;
  const headers: VideoSourceHeaders = { 'User-Agent': MOBILE_UA };
  if (referer && /^https?:/i.test(referer)) {
    headers.Referer = referer;
    // 部分 CDN 校验 Origin，一并带上（取 referer 的 origin）
    try {
      headers.Origin = new URL(referer).origin;
    } catch {
      // 非法 referer：忽略 Origin，保持与迁移前一致
    }
  }
  return { uri: url, headers };
}

/**
 * 构造带平台缓冲/缓存策略的播放源（用于 `expo-video` 实际播放）。
 *
 * 策略：
 * - 本地文件（`file://` / `content://` / `ph://`）原样返回，零网络开销直接秒开；
 * - 显式标注 `contentType`（`'hls'` / `'progressive'` / `'auto'`）；
 * - `useCaching`：仅对 MP4 等单码率 progressive 源开启缓存；
 *   对 HLS（`.m3u8`）自适应多码率流在双端均关闭 `useCaching`（iOS 本身不支持；
 *   Android 开启后会启用 `TransportFallbackLoadErrorHandlingPolicy`，容易把多码率
 *   HLS 锁定在起播阶段缓存的低清档位导致画质发糊）。
 */
export function buildPlaybackSource(
  url: string | null | undefined,
  referer: string | null | undefined,
  platform: string = 'ios',
): string | null | VideoSourceObject {
  void platform;
  const base = buildVideoSource(url, referer);
  if (!base || typeof base === 'string') return base;
  const contentType = inferVideoContentType(base.uri);
  const useCaching = contentType === 'progressive';
  const result: PlaybackSourceResult = {
    ...base,
    contentType,
  };
  if (useCaching) {
    result.useCaching = true;
  }
  return result;
}
// --- END OF FILE src/hooks/cinema/videoSource.ts ---
