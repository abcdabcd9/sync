// --- START OF FILE src/hooks/browser/useSkipIntroOutro.ts ---
// ============================================================================
// Sync Cinema V1.1 — 跳过片头 / 片尾设置持久化 Hook
//
// 职责：
//   · 按 owner（userId）+ authEpoch 隔离，读写 AsyncStorage 中的设置表；
//   · 设置表结构：{ 'show:<vodId>:<sourceId>': { introEnabled, introSeconds, ... } }
//   · 同一部剧的所有集共享同一份设置（showKey 与集数无关）；
//   · 账号切换 / 登出时清空内存态，绝不跨账号泄漏；
//   · 无 owner 时安全降级：不读不写（返回默认设置，写入为 no-op）。
//
// 设计参考：src/hooks/browser/useWatchHistory.js 的模块级共享 store 模式，
//   保证同一账号下多个组件实例看到一致的设置，且磁盘写入串行化。
// ============================================================================
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import {
  buildSkipSettingsKey,
  normalizeSettingsTable,
  readShowSettings,
  writeShowSettings,
  type SkipSettings,
  type SkipSettingsTable,
} from './skipIntroOutroLogic';

// ---------------------------------------------------------------------------
// 模块级共享 store（按 ownerKey 分桶）
// ---------------------------------------------------------------------------
// 结构：Map<ownerKey, { table, version, loaded, loading, subscribers:Set<fn> }>
type StoreSubscriber = (table: SkipSettingsTable, version: number) => void;
interface SkipSettingsStore {
  table: SkipSettingsTable;
  version: number;
  loaded: boolean;
  loading: Promise<SkipSettingsTable> | null;
  subscribers: Set<StoreSubscriber>;
}

const sharedStores = new Map<string, SkipSettingsStore>();

function getStore(ownerKey: string) {
  let store = sharedStores.get(ownerKey);
  if (!store) {
    store = {
      table: {},
      version: 0,
      loaded: false,
      loading: null,
      subscribers: new Set(),
    };
    sharedStores.set(ownerKey, store);
  }
  return store;
}

function notify(ownerKey: string, store: SkipSettingsStore) {
  store.subscribers.forEach((fn) => {
    try { fn(store.table, store.version); } catch { /* 订阅者异常不影响其它订阅者 */ }
  });
}

function subscribe(ownerKey: string, fn: StoreSubscriber) {
  const store = getStore(ownerKey);
  store.subscribers.add(fn);
  return () => { store.subscribers.delete(fn); };
}

// ---------------------------------------------------------------------------
// 磁盘读写（串行化，避免并发覆盖）
// ---------------------------------------------------------------------------

async function loadFromDisk(ownerKey: string, store: SkipSettingsStore) {
  if (store.loaded) return store.table;
  if (store.loading) return store.loading;
  store.loading = (async () => {
    try {
      const raw = await AsyncStorage.getItem(ownerKey);
      const parsed = raw ? JSON.parse(raw) : {};
      store.table = normalizeSettingsTable(parsed);
    } catch {
      // 读取失败 / JSON 损坏 → 安全降级为空表（不抛异常、不清空磁盘）
      store.table = {};
    } finally {
      store.loaded = true;
      store.loading = null;
    }
    return store.table;
  })();
  return store.loading;
}

async function persist(ownerKey: string, store: SkipSettingsStore, versionAtWrite: number) {
  // 版本闸门：若写入期间又有新写入，旧写入直接放弃（以最新为准）
  if (versionAtWrite !== store.version) return;
  try {
    await AsyncStorage.setItem(ownerKey, JSON.stringify(store.table));
  } catch {
    // 写入失败静默降级：内存态仍可用，下次写入会重试
  }
}

/** 供冷启动水合预热跳过片头片尾配置 */
export async function preloadSkipIntroOutro(userId: string | null | undefined): Promise<void> {
  const ownerKey = buildSkipSettingsKey(userId ?? null);
  if (!ownerKey) return;
  await loadFromDisk(ownerKey, getStore(ownerKey));
}

export function clearSkipIntroOutroMemory(userId: string | null | undefined): void {
  const ownerKey = buildSkipSettingsKey(userId ?? null);
  if (ownerKey) sharedStores.delete(ownerKey);
}

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

/**
 * @param {string|null} userId 当前账号 id（未登录传 null）
 * @param {number} authEpoch 身份代际（账号切换 / 重新登录时自增）
 * @returns {{
 *   settingsTable: Record<string, object>,
 *   getShowSettings: (showKey: string|null) => object,
 *   saveShowSettings: (showKey: string|null, settings: object) => void,
 *   isLoaded: boolean,
 * }}
 */
export function useSkipIntroOutro(userId: string | null = null, authEpoch = 0) {
  const ownerKey = buildSkipSettingsKey(userId);
  // 🆔 身份快照：用于拦截迟到的异步回调（A→B→A 场景）
  const epochRef = useRef(authEpoch);
  useEffect(() => { epochRef.current = authEpoch; }, [authEpoch]);

  // 📦 状态快照：{ ownerKey, table, loaded }
  //    · 用 ownerKey 一起入快照，渲染时若与当前 ownerKey 不一致 → 直接视为空表，
  //      从而无需在 effect 内同步 setState 做「重置」（避免级联渲染）。
  const [snapshot, setSnapshot] = useState<{ ownerKey: string | null; table: SkipSettingsTable; loaded: boolean }>(() => {
    if (!ownerKey) return { ownerKey: null, table: {}, loaded: true };
    const store = getStore(ownerKey);
    return { ownerKey, table: store.table, loaded: store.loaded };
  });

  // 派生：ownerKey 不匹配时安全降级为空表（账号切换瞬间的过渡态）
  //   用 useMemo 固定引用，避免下游 useCallback 依赖每次渲染都变化。
  const ownerMatched = !!ownerKey && snapshot.ownerKey === ownerKey;
  const settingsTable = useMemo(
    () => (ownerMatched ? snapshot.table : {}),
    [ownerMatched, snapshot.table]
  );
  const isLoaded = ownerMatched ? snapshot.loaded : !ownerKey;

  // 🔄 owner 变化（含账号切换）→ 订阅共享 store 并触发磁盘加载
  //    · 不在 effect 内同步 setState：初始快照由 useState 惰性初始化提供，
  //      后续更新全部来自订阅回调 / 异步加载回调（外部系统 → React）。
  useEffect(() => {
    if (!ownerKey) return undefined;
    const store = getStore(ownerKey);

    let cancelled = false;
    const unsub = subscribe(ownerKey, (table) => {
      if (cancelled) return;
      setSnapshot({ ownerKey, table, loaded: true });
    });

    loadFromDisk(ownerKey, store).then((table) => {
      if (cancelled) return;
      // 🛡️ 迟到的加载结果必须校验身份代际，避免旧账号数据写入新会话
      if (epochRef.current !== authEpoch) return;
      setSnapshot({ ownerKey, table, loaded: true });
    });

    return () => {
      cancelled = true;
      unsub();
    };
  }, [ownerKey, authEpoch]);

  /** 读取某部剧的设置（找不到返回默认值） */
  const getShowSettings = useCallback(
    (showKey: string | null) => readShowSettings(settingsTable, showKey),
    [settingsTable]
  );

  /** 保存某部剧的设置（按 owner + showKey 隔离） */
  const saveShowSettings = useCallback(
    (showKey: string | null, settings: SkipSettings) => {
      if (!ownerKey) return; // 无 owner → 安全降级，不持久化
      if (!showKey) return; // 无法确定剧集 → 不持久化
      const store = getStore(ownerKey);
      const nextTable = writeShowSettings(store.table, showKey, settings);
      store.table = nextTable;
      store.version += 1;
      store.loaded = true;
      const versionAtWrite = store.version;
      setSnapshot({ ownerKey, table: nextTable, loaded: true });
      notify(ownerKey, store);
      persist(ownerKey, store, versionAtWrite);
    },
    [ownerKey]
  );

  return { settingsTable, getShowSettings, saveShowSettings, isLoaded };
}

export default useSkipIntroOutro;
// --- END OF FILE src/hooks/browser/useSkipIntroOutro.ts ---
