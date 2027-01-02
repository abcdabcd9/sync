import * as SecureStore from 'expo-secure-store';
import { ConvexHttpClient } from 'convex/browser';
import { api } from '../../convex/_generated/api';

/**
 * 硬件加密多账号会话保险箱（基于 iOS Keychain / Android Keystore `expo-secure-store`）
 *
 * - 仅保存 Convex Auth 签发的 `{ accessToken, refreshToken }`，绝不保存明文密码；
 * - 每个 userId 配备独立异步互斥锁，且刷新/吊销走独立 `ConvexHttpClient`（绝不复用 WebSocket 客户端，彻底杜绝 setAuth 8s 死锁与离线队列回放作废 RT）；
 * - 暴露 `mirrorActiveStorageToken` 给 `convexSecureStorage.setItem`，仅当成对新双令牌齐备后才落盘，杜绝跨账号拼接污染。
 */
export interface VaultedSessionTokens {
  accessToken: string;
  refreshToken: string;
  refreshTokenExpiresAt?: number;
  updatedAt: number;
}

const KEYCHAIN_ACCESSIBLE =
  typeof SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY === 'number'
    ? SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY
    : undefined;
const KEYCHAIN_OPTIONS: SecureStore.SecureStoreOptions | undefined =
  KEYCHAIN_ACCESSIBLE !== undefined
    ? { keychainAccessible: KEYCHAIN_ACCESSIBLE }
    : undefined;

function isIosKeychainTransientError(err: unknown): boolean {
  const msg =
    typeof err === 'object' && err !== null && 'message' in err
      ? String((err as { message?: unknown }).message ?? '')
      : String(err ?? '');
  return /user interaction is not allowed/i.test(msg);
}

async function retryKeychainOp<T>(op: () => Promise<T>): Promise<T> {
  const delays = [120, 250, 450];
  let lastErr: unknown;
  for (let attempt = 0; attempt <= delays.length; attempt += 1) {
    try {
      return await op();
    } catch (err) {
      lastErr = err;
      if (!isIosKeychainTransientError(err) || attempt === delays.length) {
        throw err;
      }
      await new Promise((resolve) => setTimeout(resolve, delays[attempt]));
    }
  }
  throw lastErr;
}

function vaultKeyForUser(userId: string): string {
  return `cvx_vault_${userId.replace(/[^A-Za-z0-9._-]/g, '_')}`;
}

let activeVaultUserId: string | null = null;
const pendingActiveDraft: {
  accessToken: string | null;
  refreshToken: string | null;
  accessUpdatedAt: number;
  refreshUpdatedAt: number;
} = {
  accessToken: null,
  refreshToken: null,
  accessUpdatedAt: 0,
  refreshUpdatedAt: 0,
};

export function clearActiveVaultDraft(): void {
  pendingActiveDraft.accessToken = null;
  pendingActiveDraft.refreshToken = null;
  pendingActiveDraft.accessUpdatedAt = 0;
  pendingActiveDraft.refreshUpdatedAt = 0;
}

// 按 userId 串行化读写与刷新，彻底消除 Refresh Token 轮转竞争
const userLocks = new Map<string, Promise<unknown>>();
const vaultChangeListeners = new Set<() => void>();
// 同步内存镜像：记录各账号是否拥有免密保险箱会话，避免切换账号页每次冷开闪烁「需验证 → 免密切换」
const vaultPresenceCache = new Map<string, boolean>();

export function getAccountSessionSync(userId: string): boolean | undefined {
  return vaultPresenceCache.get(userId);
}

export function getVaultPresenceSnapshot(): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const [k, v] of vaultPresenceCache.entries()) {
    out[k] = v;
  }
  return out;
}

function notifyVaultChange(): void {
  for (const fn of vaultChangeListeners) {
    try {
      fn();
    } catch {}
  }
}

export function subscribeAccountVault(listener: () => void): () => void {
  vaultChangeListeners.add(listener);
  return () => {
    vaultChangeListeners.delete(listener);
  };
}

export async function withAccountVaultLock<T>(
  userId: string,
  fn: () => Promise<T>,
): Promise<T> {
  const prev = userLocks.get(userId) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const chained = prev.catch(() => {}).then(() => gate);
  userLocks.set(userId, chained);

  await prev.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
    if (userLocks.get(userId) === chained) {
      userLocks.delete(userId);
    }
  }
}

async function readRawVault(userId: string): Promise<VaultedSessionTokens | null> {
  try {
    const key = vaultKeyForUser(userId);
    const raw = await retryKeychainOp(() =>
      KEYCHAIN_OPTIONS
        ? SecureStore.getItemAsync(key, KEYCHAIN_OPTIONS)
        : SecureStore.getItemAsync(key),
    );
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<VaultedSessionTokens> | null;
    if (
      parsed &&
      typeof parsed.accessToken === 'string' &&
      parsed.accessToken.length > 0 &&
      typeof parsed.refreshToken === 'string' &&
      parsed.refreshToken.length > 0
    ) {
      return {
        accessToken: parsed.accessToken,
        refreshToken: parsed.refreshToken,
        refreshTokenExpiresAt:
          typeof parsed.refreshTokenExpiresAt === 'number'
            ? parsed.refreshTokenExpiresAt
            : undefined,
        updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : Date.now(),
      };
    }
    return null;
  } catch {
    return null;
  }
}

async function writeRawVault(userId: string, tokens: VaultedSessionTokens): Promise<void> {
  const key = vaultKeyForUser(userId);
  const serialized = JSON.stringify(tokens);
  await retryKeychainOp(() =>
    KEYCHAIN_OPTIONS
      ? SecureStore.setItemAsync(key, serialized, KEYCHAIN_OPTIONS)
      : SecureStore.setItemAsync(key, serialized),
  );
  vaultPresenceCache.set(userId, true);
}

async function deleteRawVault(userId: string): Promise<void> {
  try {
    const key = vaultKeyForUser(userId);
    await retryKeychainOp(() =>
      KEYCHAIN_OPTIONS
        ? SecureStore.deleteItemAsync(key, KEYCHAIN_OPTIONS)
        : SecureStore.deleteItemAsync(key),
    );
  } catch {}
  vaultPresenceCache.set(userId, false);
}

/** 冷启动并行预检已知账号的硬件保险箱免密状态，消除切换账号页首帧闪烁「需验证 → 免密切换」 */
export async function preloadAccountVaultPresence(userIds: readonly string[]): Promise<void> {
  if (!userIds || userIds.length === 0) return;
  await Promise.allSettled(
    userIds
      .filter((id): id is string => typeof id === 'string' && id.length > 0 && !vaultPresenceCache.has(id))
      .map(async (id) => {
        try {
          const res = await withAccountVaultLock(id, () => readRawVault(id));
          vaultPresenceCache.set(id, res !== null);
        } catch {}
      }),
  );
  notifyVaultChange();
}

export function setActiveVaultUserId(userId: string | null): void {
  if (activeVaultUserId !== userId) {
    // 身份切换或退出瞬间必须清空旧草稿，严禁把账号 A 残留的令牌写进账号 B 的保险箱
    clearActiveVaultDraft();
  }
  activeVaultUserId = userId;
}

/**
 * 供 `convexSecureStorage.setItem` 钩子调用：
 * 主账号登录或静默续签（每 5 分钟轮转）写入新 JWT / RefreshToken 时自动镜像到当前账号保险箱。
 * 要求 JWT 与 RefreshToken 在同一轮写入周期（≤3s 内成对到达）才落盘，杜绝新旧半套错配。
 */
export function mirrorActiveStorageToken(rawKey: string, value: string): void {
  if (!value) return;
  const now = Date.now();
  if (rawKey.includes('__convexAuthJWT')) {
    pendingActiveDraft.accessToken = value;
    pendingActiveDraft.accessUpdatedAt = now;
  } else if (rawKey.includes('__convexAuthRefreshToken')) {
    pendingActiveDraft.refreshToken = value;
    pendingActiveDraft.refreshUpdatedAt = now;
  } else {
    return;
  }

  const uid = activeVaultUserId;
  if (!uid) return;
  const snapshotAccess = pendingActiveDraft.accessToken;
  const snapshotRefresh = pendingActiveDraft.refreshToken;
  if (!snapshotAccess || !snapshotRefresh) return;
  if (Math.abs(pendingActiveDraft.accessUpdatedAt - pendingActiveDraft.refreshUpdatedAt) > 3000) {
    return;
  }

  // 成对消费后立刻清空草稿，杜绝 3 秒内下次单边写入拼接新旧半套令牌
  clearActiveVaultDraft();
  void saveAccountTokens(uid, {
    accessToken: snapshotAccess,
    refreshToken: snapshotRefresh,
  }).catch(() => {});
}

export async function saveAccountTokens(
  userId: string,
  tokens: { accessToken: string; refreshToken: string; refreshTokenExpiresAt?: number },
): Promise<void> {
  if (!userId || !tokens.accessToken || !tokens.refreshToken) return;
  await withAccountVaultLock(userId, async () => {
    await writeRawVault(userId, {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      refreshTokenExpiresAt: tokens.refreshTokenExpiresAt,
      updatedAt: Date.now(),
    });
  });
  vaultPresenceCache.set(userId, true);
  notifyVaultChange();
}

export async function getAccountTokens(userId: string): Promise<VaultedSessionTokens | null> {
  if (!userId) return null;
  const res = await withAccountVaultLock(userId, () => readRawVault(userId));
  vaultPresenceCache.set(userId, res !== null);
  return res;
}

export async function hasAccountSession(userId: string): Promise<boolean> {
  const t = await getAccountTokens(userId);
  return t !== null;
}

export async function removeAccountTokens(userId: string): Promise<void> {
  if (!userId) return;
  await withAccountVaultLock(userId, () => deleteRawVault(userId));
  vaultPresenceCache.set(userId, false);
  notifyVaultChange();
}

/**
 * 在按 userId 串行锁保护下通过独立 HTTP 客户端刷新指定账号的 Convex 会话，并将轮转后的新 RefreshToken 立即落盘。
 * - 使用 `ConvexHttpClient`（绝不复用 WebSocket `ConvexReactClient`），根治 `setAuth` 回调内 8s 死锁与离线重放作废 RT；
 * - 若服务端返回无效/已吊销会话，自动清理死令牌并返回 null；
 * - 断网/超时保留旧令牌不误删，但 `allowCachedOnNetworkError === false`（如强制续签）时返回 null 避免死循环。
 */
export async function refreshVaultAccountTokens(
  userId: string,
  deploymentUrl: string | null,
  options?: { allowCachedOnNetworkError?: boolean },
): Promise<VaultedSessionTokens | null> {
  if (!deploymentUrl) return null;
  return await withAccountVaultLock(userId, async () => {
    const existing = await readRawVault(userId);
    if (!existing?.refreshToken) return null;

    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    try {
      const httpClient = new ConvexHttpClient(deploymentUrl);
      const res = (await Promise.race([
        httpClient.mutation(api.auth.refreshSession, {
          refreshToken: existing.refreshToken,
        }),
        new Promise<never>((_, reject) => {
          timeoutId = setTimeout(() => reject(new Error('VAULT_REFRESH_TIMEOUT')), 8000);
        }),
      ])) as
        | {
            accessToken: string;
            refreshToken: string;
            refreshTokenExpiresAt?: number;
          }
        | {
            kind?: string;
            tokens?: {
              accessToken: string;
              refreshToken: string;
              refreshTokenExpiresAt?: number;
            };
          }
        | null;

      if (!res) {
        await deleteRawVault(userId);
        notifyVaultChange();
        return null;
      }

      const nextTokens =
        'tokens' in res && res.tokens
          ? res.tokens
          : 'accessToken' in res &&
              typeof res.accessToken === 'string' &&
              'refreshToken' in res &&
              typeof res.refreshToken === 'string'
            ? {
                accessToken: res.accessToken,
                refreshToken: res.refreshToken,
                refreshTokenExpiresAt: res.refreshTokenExpiresAt,
              }
            : null;

      if (!nextTokens) {
        if ('kind' in res && res.kind === 'noSession') {
          await deleteRawVault(userId);
          notifyVaultChange();
        }
        return null;
      }

      const saved: VaultedSessionTokens = {
        accessToken: nextTokens.accessToken,
        refreshToken: nextTokens.refreshToken,
        refreshTokenExpiresAt: nextTokens.refreshTokenExpiresAt,
        updatedAt: Date.now(),
      };
      await writeRawVault(userId, saved);
      notifyVaultChange();
      return saved;
    } catch (err) {
      const msg = String((err as { message?: unknown } | null)?.message ?? err ?? '');
      // 仅确认会话失效/吊销时删除，断网或超时保留旧令牌待联网重试
      if (/invalid|revoked|expired|not\s*found/i.test(msg)) {
        await deleteRawVault(userId);
        notifyVaultChange();
        return null;
      }
      return options?.allowCachedOnNetworkError ? existing : null;
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
  });
}

/**
 * 吊销指定非活跃账号的服务端会话（先刷新过期 JWT 以确保解绑远程推送 Token 成功），并立即清除其本机保险箱凭证。
 */
export async function revokeAndRemoveAccountSession(
  userId: string,
  deploymentUrl: string | null,
): Promise<void> {
  // 在用户锁内先读取并立刻抹除本地保险箱，防止移除网络等待期间 MultiAccountBridge 误重启副号监听
  const existing = await withAccountVaultLock(userId, async () => {
    const snap = await readRawVault(userId);
    await deleteRawVault(userId);
    return snap;
  });
  notifyVaultChange();

  if (!existing?.refreshToken || !deploymentUrl) return;

  const httpClient = new ConvexHttpClient(deploymentUrl);
  let activeAccess = existing.accessToken;
  let activeRefresh = existing.refreshToken;

  const tryClearPush = async (jwt: string): Promise<boolean> => {
    if (!jwt) return false;
    let t: ReturnType<typeof setTimeout> | null = null;
    try {
      httpClient.setAuth(jwt);
      await Promise.race([
        httpClient.mutation(api.users.savePushToken, { expoPushToken: null }),
        new Promise<never>((_, reject) => {
          t = setTimeout(() => reject(new Error('PUSH_CLEAR_TIMEOUT')), 2500);
        }),
      ]);
      return true;
    } catch {
      return false;
    } finally {
      if (t) clearTimeout(t);
    }
  };

  // 若静置超过 5 分钟导致旧 Access Token 已过期，先刷新换取有效 JWT 解绑推送，再吊销最新 Refresh Token
  const cleared = await tryClearPush(activeAccess);
  if (!cleared) {
    let tRefresh: ReturnType<typeof setTimeout> | null = null;
    try {
      httpClient.clearAuth();
      const refreshed = (await Promise.race([
        httpClient.mutation(api.auth.refreshSession, { refreshToken: activeRefresh }),
        new Promise<never>((_, reject) => {
          tRefresh = setTimeout(() => reject(new Error('REVOKE_REFRESH_TIMEOUT')), 4000);
        }),
      ])) as
        | {
            accessToken?: string;
            refreshToken?: string;
            tokens?: { accessToken?: string; refreshToken?: string };
          }
        | null;
      const nextAccess = refreshed?.tokens?.accessToken ?? refreshed?.accessToken;
      const nextRefresh = refreshed?.tokens?.refreshToken ?? refreshed?.refreshToken;
      if (nextRefresh) activeRefresh = nextRefresh;
      if (nextAccess) {
        activeAccess = nextAccess;
        await tryClearPush(activeAccess);
      }
    } catch {} finally {
      if (tRefresh) clearTimeout(tRefresh);
    }
  }

  let tSignOut: ReturnType<typeof setTimeout> | null = null;
  try {
    httpClient.clearAuth();
    await Promise.race([
      httpClient.mutation(api.auth.signOut, { refreshToken: activeRefresh }),
      new Promise<void>((resolve) => {
        tSignOut = setTimeout(resolve, 4000);
      }),
    ]);
  } catch {} finally {
    if (tSignOut) clearTimeout(tSignOut);
  }
}
