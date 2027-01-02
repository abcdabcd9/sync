// --- START OF FILE src/hooks/chat/useChatPrefs.ts ---
import { useCallback, useEffect, useMemo, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { ChatPrefs } from '../../types/chat';

const KEY_PREFIX = 'sync_chat_prefs_v1_';

const EMPTY: ChatPrefs = {
  pinned: [],
  hidden: [],
  muted: [],
  starred: [],
  blocked: [],
  backgrounds: {},
};

type PrefsListField = 'pinned' | 'hidden' | 'muted' | 'starred' | 'blocked';

interface ChatPrefsUser {
  id?: string | null;
}

const normalize = (raw: unknown): ChatPrefs => {
  const r = (raw ?? {}) as Partial<Record<keyof ChatPrefs, unknown>>;
  return {
    pinned: Array.isArray(r.pinned) ? (r.pinned as string[]) : [],
    hidden: Array.isArray(r.hidden) ? (r.hidden as string[]) : [],
    muted: Array.isArray(r.muted) ? (r.muted as string[]) : [],
    starred: Array.isArray(r.starred) ? (r.starred as string[]) : [],
    blocked: Array.isArray(r.blocked) ? (r.blocked as string[]) : [],
    backgrounds:
      r.backgrounds && typeof r.backgrounds === 'object'
        ? (r.backgrounds as Record<string, string>)
        : {},
  };
};

// ── 按 storageKey 隔离的全局共享响应式 Store：子页改背景/置顶/免打扰/星标/黑名单，全端同帧秒生效且水合前写入永不抹除旧数据 ──
interface StoreBucket {
  loaded: boolean;
  prefs: ChatPrefs;
  loadingPromise: Promise<void> | null;
  pendingOps: ((base: ChatPrefs) => ChatPrefs)[];
  listeners: Set<() => void>;
}

const buckets = new Map<string, StoreBucket>();

function getBucket(storageKey: string): StoreBucket {
  let b = buckets.get(storageKey);
  if (!b) {
    b = { loaded: false, prefs: EMPTY, loadingPromise: null, pendingOps: [], listeners: new Set() };
    buckets.set(storageKey, b);
  }
  return b;
}

function notifyBucket(bucket: StoreBucket) {
  for (const fn of bucket.listeners) {
    try {
      fn();
    } catch {}
  }
}

function hydrateBucket(storageKey: string): Promise<void> {
  const bucket = getBucket(storageKey);
  if (bucket.loaded) return Promise.resolve();
  if (bucket.loadingPromise) return bucket.loadingPromise;
  bucket.loadingPromise = (async () => {
    try {
      const raw = await AsyncStorage.getItem(storageKey);
      let base = raw ? normalize(JSON.parse(raw)) : EMPTY;
      const ops = bucket.pendingOps;
      bucket.pendingOps = [];
      for (const op of ops) {
        base = op(base);
      }
      bucket.prefs = base;
      if (ops.length > 0) {
        AsyncStorage.setItem(storageKey, JSON.stringify(base)).catch(() => {});
      }
    } catch {
      let base = EMPTY;
      const ops = bucket.pendingOps;
      bucket.pendingOps = [];
      for (const op of ops) {
        base = op(base);
      }
      bucket.prefs = base;
    } finally {
      bucket.loaded = true;
      bucket.loadingPromise = null;
      notifyBucket(bucket);
    }
  })();
  return bucket.loadingPromise;
}

function mutateBucket(storageKey: string, compute: (base: ChatPrefs) => ChatPrefs): void {
  const bucket = getBucket(storageKey);
  const next = compute(bucket.prefs);
  if (next !== bucket.prefs) {
    bucket.prefs = next;
    notifyBucket(bucket);
  }
  if (!bucket.loaded) {
    bucket.pendingOps.push(compute);
    void hydrateBucket(storageKey);
    return;
  }
  AsyncStorage.setItem(storageKey, JSON.stringify(bucket.prefs)).catch(() => {});
}

/** 同步读取当前账号某好友的本地免打扰快照（供通知拦截器在无 React 上下文时读取） */
export function isPeerMutedSnapshot(userId: string | null | undefined, peerId: string | null | undefined): boolean {
  if (!userId || !peerId) return false;
  const bucket = buckets.get(`${KEY_PREFIX}${userId}`);
  if (!bucket) return false;
  return bucket.prefs.muted.includes(peerId);
}

/** 身份就绪时预热该账号的本地免打扰与置顶配置，确保冷启动/切号首条来信即刻遵守免打扰设置 */
export function prefetchChatPrefs(userId: string | null | undefined): Promise<void> {
  if (!userId) return Promise.resolve();
  const storageKey = `${KEY_PREFIX}${userId}`;
  const bucket = getBucket(storageKey);
  if (!bucket.loaded) {
    return hydrateBucket(storageKey);
  }
  return Promise.resolve();
}

/** 清理某好友在本地聊天偏好中的所有残留（删好友时调用） */
export function cleanupFriendChatPrefs(userId: string | null | undefined, peerId: string | null | undefined): void {
  if (!userId || !peerId) return;
  const storageKey = `${KEY_PREFIX}${userId}`;
  mutateBucket(storageKey, (prev) => {
    const nextBackgrounds = { ...prev.backgrounds };
    delete nextBackgrounds[peerId];
    return {
      pinned: prev.pinned.filter((x) => x !== peerId),
      hidden: prev.hidden.filter((x) => x !== peerId),
      muted: prev.muted.filter((x) => x !== peerId),
      starred: prev.starred.filter((x) => x !== peerId),
      blocked: prev.blocked.filter((x) => x !== peerId),
      backgrounds: nextBackgrounds,
    };
  });
}

export interface ChatPrefsApi {
  loaded: boolean;
  pinned: string[];
  hidden: string[];
  muted: string[];
  starred: string[];
  blocked: string[];
  backgrounds: Record<string, string>;
  isPinned: (id: string) => boolean;
  isHidden: (id: string) => boolean;
  isMuted: (id: string) => boolean;
  isStarred: (id: string) => boolean;
  isBlocked: (id: string) => boolean;
  togglePin: (id: string) => void;
  toggleMute: (id: string) => void;
  toggleStar: (id: string) => void;
  toggleBlock: (id: string) => void;
  getBackground: (id: string) => string;
  setBackground: (id: string, key: string) => void;
  hide: (id: string) => void;
  unhide: (id: string) => void;
  clearChat: (id: string) => void;
  resetAll: () => void;
}

export function useChatPrefs(user: ChatPrefsUser | null | undefined): ChatPrefsApi {
  const storageKey = user?.id ? `${KEY_PREFIX}${user.id}` : null;
  const [, setTick] = useState(0);

  useEffect(() => {
    if (!storageKey) return undefined;
    const bucket = getBucket(storageKey);
    const onChange = () => setTick((t) => t + 1);
    bucket.listeners.add(onChange);
    if (!bucket.loaded) {
      void hydrateBucket(storageKey);
    } else {
      // 防止首帧渲染与 useEffect 挂载之间完成水合而漏刷一次
      queueMicrotask(onChange);
    }
    return () => {
      bucket.listeners.delete(onChange);
    };
  }, [storageKey]);

  const bucket = storageKey ? getBucket(storageKey) : null;
  const loaded = bucket ? bucket.loaded : true;
  const prefs = bucket && bucket.loaded ? bucket.prefs : EMPTY;

  const update = useCallback(
    (compute: (base: ChatPrefs) => ChatPrefs) => {
      if (!storageKey) return;
      mutateBucket(storageKey, compute);
    },
    [storageKey],
  );

  const persist = useCallback(
    (next: ChatPrefs) => {
      if (!storageKey) return;
      mutateBucket(storageKey, () => next);
    },
    [storageKey],
  );

  const toggleIn = useCallback(
    (field: PrefsListField, id: string) => {
      if (!id) return;
      update((prev) => {
        const list = prev[field];
        const nextList = list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
        return { ...prev, [field]: nextList };
      });
    },
    [update],
  );

  const addTo = useCallback(
    (field: PrefsListField, id: string) => {
      if (!id) return;
      update((prev) => (prev[field].includes(id) ? prev : { ...prev, [field]: [...prev[field], id] }));
    },
    [update],
  );

  const removeFrom = useCallback(
    (field: PrefsListField, id: string) => {
      if (!id) return;
      update((prev) =>
        prev[field].includes(id) ? { ...prev, [field]: prev[field].filter((x) => x !== id) } : prev,
      );
    },
    [update],
  );

  const setBackground = useCallback(
    (id: string, key: string) => {
      if (!id) return;
      update((prev) => ({ ...prev, backgrounds: { ...prev.backgrounds, [id]: key } }));
    },
    [update],
  );

  return useMemo<ChatPrefsApi>(
    () => ({
      loaded,
      pinned: prefs.pinned,
      hidden: prefs.hidden,
      muted: prefs.muted,
      starred: prefs.starred,
      blocked: prefs.blocked,
      backgrounds: prefs.backgrounds,

      isPinned: (id) => prefs.pinned.includes(id),
      isHidden: (id) => prefs.hidden.includes(id),
      isMuted: (id) => prefs.muted.includes(id),
      isStarred: (id) => prefs.starred.includes(id),
      isBlocked: (id) => prefs.blocked.includes(id),

      togglePin: (id) => toggleIn('pinned', id),
      toggleMute: (id) => toggleIn('muted', id),
      toggleStar: (id) => toggleIn('starred', id),
      toggleBlock: (id) => toggleIn('blocked', id),

      getBackground: (id) => prefs.backgrounds[id] || 'default',
      setBackground,

      hide: (id) => addTo('hidden', id),
      unhide: (id) => removeFrom('hidden', id),
      clearChat: (id) => {
        if (!id) return;
        // 清空聊天记录仅重置隐藏状态，保留用户设置的置顶偏好
        update((prev) => ({
          ...prev,
          hidden: prev.hidden.filter((x) => x !== id),
        }));
      },
      resetAll: () => persist(EMPTY),
    }),
    [loaded, prefs, toggleIn, addTo, removeFrom, persist, update, setBackground],
  );
}
// --- END OF FILE src/hooks/chat/useChatPrefs.ts ---
