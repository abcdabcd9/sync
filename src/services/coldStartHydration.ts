// --- START OF FILE src/services/coldStartHydration.ts ---
import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Notifications from 'expo-notifications';
import { preloadAvatarDiskCache, preloadLocalProfileMedia } from './avatarDiskCache';
import { preloadMediaCacheIndex } from './mediaCache';
import { preloadSignedUrlCache } from '../hooks/chat/useSignedMediaUrl';
import { getCachedProfileSync, preloadProfileCache } from '../hooks/profile/useProfileCache';
import { prefetchChatPrefs } from '../hooks/chat/useChatPrefs';
import { prefetchChatFavorites } from '../hooks/chat/useChatFavorites';
import { getCachedChatListSync, prefetchChatList } from '../hooks/chat/useChatList';
import { preheatTopChatConversations } from '../hooks/chat/useChatMessages';
import { preloadHealthV2Cache } from '../hooks/health/useHealthV2Store';
import { preloadHealthStorage } from '../hooks/health/useHealthStorage';
import { preloadPartnerHealthCache } from '../hooks/health/useHealthCloud';
import { preloadHealthPrefs } from '../hooks/health/useHealthPrefsStore';
import { preloadWatchHistory } from '../hooks/browser/useWatchHistory';
import { preloadBrowserHistory } from '../hooks/browser/useBrowserHistory';
import { preloadSkipIntroOutro } from '../hooks/browser/useSkipIntroOutro';
import { preloadBrowserLastUrl } from '../context/BrowserSessionContext';
import { preloadWebPosterCache } from './cinema/webPosterResolver';
import { loadOfflineDownloads } from './cinema/offlineDownloadManager';
import { preloadOutboxForUser } from './offlineOutbox';
import { preloadAppSettingsBase, preloadAppSettingsForUser } from '../hooks/useAppSettings';
import { readKnownAccounts } from '../hooks/useAccountSwitcher';
import { preloadAccountVaultPresence } from './accountSessionVault';
import { preloadVoiceTranscriptsCache } from './voiceTranscribe';
import { formatDateStr } from '../hooks/health/dateUtils';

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
let cachedNotificationPermStatus: string | null = null;
let initialTabSettled = false;
const initialTabListeners = new Set<() => void>();

export function isInitialTabSettled(): boolean {
  return initialTabSettled;
}

export function markInitialTabSettled(): void {
  if (initialTabSettled) return;
  initialTabSettled = true;
  for (const fn of initialTabListeners) {
    try {
      fn();
    } catch {}
  }
  initialTabListeners.clear();
}

export function subscribeInitialTabSettled(listener: () => void): () => void {
  if (initialTabSettled) return () => {};
  initialTabListeners.add(listener);
  return () => {
    initialTabListeners.delete(listener);
  };
}

export function getCachedNotificationPermissionSync(): string | null {
  return cachedNotificationPermStatus;
}

export function setCachedNotificationPermissionSync(status: string): void {
  cachedNotificationPermStatus = status;
}

/** 登出 / 清除缓存 / 注销账号时失效指定用户的冷启动水合标记与内存快照，确保下次重登重新读盘 */
export function clearColdStartHydrationForUser(uid: string | null | undefined): void {
  if (!uid) return;
  hydratedUsers.delete(uid);
  inflightUserHydrations.delete(uid);
  homePartnerCardMemoryMap.delete(uid);
}

export function forgetLastActiveTabMemory(uid: string | null | undefined): void {
  if (!uid) return;
  lastTabMemoryMap.delete(uid);
}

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

/** 启动早期（尚未确定 userId 前）立刻并行加载全局磁盘索引、设备设置、账号档案、保险箱免密态与系统通知权限 */
export function hydrateColdStartBase(): Promise<void> {
  if (baseHydrationPromise) return baseHydrationPromise;
  baseHydrationPromise = Promise.allSettled([
    preloadAvatarDiskCache(),
    preloadMediaCacheIndex(),
    preloadWebPosterCache(),
    preloadAppSettingsBase(),
    readKnownAccounts().then((accounts) =>
      preloadAccountVaultPresence(accounts.map((a) => a.id)),
    ),
    Notifications.getPermissionsAsync()
      .then((res) => {
        if (res?.status) cachedNotificationPermStatus = res.status;
      })
      .catch(() => {}),
  ]).then(() => undefined);
  return baseHydrationPromise;
}

export function isColdStartHydratedForUser(uid: string | null | undefined): boolean {
  if (!uid) return true;
  return hydratedUsers.has(uid);
}

/**
 * 统一用户级冷启动水合（在原生 Splash 退出前一次性并行跑完）：
 * 将离线发件箱、应用设置、头像与封面本地路径、媒体索引、R2 预签名缓存、个人资料、
 * 首页搭子快照、上次停留 Tab、聊天偏好/会话列表/最近 3 聊天室消息与语音转文字/收藏、
 * 健康偏好/基础存储/健康 V2/搭子健康缓存、浏览器书签历史/上次网址/跳过片头片尾、
 * 观影历史与离线视频列表、以及动态/私密空间等全部预热到内存，确保第 0 帧零闪烁。
 */
export function hydrateColdStartForUser(uid: string | null | undefined): Promise<void> {
  if (!uid) return hydrateColdStartBase();
  if (hydratedUsers.has(uid)) return Promise.resolve();
  const existing = inflightUserHydrations.get(uid);
  if (existing) return existing;

  const todayStr = formatDateStr(new Date());

  const task = (async () => {
    const tasks: Promise<unknown>[] = [
      hydrateColdStartBase(),
      preloadOutboxForUser(uid),
      preloadAppSettingsForUser(uid),
      preloadLocalProfileMedia(uid),
      preloadSignedUrlCache(uid),
      preloadProfileCache(uid).then((prof) => {
        const pId = prof?.bound_partner_id || getCachedProfileSync(uid)?.bound_partner_id || null;
        return preloadPartnerHealthCache(uid, pId, todayStr);
      }),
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
        return Promise.allSettled([
          preheatTopChatConversations(uid, sortedIds),
          ...sortedIds.slice(0, 3).map((peerId) => preloadVoiceTranscriptsCache(uid, peerId)),
        ]);
      }),
      preloadHealthPrefs(uid),
      preloadHealthStorage(uid, todayStr),
      preloadHealthV2Cache(uid),
      preloadWatchHistory(uid),
      preloadBrowserHistory(uid),
      preloadBrowserLastUrl(uid),
      preloadSkipIntroOutro(uid),
      loadOfflineDownloads(uid),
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
