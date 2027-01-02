// --- START OF FILE src/services/avatarDiskCache.ts ---
import { useCallback, useEffect, useState } from 'react';
import { DeviceEventEmitter } from 'react-native';
import * as FileSystem from 'expo-file-system/legacy';
import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * 头像与主页背景持久化磁盘缓存（Paths.document/avatar_cache/）
 *
 * 设计目标：
 *   1. 与系统易失的 `Caches/` 彻底解耦：落盘在应用 `documentDirectory`，重启 / 断网 / 系统清缓存后永久留存。
 *   2. 按 `(entityId, kind)` 索引，并对比去掉动态签名查询串后的 `sourceKey`：
 *      - 同一头像重启时不重新下载、不更换本地 `file://` URI、零闪烁、零刷新；
 *      - 当对方或自己真正更换了新头像/背景（Convex storageId 或路径变化）时，静默后台下载到新文件，
 *        落盘完成后原子切换并通知 UI，全过程无占位图、无白屏、无刷新指示器。
 *   3. 冷启动 Splash 期间通过 `preloadAvatarDiskCache()` 一次性载入内存索引，组件第 0 帧同步拿到 `file://`。
 */

export type AvatarCacheKind = 'avatar' | 'cover';

interface AvatarCacheEntry {
  localUri: string;
  sourceKey: string;
  updatedAt: number;
}

const AVATAR_DIR = `${FileSystem.documentDirectory ?? ''}avatar_cache/`;
const INDEX_STORAGE_KEY = '@sync_avatar_disk_cache_v1';

const diskCacheMap = new Map<string, AvatarCacheEntry>();
const inflightDownloads = new Map<string, Promise<string | null>>();
const keySubscribers = new Map<string, Set<() => void>>();

let preloaded = false;
let preloadPromise: Promise<void> | null = null;
let dirEnsured = false;
let persistTimer: ReturnType<typeof setTimeout> | null = null;

function sanitizeSegment(raw: string): string {
  return raw.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 64) || 'unknown';
}

function buildKey(entityId: string, kind: AvatarCacheKind): string {
  return `${kind}:${sanitizeSegment(entityId)}`;
}

export function isLocalFileUri(uri: string | null | undefined): boolean {
  return typeof uri === 'string' && /^(file|content|ph|assets-library|data):/i.test(uri.trim());
}

export function isRemoteHttpUri(uri: string | null | undefined): boolean {
  return typeof uri === 'string' && /^https?:\/\//i.test(uri.trim());
}

/**
 * 提取稳定资源指纹：剥离动态查询参数与 hash（例如预签名 token），
 * 仅保留 origin + pathname，确保同一份云端文件不会因签名轮换触发重复下载或闪烁。
 */
export function extractAvatarSourceKey(url: string | null | undefined): string {
  if (!url || typeof url !== 'string') return '';
  const trimmed = url.trim();
  if (!trimmed) return '';
  if (isLocalFileUri(trimmed)) return trimmed;
  try {
    const parsed = new URL(trimmed);
    return `${parsed.origin}${parsed.pathname}`;
  } catch {
    return trimmed.split('?')[0]?.split('#')[0] ?? trimmed;
  }
}

function notifyKey(key: string): void {
  const subs = keySubscribers.get(key);
  if (!subs || subs.size === 0) return;
  for (const fn of subs) {
    try {
      fn();
    } catch {}
  }
}

function subscribeKey(key: string, listener: () => void): () => void {
  let set = keySubscribers.get(key);
  if (!set) {
    set = new Set();
    keySubscribers.set(key, set);
  }
  set.add(listener);
  return () => {
    const cur = keySubscribers.get(key);
    if (!cur) return;
    cur.delete(listener);
    if (cur.size === 0) keySubscribers.delete(key);
  };
}

function schedulePersistIndex(): void {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    void flushAvatarDiskCacheIndex();
  }, 250);
}

export async function flushAvatarDiskCacheIndex(): Promise<void> {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  try {
    const obj: Record<string, AvatarCacheEntry> = {};
    for (const [k, v] of diskCacheMap.entries()) {
      obj[k] = v;
    }
    await AsyncStorage.setItem(INDEX_STORAGE_KEY, JSON.stringify(obj));
  } catch {}
}

async function ensureAvatarDir(): Promise<boolean> {
  if (dirEnsured) return true;
  if (!FileSystem.documentDirectory) return false;
  try {
    const info = await FileSystem.getInfoAsync(AVATAR_DIR);
    if (!info.exists) {
      await FileSystem.makeDirectoryAsync(AVATAR_DIR, { intermediates: true });
    }
    dirEnsured = true;
    return true;
  } catch {
    return false;
  }
}

/** 冷启动预加载全部已落盘头像/背景索引到内存（< 15ms），供所有组件第 0 帧同步读取 */
export async function preloadAvatarDiskCache(): Promise<void> {
  if (preloaded) return;
  if (preloadPromise) return preloadPromise;
  preloadPromise = (async () => {
    try {
      const raw = await AsyncStorage.getItem(INDEX_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Record<string, AvatarCacheEntry> | null;
        if (parsed && typeof parsed === 'object') {
          for (const [k, entry] of Object.entries(parsed)) {
            if (
              entry &&
              typeof entry.localUri === 'string' &&
              entry.localUri.length > 0 &&
              !diskCacheMap.has(k)
            ) {
              diskCacheMap.set(k, {
                localUri: entry.localUri,
                sourceKey: typeof entry.sourceKey === 'string' ? entry.sourceKey : '',
                updatedAt: typeof entry.updatedAt === 'number' ? entry.updatedAt : Date.now(),
              });
            }
          }
        }
      }
    } catch {
      // 忽略损坏索引
    } finally {
      preloaded = true;
      preloadPromise = null;
    }
  })();
  return preloadPromise;
}

/** 同步读取某实体（用户/好友/搭子）的本地持久化头像或背景 `file://` URI */
export function getCachedAvatarUriSync(
  entityId: string | null | undefined,
  kind: AvatarCacheKind = 'avatar',
): string | null {
  if (!entityId) return null;
  const entry = diskCacheMap.get(buildKey(entityId, kind));
  return entry?.localUri ?? null;
}

/**
 * 本地选图 / 裁剪完成后立即写入持久化头像缓存并广播给所有订阅组件，
 * 让「我的 / 首页 / 聊天 / 资料页」零延迟、零闪烁地同步生效。
 */
export async function setLocalAvatarImmediate(
  entityId: string | null | undefined,
  kind: AvatarCacheKind,
  localUri: string | null,
  remoteUrlForFingerprint?: string | null,
): Promise<string | null> {
  if (!entityId) return null;
  const key = buildKey(entityId, kind);
  if (!localUri) {
    const prev = diskCacheMap.get(key);
    diskCacheMap.delete(key);
    schedulePersistIndex();
    notifyKey(key);
    if (prev?.localUri?.startsWith(AVATAR_DIR)) {
      void FileSystem.deleteAsync(prev.localUri, { idempotent: true }).catch(() => {});
    }
    return null;
  }

  const trimmed = localUri.trim();
  const sourceKey = remoteUrlForFingerprint
    ? extractAvatarSourceKey(remoteUrlForFingerprint)
    : extractAvatarSourceKey(trimmed);

  // 先把当前可用本地路径立刻放入内存并通知 UI（第 0 帧无延迟）
  const prevEntry = diskCacheMap.get(key);
  diskCacheMap.set(key, {
    localUri: trimmed,
    sourceKey,
    updatedAt: Date.now(),
  });
  notifyKey(key);

  // 若原图在临时缓存目录，异步拷贝到 documentDirectory/avatar_cache/ 实现永久留存
  if (isLocalFileUri(trimmed) && !trimmed.startsWith(AVATAR_DIR) && (await ensureAvatarDir())) {
    const safeId = sanitizeSegment(entityId);
    const dest = `${AVATAR_DIR}${safeId}_${kind}_${Date.now()}.jpg`;
    try {
      await FileSystem.copyAsync({ from: trimmed, to: dest });
      const cur = diskCacheMap.get(key);
      if (cur && cur.localUri === trimmed) {
        diskCacheMap.set(key, {
          localUri: dest,
          sourceKey: cur.sourceKey,
          updatedAt: Date.now(),
        });
        schedulePersistIndex();
        notifyKey(key);
        if (prevEntry?.localUri?.startsWith(AVATAR_DIR) && prevEntry.localUri !== dest) {
          void FileSystem.deleteAsync(prevEntry.localUri, { idempotent: true }).catch(() => {});
        }
        return dest;
      }
    } catch {
      // 拷贝失败则保留原路径
    }
  }
  schedulePersistIndex();
  return diskCacheMap.get(key)?.localUri ?? trimmed;
}

/**
 * 静默确保远端头像/背景已持久化落盘：
 * - 若本地已有且 `sourceKey` 未变 → 零网络请求，直接返回本地 `file://`；
 * - 若本地缺失或远端换了新图 → 静默下载到新文件名，下载成功后原子替换并静默清理旧文件。
 */
export async function ensureAvatarCached(
  entityId: string | null | undefined,
  kind: AvatarCacheKind,
  remoteUrl: string | null | undefined,
  force = false,
): Promise<string | null> {
  if (!entityId || !remoteUrl) return null;
  const trimmed = remoteUrl.trim();
  if (!trimmed) return null;
  if (isLocalFileUri(trimmed)) {
    return trimmed;
  }
  if (!isRemoteHttpUri(trimmed)) return null;

  await preloadAvatarDiskCache();

  const key = buildKey(entityId, kind);
  const sourceKey = extractAvatarSourceKey(trimmed);
  const existing = diskCacheMap.get(key);

  if (!force && existing && existing.localUri && existing.sourceKey === sourceKey) {
    return existing.localUri;
  }

  const dedupKey = `${key}::${sourceKey}`;
  const running = inflightDownloads.get(dedupKey);
  if (running) return running;

  let task: Promise<string | null> | null = null;
  task = (async (): Promise<string | null> => {
    try {
      if (!(await ensureAvatarDir())) return existing?.localUri ?? null;
      const safeId = sanitizeSegment(entityId);
      const dest = `${AVATAR_DIR}${safeId}_${kind}_${Date.now()}.jpg`;
      const res = await FileSystem.downloadAsync(trimmed, dest);
      if (res.status < 200 || res.status >= 300) {
        void FileSystem.deleteAsync(dest, { idempotent: true }).catch(() => {});
        return existing?.localUri ?? null;
      }
      const prevUri = diskCacheMap.get(key)?.localUri;
      diskCacheMap.set(key, {
        localUri: res.uri,
        sourceKey,
        updatedAt: Date.now(),
      });
      schedulePersistIndex();
      notifyKey(key);
      if (prevUri && prevUri !== res.uri && prevUri.startsWith(AVATAR_DIR)) {
        void FileSystem.deleteAsync(prevUri, { idempotent: true }).catch(() => {});
      }
      return res.uri;
    } catch {
      return existing?.localUri ?? null;
    } finally {
      if (inflightDownloads.get(dedupKey) === task) {
        inflightDownloads.delete(dedupKey);
      }
    }
  })();

  inflightDownloads.set(dedupKey, task);
  return task;
}

/** 当 `<Image onError>` 发现缓存文件丢失或损坏时自愈，并尝试从远端静默重下 */
export function invalidateAvatarCacheEntry(
  entityId: string | null | undefined,
  kind: AvatarCacheKind,
  brokenUri?: string | null,
): void {
  if (!entityId) return;
  const key = buildKey(entityId, kind);
  const existing = diskCacheMap.get(key);
  if (!existing) return;
  if (brokenUri && existing.localUri !== brokenUri) return;
  diskCacheMap.delete(key);
  schedulePersistIndex();
  notifyKey(key);
}

/**
 * 零闪烁头像/背景 Hook：
 * - 第 0 帧同步优先返回本机 `documentDirectory/avatar_cache/` 的 `file://`；
 * - 远端 URL 到来后仅做静默后台指纹比对：指纹未变则不触发任何重绘或下载，指纹变化则下载落盘后再静默切换；
 * - 断网重连（`SYNC_NETWORK_RECONNECTED`）时自动静默补齐此前缺失的磁盘缓存。
 */
export function useLocalAvatarUri(
  entityId: string | null | undefined,
  remoteUrl: string | null | undefined,
  kind: AvatarCacheKind = 'avatar',
): {
  uri: string | null;
  isLocal: boolean;
  markBroken: (brokenUri: string | null | undefined) => void;
} {
  const [, setTick] = useState(0);
  const key = entityId ? buildKey(entityId, kind) : '';

  useEffect(() => {
    if (!key) return;
    return subscribeKey(key, () => {
      setTick((t) => t + 1);
    });
  }, [key]);

  useEffect(() => {
    if (!entityId || !remoteUrl || !isRemoteHttpUri(remoteUrl)) return;
    void ensureAvatarCached(entityId, kind, remoteUrl);
    const sub = DeviceEventEmitter.addListener('SYNC_NETWORK_RECONNECTED', () => {
      void ensureAvatarCached(entityId, kind, remoteUrl);
    });
    return () => {
      sub.remove();
    };
  }, [entityId, remoteUrl, kind]);

  const markBroken = useCallback(
    (brokenUri: string | null | undefined) => {
      if (!entityId || !brokenUri) return;
      if (isLocalFileUri(brokenUri)) {
        invalidateAvatarCacheEntry(entityId, kind, brokenUri);
        if (remoteUrl && isRemoteHttpUri(remoteUrl)) {
          void ensureAvatarCached(entityId, kind, remoteUrl, true);
        }
      }
    },
    [entityId, kind, remoteUrl],
  );

  const trimmedRemote = typeof remoteUrl === 'string' ? remoteUrl.trim() : '';
  const localCached = entityId ? getCachedAvatarUriSync(entityId, kind) : null;

  const resolved: string | null =
    trimmedRemote && isLocalFileUri(trimmedRemote)
      ? trimmedRemote
      : localCached || trimmedRemote || null;

  return {
    uri: resolved,
    isLocal: isLocalFileUri(resolved),
    markBroken,
  };
}
// --- END OF FILE src/services/avatarDiskCache.ts ---
