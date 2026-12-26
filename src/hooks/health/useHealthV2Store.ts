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
}

export interface MedPlanItem {
  id: string;
  name: string;
  time: string;
  taken: boolean;
}

export interface HealthV2StoreData {
  // 活动
  steps: number;
  stepGoal: number;
  distanceKm: number;
  activeMinutes: number;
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
  // 饮食近期打卡时间流水（三餐状态以 useHealthData.mealsStatus 为唯一事实来源）
  dietLogTimes: Record<string, string>;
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
}

export const DEFAULT_HEALTH_V2_STORE: HealthV2StoreData = {
  steps: 0,
  stepGoal: 10000,
  distanceKm: 0,
  activeMinutes: 0,
  activityLogs: [],
  sleepHours: 0,
  sleepMinutes: 0,
  sleepGoalHours: 8,
  bedTime: '--:--',
  wakeTime: '--:--',
  sleepLogs: [],
  waterLogs: [],
  dietLogTimes: {},
  weightKg: '',
  heightCm: '',
  bodyLogs: [],
  mood: '',
  moodNote: '',
  moodLogs: [],
  habits: [
    { id: 'h1', title: '早起喝温水', done: false },
    { id: 'h2', title: '每日散步', done: false },
    { id: 'h3', title: '阅读 20 分钟', done: false },
    { id: 'h4', title: '午间拉伸', done: false },
    { id: 'h5', title: '睡前整理', done: false },
  ],
  medsEnabled: false,
  medPlans: [
    { id: 'm1', name: '维生素 D', time: '08:00', taken: false },
    { id: 'm2', name: '日常益生菌', time: '20:00', taken: false },
  ],
  medLogs: [],
  cycleEnabled: false,
  cycleStartLabel: '未记录',
  cycleDaysLogged: 0,
  cycleDaysInMonth: [],
  cycleStatus: '未记录',
  cycleSymptoms: [],
  cycleLogs: [],
};

export function formatNowClock(): string {
  const now = new Date();
  const hh = String(now.getHours()).padStart(2, '0');
  const mm = String(now.getMinutes()).padStart(2, '0');
  return `今天 ${hh}:${mm}`;
}

export function useHealthV2Store(userId: string | null | undefined) {
  const storageKey = `@health_v2_store_${userId || 'guest'}`;
  const [data, setData] = useState<HealthV2StoreData>(DEFAULT_HEALTH_V2_STORE);

  const reload = useCallback(async () => {
    try {
      const raw = await AsyncStorage.getItem(storageKey);
      if (!raw) {
        setData(DEFAULT_HEALTH_V2_STORE);
        return;
      }
      const parsed = JSON.parse(raw) as Partial<HealthV2StoreData>;
      setData({
        ...DEFAULT_HEALTH_V2_STORE,
        ...parsed,
        habits: Array.isArray(parsed.habits) && parsed.habits.length > 0
          ? parsed.habits
          : DEFAULT_HEALTH_V2_STORE.habits,
        medPlans: Array.isArray(parsed.medPlans) && parsed.medPlans.length > 0
          ? parsed.medPlans
          : DEFAULT_HEALTH_V2_STORE.medPlans,
      });
    } catch {
      setData(DEFAULT_HEALTH_V2_STORE);
    }
  }, [storageKey]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const raw = await AsyncStorage.getItem(storageKey);
        if (cancelled) return;
        if (!raw) {
          setData(DEFAULT_HEALTH_V2_STORE);
          return;
        }
        const parsed = JSON.parse(raw) as Partial<HealthV2StoreData>;
        setData({
          ...DEFAULT_HEALTH_V2_STORE,
          ...parsed,
          habits: Array.isArray(parsed.habits) && parsed.habits.length > 0
            ? parsed.habits
            : DEFAULT_HEALTH_V2_STORE.habits,
          medPlans: Array.isArray(parsed.medPlans) && parsed.medPlans.length > 0
            ? parsed.medPlans
            : DEFAULT_HEALTH_V2_STORE.medPlans,
        });
      } catch {
        // 忽略本地扩展存储读取异常
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [storageKey]);

  useFocusEffect(
    useCallback(() => {
      reload();
    }, [reload]),
  );

  const updateData = useCallback(
    (updater: (prev: HealthV2StoreData) => HealthV2StoreData) => {
      setData((prev) => {
        const next = updater(prev);
        AsyncStorage.setItem(storageKey, JSON.stringify(next)).catch(() => {});
        return next;
      });
    },
    [storageKey],
  );

  return { data, updateData, reload };
}
