// --- START OF FILE src/hooks/chat/useChatFavorites.ts ---
import { useCallback, useEffect, useMemo, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';

const KEY_PREFIX = 'sync_chat_favorites_v1_';

export interface FavoriteItem {
  id: string;
  msgId: string | null;
  type: string;
  text: string;
  mediaUrl: string | null;
  thumbnailUrl: string | null;
  duration: number;
  peerId: string | null;
  peerName: string;
  isMe: boolean;
  timestamp: number;
  savedAt: number;
}

export interface FavoriteSourceMessage {
  id?: string | null;
  type?: string | null;
  text?: string | null;
  mediaUrl?: string | null;
  thumbnailUrl?: string | null;
  duration?: number | null;
  isMe?: boolean | null;
  timestamp?: number | null;
}

export interface FavoriteMeta {
  peerId?: string | null;
  peerName?: string | null;
}

export interface ChatFavoritesApi {
  loaded: boolean;
  items: FavoriteItem[];
  count: number;
  isFavorited: (msgId: string | null | undefined) => boolean;
  addFavorite: (msg: FavoriteSourceMessage | null | undefined, meta?: FavoriteMeta) => boolean;
  removeFavorite: (favId: string | null | undefined) => void;
  removeMany: (favIds: readonly string[]) => FavoriteItem[];
  restoreFavorites: (restored: readonly FavoriteItem[]) => void;
  clearFavorites: () => void;
}

const normalizeItem = (raw: unknown): FavoriteItem | null => {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  if (!r.id) return null;
  return {
    id: String(r.id),
    msgId: r.msgId ? String(r.msgId) : null,
    type: (r.type as string) || 'text',
    text: typeof r.text === 'string' ? r.text : '',
    mediaUrl: (r.mediaUrl as string) || null,
    thumbnailUrl: (r.thumbnailUrl as string) || null,
    duration: typeof r.duration === 'number' ? r.duration : 0,
    peerId: (r.peerId as string) || null,
    peerName: (r.peerName as string) || '',
    isMe: !!r.isMe,
    timestamp: typeof r.timestamp === 'number' ? r.timestamp : Date.now(),
    savedAt: typeof r.savedAt === 'number' ? r.savedAt : Date.now(),
  };
};

const normalize = (raw: unknown): FavoriteItem[] => {
  if (!Array.isArray(raw)) return [];
  return raw.map(normalizeItem).filter((x): x is FavoriteItem => !!x);
};

const makeId = (): string => `fav_${Date.now()}_${Math.floor(Math.random() * 10000)}`;

// ── 全局共享响应式 Store：同步计算返回值（修复 React 19 setState 批处理返回恒 false/空数组）+ 水合前写入防抹除 + 跨页实时同步 ──
interface FavBucket {
  loaded: boolean;
  items: FavoriteItem[];
  loadingPromise: Promise<void> | null;
  pendingOps: ((base: FavoriteItem[]) => FavoriteItem[])[];
  listeners: Set<() => void>;
}

const favBuckets = new Map<string, FavBucket>();

function getFavBucket(storageKey: string): FavBucket {
  let b = favBuckets.get(storageKey);
  if (!b) {
    b = { loaded: false, items: [], loadingPromise: null, pendingOps: [], listeners: new Set() };
    favBuckets.set(storageKey, b);
  }
  return b;
}

function notifyFavBucket(b: FavBucket) {
  for (const fn of b.listeners) {
    try {
      fn();
    } catch {}
  }
}

function hydrateFavBucket(storageKey: string): Promise<void> {
  const b = getFavBucket(storageKey);
  if (b.loaded) return Promise.resolve();
  if (b.loadingPromise) return b.loadingPromise;
  b.loadingPromise = (async () => {
    try {
      const raw = await AsyncStorage.getItem(storageKey);
      let base = raw ? normalize(JSON.parse(raw)) : [];
      const ops = b.pendingOps;
      b.pendingOps = [];
      for (const op of ops) {
        base = op(base);
      }
      b.items = base;
      if (ops.length > 0) {
        AsyncStorage.setItem(storageKey, JSON.stringify(base)).catch(() => {});
      }
    } catch {
      let base: FavoriteItem[] = [];
      const ops = b.pendingOps;
      b.pendingOps = [];
      for (const op of ops) {
        base = op(base);
      }
      b.items = base;
    } finally {
      b.loaded = true;
      b.loadingPromise = null;
      notifyFavBucket(b);
    }
  })();
  return b.loadingPromise;
}

export function prefetchChatFavorites(userId: string | null | undefined): Promise<void> {
  if (!userId) return Promise.resolve();
  return hydrateFavBucket(`${KEY_PREFIX}${userId}`);
}

function mutateFavBucket(storageKey: string, compute: (base: FavoriteItem[]) => FavoriteItem[]): void {
  const b = getFavBucket(storageKey);
  const next = compute(b.items);
  if (next !== b.items) {
    b.items = next;
    notifyFavBucket(b);
  }
  if (!b.loaded) {
    b.pendingOps.push(compute);
    void hydrateFavBucket(storageKey);
    return;
  }
  AsyncStorage.setItem(storageKey, JSON.stringify(b.items)).catch(() => {});
}

export interface ChatFavoritesUser {
  id?: string | null;
}

export function useChatFavorites(user: ChatFavoritesUser | null | undefined): ChatFavoritesApi {
  const storageKey = user?.id ? `${KEY_PREFIX}${user.id}` : null;
  const [, setTick] = useState(0);

  useEffect(() => {
    if (!storageKey) return undefined;
    const b = getFavBucket(storageKey);
    const onChange = () => setTick((t) => t + 1);
    b.listeners.add(onChange);
    if (!b.loaded) {
      void hydrateFavBucket(storageKey);
    } else {
      queueMicrotask(onChange);
    }
    return () => {
      b.listeners.delete(onChange);
    };
  }, [storageKey]);

  const bucket = storageKey ? getFavBucket(storageKey) : null;
  const loaded = bucket ? bucket.loaded : true;
  const rawBucketItems = bucket && bucket.loaded ? bucket.items : null;
  const items = useMemo(() => rawBucketItems ?? [], [rawBucketItems]);

  const addFavorite = useCallback(
    (msg: FavoriteSourceMessage | null | undefined, meta: FavoriteMeta = {}): boolean => {
      if (!storageKey || !msg || !msg.id) return false;
      const b = getFavBucket(storageKey);
      if (b.items.some((it) => it.msgId === msg.id)) return false;
      const entry = normalizeItem({
        id: makeId(),
        msgId: msg.id,
        type: msg.type || 'text',
        text: msg.text || '',
        mediaUrl: msg.mediaUrl || null,
        thumbnailUrl: msg.thumbnailUrl || null,
        duration: msg.duration || 0,
        peerId: meta.peerId || null,
        peerName: meta.peerName || '',
        isMe: !!msg.isMe,
        timestamp: msg.timestamp || Date.now(),
        savedAt: Date.now(),
      }) as FavoriteItem;
      mutateFavBucket(storageKey, (prev) =>
        prev.some((it) => it.msgId === msg.id) ? prev : [entry, ...prev],
      );
      return true;
    },
    [storageKey],
  );

  const removeFavorite = useCallback(
    (favId: string | null | undefined) => {
      if (!storageKey || !favId) return;
      mutateFavBucket(storageKey, (prev) =>
        prev.some((it) => it.id === favId) ? prev.filter((it) => it.id !== favId) : prev,
      );
    },
    [storageKey],
  );

  const removeMany = useCallback(
    (favIds: readonly string[]): FavoriteItem[] => {
      if (!storageKey || !favIds.length) return [];
      const b = getFavBucket(storageKey);
      const idSet = new Set(favIds);
      const removed = b.items.filter((it) => idSet.has(it.id));
      if (removed.length === 0) return [];
      mutateFavBucket(storageKey, (prev) => prev.filter((it) => !idSet.has(it.id)));
      return removed;
    },
    [storageKey],
  );

  const restoreFavorites = useCallback(
    (restored: readonly FavoriteItem[]) => {
      if (!storageKey || !restored.length) return;
      mutateFavBucket(storageKey, (prev) => {
        const existingIds = new Set(prev.map((it) => it.id));
        const fresh = restored.filter((it) => !existingIds.has(it.id));
        if (fresh.length === 0) return prev;
        return [...fresh, ...prev].sort((a, bItem) => bItem.savedAt - a.savedAt);
      });
    },
    [storageKey],
  );

  const clearFavorites = useCallback(() => {
    if (!storageKey) return;
    mutateFavBucket(storageKey, () => []);
  }, [storageKey]);

  return useMemo<ChatFavoritesApi>(
    () => ({
      loaded,
      items,
      count: items.length,
      isFavorited: (msgId) => items.some((it) => it.msgId === msgId),
      addFavorite,
      removeFavorite,
      removeMany,
      restoreFavorites,
      clearFavorites,
    }),
    [loaded, items, addFavorite, removeFavorite, removeMany, restoreFavorites, clearFavorites],
  );
}

export default useChatFavorites;
// --- END OF FILE src/hooks/chat/useChatFavorites.ts ---
