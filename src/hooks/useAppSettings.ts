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

// ── 全局共享内存 Store：任意页面修改设置，导航栈中所有已挂载页面同帧秒生效；支持冷启动水合前写入防抹除 ──
let sharedSettings: AppSettings = DEFAULT_SETTINGS;
let sharedLoaded = false;
let hydratePromise: Promise<void> | null = null;
let pendingSettingsOps: ((base: AppSettings) => AppSettings)[] = [];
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
      let base: AppSettings = DEFAULT_SETTINGS;
      if (raw) {
        const parsed: unknown = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          base = { ...DEFAULT_SETTINGS, ...(parsed as Partial<AppSettings>) };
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
        AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(sharedSettings)).catch(() => {});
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
    AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(sharedSettings)).catch((e: unknown) => {
      console.warn('⚠️ 保存应用设置失败:', (e as Error)?.message ?? e);
    });
  }, []);

  const resetSettings = useCallback(() => {
    const resetOp = (): AppSettings => ({ ...DEFAULT_SETTINGS });
    sharedSettings = { ...DEFAULT_SETTINGS };
    if (!sharedLoaded) {
      pendingSettingsOps = [resetOp];
      void ensureHydrated();
    } else {
      AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(DEFAULT_SETTINGS)).catch((e: unknown) => {
        console.warn('⚠️ 重置应用设置失败:', (e as Error)?.message ?? e);
      });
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
