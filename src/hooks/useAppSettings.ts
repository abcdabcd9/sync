// --- START OF FILE src/hooks/useAppSettings.ts ---
import { useCallback, useEffect, useMemo, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';

import type { AppSettings, SettingsKey, UseAppSettingsResult } from '../types/settings';

const STORAGE_KEY = '@app_settings';
const VIBRATE_EXTRA_KEY = '@app_settings_notify_vibrate';

export const DEFAULT_SETTINGS: AppSettings = {
  // —— 通知 ——
  notifyMessage: true,
  notifyPartner: true,
  notifySound: true,

  // —— 朋友权限 ——
  momentsVisibility: 'friends',
  allowFriendRequest: true,
  allowSearch: true,

  // —— 聊天设置 ——
  chatBackground: 'default',
  earpieceMode: false,
  messagePreview: true,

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

// ── 全局共享内存 Store：任意页面修改设置，导航栈中所有已挂载页面同帧秒生效 ──
let sharedSettings: AppSettings = DEFAULT_SETTINGS;
let sharedLoaded = false;
let hydratePromise: Promise<void> | null = null;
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

function ensureHydrated(): Promise<void> {
  if (sharedLoaded) return Promise.resolve();
  if (hydratePromise) return hydratePromise;
  hydratePromise = (async () => {
    try {
      const raw = await AsyncStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          sharedSettings = { ...DEFAULT_SETTINGS, ...(parsed as Partial<AppSettings>) };
        }
      }
    } catch (e) {
      console.warn('⚠️ 读取应用设置失败，回退到默认值:', (e as Error)?.message ?? e);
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
    if (sharedSettings[key] === value) return;
    sharedSettings = { ...sharedSettings, [key]: value };
    sharedLoaded = true;
    notifyAll();
    AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(sharedSettings)).catch((e: unknown) => {
      console.warn('⚠️ 保存应用设置失败:', (e as Error)?.message ?? e);
    });
  }, []);

  const resetSettings = useCallback(() => {
    sharedSettings = { ...DEFAULT_SETTINGS };
    sharedLoaded = true;
    notifyAll();
    AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(DEFAULT_SETTINGS)).catch((e: unknown) => {
      console.warn('⚠️ 重置应用设置失败:', (e as Error)?.message ?? e);
    });
    AsyncStorage.removeItem(VIBRATE_EXTRA_KEY).catch(() => {});
  }, []);

  return useMemo(
    () => ({ settings, updateSetting, resetSettings, isLoading }),
    [settings, updateSetting, resetSettings, isLoading],
  );
}

export default useAppSettings;
// --- END OF FILE src/hooks/useAppSettings.ts ---
