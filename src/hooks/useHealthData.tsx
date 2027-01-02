// --- START OF FILE src/hooks/useHealthData.tsx ---
import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
} from 'react';
import type { ReactNode } from 'react';
import { AppState, DeviceEventEmitter } from 'react-native';
import * as Haptics from 'expo-haptics';
import { api } from '../../convex/_generated/api';
import { convexClient } from '../services/convex';
import { enqueueOutboxOp, getPendingHealthPlanPrefs } from '../services/offlineOutbox';
import { sendPushNotification } from '../services/pushService';
import { useAuth } from './useAuth';
import { useTimeSync } from './health/useTimeSync';
import { useHealthStorage } from './health/useHealthStorage';
import { useHealthCloud } from './health/useHealthCloud';
import { useStreak } from './health/useStreak';
import {
  getCachedProfileSync,
  readProfileCache,
  writeProfileCache,
  normalizeProfile,
  getProfileCacheGeneration,
} from './profile/useProfileCache';
import type { ProfileCacheRecord } from './profile/useProfileCache';
import type { IdentitySnapshot, HydrateFromCloudData } from './health/useHealthStorage';
import type { PartnerHealthData, HealthCloudUser } from './health/useHealthCloud';
import type { MealsStatus, MealGuides } from '../types/health';

/** 餐次标识（'早餐' | '午餐' | '晚餐'，但保持宽松以兼容任意字符串键） */
type MealName = string;

/** 饮食详情选中态（内部存储形态，携带打开时身份 + 选择实例） */
interface SelectedMealState {
  meal: MealName;
  ownerKey: string;
  selectionId: number;
}

/** HealthContext 对外暴露的 value（与旧 JS 返回对象逐字段一致） */
export interface HealthContextValue {
  isInitialized: boolean;
  isDoneToday: boolean;
  selectedMeal: MealName | null;
  selectedMealOwnerKey: string | null;
  currentSessionOwnerKey: string;
  selectedMealSelectionId: number | null;
  mealsStatus: MealsStatus;
  waterAmount: number;
  maxWater: number;
  streakDays: number;
  motto: string;
  mealGuides: MealGuides;
  partnerData: PartnerHealthData;
  partnerId: string | null;
  profile: ProfileCacheRecord | null;
  profileLoading: boolean;
  refreshProfile: () => Promise<void>;
  dateAnomalyNotice: string | null;
  clearDateAnomalyNotice: () => void;
  openMeal: (meal: MealName) => void;
  closeMeal: () => void;
  confirmCheck: () => Promise<void>;
  undoCheck: () => void;
  handleAddWater: () => void;
  handleMinusWater: () => void;
  setWaterDirect: (
    val: number | ((prev: number) => number),
    options?: { sync?: boolean }
  ) => void;
  updateMaxWater: (val: number) => void;
  updateMotto: (text: string) => void;
  updateMealGuide: (meal: MealName, text: string) => void;
  resetToday: () => void;
  refreshPartner: (nextPartnerId?: string | null) => Promise<void>;
}

// ⚠️ 与迁移前 JS 严格一致：旧实现 `createContext()` 的默认值为 undefined，
//    且 `useHealthData()` 直接返回 `useContext(HealthContext)`，Provider 之外
//    调用时返回 undefined 而**不抛错**。这里保留同样的运行时语义，
//    仅用静态类型表达「可能为 undefined」。
const HealthContext = createContext<HealthContextValue | undefined>(undefined);

export interface HealthProviderProps {
  children: ReactNode;
}

export function HealthProvider({ children }: HealthProviderProps) {
  // ⚠️ 与迁移前 JS 严格一致：Provider 之外调用 useAuth() 返回 undefined，
  //    旧实现直接解构会抛错（TypeError）。这里用非空断言保持同样的运行时语义
  //    （HealthProvider 必然位于 AuthProvider 之内）。
  const { user, authEpoch } = useAuth()!;
  const { todayStr, calibrate, getDateStr } = useTimeSync();

  // 📦 所有本地磁盘读写都收敛在 useHealthStorage 内部（零网络请求）
  // 🆔 TASK-P0.3 / B1-B：传入当前 userId，使 8 个健康 key 按账号隔离。
  //    无 userId 时 Hook 内部不读写任何磁盘（绝不读取旧全局 key）。
  // 🛡️ T6-B 第二轮复审 14-02：同时传入 authEpoch，使「同账号新会话」
  //    （userId 不变但 authEpoch 自增）也能作废旧会话的 load/hydrate/落盘。
  const storage = useHealthStorage(todayStr, user?.id ?? null, authEpoch);
  const {
    isLoaded,
    waterAmount, mealsStatus, maxWater, motto, mealGuides,
    streakDays, lastCheckInDate, lastActiveDate,
    load: loadLocal,
    hydrateFromCloud,
    getSessionEpoch,
    // 🛡️ Round 4A / CR4-01：不再解构 getIdentitySnapshot。
    //    该函数返回「当前实时身份」，用它做 isIdentityCurrent 校验恒为 true，
    //    是 Round 3 守卫失效的根因。现统一改用 originSnapshot（创建时捕获）。
    isIdentityCurrent,
    setWater, setMeals, setMaxWater, setMotto, setMealGuide,
    setStreak, setCheckInDate, resetTodayLocal,
  } = storage;

  // ☁️ 所有 health_records 网络 IO 都收敛在 useHealthCloud 内部（不碰本地存储）
  // 🛡️ TASK-P0.3 / B3-01：传入 authEpoch，使「同账号新会话」（userId 不变但
  //    authEpoch 自增）也能作废旧会话的搭子状态、在途请求与实时订阅。
  //    旧实现只传 user，账号切换清理 effect 仅比较 user.id，
  //    A→登出→A 重新登录时搭子状态与旧订阅不会被作废。
  // ⚠️ AuthUser 无索引签名，而 HealthCloudUser 声明了 [key: string]: unknown。
  //    运行时 user 对象结构完全兼容（本 Hook 只读 user.id），此处仅做类型桥接，
  //    不改变任何运行时行为。
  const cloud = useHealthCloud(user as HealthCloudUser | null, getDateStr, authEpoch);
  const {
    partnerData, partnerId, authGeneration, setPartnerId, bindPartner, clearPartner,
    fetchMyRecord, fetchPartnerRecord, applyPartnerRecord,
    subscribePartner, subscribePartnerBinding, syncToCloud, flushNow, hasPendingFor,
    // 🛡️ TASK-P0.3 / B4-L4-R1（L4-03 / I-10）：外层 500ms 防抖排队时立即入队落盘。
    enqueuePending, scheduleFlush,
  } = cloud;

  // 🧠 连续打卡状态机（纯业务规则，零网络 / 零磁盘）
  const { isDoneToday } = useStreak({
    todayStr,
    getDateStr,
    isLoaded,
    mealsStatus,
    waterAmount,
    maxWater,
    streakDays,
    lastCheckInDate,
    setStreak,
    setCheckInDate,
  });

  // 🛡️ Round 4A 收尾 / R4A-01：饮食详情选中态必须绑定「打开时的身份」。
  //    内部存 { meal, ownerKey, selectionId }，ownerKey = `${userId}::${authEpoch}`；
  //    对外暴露时若 ownerKey 与当前身份不一致，直接视为 null（渲染期派生，
  //    无需 effect 内 setState，身份切换当帧即失效）。
  // 🛡️ Round 4A 收尾 / R4A-02（修复 2）：额外携带 selectionId（每次打开唯一）。
  //    异步回调（confirmCheck 的 messages.insert 等）返回后，必须同时校验
  //    「身份未变」+「该选中实例仍是当前实例」，否则会清空新账号/新实例的选择。
  const [selectedMeal, setSelectedMeal] = useState<SelectedMealState | null>(null);
  const currentOwnerKey = `${user?.id ?? ''}::${authEpoch}`;
  const visibleSelectedMeal: MealName | null =
    selectedMeal && selectedMeal.ownerKey === currentOwnerKey ? selectedMeal.meal : null;
  // 每次打开自增，作为「选中实例」唯一标识（同账号连续打开不同餐次 / 重开同一餐次均可区分）
  const selectionSeqRef = useRef(0);

  // 👤 个人资料（Cache-First）：第 0 帧同步命中内存镜像，断网时永远保留本地缓存，绝不重置为 null
  const [profile, setProfile] = useState<ProfileCacheRecord | null>(() =>
    getCachedProfileSync(user?.id),
  );
  const [profileLoading, setProfileLoading] = useState(() =>
    Boolean(user?.id && !getCachedProfileSync(user?.id)),
  );

  // 🛡️ 竞态守卫：用户一旦产生任何交互，云端回包就不再允许覆盖本地状态
  const userInteractedRef = useRef(false);

  // 🍎 FINAL-2（P0.3 FINAL L4 收尾）：D-11 拒绝操作的用户可见反馈。
  //    console.warn 不是面向用户的反馈。回拨期间写入被拒绝时，必须让用户
  //    明确看到「设备日期异常，请恢复正确时间后重试」一类提示。
  //    这里用 state 承载提示文案（null = 无提示），由 UI 渲染为横幅/弹窗；
  //    同时暴露 clearDateAnomalyNotice 供 UI 关闭。
  //    注意：仅承载「提示」，不改变 fail-closed 写入策略本身。
  const [dateAnomalyNotice, setDateAnomalyNotice] = useState<string | null>(null);
  const clearDateAnomalyNotice = useCallback(() => setDateAnomalyNotice(null), []);
  // 统一的「回拨拒绝」处理：设置用户可见提示（不写本地、不落盘、不排队、不触感）。
  const rejectDueToSkew = useCallback(() => {
    setDateAnomalyNotice('设备日期异常，请恢复正确时间后重试');
  }, []);

  /**
   * 🛡️ T6-B Round 4A / CR4-01：**回调来源身份快照**（创建时捕获）。
   *
   *    根因：旧实现里所有外部回调（setWaterDirect / confirmCheck / undoCheck /
   *    resetToday / refreshPartner / loadAllData）都在**执行时**调用
   *    getIdentitySnapshot()，而该函数返回的是「当前实时身份」——
   *    因此 isIdentityCurrent(snapshot) 恒为 true，旧会话闭包在切号后执行时
   *    永远通过校验，把 A 的操作写进 B（或污染 shadow ref / 云端）。
   *
   *    修复：originSnapshot 由 useMemo 依赖 [user?.id, authEpoch] 生成，
   *    即「本渲染周期回调创建时的身份」。回调执行时用 isIdentityCurrent(originSnapshot)
   *    与实时身份比对，不一致则整体 fail-closed。
   *
   *    注意：这里刻意不使用 ref 镜像（ref 会被实时更新，等于又回到执行时取值）。
   *    useMemo 的依赖变化会重建回调，旧回调闭包中保留的 originSnapshot 永久不变，
   *    这正是「创建时身份」的语义。
   */
  const originSnapshot: IdentitySnapshot = useMemo(
    () => ({ userId: user?.id ?? null, epoch: authEpoch }),
    [user?.id, authEpoch]
  );

  /**
   * 👤 个人资料加载（Cache-First，第 0 帧秒开）
   *
   * 铁律：
   *   1. 先读 AsyncStorage @user_profile_cache，命中即 setProfile + loading=false
   *   2. 缓存中的 bound_partner_id 必须立即同步给 partnerId（离线也能显示搭子卡片）
   *   3. 云端 profiles 查询失败/超时 → 只 console.warn，绝不 setProfile(null) / setUser(null)
   *   4. 云端成功 → 回写缓存
   */
  // 用 ref 持有最新 userId，保证 loadProfile 引用稳定（避免 effect 反复触发）
  const profileUserIdRef = useRef<string | null>(user?.id ?? null);
  useEffect(() => {
    profileUserIdRef.current = user?.id ?? null;
  }, [user?.id]);

  // 🆔 B1-D：身份变化时清空内存态，防止上一账号资料在新账号下短暂可见。
  //    采用 React 官方推荐的「渲染期调整 state」模式（而非 effect 内 setState），
  //    既能在读取新账号数据前完成重置，又避免级联渲染告警。
  //    ⚠️ 渲染期只允许 setState，不允许写 ref / 模块级副作用（react-hooks/refs）。
  const [prevProfileOwner, setPrevProfileOwner] = useState<string>(currentOwnerKey);
  if (prevProfileOwner !== currentOwnerKey) {
    setPrevProfileOwner(currentOwnerKey);
    const nextMem = getCachedProfileSync(user?.id);
    setProfile(nextMem);
    setProfileLoading(Boolean(user?.id && !nextMem));
    setDateAnomalyNotice(null);
  }

  // 🆔 X-01（复审返工 CR-02）：owner 的**唯一权威**是 AuthProvider。
  //    业务 Hook（本文件 / useProfileCache）一律不得调用 setProfileCacheOwner，
  //    否则「旧 Hook 在登出后重跑」会把 owner 重新登记成旧身份，绕过写入闸门。
  //    这里不再登记 owner；写入闸门依赖 AuthProvider 已登记的 currentOwnerId +
  //    writeProfileCache 内部的 profile.id === currentOwnerId 校验（fail-closed）。

  const loadProfile = useCallback(async () => {
    const uid = profileUserIdRef.current;

    if (!uid) {
      // 未登录：没有个人资料可展示，但必须结束 loading，避免界面卡死转圈
      setProfile(null);
      setProfileLoading(false);
      return;
    }

    // 🛡️ T6-B 第二轮复审 14-05：快照发起时的全局 Profile 代际。
    //    仅比对 profileUserIdRef 无法覆盖 A→B→A（userId 相同但已是新会话）：
    //    旧 A 请求迟到时 userId 仍等于 A，会误判为「身份未变」而写进新 A 的 React state。
    //    因此必须同时比对模块级 owner 代际（AuthProvider 在身份转移时推进）。
    const startGeneration = getProfileCacheGeneration();

    // 1️⃣ 第 0 帧：本地缓存优先（零网络，断网也能瞬间显示头像/昵称/Sync ID）
    const cached = await readProfileCache(uid);
    // 🛡️ 代际校验：读取期间身份已变化 → 丢弃
    if (profileUserIdRef.current !== uid) return;
    if (getProfileCacheGeneration() !== startGeneration) return;
    if (cached) {
      setProfile(cached);
      setProfileLoading(false);

      // 💞 离线恢复搭子 ID：0 毫秒恢复绑定关系，防止搭子卡片消失 / 聊天记录被清空
      if (cached.bound_partner_id) {
        setPartnerId(cached.bound_partner_id);
      }
    }

    // 2️⃣ 云端刷新（Convex）：断网立即降级本地缓存，绝不阻塞
    try {
      if (!convexClient || !convexClient.connectionState().isWebSocketConnected) {
        throw new Error('offline');
      }
      const me = await Promise.race([
        convexClient.query(api.users.getMe, {}),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('profile-timeout')), 6000)),
      ]);

      if (profileUserIdRef.current !== uid) return;
      if (getProfileCacheGeneration() !== startGeneration) return;

      if (me) {
        const nextProfile = normalizeProfile({
          id: me.id,
          username: me.username,
          sync_id: me.syncId,
          nickname: me.nickname,
          motto: me.bio ?? null,
          avatar_url: me.avatarUrl ?? null,
          cover_url: me.coverUrl ?? null,
          bound_partner_id: me.partnerId ?? null,
          bound_partner_nickname:
            me.partnerId && cached?.bound_partner_id === me.partnerId
              ? (cached?.bound_partner_nickname ?? null)
              : null,
          last_id_modified_at: me.syncIdUpdatedAt
            ? new Date(me.syncIdUpdatedAt).toISOString()
            : null,
        });
        if (getProfileCacheGeneration() !== startGeneration) return;
        setProfile(nextProfile as ProfileCacheRecord);
        writeProfileCache(nextProfile as ProfileCacheRecord, startGeneration);

        if ((nextProfile as ProfileCacheRecord).bound_partner_id) {
          setPartnerId((nextProfile as ProfileCacheRecord).bound_partner_id as string);
        }
      }
    } catch (e) {
      console.warn('离线状态，继续使用本地缓存的个人资料');
      console.warn('⚠️ Convex 用户资料查询失败:', (e as { message?: string } | null)?.message ?? e);
    } finally {
      if (profileUserIdRef.current === uid) setProfileLoading(false);
    }
  }, [setPartnerId]);

  const loadAllData = async (): Promise<void> => {
    if (!isIdentityCurrent(originSnapshot)) return;

    userInteractedRef.current = false;

    const loadOwnerId = user?.id ?? null;
    const loadEpoch = getSessionEpoch();

    // 1️⃣ 优先秒开本地磁盘（含跨天清零），确保断网冷启动 0ms 解除白屏占位
    await loadLocal();
    if (!isIdentityCurrent(originSnapshot)) return;

    // 2️⃣ 在线时校准服务端时间（离线立即跳过，绝不卡死）；若校准后跨天则重读本地状态
    const beforeDayStr = getDateStr();
    const calibrated = await calibrate();
    if (!isIdentityCurrent(originSnapshot)) return;
    const currentDayStr = getDateStr();
    if (calibrated && currentDayStr !== beforeDayStr) {
      await loadLocal();
      if (!isIdentityCurrent(originSnapshot)) return;
    }

    // 3️⃣ 再拉云端（Convex），断网跳过云端但仍从本地缓存恢复搭子当日记录
    if (user && convexClient && convexClient.connectionState().isWebSocketConnected) {
      try {
        const me = await Promise.race([
          convexClient.query(api.users.getMe, {}),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error('health-me-timeout')), 6000)),
        ]);

        if (!isIdentityCurrent(originSnapshot)) return;
        if (me && me.id !== loadOwnerId) return;

        const pId = me?.partnerId ?? null;

        if (pId) {
          if (pId !== partnerId) {
            bindPartner(pId);
          }
          setProfile(prev => {
            if (!prev || prev.bound_partner_id === pId) return prev;
            const next = { ...prev, bound_partner_id: pId };
            writeProfileCache(next);
            return next;
          });
        } else {
          if (partnerId) {
            clearPartner(partnerId);
          }
          setProfile(prev => {
            if (!prev || !prev.bound_partner_id) return prev;
            const next = { ...prev, bound_partner_id: null, bound_partner_nickname: null };
            writeProfileCache(next);
            return next;
          });
        }

        const myData = await fetchMyRecord(currentDayStr);
        const hasLocalPending = loadOwnerId
          ? await hasPendingFor(loadOwnerId, currentDayStr)
          : false;
        if (
          myData &&
          !hasLocalPending &&
          !userInteractedRef.current &&
          isIdentityCurrent(originSnapshot) &&
          profileUserIdRef.current === loadOwnerId &&
          getSessionEpoch() === loadEpoch
        ) {
          const pendingPrefs = getPendingHealthPlanPrefs(loadOwnerId);
          hydrateFromCloud(
            {
              waterAmount: myData.water_amount,
              mealsStatus: myData.meals_status,
              maxWater: pendingPrefs?.waterGoalMl ?? myData.max_water,
              motto: pendingPrefs?.motto ?? myData.motto,
            } as HydrateFromCloudData,
            loadOwnerId,
            loadEpoch
          );
        }

        if (pId) {
          const pData = await fetchPartnerRecord(pId, currentDayStr);
          if (!isIdentityCurrent(originSnapshot)) return;
          applyPartnerRecord(pData);
        }
      } catch (e) {
        console.warn('离线状态，继续使用本地缓存的个人资料');
        console.warn('云端同步失败，降级使用本地数据', (e as { message?: string } | null)?.message ?? e);
      }
    } else if (user) {
      // 离线冷启动：从已缓存的个人资料中读取 bound_partner_id 并秒开搭子健康缓存
      const cachedProfile = await readProfileCache(user.id).catch(() => null);
      const cachedPartnerId = partnerId || cachedProfile?.bound_partner_id || null;
      if (cachedPartnerId && isIdentityCurrent(originSnapshot)) {
        await fetchPartnerRecord(cachedPartnerId, currentDayStr).catch(() => {});
      }
    }
  };

  const loadAllDataRef = useRef(loadAllData);
  useEffect(() => { loadAllDataRef.current = loadAllData; });

  useEffect(() => {
    // 仅在 userId 或 authEpoch 真实变化时立即同步加载本地数据（零 setTimeout 延迟）
    void loadAllDataRef.current();
  }, [user?.id, authEpoch]);

  // 👤 个人资料独立加载：与健康数据解耦，断网时也能第 0 帧显示缓存
  useEffect(() => {
    loadProfile();
  }, [loadProfile, user?.id, authEpoch]);

  // 🌐 监听全局断网重连信号：先补传离线待发队列，再静默校准服务器时间并刷新本人与搭子当日健康数据
  useEffect(() => {
    const listenerOrigin = originSnapshot;
    const sub = DeviceEventEmitter.addListener('SYNC_NETWORK_RECONNECTED', () => {
      void (async () => {
        await flushNow();
        if (!isIdentityCurrent(listenerOrigin)) return;
        const beforeDay = getDateStr();
        const calibrated = await calibrate().catch(() => false);
        if (!isIdentityCurrent(listenerOrigin)) return;
        const curDay = getDateStr();
        if (calibrated && curDay !== beforeDay) {
          await loadAllDataRef.current();
          return;
        }
        if (user && convexClient && convexClient.connectionState().isWebSocketConnected) {
          const hasPending = await hasPendingFor(user.id, curDay).catch(() => false);
          if (!hasPending && !userInteractedRef.current && isIdentityCurrent(listenerOrigin)) {
            const myData = await fetchMyRecord(curDay).catch(() => null);
            if (myData && isIdentityCurrent(listenerOrigin)) {
              const pendingPrefs = getPendingHealthPlanPrefs(user.id);
              hydrateFromCloud(
                {
                  waterAmount: myData.water_amount,
                  mealsStatus: myData.meals_status,
                  maxWater: pendingPrefs?.waterGoalMl ?? myData.max_water,
                  motto: pendingPrefs?.motto ?? myData.motto,
                } as HydrateFromCloudData,
                user.id,
                getSessionEpoch(),
              );
            }
          }
          if (partnerId && isIdentityCurrent(listenerOrigin)) {
            const pData = await fetchPartnerRecord(partnerId, curDay).catch(() => null);
            if (pData && isIdentityCurrent(listenerOrigin)) {
              applyPartnerRecord(pData);
            }
          }
        }
      })();
    });
    return () => sub.remove();
  }, [
    flushNow,
    calibrate,
    getDateStr,
    user,
    partnerId,
    hasPendingFor,
    fetchMyRecord,
    hydrateFromCloud,
    getSessionEpoch,
    fetchPartnerRecord,
    applyPartnerRecord,
    originSnapshot,
    isIdentityCurrent,
  ]);

  useEffect(() => {
    // 🛡️ Round 4A / CR4-02：AppState 监听器在**注册时**绑定来源身份。
    //    该 effect 依赖 [user, ...]，身份切换会重建监听器；旧监听器在 remove 前
    //    仍可能收到事件并执行在途 RPC 回调，因此每个异步边界都要用此快照校验。
    const listenerOrigin = originSnapshot;
    let fgDeferredTimer: ReturnType<typeof setTimeout> | null = null;
    let fgRafId: number | null = null;
    const cancelFgDeferred = () => {
      if (fgRafId !== null) {
        cancelAnimationFrame(fgRafId);
        fgRafId = null;
      }
      if (fgDeferredTimer) {
        clearTimeout(fgDeferredTimer);
        fgDeferredTimer = null;
      }
    };

    const subscription = AppState.addEventListener('change', nextAppState => {
      if (nextAppState === 'active') {
        // 🛡️ Round 4A / CR4-02：事件到达时先校验来源身份（同步路径）。
        if (!isIdentityCurrent(listenerOrigin)) return;

        // 延后到回前台首屏渲染与转场动画完成后再做健康数据对账，避免与观影解码/界面恢复抢占主线程
        cancelFgDeferred();
        fgRafId = requestAnimationFrame(() => {
          fgRafId = null;
          fgDeferredTimer = setTimeout(() => {
            fgDeferredTimer = null;
            if (AppState.currentState !== 'active' || !isIdentityCurrent(listenerOrigin)) return;

            // App 切回前台时仅在跨日时执行全量 loadAllData 校准（常规断网重连由 SYNC_NETWORK_RECONNECTED 统一承接，避免重复惊群）
            const currentDayStr = getDateStr();
            if (lastActiveDate && lastActiveDate !== currentDayStr) {
              loadAllDataRef.current();
            } else if (partnerId && user && convexClient && convexClient.connectionState().isWebSocketConnected) {
              fetchPartnerRecord(partnerId, currentDayStr)
                .then((rec) => {
                  if (!isIdentityCurrent(listenerOrigin)) return;
                  if (rec) applyPartnerRecord(rec);
                })
                .catch(() => {});
            }
          }, 420);
        });
      } else if (nextAppState === 'background' || nextAppState === 'inactive') {
        cancelFgDeferred();
        // 🚨 进入后台前，强制提交还在防抖队列里的数据，防止丢失
        flushNow();
      }
    });
    return () => {
      cancelFgDeferred();
      subscription.remove();
    };
  }, [
    lastActiveDate, getDateStr, flushNow, user, partnerId,
    bindPartner, clearPartner, fetchPartnerRecord, applyPartnerRecord,
    originSnapshot, isIdentityCurrent,
  ]);

  // 🔄 伴侣数据实时订阅（网络 IO 由 useHealthCloud 负责）
  //
  // 🔧 T7-H22：依赖数组必须包含 authGeneration。
  //    场景：B 与 C 解绑后再次绑定同一个人 → partnerId 的值前后完全相同，
  //    React 认为依赖未变、不会重建 effect；而解绑时旧订阅已被 cleanup 移除，
  //    结果就是「没有任何订阅存活」，对方打卡/饮水/饮食都不再实时推送，
  //    只有重启 App（走 loadAllData 一次性快照）才能看到数据。
  //    authGeneration 是 state，bindPartner / clearPartner 都会自增它，
  //    因此重绑同一人时也会触发本 effect 重建订阅。
  //
  // 🛡️ TASK-P0.3 / B3-05：依赖数组必须包含 authEpoch。
  //    场景：A → 登出 → A 重新登录（partnerId 值相同、authGeneration 可能
  //    尚未自增）→ 旧订阅若不重建，会继续以旧会话身份接收事件。
  //    纳入 authEpoch 后，同账号新会话必然重建订阅，旧订阅被 cleanup 移除。
  useEffect(() => {
    if (!partnerId) return;
    return subscribePartner(partnerId, todayStr);
  }, [partnerId, todayStr, authGeneration, authEpoch, subscribePartner]);

  // 🔔 全生命周期实时感知搭子绑定与解绑（即使当前处于未绑定态，对方接受邀请也能毫秒级实时生效！）
  useEffect(() => {
    if (!user?.id) return;
    const listenerOrigin = originSnapshot;
    return subscribePartnerBinding((nextPartnerId) => {
      if (!isIdentityCurrent(listenerOrigin)) return;
      if (nextPartnerId) {
        if (nextPartnerId !== partnerId) {
          bindPartner(nextPartnerId);
          setProfile((prev) => {
            if (!prev || prev.bound_partner_id === nextPartnerId) return prev;
            const next = { ...prev, bound_partner_id: nextPartnerId };
            writeProfileCache(next);
            return next;
          });
          fetchPartnerRecord(nextPartnerId, getDateStr())
            .then((rec) => {
              if (!isIdentityCurrent(listenerOrigin)) return;
              if (rec) applyPartnerRecord(rec);
            })
            .catch(() => {});
        }
      } else if (partnerId) {
        clearPartner(partnerId);
        setProfile((prev) => {
          if (!prev || !prev.bound_partner_id) return prev;
          const next = { ...prev, bound_partner_id: null, bound_partner_nickname: null };
          writeProfileCache(next);
          return next;
        });
      }
    });
  }, [
    user?.id,
    partnerId,
    authEpoch,
    subscribePartnerBinding,
    bindPartner,
    clearPartner,
    fetchPartnerRecord,
    applyPartnerRecord,
    getDateStr,
    originSnapshot,
    isIdentityCurrent,
  ]);

  // 🎯 饮水写入：本地 state 立即更新（零延迟，数字不跳动）+ 云端 500ms 防抖同步
  //
  // 旧实现的两个问题：
  //   1. 每次点击都立刻调用 syncToCloud，长按连加时会产生大量 upsert 请求；
  //   2. 依赖 [waterAmount] 闭包，长按 setInterval 内连续调用时读到的是过期值，
  //      导致「加了又跳回去」的数字抖动。
  //
  // 新实现：
  //   · waterAmountRef 始终持有最新值，任何时刻的增量都基于真实当前值计算；
  //   · setWater 只写本地 state + 落盘（纯本地，无网络）；
  //   · 云端同步统一走 500ms 防抖，用户停手后才真正发请求。
  const waterAmountRef = useRef(waterAmount);
  useEffect(() => { waterAmountRef.current = waterAmount; }, [waterAmount]);

  const maxWaterRef = useRef(maxWater);
  useEffect(() => { maxWaterRef.current = maxWater; }, [maxWater]);

  const mealsStatusRef = useRef(mealsStatus);
  useEffect(() => { mealsStatusRef.current = mealsStatus; }, [mealsStatus]);

  // 云端同步防抖定时器（500ms）
  const waterSyncTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => {
    if (waterSyncTimerRef.current) clearTimeout(waterSyncTimerRef.current);
  }, []);

  // 🛡️ BUG-01（D-11 / L4 ROUND2 BLOCK-01）：日期归属守卫。
  //    本地 water/meals 是**单槽位**（非按日期存储），其真实所属日期是
  //    `lastActiveDate`（加载时的日期）。当手机时钟被回拨到更早的日期
  //    （`getDateStr() < lastActiveDate`）时，当前操作归属**无法确定**：
  //      · 若按 getDateStr() 归属 → 会把「D0 的 800 + 1 = 801」写进历史 D1，污染 D1；
  //      · 若按 lastActiveDate 归属 → 会把 801 写回 D0，破坏 D0 的 800。
  //    两种归属都可能造成不可解释的数据错位。因此**回拨期间一律不自动同步云端**，
  //    仅保留本地（用户可见），待日期恢复正常后再按正常路径同步。
  //    在线校准成功时 getDateStr() 返回服务器真实日期，若与 lastActiveDate 一致
  //    则不属于回拨，正常同步（可解释：用户确实在该日期操作）。
  const isBackwardSkew = useCallback(() => {
    if (!lastActiveDate) return false;
    // YYYY-MM-DD 字符串可直接按字典序比较（等价于日期先后）
    return getDateStr() < lastActiveDate;
  }, [getDateStr, lastActiveDate]);

  // 🛡️ T6-B 第三轮复审 15-01：scheduleWaterSync 在**排队时**捕获身份快照，
  //    定时器真正触发时再校验一次。身份已切换（旧会话回调）则丢弃，绝不把
  //    旧会话的饮水值同步到云端（避免「本地被拒、云端却仍排队」的错位）。
  const scheduleWaterSync = useCallback((nextWater: number, snapshot: IdentitySnapshot) => {
    // 🛡️ TASK-P0.3 / B4-L4-R1（L4-03 / I-10）：**排队即入队落盘**。
    //    旧实现只在 500ms 定时器触发后才 syncToCloud → persistPending，
    //    导致「用户点击后 500ms 内进程被杀」时磁盘无 Pending，冷启动无法恢复，
    //    且旧云端快照会覆盖本地新值（L4-03 复现：点击后本地 401，Pending 为 null）。
    //    修复：在防抖排队时立即 enqueuePending（写内存 + 落盘），把持久化窗口
    //    从「整个 500ms 防抖期」压缩到「setState 之后、AsyncStorage 写入之前」。
    //    500ms 定时器只负责触发 flush（scheduleFlush），不再承担落盘职责。
    if (!isIdentityCurrent(snapshot)) return;
    // 🛡️ BUG-01（D-11 / BLOCK-01）：回拨期间归属不确定 → 不同步云端，仅保留本地。
    if (isBackwardSkew()) return;
    // 🛡️ BUG-01（D-11）：传入 todayStr（本地数据实际所属日期），
    //    避免系统时间回拨时 getDateStr() 漂移导致云端记录日期错位。
    enqueuePending(nextWater, mealsStatusRef.current, todayStr);
    if (waterSyncTimerRef.current) clearTimeout(waterSyncTimerRef.current);
    waterSyncTimerRef.current = setTimeout(() => {
      waterSyncTimerRef.current = null;
      if (!isIdentityCurrent(snapshot)) return;
      scheduleFlush();
    }, 500);
  }, [enqueuePending, scheduleFlush, isIdentityCurrent, todayStr, isBackwardSkew]);

  /**
   * 统一的饮水写入入口。
   * @param val 目标值或 updater
   * @param options sync=false 时只写本地（长按连加过程中使用）
   */
  const setWaterDirect = useCallback((
    val: number | ((prev: number) => number),
    options: { sync?: boolean } = {}
  ) => {
    const { sync = true } = options;
    // 🛡️ Round 4A / CR4-01：校验**回调创建时**的身份（originSnapshot），
    //    而不是执行时的实时身份。旧会话回调（A 的 setWaterDirect 在切到 B 后
    //    才触发）必须整体 fail-closed——不写 shadow ref、不 setState、不排队云端同步。
    //    关键：校验必须先于 waterAmountRef.current 的写入，否则即使 storage 拒绝落盘，
    //    shadow ref 也已被旧会话污染，导致新会话下一次合法增量基于错误基数。
    if (!isIdentityCurrent(originSnapshot)) return;
    // 🍎 BLOCK-B（D-11 / L4 ROUND3）：回拨期间日期不可信 → **拒绝写入**。
    //    单槽位结构下，回拨期间的增量既无法安全归属（写 D1 会污染历史、写 D0 会
    //    破坏 D0），也无法在恢复后保证不丢失（旧实现：本地 801 落盘，恢复后云端
    //    800 覆盖 → 静默丢失）。因此这里 fail-closed：不改本地、不落盘、不排队，
    //    绝不「显示成功后又悄悄丢失」。在线且服务器时间可信时 getDateStr() 返回
    //    真实日期，与 lastActiveDate 一致 → 不触发本守卫，正常操作不受影响。
    if (isBackwardSkew()) {
      // 🍎 FINAL-2：拒绝时给出用户可见提示（替代 console.warn），不写本地/不落盘/不排队。
      rejectDueToSkew();
      return;
    }

    const prev = waterAmountRef.current;
    const raw = typeof val === 'function' ? val(prev) : val;
    const nextVal = Math.min(maxWaterRef.current, Math.max(0, Math.round(raw)));
    if (prev === nextVal) return;

    // ① 本地立即生效（同步 ref，保证下一次增量基于最新值）
    waterAmountRef.current = nextVal;
    setWater(nextVal);

    // ② 云端防抖同步（携带创建时身份快照，触发时二次校验）
    if (sync) scheduleWaterSync(nextVal, originSnapshot);
  }, [originSnapshot, isIdentityCurrent, setWater, scheduleWaterSync, isBackwardSkew, rejectDueToSkew]);

  // 顺序：① storage 纯本地修改 → ② Haptics → ③ cloud.syncToCloud（防抖）
  // 🛡️ Round 4A 收尾 / R4A-02：包装回调必须在**任何副作用之前**校验创建时身份。
  //    旧实现先无条件写 userInteractedRef.current = true，再调 setWaterDirect。
  //    旧会话（A）的包装回调在切到 B 后执行时，即使 setWaterDirect 内部 fail-closed，
  //    userInteractedRef 已被污染为 true → B 的云端 hydrate 被永久拦截。
  //    这里把身份校验提到最前（早于 ref 写入 / 触感 / 状态更新），复用 originSnapshot。
  // 🍎 FINAL-2（P0.3 FINAL L4 收尾）：回拨期间拒绝写入时，**不得**提前设置
  //    userInteractedRef（否则会永久拦截云端 hydrate），也**不得**触发触感
  //    （否则等于给出「成功」反馈）。因此把 isBackwardSkew() 校验提到最前，
  //    早于 ref 写入与 Haptics；拒绝时仅设置用户可见提示。
  const handleAddWater = useCallback(() => {
    if (!isIdentityCurrent(originSnapshot)) return;
    if (isBackwardSkew()) { rejectDueToSkew(); return; }
    userInteractedRef.current = true;
    setWaterDirect(prev => prev + 1);
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  }, [setWaterDirect, originSnapshot, isIdentityCurrent, isBackwardSkew, rejectDueToSkew]);

  const handleMinusWater = useCallback(() => {
    if (!isIdentityCurrent(originSnapshot)) return;
    if (isBackwardSkew()) { rejectDueToSkew(); return; }
    userInteractedRef.current = true;
    setWaterDirect(prev => Math.max(0, prev - 1));
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
  }, [setWaterDirect, originSnapshot, isIdentityCurrent, isBackwardSkew, rejectDueToSkew]);

  const confirmCheck = useCallback(async () => {
    // 🛡️ Round 4A 收尾 / R4A-01：selectedMeal 内部存 { meal, ownerKey }，
    //    这里必须使用「按当前身份派生」的餐次名，身份不符时视为未选中。
    const meal = visibleSelectedMeal;
    if (!meal || mealsStatus[meal]) return;
    // 🛡️ Round 4A / CR4-01：校验**回调创建时**身份（originSnapshot），
    //    旧会话回调必须整体 fail-closed——不 setState、不排队云端同步、
    //    不发伴侣通知。否则 storage 侧虽已拒绝写盘，云端仍会收到旧账号的打卡。
    if (!isIdentityCurrent(originSnapshot)) return;
    // 🍎 BLOCK-B（D-11 / L4 ROUND3）：回拨期间日期不可信 → 拒绝打卡写入。
    //    与 setWaterDirect 同理：单槽位下无法安全归属，禁止「假成功」。
    if (isBackwardSkew()) {
      // 🍎 FINAL-2：拒绝时给出用户可见提示（替代 console.warn）。
      rejectDueToSkew();
      return;
    }
    // 🛡️ Round 4A 收尾 / R4A-02（修复 2）：捕获本次操作所属的「选中实例」。
    //    异步返回后必须同时校验身份 + 实例仍有效，否则会清空新会话的选择。
    const selectionIdAtStart = selectedMeal ? selectedMeal.selectionId : null;
    userInteractedRef.current = true;

    // ① storage 纯本地修改（同步更新 shadow ref 防饮水+三餐连点竞态）→ ② Haptics → ③ cloud.syncToCloud → ④ 立即关闭弹窗
    const newMeals: MealsStatus = { ...mealsStatusRef.current, [meal]: true };
    mealsStatusRef.current = newMeals;
    setMeals(newMeals);
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    if (!isBackwardSkew()) syncToCloud(waterAmountRef.current, newMeals, todayStr);
    setSelectedMeal(prev => {
      if (!prev) return prev;
      if (prev.selectionId !== selectionIdAtStart) return prev;
      return null;
    });

    // 伴侣通知（后台异步非阻塞，断网跳过）
    if (user && convexClient && convexClient.connectionState().isWebSocketConnected) {
      let targetId = partnerId;
      if (!targetId) {
        try {
          const me = await Promise.race([
            convexClient.query(api.users.getMe, {}),
            new Promise<never>((_, reject) => setTimeout(() => reject(new Error('partner-lookup-timeout')), 5000)),
          ]);
          if (!isIdentityCurrent(originSnapshot)) return;
          targetId = me?.partnerId ?? null;
          if (targetId) bindPartner(targetId);
        } catch (e) {
          console.warn('⚠️ 打卡时解析搭子 ID 失败:', (e as { message?: string } | null)?.message ?? e);
        }
      }

      if (!isIdentityCurrent(originSnapshot)) return;

      if (targetId) {
        void sendPushNotification(targetId, '', `完成了 ${meal} 饮食打卡`, { type: 'health' });
      }
    }
  }, [visibleSelectedMeal, selectedMeal, mealsStatus, user, partnerId, bindPartner, syncToCloud, setMeals, originSnapshot, isIdentityCurrent, isBackwardSkew, rejectDueToSkew, todayStr]);

  const undoCheck = useCallback(() => {
    // 🛡️ Round 4A 收尾 / R4A-01：同 confirmCheck，使用按当前身份派生的餐次名。
    const meal = visibleSelectedMeal;
    if (!meal || !mealsStatus[meal]) return;
    // 🛡️ Round 4A / CR4-01：校验**回调创建时**身份（originSnapshot），
    //    旧会话回调必须整体 fail-closed——不 setState、不排队云端同步。
    if (!isIdentityCurrent(originSnapshot)) return;
    // 🍎 BLOCK-B（D-11 / L4 ROUND3）：回拨期间日期不可信 → 拒绝撤销打卡写入。
    if (isBackwardSkew()) {
      // 🍎 FINAL-2：拒绝时给出用户可见提示（替代 console.warn）。
      rejectDueToSkew();
      return;
    }
    // 🛡️ Round 4A 收尾 / R4A-02（修复 2）：捕获本次操作所属的「选中实例」。
    const selectionIdAtStart = selectedMeal ? selectedMeal.selectionId : null;
    userInteractedRef.current = true;

    // ① storage 纯本地修改（同步更新 shadow ref）→ ② Haptics → ③ cloud.syncToCloud（防抖）
    const newMeals: MealsStatus = { ...mealsStatusRef.current, [meal]: false };
    mealsStatusRef.current = newMeals;
    setMeals(newMeals);
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    // 🛡️ BLOCK-01：回拨期间归属不确定 → 不同步云端，仅保留本地。
    if (!isBackwardSkew()) syncToCloud(waterAmountRef.current, newMeals, todayStr);
    // 🛡️ Round 4A 收尾 / R4A-02（修复 2）：仅当实例仍是本次操作对应的实例才清理，
    //    避免误清空同账号新打开的餐次选择。
    setSelectedMeal(prev => {
      if (!prev) return prev;
      if (prev.selectionId !== selectionIdAtStart) return prev;
      return null;
    });
  }, [visibleSelectedMeal, selectedMeal, mealsStatus, syncToCloud, setMeals, originSnapshot, isIdentityCurrent, isBackwardSkew, rejectDueToSkew, todayStr]);

  /**
   * 解绑/绑定后强制刷新伴侣关系（供 bind_partner 等页面调用）。
   * 直接查库而不是依赖本地缓存，确保 UI 立刻反映最新绑定状态。
   * @param nextPartnerId 已知的新伴侣 ID；传 null 表示解绑
   */
  const refreshPartner = useCallback(async (nextPartnerId: string | null = null) => {
    if (!user) return;
    // 🛡️ Round 4A / CR4-01：校验**回调创建时**身份（originSnapshot）。
    //    该回调由 bind_partner / ChatRoomInner 等页面在 await 之后调用，
    //    旧会话闭包在切号后执行会直接 clearPartner / bindPartner / applyPartnerRecord，
    //    把 A 的搭子关系写进 B。必须在任何副作用之前 fail-closed。
    if (!isIdentityCurrent(originSnapshot)) return;
    try {
      if (!nextPartnerId) {
        // 解绑：清空 partnerId + partnerData + 本地健康缓存镜像，首页卡片立即消失
        // 传入旧 partnerId 以便清理其缓存键
        clearPartner(partnerId);
        setProfile(prev => {
          if (!prev || !prev.bound_partner_id) return prev;
          const next = { ...prev, bound_partner_id: null };
          writeProfileCache(next);
          return next;
        });
        return;
      }
      // 绑定/换绑：作废旧代际的在途请求后再拉取新搭子数据
      bindPartner(nextPartnerId);
      const pData = await fetchPartnerRecord(nextPartnerId, getDateStr());
      // 🛡️ Round 4A / CR4-01：await 期间身份可能已切换，落库前再校验一次。
      if (!isIdentityCurrent(originSnapshot)) return;
      if (pData) applyPartnerRecord(pData);
    } catch (e) {
      console.warn('⚠️ 刷新伴侣关系失败:', (e as { message?: string } | null)?.message ?? e);
    }
  }, [user, partnerId, clearPartner, bindPartner, fetchPartnerRecord, applyPartnerRecord, getDateStr, originSnapshot, isIdentityCurrent]);

  const updateMaxWater = useCallback((val: number) => {
    if (!isIdentityCurrent(originSnapshot)) return;
    setMaxWater(val);
    if (user?.id && Number.isFinite(val) && val > 0) {
      const rounded = Math.round(val);
      enqueueOutboxOp(user.id, {
        kind: 'health.patchPlanPrefs',
        payload: { waterGoalMl: rounded },
      });
    }
  }, [setMaxWater, user, originSnapshot, isIdentityCurrent]);
  const updateMotto = useCallback((text: string) => {
    if (!isIdentityCurrent(originSnapshot)) return;
    setMotto(text);
    if (user?.id) {
      // 仅更新健康首页寄语，不再误覆盖个人资料个性签名（users.bio），且走离线队列断网也可改
      enqueueOutboxOp(user.id, {
        kind: 'health.patchPlanPrefs',
        payload: { motto: text },
      });
    }
  }, [setMotto, user, originSnapshot, isIdentityCurrent]);
  const updateMealGuide = useCallback((meal: MealName, text: string) => { setMealGuide(meal, text); }, [setMealGuide]);

  // 顺序：① storage 纯本地重置 → ② Haptics → ③ cloud.syncToCloud（防抖）
  const resetToday = useCallback(() => {
    // 🛡️ Round 4A / CR4-01：校验**回调创建时**身份（originSnapshot），
    //    旧会话回调必须整体 fail-closed，避免把「重置」写进新账号本地与云端。
    if (!isIdentityCurrent(originSnapshot)) return;
    // 🍎 BLOCK-B（D-11 / L4 ROUND3）：回拨期间日期不可信 → 拒绝重置写入。
    if (isBackwardSkew()) {
      // 🍎 FINAL-2：拒绝时给出用户可见提示（替代 console.warn）。
      rejectDueToSkew();
      return;
    }
    userInteractedRef.current = true;
    const emptyMeals: MealsStatus = { '早餐': false, '午餐': false, '晚餐': false };
    waterAmountRef.current = 0;
    mealsStatusRef.current = emptyMeals;
    resetTodayLocal();
    Haptics.notificationAsync(Haptics.NotificationFeedbackType.Warning);
    // 🛡️ BLOCK-01：回拨期间归属不确定 → 不同步云端，仅保留本地重置。
    if (!isBackwardSkew()) syncToCloud(0, emptyMeals, todayStr);
  }, [syncToCloud, resetTodayLocal, originSnapshot, isIdentityCurrent, isBackwardSkew, rejectDueToSkew, todayStr]);

  // 🛡️ Round 4A 收尾 / R4A-01：饮食详情选中态必须绑定「回调创建时身份」。
  //    旧实现 openMeal / closeMeal 无任何身份校验，A 的旧闭包在切到 B 后执行
  //    仍能打开/关闭 B 的弹窗（跨会话残留）。这里复用 originSnapshot 机制 fail-closed。
  const openMeal = useCallback((meal: MealName) => {
    if (!isIdentityCurrent(originSnapshot)) return;
    Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    // 🛡️ Round 4A 收尾 / R4A-02（修复 2）：每次打开生成唯一 selectionId，
    //    使异步回调能区分「同一餐次的不同打开实例」。
    selectionSeqRef.current += 1;
    setSelectedMeal({
      meal,
      ownerKey: `${originSnapshot.userId ?? ''}::${originSnapshot.epoch}`,
      selectionId: selectionSeqRef.current,
    });
  }, [originSnapshot, isIdentityCurrent]);
  const closeMeal = useCallback(() => {
    if (!isIdentityCurrent(originSnapshot)) return;
    setSelectedMeal(null);
  }, [originSnapshot, isIdentityCurrent]);

  // 🛡️ Round 4A 收尾 / R4A-03（修复 1）：向组件暴露「当前选中态所属身份」。
  //    MealDetailSheet 需要它来区分「合法用户关闭」与「身份失效关闭」：
  //    两者都会让 meal 变 null，仅凭 meal 字符串无法区分。
  //    身份切换时 ownerKey 变化 → 组件据此立即作废退出动画的可见性保持。
  const selectedMealOwnerKey = selectedMeal ? selectedMeal.ownerKey : null;

  // 🛡️ Round 4A 最终封版 / FINAL-03 + FINAL-04：**当前认证身份**（唯一权威）。
  //    语义必须与 selectedMealOwnerKey 严格区分：
  //      · currentSessionOwnerKey = 当前 userId + authEpoch，**不**从 selectedMeal 反向推断；
  //        关闭/确认/撤销后 selectedMeal 变 null，它依然保持为当前身份（不会变 null）。
  //      · selectedMealOwnerKey = 「选中态所属身份」，关闭后为 null。
  //    旧实现把后者当作「当前身份」传给 Modal，导致：
  //      FINAL-03：正常关闭后 ownerKey 变 null → Modal 认为身份失效 → 退出动画被截断；
  //      FINAL-04：切号后 selectedMeal 仍保留 A 的对象 → ownerKey 仍是 A →
  //                Modal 误判「身份未变」→ 继续展示 A 的弹窗。
  //    登出时 user 为 null → currentOwnerKey 变为 '::epoch'，与任何已打开会话都不相等，
  //    旧会话的关闭动画自然失效（安全失效）。
  // 🛡️ 同时暴露 selectedMealSelectionId：同账号连续打开同一餐次时 ownerKey 不变，
  //    必须靠 selectionId 区分「不同选择实例」，否则旧关闭动画会误关新实例。
  const selectedMealSelectionId = selectedMeal ? selectedMeal.selectionId : null;

  const value = useMemo<HealthContextValue>(() => ({
    isInitialized: isLoaded, isDoneToday, selectedMeal: visibleSelectedMeal, selectedMealOwnerKey,
    // 🛡️ FINAL-03 / FINAL-04：当前认证身份（不随 selectedMeal 变 null）+ 当前选择实例
    currentSessionOwnerKey: currentOwnerKey, selectedMealSelectionId,
    mealsStatus, waterAmount, maxWater, streakDays, motto, mealGuides, partnerData, partnerId,
    profile, profileLoading, refreshProfile: loadProfile,
    // 🍎 FINAL-2：D-11 拒绝操作的用户可见提示（null=无提示）+ 清除函数。
    dateAnomalyNotice, clearDateAnomalyNotice,
    openMeal, closeMeal, confirmCheck, undoCheck, handleAddWater, handleMinusWater, setWaterDirect, updateMaxWater, updateMotto, updateMealGuide, resetToday, refreshPartner
  }), [
    isLoaded, isDoneToday, visibleSelectedMeal, selectedMealOwnerKey, currentOwnerKey, selectedMealSelectionId,
    mealsStatus, waterAmount, maxWater, streakDays, motto, mealGuides, partnerData, partnerId,
    profile, profileLoading, loadProfile,
    dateAnomalyNotice, clearDateAnomalyNotice,
    openMeal, closeMeal, confirmCheck, undoCheck, handleAddWater, handleMinusWater, setWaterDirect, updateMaxWater, updateMotto, updateMealGuide, resetToday, refreshPartner
  ]);

  return <HealthContext.Provider value={value}>{children}</HealthContext.Provider>;
}

// ⚠️ 与迁移前 JS 严格一致：直接返回 useContext 结果，Provider 之外返回 undefined，
//    **不抛错**。返回类型显式声明为可能 undefined，由调用方自行处理。
export function useHealthData(): HealthContextValue | undefined {
  return useContext(HealthContext);
}
// --- END OF FILE src/hooks/useHealthData.tsx ---
