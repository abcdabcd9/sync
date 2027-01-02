import { useCallback, useEffect, useState } from 'react';
import { DeviceEventEmitter } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useFocusEffect } from 'expo-router';
import { api } from '../../../convex/_generated/api';
import { convexClient } from '../../services/convex';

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
  if (!data.lastActiveDate) {
    return { data: { ...data, lastActiveDate: todayKey }, rolled: true };
  }
  // 方向安全：仅当 lastActiveDate < todayKey（正常向前跨日）才归零，系统时钟回拨绝不误删当天记录
  if (data.lastActiveDate >= todayKey) {
    return { data, rolled: false };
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
      dietLogTimes: {},
      cycleSymptoms: [],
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

// ── 按 storageKey 隔离的全局共享 Health V2 Store：带账号代际隔离、失败保留快照自动重试、防跨号污染 ──
interface V2StoreBucket {
  data: HealthV2StoreData;
  loaded: boolean;
  dirty: boolean;
  version: number;
  flushing: boolean;
  retryAttempts: number;
  syncTimer: ReturnType<typeof setTimeout> | null;
  retryTimer: ReturnType<typeof setTimeout> | null;
  pendingSnapshot: HealthV2StoreData | null;
  pendingUserId: string | null;
  pendingOps: ((prev: HealthV2StoreData) => HealthV2StoreData)[];
  listeners: Set<() => void>;
}

const dirtyKeyFor = (storageKey: string) => `${storageKey}__dirty`;

function isV2Online(): boolean {
  try {
    return Boolean(convexClient?.connectionState().isWebSocketConnected);
  } catch {
    return false;
  }
}

async function runV2WithTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label}_TIMEOUT`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

let activeV2OwnerId: string | null = null;
let v2AuthEpoch = 0;

const v2Buckets = new Map<string, V2StoreBucket>();

function getV2Bucket(storageKey: string): V2StoreBucket {
  let b = v2Buckets.get(storageKey);
  if (!b) {
    b = {
      data: { ...DEFAULT_HEALTH_V2_STORE, lastActiveDate: getLocalDateKey() },
      loaded: false,
      dirty: false,
      version: 0,
      flushing: false,
      retryAttempts: 0,
      syncTimer: null,
      retryTimer: null,
      pendingSnapshot: null,
      pendingUserId: null,
      pendingOps: [],
      listeners: new Set(),
    };
    v2Buckets.set(storageKey, b);
  }
  return b;
}

function notifyV2Bucket(b: V2StoreBucket) {
  for (const fn of b.listeners) {
    try {
      fn();
    } catch {}
  }
}

/** 由 AuthProvider 在 useLayoutEffect 中同步推进，严格隔离跨账号云端写入 */
export function setHealthV2Owner(ownerId: string | null, forceBump: boolean = false): void {
  const next = ownerId ?? null;
  if (next === activeV2OwnerId && !forceBump) return;
  // 切号前取消旧账号尚未触发的延迟上传定时器，绝不把旧账号数据写进新账号云端
  for (const b of v2Buckets.values()) {
    if (b.syncTimer) {
      clearTimeout(b.syncTimer);
      b.syncTimer = null;
    }
    if (b.retryTimer) {
      clearTimeout(b.retryTimer);
      b.retryTimer = null;
    }
  }
  activeV2OwnerId = next;
  v2AuthEpoch += 1;
}

export function clearHealthV2MemoryForUser(ownerId: string | null | undefined): void {
  if (!ownerId) return;
  const key = `@health_v2_store_${ownerId}`;
  const b = v2Buckets.get(key);
  if (b?.syncTimer) clearTimeout(b.syncTimer);
  if (b?.retryTimer) clearTimeout(b.retryTimer);
  v2Buckets.delete(key);
}

/** 从磁盘检查并补传未加载进内存桶的 dirty 快照（冷启动未进入健康页、或跨日补传前一天记录） */
async function flushDiskDirtyIfNeeded(ownerId: string): Promise<void> {
  if (!ownerId || ownerId !== activeV2OwnerId || !isV2Online()) return;
  const storageKey = `@health_v2_store_${ownerId}`;
  const bucket = getV2Bucket(storageKey);
  if (bucket.pendingSnapshot || bucket.dirty) {
    if (!bucket.pendingSnapshot) {
      bucket.pendingSnapshot = bucket.data;
      bucket.pendingUserId = ownerId;
    }
    await flushV2BucketToCloud(storageKey);
    return;
  }
  try {
    const [dirtyFlag, raw] = await Promise.all([
      AsyncStorage.getItem(dirtyKeyFor(storageKey)),
      AsyncStorage.getItem(storageKey),
    ]);
    if (dirtyFlag !== '1' || !raw || ownerId !== activeV2OwnerId) return;
    const rawSnapshot = hydrateHealthV2(JSON.parse(raw) as Partial<HealthV2StoreData>);
    bucket.dirty = true;
    bucket.pendingSnapshot = rawSnapshot;
    bucket.pendingUserId = ownerId;
    await flushV2BucketToCloud(storageKey);
  } catch {}
}

/** 登出/切号前主动把当前账号待同步的健康 V2 数据刷上云端（此时 Convex 仍处于旧账号会话） */
export async function flushHealthV2ForSignOut(ownerId: string | null): Promise<void> {
  if (!ownerId || ownerId !== activeV2OwnerId) return;
  await flushDiskDirtyIfNeeded(ownerId);
}

/** 网络重连 / App 切回前台或后台时重试当前账号未落云的健康 V2 快照 */
export function retryHealthV2PendingSync(): void {
  if (!activeV2OwnerId) return;
  void flushDiskDirtyIfNeeded(activeV2OwnerId);
}

async function flushV2BucketToCloud(storageKey: string): Promise<void> {
  const bucket = getV2Bucket(storageKey);
  if (bucket.syncTimer) {
    clearTimeout(bucket.syncTimer);
    bucket.syncTimer = null;
  }
  const snapshot = bucket.pendingSnapshot;
  const uid = bucket.pendingUserId;
  const startEpoch = v2AuthEpoch;
  if (!snapshot || !uid || !convexClient) return;
  if (!isV2Online()) return;
  // 严格身份核验：若当前 Convex 会话已不是该 uid，直接中止，防止跨账号污染
  if (uid !== activeV2OwnerId) return;
  if (bucket.flushing) return;

  const snapVersion = bucket.version;
  bucket.flushing = true;

  const todayKey = snapshot.lastActiveDate || getLocalDateKey();
  const logsJson = JSON.stringify({
    activityLogs: snapshot.activityLogs.slice(0, 30),
    sleepLogs: snapshot.sleepLogs.slice(0, 30),
    waterLogs: snapshot.waterLogs.slice(0, 30),
    dietLogTimes: snapshot.dietLogTimes,
    bodyLogs: snapshot.bodyLogs.slice(0, 30),
    moodLogs: snapshot.moodLogs.slice(0, 30),
    medLogs: snapshot.medLogs.slice(0, 30),
    cycleLogs: snapshot.cycleLogs.slice(0, 30),
    cycleStartLabel: snapshot.cycleStartLabel,
    cycleDaysLogged: snapshot.cycleDaysLogged,
  });

  try {
    await runV2WithTimeout(
      Promise.all([
        convexClient.mutation(api.health.upsertMyDay, {
          date: todayKey,
          steps: snapshot.steps,
          distanceKm: snapshot.distanceKm,
          activeMinutes: snapshot.activeMinutes,
          sleepHours: snapshot.sleepHours,
          sleepMinutes: snapshot.sleepMinutes,
          bedTime: snapshot.bedTime,
          wakeTime: snapshot.wakeTime,
          weightKg: snapshot.weightKg,
          heightCm: snapshot.heightCm,
          mood: snapshot.mood,
          moodNote: snapshot.moodNote,
          completedHabitIds: snapshot.habits.filter((h) => h.done).map((h) => h.id),
          takenMedIds: snapshot.medPlans.filter((m) => m.taken).map((m) => m.id),
          cycleStatus: snapshot.cycleStatus,
          cycleSymptoms: snapshot.cycleSymptoms,
          logsJson,
        }),
        convexClient.mutation(api.health.saveMyPlans, {
          stepGoal: snapshot.stepGoal,
          distanceGoalKm: snapshot.distanceGoalKm,
          activeMinutesGoal: snapshot.activeMinutesGoal,
          sleepGoalHours: snapshot.sleepGoalHours,
          latestWeightKg: snapshot.weightKg,
          latestHeightCm: snapshot.heightCm,
          // 计划模板剥离当日打卡态，防止次日同步云端计划时把昨天的已完成状态复活
          habitsJson: JSON.stringify(snapshot.habits.map((h) => ({ ...h, done: false }))),
          medsEnabled: snapshot.medsEnabled,
          medPlansJson: JSON.stringify(
            snapshot.medPlans.map((m) => ({ ...m, taken: false, status: 'pending' as const })),
          ),
          cycleEnabled: snapshot.cycleEnabled,
          cycleDaysInMonth: snapshot.cycleDaysInMonth,
          dietMealsEnabledJson: JSON.stringify(snapshot.dietMealsEnabled),
          dietNutritionGoalsJson: JSON.stringify(snapshot.dietNutritionGoals),
          sharedGoalsJson: JSON.stringify(snapshot.sharedGoals),
        }),
      ]),
      8000,
      'HEALTH_V2_FLUSH',
    );
    // 仅当本次上传期间没有更新版本写入，才清空 pending 与 dirty
    if (bucket.version === snapVersion && v2AuthEpoch === startEpoch) {
      bucket.pendingSnapshot = null;
      bucket.dirty = false;
      bucket.retryAttempts = 0;
      if (bucket.retryTimer) {
        clearTimeout(bucket.retryTimer);
        bucket.retryTimer = null;
      }
      AsyncStorage.removeItem(dirtyKeyFor(storageKey)).catch(() => {});
    }
  } catch {
    // 离线或瞬态失败：保留 pendingSnapshot 与 dirty，并安排指数退避重试
    if (bucket.version === snapVersion) {
      bucket.pendingSnapshot = snapshot;
    }
    bucket.dirty = true;
    AsyncStorage.setItem(dirtyKeyFor(storageKey), '1').catch(() => {});
    if (uid === activeV2OwnerId && v2AuthEpoch === startEpoch) {
      bucket.retryAttempts = Math.min(bucket.retryAttempts + 1, 6);
      const delayMs = Math.min(60_000, 3_000 * Math.pow(2, bucket.retryAttempts - 1));
      if (bucket.retryTimer) clearTimeout(bucket.retryTimer);
      bucket.retryTimer = setTimeout(() => {
        bucket.retryTimer = null;
        if (uid === activeV2OwnerId && v2AuthEpoch === startEpoch && isV2Online()) {
          void flushV2BucketToCloud(storageKey);
        }
      }, delayMs);
    }
  } finally {
    bucket.flushing = false;
    // 若上传期间用户又做了新修改，立刻补一次同步
    if (bucket.version > snapVersion && bucket.pendingSnapshot && uid === activeV2OwnerId && isV2Online()) {
      void flushV2BucketToCloud(storageKey);
    }
  }
}

export async function preloadHealthV2Cache(userId: string | null | undefined): Promise<void> {
  if (!userId) return;
  const targetKey = `@health_v2_store_${userId}`;
  const bucket = getV2Bucket(targetKey);
  if (bucket.loaded) return;
  const todayKey = getLocalDateKey();
  try {
    const [raw, dirtyFlag] = await Promise.all([
      AsyncStorage.getItem(targetKey),
      AsyncStorage.getItem(dirtyKeyFor(targetKey)),
    ]);
    const wasDirty = dirtyFlag === '1';
    if (!raw) {
      bucket.data = { ...DEFAULT_HEALTH_V2_STORE, lastActiveDate: todayKey };
      bucket.loaded = true;
      bucket.dirty = wasDirty;
      notifyV2Bucket(bucket);
      return;
    }
    const hydrated = hydrateHealthV2(JSON.parse(raw) as Partial<HealthV2StoreData>);
    const { data: rolledResolved, rolled } = rolloverIfNewDay(hydrated, todayKey);
    let resolved = rolledResolved;
    const hadPendingOps = bucket.pendingOps.length > 0;
    if (hadPendingOps) {
      const ops = bucket.pendingOps.splice(0, bucket.pendingOps.length);
      for (const op of ops) {
        const { data: base } = rolloverIfNewDay(resolved, todayKey);
        resolved = { ...op(base), lastActiveDate: todayKey };
      }
    }
    if (rolled || hadPendingOps) {
      AsyncStorage.setItem(targetKey, JSON.stringify(resolved)).catch(() => {});
    }
    bucket.data = resolved;
    bucket.loaded = true;
    if (wasDirty || hadPendingOps) {
      bucket.dirty = true;
      bucket.pendingSnapshot = !hadPendingOps && rolled ? hydrated : resolved;
      bucket.pendingUserId = userId;
      if (hadPendingOps) {
        AsyncStorage.setItem(dirtyKeyFor(targetKey), '1').catch(() => {});
      }
    }
    notifyV2Bucket(bucket);
  } catch {
    bucket.loaded = true;
  }
}

export function useHealthV2Store(userId: string | null | undefined) {
  const storageKey = `@health_v2_store_${userId || 'guest'}`;
  const [, setTick] = useState(0);

  useEffect(() => {
    const bucket = getV2Bucket(storageKey);
    const onChange = () => setTick((t) => t + 1);
    bucket.listeners.add(onChange);
    return () => {
      bucket.listeners.delete(onChange);
      if (bucket.pendingSnapshot && bucket.pendingUserId === userId && userId === activeV2OwnerId) {
        void flushV2BucketToCloud(storageKey);
      }
    };
  }, [storageKey, userId]);

  const loadForKey = useCallback(async (targetKey: string): Promise<{ data: HealthV2StoreData; wasDirty: boolean; dirtySnapshot?: HealthV2StoreData }> => {
    const todayKey = getLocalDateKey();
    try {
      const [raw, dirtyFlag] = await Promise.all([
        AsyncStorage.getItem(targetKey),
        AsyncStorage.getItem(dirtyKeyFor(targetKey)),
      ]);
      const wasDirty = dirtyFlag === '1';
      if (!raw) {
        return { data: { ...DEFAULT_HEALTH_V2_STORE, lastActiveDate: todayKey }, wasDirty };
      }
      const hydrated = hydrateHealthV2(JSON.parse(raw) as Partial<HealthV2StoreData>);
      const { data: resolved, rolled } = rolloverIfNewDay(hydrated, todayKey);
      if (rolled) {
        AsyncStorage.setItem(targetKey, JSON.stringify(resolved)).catch(() => {});
      }
      // 若跨日前有未上云的 dirty 数据，保留原始未归零快照供先补传昨天，再使用今日新状态
      return { data: resolved, wasDirty, dirtySnapshot: wasDirty && rolled ? hydrated : undefined };
    } catch {
      return { data: { ...DEFAULT_HEALTH_V2_STORE, lastActiveDate: todayKey }, wasDirty: false };
    }
  }, []);

  const applyCloudDayResult = useCallback(
    (
      targetKey: string,
      uid: string,
      startEpoch: number,
      todayKey: string,
      res: {
        plans?: {
          stepGoal: number;
          distanceGoalKm: number;
          activeMinutesGoal: number;
          sleepGoalHours: number;
          latestWeightKg?: string;
          latestHeightCm?: string;
          habitsJson: string;
          medsEnabled: boolean;
          medPlansJson: string;
          cycleEnabled: boolean;
          cycleDaysInMonth: number[];
          dietMealsEnabledJson: string;
          dietNutritionGoalsJson: string;
          sharedGoalsJson: string;
        } | null;
        record?: {
          steps: number;
          distanceKm: number;
          activeMinutes: number;
          sleepHours: number;
          sleepMinutes: number;
          bedTime?: string;
          wakeTime?: string;
          weightKg?: string;
          heightCm?: string;
          mood?: string;
          moodNote?: string;
          cycleStatus?: string;
          cycleSymptoms?: string[];
          completedHabitIds?: string[];
          takenMedIds?: string[];
          logsJson?: string;
        } | null;
      } | null | undefined,
    ) => {
      const bucket = getV2Bucket(targetKey);
      if (uid !== activeV2OwnerId || startEpoch !== v2AuthEpoch) return;
      if (!res || bucket.dirty || bucket.pendingSnapshot) return;
      const base = bucket.data;
      let next: HealthV2StoreData = { ...base, lastActiveDate: todayKey };

      if (res.plans) {
        const p = res.plans;
        let parsedHabits = next.habits;
        let parsedMeds = next.medPlans;
        let parsedDietEnabled = next.dietMealsEnabled;
        let parsedDietGoals = next.dietNutritionGoals;
        let parsedShared = next.sharedGoals;
        try { parsedHabits = JSON.parse(p.habitsJson) as HabitItem[]; } catch {}
        try { parsedMeds = JSON.parse(p.medPlansJson) as MedPlanItem[]; } catch {}
        try { parsedDietEnabled = JSON.parse(p.dietMealsEnabledJson); } catch {}
        try { parsedDietGoals = JSON.parse(p.dietNutritionGoalsJson); } catch {}
        try { parsedShared = JSON.parse(p.sharedGoalsJson) as SharedGoalItem[]; } catch {}
        next = {
          ...next,
          stepGoal: p.stepGoal,
          distanceGoalKm: p.distanceGoalKm,
          activeMinutesGoal: p.activeMinutesGoal,
          sleepGoalHours: p.sleepGoalHours,
          weightKg: p.latestWeightKg ?? next.weightKg,
          heightCm: p.latestHeightCm ?? next.heightCm,
          habits: Array.isArray(parsedHabits)
            ? parsedHabits.map((h) => ({ ...h, done: false }))
            : next.habits,
          medsEnabled: p.medsEnabled,
          medPlans: Array.isArray(parsedMeds)
            ? parsedMeds.map((m) => ({ ...m, taken: false, status: 'pending' as const }))
            : next.medPlans,
          cycleEnabled: p.cycleEnabled,
          cycleDaysInMonth: Array.isArray(p.cycleDaysInMonth) ? p.cycleDaysInMonth : next.cycleDaysInMonth,
          dietMealsEnabled: parsedDietEnabled,
          dietNutritionGoals: parsedDietGoals,
          sharedGoals: Array.isArray(parsedShared) ? parsedShared : next.sharedGoals,
        };
      }

      if (res.record) {
        const r = res.record;
        const doneHabitSet = new Set(r.completedHabitIds ?? []);
        const takenMedSet = new Set(r.takenMedIds ?? []);
        let extraLogs: Partial<HealthV2StoreData> = {};
        if (r.logsJson) {
          try { extraLogs = JSON.parse(r.logsJson) as Partial<HealthV2StoreData>; } catch {}
        }
        next = {
          ...next,
          ...extraLogs,
          steps: r.steps,
          distanceKm: r.distanceKm,
          activeMinutes: r.activeMinutes,
          sleepHours: r.sleepHours,
          sleepMinutes: r.sleepMinutes,
          bedTime: r.bedTime ?? next.bedTime,
          wakeTime: r.wakeTime ?? next.wakeTime,
          weightKg: r.weightKg ?? next.weightKg,
          heightCm: r.heightCm ?? next.heightCm,
          mood: r.mood ?? next.mood,
          moodNote: r.moodNote ?? next.moodNote,
          cycleStatus: r.cycleStatus ?? next.cycleStatus,
          cycleSymptoms: Array.isArray(r.cycleSymptoms) ? r.cycleSymptoms : next.cycleSymptoms,
          habits: next.habits.map((h) => ({ ...h, done: doneHabitSet.has(h.id) })),
          medPlans: next.medPlans.map((m) => ({
            ...m,
            taken: takenMedSet.has(m.id),
            status: takenMedSet.has(m.id) ? 'taken' : (m.status === 'skipped' ? 'skipped' : 'pending'),
          })),
        };
      }

      bucket.data = next;
      bucket.loaded = true;
      AsyncStorage.setItem(targetKey, JSON.stringify(next)).catch(() => {});
      notifyV2Bucket(bucket);
    },
    [],
  );

  const hydrateFromConvex = useCallback(
    async (targetKey: string, uid: string | null | undefined) => {
      if (!uid || !convexClient || !isV2Online()) return;
      if (uid !== activeV2OwnerId) return;
      const startEpoch = v2AuthEpoch;
      const bucket = getV2Bucket(targetKey);
      if (bucket.dirty || bucket.pendingSnapshot) return;
      const todayKey = getLocalDateKey();
      try {
        const res = await runV2WithTimeout(
          convexClient.query(api.health.getMyDay, { date: todayKey }),
          8000,
          'HEALTH_V2_HYDRATE',
        );
        applyCloudDayResult(targetKey, uid, startEpoch, todayKey, res);
      } catch {
        // 离线静默沿用本地数据
      }
    },
    [applyCloudDayResult],
  );

  const scheduleCloudPush = useCallback(
    (snapshot: HealthV2StoreData) => {
      if (!userId || !convexClient) return;
      const bucket = getV2Bucket(storageKey);
      bucket.version += 1;
      bucket.dirty = true;
      bucket.pendingSnapshot = snapshot;
      bucket.pendingUserId = userId;
      AsyncStorage.setItem(dirtyKeyFor(storageKey), '1').catch(() => {});
      if (bucket.syncTimer) clearTimeout(bucket.syncTimer);
      bucket.syncTimer = setTimeout(() => {
        void flushV2BucketToCloud(storageKey);
      }, 600);
    },
    [storageKey, userId],
  );

  const applyHydratedDisk = useCallback(
    (
      targetKey: string,
      loaded: { data: HealthV2StoreData; wasDirty: boolean; dirtySnapshot?: HealthV2StoreData },
    ) => {
      const bucket = getV2Bucket(targetKey);
      const todayKey = getLocalDateKey();
      let merged = loaded.data;
      const hadPendingOps = bucket.pendingOps.length > 0;
      if (hadPendingOps) {
        const ops = bucket.pendingOps.splice(0, bucket.pendingOps.length);
        for (const op of ops) {
          const { data: base } = rolloverIfNewDay(merged, todayKey);
          merged = { ...op(base), lastActiveDate: todayKey };
        }
      }
      bucket.data = merged;
      bucket.loaded = true;
      if (hadPendingOps || loaded.wasDirty) {
        bucket.dirty = true;
        // 若跨日恢复且今日无新操作，优先补传昨日未上云快照
        bucket.pendingSnapshot = !hadPendingOps && loaded.dirtySnapshot ? loaded.dirtySnapshot : merged;
        bucket.pendingUserId = userId ?? null;
        AsyncStorage.setItem(targetKey, JSON.stringify(merged)).catch(() => {});
        AsyncStorage.setItem(dirtyKeyFor(targetKey), '1').catch(() => {});
        notifyV2Bucket(bucket);
        if (userId && userId === activeV2OwnerId && isV2Online()) {
          void flushV2BucketToCloud(targetKey);
        }
        return true;
      }
      notifyV2Bucket(bucket);
      return false;
    },
    [userId],
  );

  const ensureLoadedRollover = useCallback((targetKey: string) => {
    const bucket = getV2Bucket(targetKey);
    if (!bucket.loaded) return;
    const todayKey = getLocalDateKey();
    const { data: rolledData, rolled } = rolloverIfNewDay(bucket.data, todayKey);
    if (rolled) {
      bucket.data = rolledData;
      AsyncStorage.setItem(targetKey, JSON.stringify(rolledData)).catch(() => {});
      notifyV2Bucket(bucket);
    }
  }, []);

  const reload = useCallback(async () => {
    const targetKey = storageKey;
    const bucket = getV2Bucket(targetKey);
    let dirtyRestored = bucket.dirty;
    if (!bucket.loaded) {
      const loaded = await loadForKey(targetKey);
      dirtyRestored = applyHydratedDisk(targetKey, loaded);
    } else {
      ensureLoadedRollover(targetKey);
    }
    if (!dirtyRestored) {
      void hydrateFromConvex(targetKey, userId);
    }
  }, [storageKey, loadForKey, applyHydratedDisk, ensureLoadedRollover, hydrateFromConvex, userId]);

  useEffect(() => {
    let cancelled = false;
    const targetKey = storageKey;
    const bucket = getV2Bucket(targetKey);
    (async () => {
      let dirtyRestored = bucket.dirty;
      if (!bucket.loaded) {
        const loaded = await loadForKey(targetKey);
        if (!cancelled) {
          dirtyRestored = applyHydratedDisk(targetKey, loaded);
        }
      } else {
        ensureLoadedRollover(targetKey);
        queueMicrotask(() => notifyV2Bucket(bucket));
      }
      if (!cancelled && !dirtyRestored) {
        void hydrateFromConvex(targetKey, userId);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [storageKey, loadForKey, applyHydratedDisk, ensureLoadedRollover, hydrateFromConvex, userId]);

  // 🌐 实时订阅本人当日健康数据（多端修改毫秒级推送）+ 监听断网重连补拉
  useEffect(() => {
    if (!userId || !convexClient) return;
    const targetKey = storageKey;
    const todayKey = getLocalDateKey();
    const startEpoch = v2AuthEpoch;
    let unsubWatch: (() => void) | null = null;
    try {
      const watch = convexClient.watchQuery(api.health.getMyDay, { date: todayKey });
      unsubWatch = watch.onUpdate(() => {
        const bucket = getV2Bucket(targetKey);
        if (!bucket.loaded || bucket.dirty || bucket.pendingSnapshot) return;
        let res: ReturnType<typeof watch.localQueryResult>;
        try {
          res = watch.localQueryResult();
        } catch {
          return;
        }
        if (res) {
          applyCloudDayResult(targetKey, userId, startEpoch, todayKey, res);
        }
      });
    } catch {}
    const reconnectSub = DeviceEventEmitter.addListener('SYNC_NETWORK_RECONNECTED', () => {
      const bucket = getV2Bucket(targetKey);
      if (bucket.dirty || bucket.pendingSnapshot) {
        void flushV2BucketToCloud(targetKey);
      } else if (bucket.loaded) {
        void hydrateFromConvex(targetKey, userId);
      }
    });
    return () => {
      try { unsubWatch?.(); } catch {}
      reconnectSub.remove();
    };
  }, [storageKey, userId, applyCloudDayResult, hydrateFromConvex]);

  useFocusEffect(
    useCallback(() => {
      const bucket = getV2Bucket(storageKey);
      // 严禁在本地磁盘与 dirty 标记尚未加载完毕前用云端覆盖离线编辑！
      if (!bucket.loaded) return;
      ensureLoadedRollover(storageKey);
      if (!bucket.dirty && !bucket.pendingSnapshot) {
        void hydrateFromConvex(storageKey, userId);
      }
    }, [storageKey, ensureLoadedRollover, hydrateFromConvex, userId]),
  );

  const updateData = useCallback(
    (updater: (prev: HealthV2StoreData) => HealthV2StoreData) => {
      const todayKey = getLocalDateKey();
      const bucket = getV2Bucket(storageKey);
      if (!bucket.loaded) {
        // 磁盘尚未水合完前先把修改暂存进 pendingOps，绝不基于 DEFAULT 空配置覆盖历史习惯/用药计划
        bucket.pendingOps.push(updater);
        const { data: previewBase } = rolloverIfNewDay(bucket.data, todayKey);
        bucket.data = { ...updater(previewBase), lastActiveDate: todayKey };
        notifyV2Bucket(bucket);
        return;
      }
      const { data: base } = rolloverIfNewDay(bucket.data, todayKey);
      const next: HealthV2StoreData = { ...updater(base), lastActiveDate: todayKey };
      bucket.data = next;
      bucket.dirty = true;
      AsyncStorage.setItem(storageKey, JSON.stringify(next)).catch(() => {});
      notifyV2Bucket(bucket);
      scheduleCloudPush(next);
    },
    [storageKey, scheduleCloudPush],
  );

  const data = getV2Bucket(storageKey).data;

  return { data, updateData, reload };
}
