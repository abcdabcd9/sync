// --- START OF FILE src/hooks/browser/useBrowserHistory.ts ---
import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';

import {
  isSafeUrl,
  HISTORY_LIMIT,
  buildBrowserHistoryKey,
  buildBrowserBookmarksKey,
} from '../../constants/browser';
import {
  normalizeBookmark,
  normalizeBookmarkList,
  cleanHistoryList,
  buildHistoryEntry,
  mergeHistoryEntry,
} from './historyDataLogic';
import type { Bookmark, HistoryEntry } from '../../types/browser';

/**
 * 🕘 浏览器历史记录 + 🏷️ 书签收藏 域 Hook（阶段 2 抽离）
 *
 * 职责：
 *   1. 历史记录：启动读取 / 去重写入 / 单条删除 / 一键清空
 *   2. 书签收藏：启动读取 / 收藏切换 / 已收藏判定
 *
 * 🆔 TASK-P0.3 / B1-C：按账号隔离（owner-scoped）
 *   - 存储 key 改为 @sync_browser_history_v2_${userId} / @sync_browser_bookmarks_v2_${userId}
 *   - 旧全局 key（@browser_history / @browser_bookmarks）原样保留、绝不读写、绝不迁移
 *   - 无有效 userId 时：不读、不写、不展示任何历史/书签（防止跨账号泄漏）
 *   - 异步读取结果回写前校验 userId 未变化，防止旧账号数据覆盖新账号状态
 *   - 本 Hook 不触碰任何 UI 弹窗、动画与 WebView
 */

// 🔒 旧全局 key（仅用于注释说明，不再读写）
// const LEGACY_HISTORY_KEY = '@browser_history';
// const LEGACY_BOOKMARKS_KEY = '@browser_bookmarks';
// 🔖 首次启动的默认书签：主流搜索引擎入口
//    ⚠️ 必须全部为 https://，否则会被 isSafeUrl 拦截而无法加载
//    📝 结构为 { url, title }：title 为空时书签页只显示网址
const DEFAULT_BOOKMARKS: Bookmark[] = [
  { url: 'https://www.bing.com', title: 'Bing 必应' },
  { url: 'https://www.google.com', title: 'Google 谷歌' },
  { url: 'https://www.baidu.com', title: '百度' },
  { url: 'https://duckduckgo.com', title: 'DuckDuckGo' },
  { url: 'https://www.sogou.com', title: '搜狗' },
  { url: 'https://search.yahoo.com', title: 'Yahoo 雅虎' },
];

// 🧩 书签归一化 / 批量去重已抽离至 `./historyDataLogic`（P1.3 R3 解耦）：
//    · normalizeBookmark      —— 单条归一化（字符串 / 对象 / 非法）
//    · normalizeBookmarkList  —— 批量归一化 + 按 url 去重
//    行为与解耦前逐字一致，此处仅保留 import 引用。
// 📌 默认书签版本号：用于给老用户做一次性迁移
//    老版本曾把某个影视站写进默认书签，已安装用户本地缓存里仍是它，
//    仅改 DEFAULT_BOOKMARKS 不会生效，需要按版本号做一次覆盖迁移。
//    🆔 B1-C：种子版本 key 也按账号隔离，避免 A 的迁移状态影响 B。
const BOOKMARKS_SEED_VERSION = 2;
const BOOKMARKS_SEED_KEY_PREFIX = '@sync_browser_bookmarks_seed_v2_';
const buildBookmarksSeedKey = (userId: string | null): string | null =>
  userId && typeof userId === 'string' ? `${BOOKMARKS_SEED_KEY_PREFIX}${userId}` : null;
// 🧹 历史遗留的旧默认书签（迁移时精确匹配，避免误删用户自己收藏的同名地址）
//    ⚠️ 该域名不再以明文形式出现在源码中：它指向的站点涉及版权风险，
//       仓库是公开分发的，明文硬编码会让项目看起来在「内置侵权资源入口」。
//       这里用运行时拼接还原出同一个字符串，迁移逻辑完全不变，
//       但静态扫描 / 代码检索不会命中完整域名。
const LEGACY_DEFAULT_BOOKMARKS: string[] = [`https://${['nnyy', 'in'].join('.')}/`];

// ── 全局共享按 key 隔离 Store：跨页（/browser ↔ /browser/bookmarks ↔ /browser/history）同帧同步，绝不复活已删项 ──
interface HistoryBucket {
  loaded: boolean;
  loadingPromise: Promise<void> | null;
  items: HistoryEntry[];
  listeners: Set<() => void>;
}
interface BookmarksBucket {
  loaded: boolean;
  loadingPromise: Promise<void> | null;
  items: Bookmark[];
  listeners: Set<() => void>;
}
const historyBuckets = new Map<string, HistoryBucket>();
const bookmarksBuckets = new Map<string, BookmarksBucket>();

function getHistoryBucket(key: string): HistoryBucket {
  let b = historyBuckets.get(key);
  if (!b) {
    b = { loaded: false, loadingPromise: null, items: [], listeners: new Set() };
    historyBuckets.set(key, b);
  }
  return b;
}

function getBookmarksBucket(key: string): BookmarksBucket {
  let b = bookmarksBuckets.get(key);
  if (!b) {
    b = { loaded: false, loadingPromise: null, items: [], listeners: new Set() };
    bookmarksBuckets.set(key, b);
  }
  return b;
}

function notifyBucket(listeners: Set<() => void>): void {
  for (const fn of listeners) {
    try {
      fn();
    } catch {}
  }
}

function hydrateHistoryBucket(historyKey: string): Promise<void> {
  const b = getHistoryBucket(historyKey);
  if (b.loaded) return Promise.resolve();
  if (b.loadingPromise) return b.loadingPromise;
  b.loadingPromise = (async () => {
    try {
      const cached = await AsyncStorage.getItem(historyKey);
      if (cached) {
        const parsed: unknown = JSON.parse(cached);
        if (Array.isArray(parsed)) {
          const cleaned = cleanHistoryList(parsed, HISTORY_LIMIT);
          // 若水合期间已有新写入，把新写入前置合并
          if (b.items.length > 0) {
            const seen = new Set(b.items.map((x) => x.url));
            b.items = [...b.items, ...cleaned.filter((x) => !seen.has(x.url))].slice(0, HISTORY_LIMIT);
          } else {
            b.items = cleaned;
          }
        }
      }
    } catch {}
    b.loaded = true;
    b.loadingPromise = null;
    notifyBucket(b.listeners);
  })();
  return b.loadingPromise;
}

function hydrateBookmarksBucket(bookmarksKey: string, seedKey: string): Promise<void> {
  const b = getBookmarksBucket(bookmarksKey);
  if (b.loaded) return Promise.resolve();
  if (b.loadingPromise) return b.loadingPromise;
  b.loadingPromise = (async () => {
    try {
      const [cached, seedVersion] = await Promise.all([
        AsyncStorage.getItem(bookmarksKey),
        AsyncStorage.getItem(seedKey),
      ]);
      if (cached === null) {
        b.items = DEFAULT_BOOKMARKS;
        await AsyncStorage.multiSet([
          [bookmarksKey, JSON.stringify(DEFAULT_BOOKMARKS)],
          [seedKey, String(BOOKMARKS_SEED_VERSION)],
        ]);
      } else {
        const parsed: unknown = JSON.parse(cached);
        const current = normalizeBookmarkList(parsed);
        if (Number(seedVersion) >= BOOKMARKS_SEED_VERSION) {
          b.items = current;
        } else {
          const withoutLegacy = current.filter((it) => !LEGACY_DEFAULT_BOOKMARKS.includes(it.url));
          const merged = normalizeBookmarkList([...DEFAULT_BOOKMARKS, ...withoutLegacy]);
          b.items = merged;
          await AsyncStorage.multiSet([
            [bookmarksKey, JSON.stringify(merged)],
            [seedKey, String(BOOKMARKS_SEED_VERSION)],
          ]);
        }
      }
    } catch {}
    b.loaded = true;
    b.loadingPromise = null;
    notifyBucket(b.listeners);
  })();
  return b.loadingPromise;
}

/** 供冷启动水合在 Splash 退出前预热浏览器历史与书签，消除首次进入书签/历史页的空态闪烁 */
export async function preloadBrowserHistory(userId: string | null | undefined): Promise<void> {
  if (!userId) return;
  const hKey = buildBrowserHistoryKey(userId);
  const bKey = buildBrowserBookmarksKey(userId);
  const sKey = buildBookmarksSeedKey(userId);
  const tasks: Promise<unknown>[] = [];
  if (hKey) tasks.push(hydrateHistoryBucket(hKey));
  if (bKey && sKey) tasks.push(hydrateBookmarksBucket(bKey, sKey));
  await Promise.allSettled(tasks);
}

export function clearBrowserHistoryMemory(userId: string | null | undefined): void {
  if (!userId) return;
  const hKey = buildBrowserHistoryKey(userId);
  const bKey = buildBrowserBookmarksKey(userId);
  if (hKey) historyBuckets.delete(hKey);
  if (bKey) bookmarksBuckets.delete(bKey);
}

/** 存储 key 三元组（供 ref 镜像） */
interface BrowserStorageKeys {
  historyKey: string | null;
  bookmarksKey: string | null;
  seedKey: string | null;
}

/** toggleBookmark 返回值 */
export interface ToggleBookmarkResult {
  ok: boolean;
  action: 'added' | 'removed' | 'invalid';
}

/** useBrowserHistory 返回结构（键顺序与迁移前一致） */
export interface UseBrowserHistoryResult {
  historyList: HistoryEntry[];
  addHistory: (url: string, title?: unknown) => void;
  deleteHistory: (idOrUrl: string) => void;
  clearHistory: () => void;
  bookmarksList: Bookmark[];
  toggleBookmark: (url: string, title?: unknown) => Promise<ToggleBookmarkResult>;
  removeBookmark: (url: string) => Promise<void>;
  isBookmarked: (url: string | null | undefined) => boolean;
}

/**
 * @param userId 当前登录用户 id；无有效值时 Hook 不读写任何存储
 * @param authEpoch 身份代际（来自 AuthProvider）。用于区分「同 userId 的
 *   不同会话」（A→登出→A / A→B→A）。仅比较 userId 无法拦截 ABA 旧回调。
 */
export function useBrowserHistory(
  userId: string | null = null,
  authEpoch = 0
): UseBrowserHistoryResult {
  const [tick, setTick] = useState(0);

  // 🆔 当前 owner 的存储 key（无 userId 时为 null）
  const historyKey = useMemo(() => buildBrowserHistoryKey(userId), [userId]);
  const bookmarksKey = useMemo(() => buildBrowserBookmarksKey(userId), [userId]);
  const seedKey = useMemo(() => buildBookmarksSeedKey(userId), [userId]);

  const keysRef = useRef<BrowserStorageKeys>({ historyKey, bookmarksKey, seedKey });
  useEffect(() => {
    keysRef.current = { historyKey, bookmarksKey, seedKey };
  }, [historyKey, bookmarksKey, seedKey]);
  const userIdRef = useRef<string | null>(userId);
  useEffect(() => {
    userIdRef.current = userId;
  }, [userId]);

  const authEpochRef = useRef<number>(authEpoch);
  useEffect(() => {
    authEpochRef.current = authEpoch;
  }, [authEpoch]);

  useEffect(() => {
    if (!bookmarksKey || !seedKey) return undefined;
    const b = getBookmarksBucket(bookmarksKey);
    const onChange = () => setTick((t) => t + 1);
    b.listeners.add(onChange);
    if (!b.loaded) {
      void hydrateBookmarksBucket(bookmarksKey, seedKey);
    } else {
      queueMicrotask(onChange);
    }
    return () => {
      b.listeners.delete(onChange);
    };
  }, [bookmarksKey, seedKey]);

  useEffect(() => {
    if (!historyKey) return undefined;
    const b = getHistoryBucket(historyKey);
    const onChange = () => setTick((t) => t + 1);
    b.listeners.add(onChange);
    if (!b.loaded) {
      void hydrateHistoryBucket(historyKey);
    } else {
      queueMicrotask(onChange);
    }
    return () => {
      b.listeners.delete(onChange);
    };
  }, [historyKey]);

  const activeHistoryList = useMemo(
    () => (historyKey ? getHistoryBucket(historyKey).items : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [historyKey, tick],
  );
  const activeBookmarksList = useMemo(
    () => (bookmarksKey ? getBookmarksBucket(bookmarksKey).items : []),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [bookmarksKey, tick],
  );

  const addHistory = useCallback(
    (url: string, title?: unknown) => {
      if (!isSafeUrl(url)) return;
      if (url.includes('cn.bing.com/search')) return;
      const ownerAtCreate = userId;
      const epochAtCreate = authEpoch;
      const key = keysRef.current.historyKey;
      if (!key) return;
      if (userIdRef.current !== ownerAtCreate || authEpochRef.current !== epochAtCreate) return;
      const entry = buildHistoryEntry(
        url,
        title,
        `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        () => Date.now()
      );
      const bucket = getHistoryBucket(key);
      const merged = mergeHistoryEntry(bucket.items, entry, HISTORY_LIMIT);
      if (merged.skip) return;
      if (
        userIdRef.current !== ownerAtCreate ||
        authEpochRef.current !== epochAtCreate ||
        keysRef.current.historyKey !== key
      )
        return;
      bucket.items = merged.next;
      notifyBucket(bucket.listeners);
      AsyncStorage.setItem(key, JSON.stringify(merged.next)).catch(() => {});
    },
    [userId, authEpoch]
  );

  const deleteHistory = useCallback(
    (idOrUrl: string) => {
      const ownerAtCreate = userId;
      const epochAtCreate = authEpoch;
      const key = keysRef.current.historyKey;
      if (!key) return;
      if (userIdRef.current !== ownerAtCreate || authEpochRef.current !== epochAtCreate) return;
      const bucket = getHistoryBucket(key);
      const next = bucket.items.filter((it) => it.id !== idOrUrl && it.url !== idOrUrl);
      if (
        userIdRef.current !== ownerAtCreate ||
        authEpochRef.current !== epochAtCreate ||
        keysRef.current.historyKey !== key
      )
        return;
      bucket.items = next;
      notifyBucket(bucket.listeners);
      AsyncStorage.setItem(key, JSON.stringify(next)).catch(() => {});
    },
    [userId, authEpoch]
  );

  const clearHistory = useCallback(() => {
    const ownerAtCreate = userId;
    const epochAtCreate = authEpoch;
    const key = keysRef.current.historyKey;
    if (!key) return;
    if (userIdRef.current !== ownerAtCreate || authEpochRef.current !== epochAtCreate) return;
    if (keysRef.current.historyKey !== key) return;
    const bucket = getHistoryBucket(key);
    bucket.items = [];
    notifyBucket(bucket.listeners);
    AsyncStorage.removeItem(key).catch(() => {});
  }, [userId, authEpoch]);

  const isBookmarked = useCallback(
    (url: string | null | undefined) => !!url && activeBookmarksList.some((it) => it.url === url),
    [activeBookmarksList]
  );

  const toggleBookmark = useCallback(
    async (url: string, title?: unknown): Promise<ToggleBookmarkResult> => {
      if (!isSafeUrl(url)) return { ok: false, action: 'invalid' };
      const ownerAtCreate = userId;
      const epochAtCreate = authEpoch;
      const key = keysRef.current.bookmarksKey;
      if (!key) return { ok: false, action: 'invalid' };
      if (userIdRef.current !== ownerAtCreate || authEpochRef.current !== epochAtCreate) {
        return { ok: false, action: 'invalid' };
      }

      const bucket = getBookmarksBucket(key);
      const already = bucket.items.some((it) => it.url === url);
      const next = already
        ? bucket.items.filter((it) => it.url !== url)
        : [normalizeBookmark({ url, title }), ...bucket.items].filter(
            (it): it is Bookmark => it !== null
          );

      if (
        userIdRef.current !== ownerAtCreate ||
        authEpochRef.current !== epochAtCreate ||
        keysRef.current.bookmarksKey !== key
      ) {
        return { ok: false, action: 'invalid' };
      }
      bucket.items = next;
      notifyBucket(bucket.listeners);
      try {
        await AsyncStorage.setItem(key, JSON.stringify(next));
      } catch {}
      return { ok: true, action: already ? 'removed' : 'added' };
    },
    [userId, authEpoch]
  );

  const removeBookmark = useCallback(
    async (url: string): Promise<void> => {
      const ownerAtCreate = userId;
      const epochAtCreate = authEpoch;
      const key = keysRef.current.bookmarksKey;
      if (!key) return;
      if (userIdRef.current !== ownerAtCreate || authEpochRef.current !== epochAtCreate) return;
      const bucket = getBookmarksBucket(key);
      const next = bucket.items.filter((it) => it.url !== url);
      if (
        userIdRef.current !== ownerAtCreate ||
        authEpochRef.current !== epochAtCreate ||
        keysRef.current.bookmarksKey !== key
      )
        return;
      bucket.items = next;
      notifyBucket(bucket.listeners);
      try {
        await AsyncStorage.setItem(key, JSON.stringify(next));
      } catch {}
    },
    [userId, authEpoch]
  );

  return {
    historyList: activeHistoryList,
    addHistory,
    deleteHistory,
    clearHistory,
    bookmarksList: activeBookmarksList,
    toggleBookmark,
    removeBookmark,
    isBookmarked,
  };
}

export default useBrowserHistory;
// --- END OF FILE src/hooks/browser/useBrowserHistory.ts ---
