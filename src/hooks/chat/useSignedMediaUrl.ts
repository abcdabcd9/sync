// --- START OF FILE src/hooks/chat/useSignedMediaUrl.ts ---
import { useEffect, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { api } from '../../../convex/_generated/api';
import type { Id } from '../../../convex/_generated/dataModel';
import { convexClient } from '../../services/convex';

const SIGNED_URL_STORAGE_PREFIX = '@signed_url_cache_v1_';
const MAX_PERSISTED_ENTRIES = 300;

const R2_PREFIX = 'r2:';
const CONVEX_STORAGE_PREFIX = 'convex:';

/** 签名 URL 默认有效期：7 天（秒） */
export const SIGNED_URL_TTL = 60 * 60 * 24 * 7;

/** 提前刷新窗口：1 天（毫秒） */
const REFRESH_AHEAD_MS = 60 * 60 * 24 * 1000;

/** LRU 缓存上限 */
const MAX_CACHE_ENTRIES = 500;

// ---------------------------------------------------------------------------
// 身份代际（模块级单例）
// ---------------------------------------------------------------------------
let currentOwnerId: string | null = null;
let currentEpoch = 0;
/** 独立重试版本号：仅用于驱动未命中组件重拉，绝不自增身份代际 currentEpoch 以免误杀同屏其他在途签名请求 */
let retryVersion = 0;
const identitySubscribers = new Set<() => void>();

const buildCacheKey = (ownerId: string | null, objectPath: string): string =>
  `${ownerId ?? 'anon'}::${objectPath}`;

export function setSignedUrlOwner(ownerId: string | null, forceBump: boolean = false): number {
  const next = ownerId ?? null;
  if (next !== currentOwnerId || forceBump) {
    currentOwnerId = next;
    currentEpoch += 1;
    retryVersion += 1;
    cache.clear();
    inflight.clear();
    if (next) {
      void preloadSignedUrlCache(next);
    }
    for (const notify of identitySubscribers) {
      try {
        notify();
      } catch {
        /* 订阅者异常不得影响其他订阅者 */
      }
    }
  }
  return currentEpoch;
}

export function getSignedUrlIdentity(): { ownerId: string | null; epoch: number; retryVersion: number } {
  return { ownerId: currentOwnerId, epoch: currentEpoch, retryVersion };
}

function isIdentityStillValid(ownerId: string | null, epoch: number): boolean {
  return currentOwnerId === ownerId && currentEpoch === epoch;
}

// ---------------------------------------------------------------------------
// 缓存（模块级单例）
// ---------------------------------------------------------------------------
interface CacheEntry {
  url: string;
  expiresAt: number;
}

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<string | null>>();
let persistSignedTimer: ReturnType<typeof setTimeout> | null = null;

function schedulePersistSignedUrlCache(ownerId: string | null): void {
  if (!ownerId) return;
  if (persistSignedTimer) return;
  persistSignedTimer = setTimeout(() => {
    persistSignedTimer = null;
    if (currentOwnerId !== ownerId) return;
    const prefix = `${ownerId}::`;
    const entries: [string, CacheEntry][] = [];
    for (const [k, entry] of cache.entries()) {
      // 保留所有带有效 URL 的条目（即使已进入刷新窗口，离线时仍可凭 cacheKey 命中 expo-image 磁盘缓存）
      if (k.startsWith(prefix) && entry.url) {
        entries.push([k, entry]);
      }
    }
    const trimmed = entries.slice(-MAX_PERSISTED_ENTRIES);
    void AsyncStorage.setItem(
      `${SIGNED_URL_STORAGE_PREFIX}${ownerId}`,
      JSON.stringify(trimmed),
    ).catch(() => {});
  }, 400);
}

/** 冷启动/切号时预加载持久化预签名 URL，确保 R2 图片在重启后直接命中 expo-image 磁盘缓存不重签不闪图 */
export async function preloadSignedUrlCache(ownerId: string | null | undefined): Promise<void> {
  if (!ownerId) return;
  try {
    const raw = await AsyncStorage.getItem(`${SIGNED_URL_STORAGE_PREFIX}${ownerId}`);
    if (!raw) return;
    if (currentOwnerId && currentOwnerId !== ownerId) return;
    const parsed = JSON.parse(raw) as [string, CacheEntry][] | null;
    if (!Array.isArray(parsed)) return;
    const prefix = `${ownerId}::`;
    let hydrated = 0;
    for (const item of parsed) {
      if (!Array.isArray(item) || item.length !== 2) continue;
      const [k, entry] = item;
      if (
        typeof k === 'string' &&
        k.startsWith(prefix) &&
        entry &&
        typeof entry.url === 'string' &&
        entry.url.length > 0 &&
        typeof entry.expiresAt === 'number' &&
        !cache.has(k)
      ) {
        cache.set(k, entry);
        hydrated += 1;
      }
    }
    if (hydrated > 0) {
      for (const notify of identitySubscribers) {
        try {
          notify();
        } catch {}
      }
    }
  } catch {}
}

export function toStoragePath(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (/^(file|content|ph|assets-library|data|blob):/i.test(trimmed)) return null;
  if (!/^https?:\/\//i.test(trimmed)) return trimmed;
  return null;
}

function isAbsoluteUrl(value: unknown): boolean {
  return typeof value === 'string' && /^https?:\/\//i.test(value.trim());
}

export function buildPublicStorageUrl(_value: unknown): string | null {
  // 私有桶架构下永不拼接公开直链，统一走鉴权预签名 URL
  return null;
}

function isLocalUri(value: unknown): boolean {
  return typeof value === 'string' && /^(file|content|ph|assets-library|data|blob):/i.test(value.trim());
}

function cacheSet(cacheKey: string, url: string, ttlSeconds: number): void {
  if (cache.has(cacheKey)) cache.delete(cacheKey);
  cache.set(cacheKey, {
    url,
    expiresAt: Date.now() + Math.max(0, ttlSeconds * 1000 - REFRESH_AHEAD_MS),
  });
  while (cache.size > MAX_CACHE_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  schedulePersistSignedUrlCache(currentOwnerId);
}

/** 仅返回尚未过期的有效签名 URL（决定是否需要后台重签） */
function cacheGetFresh(cacheKey: string): string | null {
  const entry = cache.get(cacheKey);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    return null;
  }
  cache.delete(cacheKey);
  cache.set(cacheKey, entry);
  return entry.url;
}

/** 返回含已过期但在离线期间仍可凭 cacheKey 命中 expo-image 磁盘缓存的兜底 URL */
function cacheGetAny(cacheKey: string): string | null {
  const entry = cache.get(cacheKey);
  return entry?.url ?? null;
}

/**
 * 为对象路径生成受控预签名 URL（支持 `r2:<key>` 与 `convex:<storageId>`，带 LRU 缓存 + 并发去重 + 身份代际防护）。
 */
export async function getSignedUrl(path: string, ttlSeconds: number = SIGNED_URL_TTL): Promise<string | null> {
  if (!path) return null;
  if (isLocalUri(path)) return null;
  if (isAbsoluteUrl(path)) return path.trim();

  const objectPath = toStoragePath(path);
  if (!objectPath) return null;

  const { ownerId: startOwnerId, epoch: startEpoch } = getSignedUrlIdentity();
  if (!startOwnerId) return null;

  const cacheKey = buildCacheKey(startOwnerId, objectPath);
  const cached = cacheGetFresh(cacheKey);
  if (cached) return cached;

  if (inflight.has(cacheKey)) return inflight.get(cacheKey)!;

  const holder: { task: Promise<string | null> | null; settled: boolean } = {
    task: null,
    settled: false,
  };
  const task = (async (): Promise<string | null> => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const client = convexClient;
      if (!client || !client.connectionState().isWebSocketConnected) {
        return cacheGetAny(cacheKey);
      }
      const runSign = async (): Promise<string | null> => {
        if (objectPath.startsWith(R2_PREFIX)) {
          const r2Key = objectPath.slice(R2_PREFIX.length);
          if (!r2Key) return null;
          return await client.action(api.r2.getDownloadUrl, { r2Key });
        }
        if (objectPath.startsWith(CONVEX_STORAGE_PREFIX)) {
          const storageId = objectPath.slice(CONVEX_STORAGE_PREFIX.length) as Id<'_storage'>;
          if (!storageId) return null;
          return await client.query(api.storage.getSignedMediaUrl, { storageId });
        }
        // 兼容未带前缀的 R2 对象键
        return await client.action(api.r2.getDownloadUrl, { r2Key: objectPath });
      };
      const url = await Promise.race([
        runSign(),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('SIGNED_URL_TIMEOUT')), 8000);
        }),
      ]);
      if (!isIdentityStillValid(startOwnerId, startEpoch)) return null;
      if (url) cacheSet(cacheKey, url, ttlSeconds);
      return url;
    } catch (e) {
      console.warn('网络请求媒体预签名失败(可能处于离线)，保留旧缓存/本地地址', e);
      if (!isIdentityStillValid(startOwnerId, startEpoch)) return null;
      return cacheGetAny(cacheKey);
    } finally {
      if (timer) clearTimeout(timer);
      if (inflight.get(cacheKey) === holder.task) inflight.delete(cacheKey);
      holder.settled = true;
    }
  })();

  if (holder.settled) {
    return task;
  }
  holder.task = task;
  inflight.set(cacheKey, task);
  return task;
}

export function invalidateSignedUrl(path: string | null | undefined): void {
  const objectPath = toStoragePath(path);
  if (!objectPath) return;
  const key = buildCacheKey(currentOwnerId, objectPath);
  cache.delete(key);
  inflight.delete(key);
  retryVersion += 1;
  for (const notify of identitySubscribers) {
    try {
      notify();
    } catch {}
  }
}

/** 断网重连 / 回前台时调用：清理挂起 inflight 并触发过期条目静默重签（保留 staleUrl 防止离线/重签期闪白） */
export function triggerSignedUrlRetry(): void {
  inflight.clear();
  retryVersion += 1;
  for (const notify of identitySubscribers) {
    try {
      notify();
    } catch {}
  }
}

export function clearSignedUrlCache(ownerId?: string | null): void {
  cache.clear();
  inflight.clear();
  const target = ownerId ?? currentOwnerId;
  if (target) {
    void AsyncStorage.removeItem(`${SIGNED_URL_STORAGE_PREFIX}${target}`).catch(() => {});
  }
}

export const getMemoryCachedSignedUrl = (path: string | null | undefined): string | null => {
  if (typeof path !== 'string') return null;
  const trimmed = path.trim();
  if (!trimmed) return null;
  if (/^(https?|file|content|data):/i.test(trimmed)) return trimmed;
  if (/^(ph|assets-library|blob):/i.test(trimmed)) return null;

  const objectPath = toStoragePath(trimmed);
  if (!objectPath) return null;
  return cacheGetAny(buildCacheKey(currentOwnerId, objectPath));
};

export interface SignedMediaUrlResult {
  url: string | null;
  loading: boolean;
  retry: () => void;
}

interface SignedMediaState {
  path: string | null;
  url: string | null;
  expiresAt: number;
  ownerId: string | null;
  epoch: number;
}

export function useSignedMediaUrl(
  value: string | null | undefined,
  ttlSeconds: number = SIGNED_URL_TTL
): SignedMediaUrlResult {
  const path = toStoragePath(value);
  const isAbsolute = isAbsoluteUrl(value);
  const isLocal = isLocalUri(value);

  const { ownerId: renderOwnerId, epoch: renderEpoch, retryVersion: renderRetryVersion } = getSignedUrlIdentity();

  const [, forceIdentityRender] = useState<number>(0);
  useEffect(() => {
    const notify = (): void => forceIdentityRender((n) => n + 1);
    identitySubscribers.add(notify);
    return () => {
      identitySubscribers.delete(notify);
    };
  }, []);

  const [state, setState] = useState<SignedMediaState>(() => {
    if (isAbsolute || isLocal) {
      return { path, url: value!.trim(), expiresAt: Number.MAX_SAFE_INTEGER, ownerId: renderOwnerId, epoch: renderEpoch };
    }
    if (!path) return { path: null, url: null, expiresAt: 0, ownerId: renderOwnerId, epoch: renderEpoch };
    const hit = cacheGetAny(buildCacheKey(renderOwnerId, path));
    return {
      path,
      url: hit,
      expiresAt: hit ? Date.now() + Math.max(0, ttlSeconds * 1000 - REFRESH_AHEAD_MS) : 0,
      ownerId: renderOwnerId,
      epoch: renderEpoch,
    };
  });

  useEffect(() => {
    if (isAbsolute || isLocal) return undefined;
    if (!path) return undefined;
    if (cacheGetFresh(buildCacheKey(currentOwnerId, path))) return undefined;

    let cancelled = false;
    const { ownerId: startOwnerId, epoch: startEpoch } = getSignedUrlIdentity();

    getSignedUrl(path, ttlSeconds)
      .then((signed) => {
        if (!isIdentityStillValid(startOwnerId, startEpoch)) return;
        if (!cancelled && signed) {
          setState({
            path,
            url: signed,
            expiresAt: Date.now() + Math.max(0, ttlSeconds * 1000 - REFRESH_AHEAD_MS),
            ownerId: startOwnerId,
            epoch: startEpoch,
          });
        }
      })
      .catch((error: unknown) => {
        console.warn('网络请求签名失败(可能处于离线)，继续保留旧缓存/本地地址', error);
      });

    return () => {
      cancelled = true;
    };
  }, [isAbsolute, isLocal, path, ttlSeconds, renderOwnerId, renderEpoch, renderRetryVersion]);

  const retry = () => {
    if (!path || isAbsolute || isLocal) return;
    invalidateSignedUrl(path);
  };

  if (isAbsolute || isLocal) {
    return { url: value!.trim(), loading: false, retry };
  }
  if (!path) {
    return { url: null, loading: false, retry };
  }
  const cacheKey = buildCacheKey(renderOwnerId, path);
  const cachedUrl = cacheGetFresh(cacheKey) ?? cacheGetAny(cacheKey);
  const stateValid =
    state.path === path &&
    state.ownerId === renderOwnerId &&
    state.epoch === renderEpoch;
  // 优先走模块缓存（含离线兜底 staleUrl），若被 LRU 淘汰则安全复用同身份同路径的组件态
  const resolved = cachedUrl ?? (stateValid && state.url ? state.url : null);

  return { url: resolved, loading: !resolved, retry };
}

export default useSignedMediaUrl;
// --- END OF FILE src/hooks/chat/useSignedMediaUrl.ts ---
