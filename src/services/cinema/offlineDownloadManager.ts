// --- START OF FILE src/services/cinema/offlineDownloadManager.ts ---
// 影院离线下载管理器：支持 M3U8(HLS) 自动转封装为标准 MP4、MP4 直链下载、以及本地视频导入。

import AsyncStorage from '@react-native-async-storage/async-storage';
import { Directory, File, FileMode, Paths } from 'expo-file-system';
import * as FileSystemLegacy from 'expo-file-system/legacy';
import * as ImagePicker from 'expo-image-picker';
import * as VideoThumbnails from 'expo-video-thumbnails';
import { MOBILE_UA, inferVideoContentType } from '../../hooks/cinema/videoSource';
import { decryptAes128Cbc, mediaSequenceToIv } from './aes128';
import { parseM3U8, type HlsSegment } from './hlsParser';
import { StreamingMp4Muxer } from './tsToMp4Remuxer';

export type DownloadStatus = 'downloading' | 'remuxing' | 'completed' | 'failed';
export type DownloadSourceKind = 'hls' | 'direct' | 'imported';

export interface OfflineVideoItem {
  id: string;
  ownerId: string;
  title: string;
  episodeLabel?: string;
  sourceUrl: string;
  pageUrl?: string | null;
  sourceKind: DownloadSourceKind;
  localUri: string;
  thumbnailUri?: string | null;
  status: DownloadStatus;
  /** 0..1 */
  progress: number;
  downloadedSegments?: number;
  totalSegments?: number;
  bytesWritten: number;
  durationSec: number;
  errorMessage?: string;
  createdAt: number;
  updatedAt: number;
}

export interface StartDownloadParams {
  ownerId: string;
  url: string;
  pageUrl?: string | null;
  title?: string | null;
  episodeLabel?: string | null;
}

const STORAGE_PREFIX = '@sync_cinema_downloads_v1_';
const DOWNLOAD_DIR_NAME = 'cinema_downloads';
const SEGMENT_CONCURRENCY = 4;
const SEGMENT_MAX_RETRIES = 3;

const EMPTY_DOWNLOADS: OfflineVideoItem[] = [];
const itemsByOwner = new Map<string, OfflineVideoItem[]>();
const hydratedOwners = new Set<string>();
const listeners = new Set<() => void>();
const activeControllers = new Map<string, AbortController>();

function emitChange(): void {
  listeners.forEach((fn) => {
    try { fn(); } catch {}
  });
}

export function subscribeOfflineDownloads(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getStorageKey(ownerId: string): string {
  return `${STORAGE_PREFIX}${ownerId}`;
}

function getDownloadsDir(): Directory {
  const dir = new Directory(Paths.document, DOWNLOAD_DIR_NAME);
  if (!dir.exists) {
    dir.create({ intermediates: true, idempotent: true });
  }
  return dir;
}

function safeFileName(base: string): string {
  return base.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 48) || 'video';
}

function buildHeaders(referer?: string | null): Record<string, string> {
  const headers: Record<string, string> = { 'User-Agent': MOBILE_UA };
  if (referer && /^https?:/i.test(referer)) {
    headers.Referer = referer;
    try {
      headers.Origin = new URL(referer).origin;
    } catch {}
  }
  return headers;
}

async function persistOwnerList(ownerId: string): Promise<void> {
  const list = itemsByOwner.get(ownerId) ?? [];
  try {
    await AsyncStorage.setItem(getStorageKey(ownerId), JSON.stringify(list));
  } catch {}
}

function updateItem(ownerId: string, id: string, patch: Partial<OfflineVideoItem>, persist = false): void {
  const list = itemsByOwner.get(ownerId) ?? [];
  const next = list.map((item) =>
    item.id === id ? { ...item, ...patch, updatedAt: Date.now() } : item
  );
  itemsByOwner.set(ownerId, next);
  emitChange();
  if (persist) void persistOwnerList(ownerId);
}

function removeFileQuietly(uri: string | null | undefined): void {
  if (!uri) return;
  try {
    const file = new File(uri);
    if (file.exists) file.delete();
  } catch {}
}

/**
 * 加载某账号的离线视频列表（并在冷启动时自动清理异常中断的残留任务）。
 */
export async function loadOfflineDownloads(ownerId: string | null): Promise<OfflineVideoItem[]> {
  if (!ownerId) return [];
  if (hydratedOwners.has(ownerId)) {
    return itemsByOwner.get(ownerId) ?? [];
  }
  hydratedOwners.add(ownerId);
  try {
    const raw = await AsyncStorage.getItem(getStorageKey(ownerId));
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    const list: OfflineVideoItem[] = Array.isArray(parsed) ? (parsed as OfflineVideoItem[]) : [];
    let mutated = false;
    const normalized: OfflineVideoItem[] = [];
    for (const item of list) {
      if (!item || typeof item.id !== 'string') continue;
      if ((item.status === 'downloading' || item.status === 'remuxing') && !activeControllers.has(item.id)) {
        // 上次进程被杀导致的未完成任务：删除残缺文件并标为失败
        removeFileQuietly(item.localUri);
        normalized.push({
          ...item,
          status: 'failed',
          errorMessage: '上次下载未完成，请重试或删除',
        });
        mutated = true;
      } else if (item.status === 'completed') {
        // 核验本地 MP4 文件仍存在
        let exists = true;
        try {
          exists = new File(item.localUri).exists;
        } catch {
          exists = false;
        }
        if (exists) {
          normalized.push(item);
        } else {
          mutated = true;
        }
      } else {
        normalized.push(item);
      }
    }
    itemsByOwner.set(ownerId, normalized);
    emitChange();
    if (mutated) await persistOwnerList(ownerId);
    return normalized;
  } catch {
    itemsByOwner.set(ownerId, []);
    emitChange();
    return [];
  }
}

export function getOfflineDownloadsSnapshot(ownerId: string | null): OfflineVideoItem[] {
  if (!ownerId) return EMPTY_DOWNLOADS;
  return itemsByOwner.get(ownerId) ?? EMPTY_DOWNLOADS;
}

async function fetchBinaryWithRetry(
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal,
  retries = SEGMENT_MAX_RETRIES,
): Promise<Uint8Array> {
  let lastError: unknown;
  for (let attempt = 0; attempt < retries; attempt += 1) {
    if (signal.aborted) throw new Error('下载已取消');
    try {
      const resp = await fetch(url, { headers, signal });
      if (!resp.ok) {
        throw new Error(`HTTP ${resp.status}`);
      }
      const ab = await resp.arrayBuffer();
      return new Uint8Array(ab);
    } catch (err) {
      if (signal.aborted) throw new Error('下载已取消');
      lastError = err;
      if (attempt < retries - 1) {
        await new Promise((r) => setTimeout(r, 400 * (attempt + 1)));
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error('分片下载失败');
}

async function fetchText(
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<string> {
  const resp = await fetch(url, { headers, signal });
  if (!resp.ok) {
    throw new Error(`无法读取清单 (HTTP ${resp.status})`);
  }
  return await resp.text();
}

async function tryGenerateThumbnail(localUri: string): Promise<string | null> {
  try {
    const { uri } = await VideoThumbnails.getThumbnailAsync(localUri, { time: 1500, quality: 0.7 });
    return uri || null;
  } catch {
    return null;
  }
}

/**
 * 发起离线下载：
 * - HLS (.m3u8) → 并发拉取分片 + AES-128 解密 + 流式无损转封装为标准 .mp4；
 * - MP4 / MOV 直链 → 原生直接下载保存为 .mp4。
 */
export async function startOfflineDownload(params: StartDownloadParams): Promise<OfflineVideoItem> {
  const { ownerId, url, pageUrl, title, episodeLabel } = params;
  await loadOfflineDownloads(ownerId);

  const existing = (itemsByOwner.get(ownerId) ?? []).find(
    (item) => item.sourceUrl === url && (item.status === 'downloading' || item.status === 'remuxing')
  );
  if (existing) return existing;

  const contentType = inferVideoContentType(url);
  const isHls = contentType === 'hls' || /\.m3u8/i.test(url);
  const id = `dl_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const dir = getDownloadsDir();
  const destFile = new File(dir, `${safeFileName(id)}.mp4`);

  const displayTitle = (title?.trim() || deriveDefaultTitle(url, pageUrl)).slice(0, 64);
  const initialItem: OfflineVideoItem = {
    id,
    ownerId,
    title: displayTitle,
    episodeLabel: episodeLabel?.trim() || undefined,
    sourceUrl: url,
    pageUrl: pageUrl ?? null,
    sourceKind: isHls ? 'hls' : 'direct',
    localUri: destFile.uri,
    thumbnailUri: null,
    status: 'downloading',
    progress: 0,
    downloadedSegments: 0,
    totalSegments: 0,
    bytesWritten: 0,
    durationSec: 0,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  const prev = itemsByOwner.get(ownerId) ?? [];
  itemsByOwner.set(ownerId, [initialItem, ...prev]);
  emitChange();
  await persistOwnerList(ownerId);

  const controller = new AbortController();
  activeControllers.set(id, controller);

  void (async () => {
    try {
      const headers = buildHeaders(pageUrl);
      if (isHls) {
        await runHlsToMp4Download(ownerId, id, url, destFile, headers, controller.signal);
      } else {
        await runDirectMp4Download(ownerId, id, url, destFile, headers, controller.signal);
      }
      const thumb = await tryGenerateThumbnail(destFile.uri);
      if (thumb) {
        updateItem(ownerId, id, { thumbnailUri: thumb }, true);
      }
    } catch (err) {
      removeFileQuietly(destFile.uri);
      if (controller.signal.aborted) {
        // 用户主动取消：从列表移除
        const list = (itemsByOwner.get(ownerId) ?? []).filter((item) => item.id !== id);
        itemsByOwner.set(ownerId, list);
        emitChange();
        await persistOwnerList(ownerId);
      } else {
        const msg = err instanceof Error ? err.message : '下载失败，请稍后重试';
        updateItem(ownerId, id, { status: 'failed', errorMessage: msg }, true);
      }
    } finally {
      activeControllers.delete(id);
    }
  })();

  return initialItem;
}

async function runDirectMp4Download(
  ownerId: string,
  id: string,
  url: string,
  destFile: File,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<void> {
  let lastReportAt = 0;
  removeFileQuietly(destFile.uri);
  const task = File.createDownloadTask(url, destFile, {
    headers,
    signal,
    onProgress: ({ bytesWritten, totalBytes }) => {
      const now = Date.now();
      if (now - lastReportAt < 250 && bytesWritten < totalBytes) return;
      lastReportAt = now;
      const ratio = totalBytes > 0 ? Math.min(0.99, bytesWritten / totalBytes) : 0;
      updateItem(ownerId, id, { progress: ratio, bytesWritten });
    },
  });
  const onAbort = () => {
    try { task.cancel(); } catch {}
  };
  signal.addEventListener('abort', onAbort, { once: true });
  try {
    await task.downloadAsync();
    if (signal.aborted) throw new Error('下载已取消');
    const info = destFile.info();
    updateItem(
      ownerId,
      id,
      {
        status: 'completed',
        progress: 1,
        bytesWritten: info.size ?? 0,
      },
      true,
    );
  } finally {
    signal.removeEventListener('abort', onAbort);
  }
}

async function runHlsToMp4Download(
  ownerId: string,
  id: string,
  playlistUrl: string,
  destFile: File,
  headers: Record<string, string>,
  signal: AbortSignal,
): Promise<void> {
  // 1) 获取并解析 M3U8（若是 Master 清单，自动跟踪最高清晰度子清单）
  let mediaUrl = playlistUrl;
  let text = await fetchText(mediaUrl, headers, signal);
  let parsed = parseM3U8(text, mediaUrl);
  if (parsed.type === 'master') {
    mediaUrl = parsed.bestVariant.uri;
    text = await fetchText(mediaUrl, headers, signal);
    parsed = parseM3U8(text, mediaUrl);
    if (parsed.type !== 'media') {
      throw new Error('不支持多层嵌套的 M3U8 清单');
    }
  }

  const segments: HlsSegment[] = parsed.segments;
  const totalSegments = segments.length;
  updateItem(ownerId, id, { totalSegments, durationSec: parsed.totalDuration });

  // 2) 密钥缓存（同一清单通常复用同一把 AES-128 密钥）
  const keyCache = new Map<string, Uint8Array>();
  const getKeyBytes = async (keyUri: string): Promise<Uint8Array> => {
    const cached = keyCache.get(keyUri);
    if (cached) return cached;
    const raw = await fetchBinaryWithRetry(keyUri, headers, signal);
    if (raw.length !== 16) {
      throw new Error(`AES-128 密钥长度异常 (${raw.length} 字节)`);
    }
    keyCache.set(keyUri, raw);
    return raw;
  };

  // 3) 创建目标 .mp4 文件并以 ReadWrite 句柄流式写入
  destFile.create({ intermediates: true, overwrite: true });
  const handle = destFile.open(FileMode.ReadWrite);
  let bytesWritten = 0;

  try {
    if (parsed.isFmp4) {
      // fMP4 HLS：按顺序拼接 init segment + media segments，直接构成有效 MP4
      let writtenMapUri: string | null = null;
      let completedCount = 0;
      const prefetch = new Map<number, Promise<Uint8Array>>();
      const enqueue = (idx: number) => {
        if (idx >= totalSegments || prefetch.has(idx)) return;
        const seg = segments[idx]!;
        const p = fetchBinaryWithRetry(seg.uri, headers, signal);
        // 预先挂载空 catch 防止中途取消/某分片失败后未消费的预取 Promise 触发 UnhandledRejection
        p.catch(() => {});
        prefetch.set(idx, p);
      };
      for (let w = 0; w < Math.min(SEGMENT_CONCURRENCY, totalSegments); w += 1) enqueue(w);

      for (let i = 0; i < totalSegments; i += 1) {
        if (signal.aborted) throw new Error('下载已取消');
        const seg = segments[i]!;
        if (seg.mapUri && seg.mapUri !== writtenMapUri) {
          const mapBytes = await fetchBinaryWithRetry(seg.mapUri, headers, signal);
          await handle.writeBytes(mapBytes);
          bytesWritten += mapBytes.length;
          writtenMapUri = seg.mapUri;
        }
        let segBytes = await prefetch.get(i)!;
        prefetch.delete(i);
        enqueue(i + SEGMENT_CONCURRENCY);

        if (seg.key?.method === 'AES-128' && seg.key.uri) {
          const key = await getKeyBytes(seg.key.uri);
          const iv = seg.key.iv ?? mediaSequenceToIv(seg.mediaSequence);
          segBytes = decryptAes128Cbc(segBytes, key, iv);
        }
        await handle.writeBytes(segBytes);
        bytesWritten += segBytes.length;
        completedCount += 1;
        updateItem(ownerId, id, {
          downloadedSegments: completedCount,
          bytesWritten,
          progress: Math.min(0.98, completedCount / totalSegments),
        });
      }

      updateItem(
        ownerId,
        id,
        {
          status: 'completed',
          progress: 1,
          downloadedSegments: totalSegments,
          bytesWritten,
          durationSec: parsed.totalDuration,
        },
        true,
      );
      return;
    }

    // 4) 标准 MPEG-TS HLS → 流式无损转封装为标准 MP4
    const muxer = new StreamingMp4Muxer({
      write: async (bytes) => {
        await handle.writeBytes(bytes);
        bytesWritten += bytes.length;
      },
      patchAt: async (offset, bytes) => {
        const prevOffset = handle.offset;
        handle.offset = offset;
        await handle.writeBytes(bytes);
        if (prevOffset !== null) handle.offset = prevOffset;
      },
    });
    await muxer.start();

    // 滑动窗口并发预取分片（4 并发），按严格顺序流式解复用并写入 mdat，峰值内存极低
    const prefetch = new Map<number, Promise<Uint8Array>>();
    const enqueue = (idx: number) => {
      if (idx >= totalSegments || prefetch.has(idx)) return;
      const seg = segments[idx]!;
      const p = fetchBinaryWithRetry(seg.uri, headers, signal);
      p.catch(() => {});
      prefetch.set(idx, p);
    };
    for (let w = 0; w < Math.min(SEGMENT_CONCURRENCY, totalSegments); w += 1) enqueue(w);

    let lastUiUpdateAt = 0;
    for (let i = 0; i < totalSegments; i += 1) {
      if (signal.aborted) throw new Error('下载已取消');
      const seg = segments[i]!;
      let rawSeg = await prefetch.get(i)!;
      prefetch.delete(i);
      enqueue(i + SEGMENT_CONCURRENCY);

      if (seg.key?.method === 'AES-128' && seg.key.uri) {
        const key = await getKeyBytes(seg.key.uri);
        const iv = seg.key.iv ?? mediaSequenceToIv(seg.mediaSequence);
        rawSeg = decryptAes128Cbc(rawSeg, key, iv);
      }

      await muxer.appendTsSegment(rawSeg, { discontinuity: seg.discontinuity });

      const now = Date.now();
      if (now - lastUiUpdateAt >= 200 || i === totalSegments - 1) {
        lastUiUpdateAt = now;
        updateItem(ownerId, id, {
          downloadedSegments: i + 1,
          bytesWritten,
          progress: Math.min(0.96, (i + 1) / totalSegments),
        });
      }
    }

    updateItem(ownerId, id, { status: 'remuxing', progress: 0.98 });
    const result = await muxer.finalize();

    updateItem(
      ownerId,
      id,
      {
        status: 'completed',
        progress: 1,
        downloadedSegments: totalSegments,
        bytesWritten: result.totalBytes,
        durationSec: result.durationSec > 0 ? result.durationSec : parsed.totalDuration,
      },
      true,
    );
  } finally {
    try {
      handle.close();
    } catch {}
  }
}

export function cancelOfflineDownload(id: string): void {
  const controller = activeControllers.get(id);
  if (controller) {
    controller.abort();
  }
}

export async function deleteOfflineDownload(ownerId: string, id: string): Promise<void> {
  cancelOfflineDownload(id);
  const list = itemsByOwner.get(ownerId) ?? [];
  const target = list.find((item) => item.id === id);
  if (target) {
    removeFileQuietly(target.localUri);
    removeFileQuietly(target.thumbnailUri);
  }
  const next = list.filter((item) => item.id !== id);
  itemsByOwner.set(ownerId, next);
  emitChange();
  await persistOwnerList(ownerId);
}

/**
 * 将已选取的本地视频 URI（如自制相册选择器）复制到应用离线目录并返回可直接播放的条目。
 */
export async function importLocalVideoFromUri(
  ownerId: string,
  params: { uri: string; fileName?: string; durationSec?: number },
): Promise<OfflineVideoItem | null> {
  await loadOfflineDownloads(ownerId);
  const pickedUri = params.uri?.trim();
  if (!pickedUri) return null;

  const pickedName = params.fileName?.replace(/\.[^.]+$/, '') || '相册视频';
  const rawDur = typeof params.durationSec === 'number' && Number.isFinite(params.durationSec) ? params.durationSec : 0;
  const durationSec = rawDur > 10000 ? rawDur / 1000 : Math.max(0, rawDur);

  const id = `loc_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const extMatch = /\.([a-z0-9]{2,5})(?:[?#]|$)/i.exec(pickedUri);
  const ext = extMatch ? `.${extMatch[1]!.toLowerCase()}` : '.mp4';
  const dir = getDownloadsDir();
  const destFile = new File(dir, `${safeFileName(id)}${ext}`);

  let finalUri = pickedUri;
  let fileSize = 0;
  try {
    // 异步拷贝到应用沙盒目录，避免同步 File.copy 阻塞 JS 线程；并避免持久化会失效的 Android content:// URI
    await FileSystemLegacy.copyAsync({ from: pickedUri, to: destFile.uri });
    finalUri = destFile.uri;
    fileSize = destFile.info().size ?? 0;
  } catch {
    if (/^content:\/\//i.test(pickedUri)) {
      throw new Error('无法导入该本地视频，请尝试从文件管理器重新选择');
    }
    finalUri = pickedUri;
    try {
      fileSize = new File(pickedUri).info().size ?? 0;
    } catch {}
  }

  const thumbnailUri = await tryGenerateThumbnail(finalUri);
  const item: OfflineVideoItem = {
    id,
    ownerId,
    title: pickedName.slice(0, 64),
    sourceUrl: finalUri,
    pageUrl: null,
    sourceKind: 'imported',
    localUri: finalUri,
    thumbnailUri,
    status: 'completed',
    progress: 1,
    bytesWritten: fileSize,
    durationSec,
    createdAt: Date.now(),
    updatedAt: Date.now(),
  };

  const prev = itemsByOwner.get(ownerId) ?? [];
  itemsByOwner.set(ownerId, [item, ...prev]);
  emitChange();
  await persistOwnerList(ownerId);
  return item;
}

/**
 * 从手机系统相册或系统「文件」App 导入本地视频，复制到应用离线目录后返回可直接播放的条目。
 */
export async function importLocalVideo(
  ownerId: string,
  source: 'library' | 'files',
): Promise<OfflineVideoItem | null> {
  await loadOfflineDownloads(ownerId);
  let pickedUri: string | null = null;
  let pickedName = '本地视频';
  let durationSec = 0;

  if (source === 'library') {
    const perm = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!perm.granted) {
      throw new Error('需要相册访问权限才能选取本地视频');
    }
    const res = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['videos'],
      allowsEditing: false,
      quality: 1,
    });
    if (res.canceled || !res.assets?.[0]?.uri) return null;
    const asset = res.assets[0];
    pickedUri = asset.uri;
    pickedName = asset.fileName?.replace(/\.[^.]+$/, '') || '相册视频';
    if (typeof asset.duration === 'number' && asset.duration > 0) {
      durationSec = asset.duration > 1000 ? asset.duration / 1000 : asset.duration;
    }
  } else {
    const res = await File.pickFileAsync({
      mimeTypes: ['video/*'],
      multipleFiles: false,
    });
    if (res.canceled || !res.result) return null;
    pickedUri = res.result.uri;
    pickedName = res.result.name?.replace(/\.[^.]+$/, '') || '本地文件视频';
  }

  if (!pickedUri) return null;
  return await importLocalVideoFromUri(ownerId, {
    uri: pickedUri,
    fileName: pickedName,
    durationSec,
  });
}

function deriveDefaultTitle(url: string, pageUrl?: string | null): string {
  const candidate = pageUrl || url;
  try {
    const parsed = new URL(candidate);
    const seg = parsed.pathname.split('/').filter(Boolean).pop();
    if (seg) {
      const cleaned = decodeURIComponent(seg).replace(/\.(m3u8|mp4|mov|html?)$/i, '');
      if (cleaned && cleaned !== 'index') return cleaned;
    }
    return parsed.hostname.replace(/^www\./, '') || '离线影片';
  } catch {
    return '离线影片';
  }
}

export function formatDownloadBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 MB';
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatDownloadDuration(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '';
  const total = Math.floor(sec);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}
// --- END OF FILE src/services/cinema/offlineDownloadManager.ts ---
