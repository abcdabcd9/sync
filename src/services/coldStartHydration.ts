// --- START OF FILE src/services/coldStartHydration.ts ---
import AsyncStorage from '@react-native-async-storage/async-storage';
import { preloadAvatarDiskCache } from './avatarDiskCache';
import { preloadMediaCacheIndex } from './mediaCache';
import { preloadSignedUrlCache } from '../hooks/chat/useSignedMediaUrl';
import { preloadProfileCache } from '../hooks/profile/useProfileCache';
import { prefetchChatPrefs } from '../hooks/chat/useChatPrefs';
import { prefetchChatFavorites } from '../hooks/chat/useChatFavorites';
import { getCachedChatListSync, prefetchChatList } from '../hooks/chat/useChatList';
import { preheatTopChatConversations } from '../hooks/chat/useChatMessages';
import { preloadHealthV2Cache } from '../hooks/health/useHealthV2Store';
import { preloadWatchHistory } from '../hooks/browser/useWatchHistory';
import { preloadWebPosterCache } from './cinema/webPosterResolver';

export type PrimaryTabName = 'index' | 'cinema-home' | 'chat' | 'profile';

const VALID_PRIMARY_TABS = new Set<PrimaryTabName>(['index', 'cinema-home', 'chat', 'profile']);
const LAST_TAB_STORAGE_PREFIX = '@sync_last_active_tab_v1_';
const HOME_PARTNER_CARD_PREFIX = '@home_partner_card_v2_';

export interface HomePartnerCardSnapshot {
  partnerId: string | null;
  partnerName: string | null;
  partnerAvatarUrl: string | null;
  updatedAt: number;
}

const lastTabMemoryMap = new Map<string, PrimaryTabName>();
const homePartnerCardMemoryMap = new Map<string, HomePartnerCardSnapshot>();
const hydratedUsers = new Set<string>();
const inflightUserHydrations = new Map<string, Promise<void>>();
let baseHydrationPromise: Promise<void> | null = null;

type UserHydratorFn = (uid: string) => Promise<unknown>;
const extraUserHydrators = new Map<string, UserHydratorFn>();

/** 注册业务模块的用户级冷启动预加载器（在原生 Splash 退出前一次性并行执行） */
export function registerColdStartUserHydrator(key: string, fn: UserHydratorFn): void {
  extraUserHydrators.set(key, fn);
}

export function getLastActiveTabSync(uid: string | null | undefined): PrimaryTabName {
  if (!uid) return 'index';
  return lastTabMemoryMap.get(uid) ?? 'index';
}

export function setLastActiveTab(uid: string | null | undefined, tab: string): void {
  if (!uid) return;
  if (!VALID_PRIMARY_TABS.has(tab as PrimaryTabName)) return;
  const typed = tab as PrimaryTabName;
  if (lastTabMemoryMap.get(uid) === typed) return;
  lastTabMemoryMap.set(uid, typed);
  void AsyncStorage.setItem(`${LAST_TAB_STORAGE_PREFIX}${uid}`, typed).catch(() => {});
}

export async function preloadLastActiveTab(uid: string): Promise<PrimaryTabName> {
  try {
    const saved = await AsyncStorage.getItem(`${LAST_TAB_STORAGE_PREFIX}${uid}`);
    if (saved && VALID_PRIMARY_TABS.has(saved as PrimaryTabName)) {
      const typed = saved as PrimaryTabName;
      lastTabMemoryMap.set(uid, typed);
      return typed;
    }
  } catch {}
  return lastTabMemoryMap.get(uid) ?? 'index';
}

export function getHomePartnerCardSync(
  uid: string | null | undefined,
): HomePartnerCardSnapshot | null {
  if (!uid) return null;
  return homePartnerCardMemoryMap.get(uid) ?? null;
}

export function setHomePartnerCardSync(
  uid: string | null | undefined,
  snapshot: HomePartnerCardSnapshot | null,
): void {
  if (!uid) return;
  if (!snapshot) {
    homePartnerCardMemoryMap.delete(uid);
    void AsyncStorage.removeItem(`${HOME_PARTNER_CARD_PREFIX}${uid}`).catch(() => {});
    return;
  }
  const prev = homePartnerCardMemoryMap.get(uid);
  if (
    prev &&
    prev.partnerId === snapshot.partnerId &&
    prev.partnerName === snapshot.partnerName &&
    prev.partnerAvatarUrl === snapshot.partnerAvatarUrl
  ) {
    return;
  }
  homePartnerCardMemoryMap.set(uid, snapshot);
  void AsyncStorage.setItem(`${HOME_PARTNER_CARD_PREFIX}${uid}`, JSON.stringify(snapshot)).catch(() => {});
}

export async function preloadHomePartnerCard(uid: string): Promise<HomePartnerCardSnapshot | null> {
  if (homePartnerCardMemoryMap.has(uid)) {
    return homePartnerCardMemoryMap.get(uid) ?? null;
  }
  try {
    const raw = await AsyncStorage.getItem(`${HOME_PARTNER_CARD_PREFIX}${uid}`);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<HomePartnerCardSnapshot> | null;
      if (parsed && typeof parsed === 'object') {
        const snapshot: HomePartnerCardSnapshot = {
          partnerId: typeof parsed.partnerId === 'string' && parsed.partnerId ? parsed.partnerId : null,
          partnerName: typeof parsed.partnerName === 'string' && parsed.partnerName ? parsed.partnerName : null,
          partnerAvatarUrl:
            typeof parsed.partnerAvatarUrl === 'string' && parsed.partnerAvatarUrl
              ? parsed.partnerAvatarUrl
              : null,
          updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
        };
        homePartnerCardMemoryMap.set(uid, snapshot);
        return snapshot;
      }
    }
  } catch {}
  return null;
}

/** 启动早期（尚未确定 userId 前）立刻并行加载全局磁盘索引 */
export function hydrateColdStartBase(): Promise<void> {
  if (baseHydrationPromise) return baseHydrationPromise;
  baseHydrationPromise = Promise.allSettled([
    preloadAvatarDiskCache(),
    preloadMediaCacheIndex(),
    preloadWebPosterCache(),
  ]).then(() => undefined);
  return baseHydrationPromise;
}

export function isColdStartHydratedForUser(uid: string | null | undefined): boolean {
  if (!uid) return true;
  return hydratedUsers.has(uid);
}

/**
 * 统一用户级冷启动水合（在原生 Splash 退出前一次性并行跑完，单次耗时通常 20~60ms）：
 * 将头像磁盘索引、媒体索引、R2 预签名缓存、个人资料、首页搭子快照、上次停留 Tab、
 * 聊天偏好/会话列表/收藏、健康 V2、朋友圈、影院历史、账号保险箱状态全部预热到内存，
 * 确保任意页面第 0 帧直接呈现上次退出时的完整画面，零闪烁、零骨架屏、零二次刷新。
 */
export function hydrateColdStartForUser(uid: string | null | undefined): Promise<void> {
  if (!uid) return hydrateColdStartBase();
  if (hydratedUsers.has(uid)) return Promise.resolve();
  const existing = inflightUserHydrations.get(uid);
  if (existing) return existing;

  const task = (async () => {
    const tasks: Promise<unknown>[] = [
      hydrateColdStartBase(),
      preloadSignedUrlCache(uid),
      preloadProfileCache(uid),
      preloadHomePartnerCard(uid),
      preloadLastActiveTab(uid),
      prefetchChatPrefs(uid),
      prefetchChatFavorites(uid),
      prefetchChatList(uid).then(() => {
        const snap = getCachedChatListSync(uid);
        if (!snap?.friends?.length) return;
        const times = snap.lastMsgTimes ?? {};
        const sortedIds = [...snap.friends]
          .sort((a, b) => (times[b.id] || 0) - (times[a.id] || 0))
          .map((f) => f.id);
        return preheatTopChatConversations(uid, sortedIds);
      }),
      preloadHealthV2Cache(uid),
      preloadWatchHistory(uid),
    ];
    for (const fn of extraUserHydrators.values()) {
      tasks.push(
        Promise.resolve()
          .then(() => fn(uid))
          .catch(() => undefined),
      );
    }
    await Promise.allSettled(tasks);
    hydratedUsers.add(uid);
  })().finally(() => {
    if (inflightUserHydrations.get(uid) === task) {
      inflightUserHydrations.delete(uid);
    }
  });

  inflightUserHydrations.set(uid, task);
  return task;
}
// --- END OF FILE src/services/coldStartHydration.ts ---
