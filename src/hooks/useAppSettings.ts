// --- START OF FILE src/hooks/useAppSettings.ts ---
import { useCallback, useEffect, useMemo, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';

import type { AppSettings, SettingsKey, UseAppSettingsResult } from '../types/settings';

const STORAGE_KEY = '@app_settings';
const USER_STORAGE_KEY_PREFIX = '@app_settings_user_';
const VIBRATE_EXTRA_KEY = '@app_settings_notify_vibrate';

const ACCOUNT_SCOPED_KEYS: readonly SettingsKey[] = [
  'momentsVisibility',
  'allowFriendRequest',
  'allowSearch',
  'chatBackground',
];
const ACCOUNT_SCOPED_KEY_SET = new Set<SettingsKey>(ACCOUNT_SCOPED_KEYS);

export const DEFAULT_SETTINGS: AppSettings = {
  // —— 通知 ——
  notifyMessage: true,
  notifyPartner: true,
  notifySound: true,
  notifyVibrate: true,

  // —— 朋友权限 ——
  momentsVisibility: 'friends',
  allowFriendRequest: true,
  allowSearch: true,

  // —— 聊天设置 ——
  chatBackground: 'default',
  earpieceMode: false,
  messagePreview: true,
  enterToSend: false,

  // —— 自动下载 ——
  autoDownloadImage: true,
  autoDownloadVideo: false,
  autoDownloadFile: false,

  // —— 更多 ——
  careMode: false,
  language: 'zh',
};

const isSettingsKey = (key: unknown): key is SettingsKey =>
  (key as PropertyKey) in DEFAULT_SETTINGS;

// ── 全局共享内存 Store：任意页面修改设置，导航栈中所有已挂载页面同帧秒生效；账号级设置按 userId 严格隔离 ──
let sharedSettings: AppSettings = DEFAULT_SETTINGS;
let sharedLoaded = false;
let hydratePromise: Promise<void> | null = null;
let pendingSettingsOps: ((base: AppSettings) => AppSettings)[] = [];
let activeSettingsOwnerId: string | null = null;
let ownerSettingsEpoch = 0;
const settingsListeners = new Set<() => void>();

function notifyAll() {
  for (const fn of settingsListeners) {
    try {
      fn();
    } catch {}
  }
}

export function getAppSettingsSnapshot(): AppSettings {
  return sharedSettings;
}

function extractAccountScoped(s: AppSettings): Partial<AppSettings> {
  return {
    momentsVisibility: s.momentsVisibility,
    allowFriendRequest: s.allowFriendRequest,
    allowSearch: s.allowSearch,
    chatBackground: s.chatBackground,
  };
}

function extractDeviceScoped(s: AppSettings): Partial<AppSettings> {
  const out: Partial<AppSettings> = { ...s };
  for (const k of ACCOUNT_SCOPED_KEYS) {
    delete out[k];
  }
  return out;
}

function resetAccountScopedToDefaults(base: AppSettings): AppSettings {
  return {
    ...base,
    momentsVisibility: DEFAULT_SETTINGS.momentsVisibility,
    allowFriendRequest: DEFAULT_SETTINGS.allowFriendRequest,
    allowSearch: DEFAULT_SETTINGS.allowSearch,
    chatBackground: DEFAULT_SETTINGS.chatBackground,
  };
}

async function hydrateAccountScopedSettings(ownerId: string, epochSnapshot: number): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(`${USER_STORAGE_KEY_PREFIX}${ownerId}`);
    if (activeSettingsOwnerId !== ownerId || ownerSettingsEpoch !== epochSnapshot) return;
    let nextAccount = resetAccountScopedToDefaults(sharedSettings);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (parsed && typeof parsed === 'object') {
        const p = parsed as Partial<AppSettings>;
        nextAccount = {
          ...nextAccount,
          ...(p.momentsVisibility !== undefined ? { momentsVisibility: p.momentsVisibility } : {}),
          ...(p.allowFriendRequest !== undefined ? { allowFriendRequest: p.allowFriendRequest } : {}),
          ...(p.allowSearch !== undefined ? { allowSearch: p.allowSearch } : {}),
          ...(p.chatBackground !== undefined ? { chatBackground: p.chatBackground } : {}),
        };
      }
    }
    sharedSettings = nextAccount;
    notifyAll();
  } catch {}
}

/** 切号/登出时同步切换账号级设置归属（避免 A 的隐私范围或聊天背景串到 B；支持 forceBump 处理同账号重登） */
export function setAppSettingsOwner(userId: string | null, forceBump = false): void {
  const next = userId ?? null;
  if (next === activeSettingsOwnerId && !forceBump) return;
  activeSettingsOwnerId = next;
  ownerSettingsEpoch += 1;
  const epochSnap = ownerSettingsEpoch;
  if (!next) {
    sharedSettings = resetAccountScopedToDefaults(sharedSettings);
    notifyAll();
    return;
  }
  void hydrateAccountScopedSettings(next, epochSnap);
}

/** 供冷启动早期预热设备级应用设置（包含历史 `@app_settings_notify_vibrate` 兼容迁移） */
export function preloadAppSettingsBase(): Promise<void> {
  return ensureHydrated();
}

/** 供冷启动 Splash 退出前同步水合指定账号的账号级设置 */
export async function preloadAppSettingsForUser(userId: string | null | undefined): Promise<void> {
  await ensureHydrated();
  if (!userId) return;
  if (activeSettingsOwnerId !== userId) {
    activeSettingsOwnerId = userId;
    ownerSettingsEpoch += 1;
  }
  await hydrateAccountScopedSettings(userId, ownerSettingsEpoch);
}

function ensureHydrated(): Promise<void> {
  if (sharedLoaded) return Promise.resolve();
  if (hydratePromise) return hydratePromise;
  hydratePromise = (async () => {
    try {
      const ownerSnap = activeSettingsOwnerId;
      const [raw, userRaw, legacyVibrate] = await Promise.all([
        AsyncStorage.getItem(STORAGE_KEY),
        ownerSnap ? AsyncStorage.getItem(`${USER_STORAGE_KEY_PREFIX}${ownerSnap}`) : Promise.resolve(null),
        AsyncStorage.getItem(VIBRATE_EXTRA_KEY),
      ]);
      let base: AppSettings = DEFAULT_SETTINGS;
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          base = { ...DEFAULT_SETTINGS, ...(parsed as Partial<AppSettings>) };
          if (
            (parsed as Partial<AppSettings>).notifyVibrate === undefined &&
            legacyVibrate !== null
          ) {
            base = { ...base, notifyVibrate: legacyVibrate !== 'false' };
          }
        }
      } else if (legacyVibrate !== null) {
        base = { ...base, notifyVibrate: legacyVibrate !== 'false' };
      }
      if (ownerSnap && activeSettingsOwnerId === ownerSnap) {
        if (userRaw) {
          const parsedUser: unknown = JSON.parse(userRaw);
          if (parsedUser && typeof parsedUser === 'object') {
            base = { ...base, ...(parsedUser as Partial<AppSettings>) };
          }
        }
      }
      // 将水合完成前发生的乐观写入按顺序叠加到磁盘基线上，防止抹除旧设置
      const ops = pendingSettingsOps;
      pendingSettingsOps = [];
      let merged = base;
      for (const op of ops) {
        merged = op(merged);
      }
      sharedSettings = merged;
      if (ops.length > 0) {
        AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(extractDeviceScoped(sharedSettings))).catch(() => {});
        if (activeSettingsOwnerId) {
          AsyncStorage.setItem(
            `${USER_STORAGE_KEY_PREFIX}${activeSettingsOwnerId}`,
            JSON.stringify(extractAccountScoped(sharedSettings)),
          ).catch(() => {});
        }
      }
    } catch (e) {
      console.warn('⚠️ 读取应用设置失败，回退到默认值:', (e as Error)?.message ?? e);
      const ops = pendingSettingsOps;
      pendingSettingsOps = [];
      let merged = DEFAULT_SETTINGS;
      for (const op of ops) {
        merged = op(merged);
      }
      sharedSettings = merged;
    } finally {
      sharedLoaded = true;
      hydratePromise = null;
      notifyAll();
    }
  })();
  return hydratePromise;
}

export function useAppSettings(): UseAppSettingsResult {
  const [settings, setSettings] = useState<AppSettings>(() => sharedSettings);
  const [isLoading, setIsLoading] = useState(() => !sharedLoaded);

  useEffect(() => {
    const sync = () => {
      setSettings(sharedSettings);
      setIsLoading(!sharedLoaded);
    };
    settingsListeners.add(sync);
    void ensureHydrated().then(sync);
    return () => {
      settingsListeners.delete(sync);
    };
  }, []);

  const updateSetting = useCallback(<K extends SettingsKey>(key: K, value: AppSettings[K]) => {
    if (!isSettingsKey(key)) {
      console.warn(`⚠️ 未知设置项: ${key}，已忽略`);
      return;
    }
    const applyOp = (base: AppSettings): AppSettings =>
      base[key] === value ? base : { ...base, [key]: value };
    const next = applyOp(sharedSettings);
    if (next !== sharedSettings) {
      sharedSettings = next;
      notifyAll();
    }
    if (!sharedLoaded) {
      pendingSettingsOps.push(applyOp);
      void ensureHydrated();
      return;
    }
    if (ACCOUNT_SCOPED_KEY_SET.has(key) && activeSettingsOwnerId) {
      AsyncStorage.setItem(
        `${USER_STORAGE_KEY_PREFIX}${activeSettingsOwnerId}`,
        JSON.stringify(extractAccountScoped(sharedSettings)),
      ).catch((e: unknown) => {
        console.warn('⚠️ 保存账号设置失败:', (e as Error)?.message ?? e);
      });
    } else {
      AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(extractDeviceScoped(sharedSettings))).catch((e: unknown) => {
        console.warn('⚠️ 保存应用设置失败:', (e as Error)?.message ?? e);
      });
    }
  }, []);

  const resetSettings = useCallback(() => {
    const resetOp = (): AppSettings => ({ ...DEFAULT_SETTINGS });
    sharedSettings = { ...DEFAULT_SETTINGS };
    if (!sharedLoaded) {
      pendingSettingsOps = [resetOp];
      void ensureHydrated();
    } else {
      AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(extractDeviceScoped(DEFAULT_SETTINGS))).catch((e: unknown) => {
        console.warn('⚠️ 重置应用设置失败:', (e as Error)?.message ?? e);
      });
      if (activeSettingsOwnerId) {
        AsyncStorage.setItem(
          `${USER_STORAGE_KEY_PREFIX}${activeSettingsOwnerId}`,
          JSON.stringify(extractAccountScoped(DEFAULT_SETTINGS)),
        ).catch(() => {});
      }
    }
    notifyAll();
    AsyncStorage.removeItem(VIBRATE_EXTRA_KEY).catch(() => {});
  }, []);

  return useMemo(
    () => ({ settings, updateSetting, resetSettings, isLoading }),
    [settings, updateSetting, resetSettings, isLoading],
  );
}

export default useAppSettings;
// --- END OF FILE src/hooks/useAppSettings.ts ---
