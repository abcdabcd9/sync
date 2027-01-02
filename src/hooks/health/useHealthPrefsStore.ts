// --- START OF FILE src/hooks/health/useHealthPrefsStore.ts ---
import { useCallback, useEffect, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * 统一健康中心 V2 偏好与搭子共享开关 Store（`@health_v2_prefs_${uid}`）
 *
 * 解决此前 `health/index.tsx`、`bind_partner.tsx`、`settings/health.tsx` 各自异步读盘
 * 且默认共享权限冲突（true vs false）导致第 0 帧闪烁的问题：
 *   - 全局唯一默认值：健康共享权限全部默认为 `false`（严格遵守“健康数据默认不共享”）；
 *   - 模块级同步内存镜像 + `preloadHealthPrefs(uid)` 纳入冷启动水合，第 0 帧零闪烁；
 *   - 任意页面修改立即广播所有已挂载消费方。
 */

export interface HealthSharingPerms {
  water: boolean;
  diet: boolean;
  activity: boolean;
  sleep: boolean;
  body: boolean;
  mood: boolean;
  habits: boolean;
  meds: boolean;
  cycle: boolean;
}

export interface HealthSummaryCardsPrefs {
  water: boolean;
  diet: boolean;
  activity: boolean;
  sleep: boolean;
  body: boolean;
  mood: boolean;
  habits: boolean;
  meds: boolean;
  cycle: boolean;
}

export interface HealthV2Prefs {
  summaryCards: HealthSummaryCardsPrefs;
  sharingPerms: HealthSharingPerms;
  waterReminder: boolean;
  mealReminder: boolean;
  medReminder: boolean;
  sleepReminder: boolean;
  habitReminder: boolean;
  autoDayReset: boolean;
  showCycleCard: boolean;
  showMedsCard: boolean;
  [extra: string]: unknown;
}

export const DEFAULT_HEALTH_SHARING_PERMS: HealthSharingPerms = {
  water: false,
  diet: false,
  activity: false,
  sleep: false,
  body: false,
  mood: false,
  habits: false,
  meds: false,
  cycle: false,
};

export const DEFAULT_HEALTH_SUMMARY_CARDS: HealthSummaryCardsPrefs = {
  water: true,
  diet: true,
  activity: true,
  sleep: true,
  body: true,
  mood: true,
  habits: true,
  meds: true,
  cycle: true,
};

export const DEFAULT_HEALTH_V2_PREFS: HealthV2Prefs = {
  summaryCards: { ...DEFAULT_HEALTH_SUMMARY_CARDS },
  sharingPerms: { ...DEFAULT_HEALTH_SHARING_PERMS },
  waterReminder: true,
  mealReminder: true,
  medReminder: true,
  sleepReminder: false,
  habitReminder: true,
  autoDayReset: true,
  showCycleCard: true,
  showMedsCard: true,
};

const STORAGE_PREFIX = '@health_v2_prefs_';

const prefsMemoryMap = new Map<string, HealthV2Prefs>();
const prefsListeners = new Map<string, Set<() => void>>();
const inflightLoads = new Map<string, Promise<HealthV2Prefs>>();

function storageKey(uid: string): string {
  return `${STORAGE_PREFIX}${uid}`;
}

function normalizePrefs(raw: unknown): HealthV2Prefs {
  if (!raw || typeof raw !== 'object') {
    return {
      ...DEFAULT_HEALTH_V2_PREFS,
      summaryCards: { ...DEFAULT_HEALTH_SUMMARY_CARDS },
      sharingPerms: { ...DEFAULT_HEALTH_SHARING_PERMS },
    };
  }
  const obj = raw as Record<string, unknown>;
  const rawSummary =
    obj.summaryCards && typeof obj.summaryCards === 'object'
      ? (obj.summaryCards as Partial<HealthSummaryCardsPrefs>)
      : {};
  const rawSharing =
    obj.sharingPerms && typeof obj.sharingPerms === 'object'
      ? (obj.sharingPerms as Partial<HealthSharingPerms>)
      : {};
  return {
    ...DEFAULT_HEALTH_V2_PREFS,
    ...obj,
    summaryCards: { ...DEFAULT_HEALTH_SUMMARY_CARDS, ...rawSummary },
    sharingPerms: { ...DEFAULT_HEALTH_SHARING_PERMS, ...rawSharing },
  };
}

function notifyUid(uid: string): void {
  const subs = prefsListeners.get(uid);
  if (!subs) return;
  for (const fn of subs) {
    try {
      fn();
    } catch {}
  }
}

export function getHealthPrefsSync(uid: string | null | undefined): HealthV2Prefs {
  if (!uid) return DEFAULT_HEALTH_V2_PREFS;
  return prefsMemoryMap.get(uid) ?? DEFAULT_HEALTH_V2_PREFS;
}

export function hasHealthPrefsCached(uid: string | null | undefined): boolean {
  if (!uid) return false;
  return prefsMemoryMap.has(uid);
}

export async function preloadHealthPrefs(uid: string | null | undefined): Promise<HealthV2Prefs> {
  if (!uid) return DEFAULT_HEALTH_V2_PREFS;
  if (prefsMemoryMap.has(uid)) return prefsMemoryMap.get(uid)!;
  const inflight = inflightLoads.get(uid);
  if (inflight) return inflight;
  let task: Promise<HealthV2Prefs> | null = null;
  task = (async () => {
    try {
      const raw = await AsyncStorage.getItem(storageKey(uid));
      const parsed = raw ? normalizePrefs(JSON.parse(raw)) : normalizePrefs(null);
      if (!prefsMemoryMap.has(uid)) {
        prefsMemoryMap.set(uid, parsed);
        notifyUid(uid);
      }
      return prefsMemoryMap.get(uid)!;
    } catch {
      const fallback = normalizePrefs(null);
      if (!prefsMemoryMap.has(uid)) {
        prefsMemoryMap.set(uid, fallback);
      }
      return prefsMemoryMap.get(uid)!;
    } finally {
      if (inflightLoads.get(uid) === task) {
        inflightLoads.delete(uid);
      }
    }
  })();
  inflightLoads.set(uid, task);
  return task;
}

export function setHealthPrefsSync(
  uid: string | null | undefined,
  updater: Partial<HealthV2Prefs> | ((prev: HealthV2Prefs) => HealthV2Prefs),
): HealthV2Prefs {
  if (!uid) return DEFAULT_HEALTH_V2_PREFS;
  const prev = getHealthPrefsSync(uid);
  const next =
    typeof updater === 'function'
      ? normalizePrefs(updater(prev))
      : normalizePrefs({
          ...prev,
          ...updater,
          summaryCards: updater.summaryCards
            ? { ...prev.summaryCards, ...updater.summaryCards }
            : prev.summaryCards,
          sharingPerms: updater.sharingPerms
            ? { ...prev.sharingPerms, ...updater.sharingPerms }
            : prev.sharingPerms,
        });
  prefsMemoryMap.set(uid, next);
  notifyUid(uid);
  void AsyncStorage.setItem(storageKey(uid), JSON.stringify(next)).catch(() => {});
  return next;
}

export function clearHealthPrefsMemory(uid: string | null | undefined): void {
  if (!uid) return;
  prefsMemoryMap.delete(uid);
  inflightLoads.delete(uid);
  notifyUid(uid);
}

export function useHealthPrefsStore(uid: string | null | undefined): {
  prefs: HealthV2Prefs;
  loaded: boolean;
  updatePrefs: (updater: Partial<HealthV2Prefs> | ((prev: HealthV2Prefs) => HealthV2Prefs)) => HealthV2Prefs;
} {
  const [, setTick] = useState(0);

  useEffect(() => {
    if (!uid) return;
    let subs = prefsListeners.get(uid);
    if (!subs) {
      subs = new Set();
      prefsListeners.set(uid, subs);
    }
    const onUpdate = () => setTick((t) => t + 1);
    subs.add(onUpdate);
    if (!prefsMemoryMap.has(uid)) {
      void preloadHealthPrefs(uid);
    }
    return () => {
      const cur = prefsListeners.get(uid);
      if (!cur) return;
      cur.delete(onUpdate);
      if (cur.size === 0) prefsListeners.delete(uid);
    };
  }, [uid]);

  const updatePrefs = useCallback(
    (updater: Partial<HealthV2Prefs> | ((prev: HealthV2Prefs) => HealthV2Prefs)) =>
      setHealthPrefsSync(uid, updater),
    [uid],
  );

  return {
    prefs: getHealthPrefsSync(uid),
    loaded: !uid || hasHealthPrefsCached(uid),
    updatePrefs,
  };
}
// --- END OF FILE src/hooks/health/useHealthPrefsStore.ts ---
