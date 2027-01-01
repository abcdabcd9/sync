import * as SecureStore from 'expo-secure-store';
import type { ConvexReactClient } from 'convex/react';
import { api } from '../../convex/_generated/api';

/**
 * 硬件加密多账号会话保险箱（基于 iOS Keychain / Android Keystore `expo-secure-store`）
 *
 * - 仅保存 Convex Auth 签发的 `{ accessToken, refreshToken }`，绝不保存明文密码；
 * - 每个 userId 配备独立异步互斥锁，避免主客户端自动刷新与副号监听刷新并发触发 Refresh Token 轮转冲突；
 * - 暴露 `mirrorActiveStorageToken` 给 `convexSecureStorage.setItem`，主账号每次静默续签自动回写保险箱。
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

function vaultKeyForUser(userId: string): string {
  return `cvx_vault_${userId.replace(/[^A-Za-z0-9._-]/g, '_')}`;
}

let activeVaultUserId: string | null = null;
const pendingActiveDraft: { accessToken: string | null; refreshToken: string | null } = {
  accessToken: null,
  refreshToken: null,
};

// 按 userId 串行化读写与刷新，彻底消除 Refresh Token 轮转竞争
const userLocks = new Map<string, Promise<unknown>>();
const vaultChangeListeners = new Set<() => void>();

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
    const raw = KEYCHAIN_OPTIONS
      ? await SecureStore.getItemAsync(key, KEYCHAIN_OPTIONS)
      : await SecureStore.getItemAsync(key);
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
  if (KEYCHAIN_OPTIONS) {
    await SecureStore.setItemAsync(key, serialized, KEYCHAIN_OPTIONS);
  } else {
    await SecureStore.setItemAsync(key, serialized);
  }
}

async function deleteRawVault(userId: string): Promise<void> {
  try {
    const key = vaultKeyForUser(userId);
    if (KEYCHAIN_OPTIONS) {
      await SecureStore.deleteItemAsync(key, KEYCHAIN_OPTIONS);
    } else {
      await SecureStore.deleteItemAsync(key);
    }
  } catch {}
}

export function setActiveVaultUserId(userId: string | null): void {
  activeVaultUserId = userId;
  // 若 auth provider 在 userId 落地前已经把最新双 token 写入草稿，立刻落入对应账号保险箱
  if (userId && pendingActiveDraft.accessToken && pendingActiveDraft.refreshToken) {
    const draft = {
      accessToken: pendingActiveDraft.accessToken,
      refreshToken: pendingActiveDraft.refreshToken,
    };
    void saveAccountTokens(userId, draft);
  }
}

/**
 * 供 `convexSecureStorage.setItem` 钩子调用：
 * 主账号登录或静默续签（每 5 分钟轮转）写入新 JWT / RefreshToken 时自动镜像到当前账号保险箱。
 */
export function mirrorActiveStorageToken(rawKey: string, value: string): void {
  if (!value) return;
  if (rawKey.includes('__convexAuthJWT')) {
    pendingActiveDraft.accessToken = value;
  } else if (rawKey.includes('__convexAuthRefreshToken')) {
    pendingActiveDraft.refreshToken = value;
  } else {
    return;
  }

  const uid = activeVaultUserId;
  if (!uid) return;
  const snapshotAccess = pendingActiveDraft.accessToken;
  const snapshotRefresh = pendingActiveDraft.refreshToken;
  if (!snapshotAccess || !snapshotRefresh) return;

  void saveAccountTokens(uid, {
    accessToken: snapshotAccess,
    refreshToken: snapshotRefresh,
  });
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
  notifyVaultChange();
}

export async function getAccountTokens(userId: string): Promise<VaultedSessionTokens | null> {
  if (!userId) return null;
  return await withAccountVaultLock(userId, () => readRawVault(userId));
}

export async function hasAccountSession(userId: string): Promise<boolean> {
  const t = await getAccountTokens(userId);
  return t !== null;
}

export async function removeAccountTokens(userId: string): Promise<void> {
  if (!userId) return;
  await withAccountVaultLock(userId, () => deleteRawVault(userId));
  notifyVaultChange();
}

/**
 * 在按 userId 串行锁保护下刷新指定账号的 Convex 会话，并将轮转后的新 RefreshToken 立即落盘。
 * - 若服务端返回无效/已吊销会话，自动清理死令牌并返回 null。
 */
export async function refreshVaultAccountTokens(
  userId: string,
  client: ConvexReactClient,
): Promise<VaultedSessionTokens | null> {
  return await withAccountVaultLock(userId, async () => {
    const existing = await readRawVault(userId);
    if (!existing?.refreshToken) return null;

    try {
      const res = (await Promise.race([
        client.mutation(api.auth.refreshSession, {
          refreshToken: existing.refreshToken,
        }),
        new Promise<never>((_, reject) =>
          setTimeout(() => reject(new Error('VAULT_REFRESH_TIMEOUT')), 8000),
        ),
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
      // 网络波动但已有未完全失效的 token：交由调用方决定是否使用缓存
      return existing;
    }
  });
}

/**
 * 吊销指定非活跃账号的服务端会话并清除其本机保险箱凭证（从本机移除账号时调用）。
 */
export async function revokeAndRemoveAccountSession(
  userId: string,
  client: ConvexReactClient | null,
): Promise<void> {
  const existing = await getAccountTokens(userId);
  if (existing?.refreshToken && client) {
    try {
      await Promise.race([
        client.mutation(api.auth.signOut, { refreshToken: existing.refreshToken }),
        new Promise<void>((resolve) => setTimeout(resolve, 4000)),
      ]);
    } catch {}
  }
  await removeAccountTokens(userId);
}
