import { useCallback, useEffect, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useFocusEffect } from 'expo-router';

export type HealthCategoryKey =
  | 'water'
  | 'diet'
  | 'activity'
  | 'sleep'
  | 'body'
  | 'mental'
  | 'habits'
  | 'medication'
  | 'cycle';

export interface HealthLogEntry {
  id: string;
  label: string;
  time: string;
  valueText: string;
}

export interface HabitItem {
  id: string;
  title: string;
  done: boolean;
  frequency?: string;
  targetCount?: number;
  enabled?: boolean;
  reminderEnabled?: boolean;
  reminderTime?: string;
}

export interface MedPlanItem {
  id: string;
  name: string;
  time: string;
  taken: boolean;
  enabled?: boolean;
  status?: 'pending' | 'taken' | 'skipped';
  note?: string;
}

export interface SharedGoalItem {
  id: string;
  title: string;
  type: '饮水' | '活动' | '睡眠' | '饮食' | '习惯';
  myTargetText: string;
  partnerTargetText: string;
  sharedReminder: boolean;
  status: 'active' | 'pending';
  myPct: number;
  partnerPct: number;
}

export interface DietNutritionGoals {
  calories: string;
  protein: string;
  carbs: string;
  fat: string;
}

export interface HealthV2StoreData {
  // 上次活跃本地日期（YYYY-MM-DD），用于跨日自动归零每日计数与打卡态
  lastActiveDate?: string;
  // 活动
  steps: number;
  stepGoal: number;
  distanceKm: number;
  distanceGoalKm: number;
  activeMinutes: number;
  activeMinutesGoal: number;
  activityLogs: HealthLogEntry[];
  // 睡眠
  sleepHours: number;
  sleepMinutes: number;
  sleepGoalHours: number;
  bedTime: string;
  wakeTime: string;
  sleepLogs: HealthLogEntry[];
  // 饮水近期流水（总饮水量以 useHealthData.waterAmount 为唯一事实来源）
  waterLogs: HealthLogEntry[];
  // 饮食近期打卡时间流水与饮食目标
  dietLogTimes: Record<string, string>;
  dietMealsEnabled: Record<'早餐' | '午餐' | '晚餐', boolean>;
  dietNutritionGoals: DietNutritionGoals;
  // 身体测量
  weightKg: string;
  heightCm: string;
  bodyLogs: HealthLogEntry[];
  // 心理健康
  mood: string;
  moodNote: string;
  moodLogs: HealthLogEntry[];
  // 生活习惯
  habits: HabitItem[];
  // 用药管理
  medsEnabled: boolean;
  medPlans: MedPlanItem[];
  medLogs: HealthLogEntry[];
  // 经期管理
  cycleEnabled: boolean;
  cycleStartLabel: string;
  cycleDaysLogged: number;
  cycleDaysInMonth: number[];
  cycleStatus: string;
  cycleSymptoms: string[];
  cycleLogs: HealthLogEntry[];
  // 共同目标（Figma 203:1328 / 203:1368）
  sharedGoals: SharedGoalItem[];
}

export const DEFAULT_HEALTH_V2_STORE: HealthV2StoreData = {
  steps: 0,
  stepGoal: 10000,
  distanceKm: 0,
  distanceGoalKm: 5.0,
  activeMinutes: 0,
  activeMinutesGoal: 50,
  activityLogs: [],
  sleepHours: 0,
  sleepMinutes: 0,
  sleepGoalHours: 8,
  bedTime: '--:--',
  wakeTime: '--:--',
  sleepLogs: [],
  waterLogs: [],
  dietLogTimes: {},
  dietMealsEnabled: { 早餐: true, 午餐: true, 晚餐: true },
  dietNutritionGoals: { calories: '', protein: '', carbs: '', fat: '' },
  weightKg: '',
  heightCm: '',
  bodyLogs: [],
  mood: '',
  moodNote: '',
  moodLogs: [],
  habits: [
    { id: 'h1', title: '早起喝温水', done: false, frequency: '每天', targetCount: 1, enabled: true, reminderEnabled: true, reminderTime: '08:00' },
    { id: 'h2', title: '每日散步', done: false, frequency: '每天', targetCount: 1, enabled: true, reminderEnabled: false, reminderTime: '18:30' },
    { id: 'h3', title: '阅读 20 分钟', done: false, frequency: '每天', targetCount: 1, enabled: true, reminderEnabled: true, reminderTime: '20:00' },
    { id: 'h4', title: '午间拉伸', done: false, frequency: '每天', targetCount: 1, enabled: true, reminderEnabled: false, reminderTime: '13:00' },
    { id: 'h5', title: '睡前整理', done: false, frequency: '每天', targetCount: 1, enabled: true, reminderEnabled: false, reminderTime: '22:00' },
  ],
  medsEnabled: false,
  medPlans: [
    { id: 'm1', name: '维生素 D', time: '08:00', taken: false, enabled: true, status: 'pending' },
    { id: 'm2', name: '日常益生菌', time: '20:00', taken: false, enabled: true, status: 'pending' },
  ],
  medLogs: [],
  cycleEnabled: false,
  cycleStartLabel: '未记录',
  cycleDaysLogged: 0,
  cycleDaysInMonth: [],
  cycleStatus: '未记录',
  cycleSymptoms: [],
  cycleLogs: [],
  sharedGoals: [],
};

export function formatNowClock(): string {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  return `今天 ${hh}:${mm}`;
}

export function getLocalDateKey(now: Date = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function rolloverIfNewDay(data: HealthV2StoreData, todayKey: string): { data: HealthV2StoreData; rolled: boolean } {
  if (!data.lastActiveDate || data.lastActiveDate === todayKey) {
    if (data.lastActiveDate === todayKey) return { data, rolled: false };
    return { data: { ...data, lastActiveDate: todayKey }, rolled: true };
  }
  return {
    rolled: true,
    data: {
      ...data,
      lastActiveDate: todayKey,
      steps: 0,
      distanceKm: 0,
      activeMinutes: 0,
      sleepHours: 0,
      sleepMinutes: 0,
      bedTime: '--:--',
      wakeTime: '--:--',
      mood: '',
      moodNote: '',
      habits: data.habits.map((h) => ({ ...h, done: false })),
      medPlans: data.medPlans.map((m) => ({ ...m, taken: false, status: 'pending' as const })),
    },
  };
}

function hydrateHealthV2(parsed: Partial<HealthV2StoreData>): HealthV2StoreData {
  return {
    ...DEFAULT_HEALTH_V2_STORE,
    ...parsed,
    dietMealsEnabled: {
      ...DEFAULT_HEALTH_V2_STORE.dietMealsEnabled,
      ...(parsed.dietMealsEnabled || {}),
    },
    dietNutritionGoals: {
      ...DEFAULT_HEALTH_V2_STORE.dietNutritionGoals,
      ...(parsed.dietNutritionGoals || {}),
    },
    habits: Array.isArray(parsed.habits)
      ? parsed.habits.map((h) => ({
          frequency: '每天',
          targetCount: 1,
          enabled: true,
          reminderEnabled: false,
          reminderTime: '20:00',
          ...h,
        }))
      : DEFAULT_HEALTH_V2_STORE.habits,
    medPlans: Array.isArray(parsed.medPlans)
      ? parsed.medPlans.map((m) => ({
          enabled: true,
          status: m.taken ? 'taken' : 'pending',
          ...m,
        }))
      : DEFAULT_HEALTH_V2_STORE.medPlans,
    sharedGoals: Array.isArray(parsed.sharedGoals) ? parsed.sharedGoals : [],
  };
}

export function useHealthV2Store(userId: string | null | undefined) {
  const storageKey = `@health_v2_store_${userId || 'guest'}`;
  const [scopedState, setScopedState] = useState<{ key: string; data: HealthV2StoreData }>({
    key: storageKey,
    data: DEFAULT_HEALTH_V2_STORE,
  });

  const loadForKey = useCallback(async (targetKey: string): Promise<HealthV2StoreData> => {
    const todayKey = getLocalDateKey();
    try {
      const raw = await AsyncStorage.getItem(targetKey);
      if (!raw) {
        return { ...DEFAULT_HEALTH_V2_STORE, lastActiveDate: todayKey };
      }
      const hydrated = hydrateHealthV2(JSON.parse(raw) as Partial<HealthV2StoreData>);
      const { data: resolved, rolled } = rolloverIfNewDay(hydrated, todayKey);
      if (rolled) {
        AsyncStorage.setItem(targetKey, JSON.stringify(resolved)).catch(() => {});
      }
      return resolved;
    } catch {
      return { ...DEFAULT_HEALTH_V2_STORE, lastActiveDate: todayKey };
    }
  }, []);

  const reload = useCallback(async () => {
    const targetKey = storageKey;
    const next = await loadForKey(targetKey);
    setScopedState((prev) => (prev.key === targetKey ? { key: targetKey, data: next } : prev));
  }, [storageKey, loadForKey]);

  useEffect(() => {
    let cancelled = false;
    const targetKey = storageKey;
    (async () => {
      const next = await loadForKey(targetKey);
      if (!cancelled) {
        setScopedState({ key: targetKey, data: next });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [storageKey, loadForKey]);

  useFocusEffect(
    useCallback(() => {
      let cancelled = false;
      const targetKey = storageKey;
      (async () => {
        const next = await loadForKey(targetKey);
        if (!cancelled) {
          setScopedState({ key: targetKey, data: next });
        }
      })();
      return () => {
        cancelled = true;
      };
    }, [storageKey, loadForKey]),
  );

  const updateData = useCallback(
    (updater: (prev: HealthV2StoreData) => HealthV2StoreData) => {
      const todayKey = getLocalDateKey();
      setScopedState((prev) => {
        const base = prev.key === storageKey ? prev.data : DEFAULT_HEALTH_V2_STORE;
        const next: HealthV2StoreData = { ...updater(base), lastActiveDate: todayKey };
        AsyncStorage.setItem(storageKey, JSON.stringify(next)).catch(() => {});
        return { key: storageKey, data: next };
      });
    },
    [storageKey],
  );

  // 🛡️ 跨账号首帧隔离：userId 切换瞬间立即遮蔽上一账号数据，不等异步加载完成
  const data = scopedState.key === storageKey ? scopedState.data : DEFAULT_HEALTH_V2_STORE;

  return { data, updateData, reload };
}
