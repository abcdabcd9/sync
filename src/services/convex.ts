import 'react-native-url-polyfill/auto';
import * as SecureStore from 'expo-secure-store';
import { ConvexReactClient } from 'convex/react';
import type { TokenStorage } from '@convex-dev/auth/react';
import { api } from '../../convex/_generated/api';
import { clearActiveVaultDraft, mirrorActiveStorageToken } from './accountSessionVault';

const rawConvexUrl: string | undefined = process.env.EXPO_PUBLIC_CONVEX_URL;

export const isConvexConfigured: boolean =
  typeof rawConvexUrl === 'string' && /^https:\/\/.+\.convex\.cloud\/?$/i.test(rawConvexUrl.trim());

export const convexDeploymentUrl: string | null = isConvexConfigured ? rawConvexUrl!.trim() : null;

const storageNamespaceSuffix = convexDeploymentUrl
  ? convexDeploymentUrl.replace(/[^a-zA-Z0-9]/g, '')
  : '';

/**
 * 🍎 沿用 P0.2 硬件加密 Keychain 策略（AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY）：
 * - 永不降级为明文 AsyncStorage；
 * - 解决 iOS 锁屏/后台回前台瞬间的 `User interaction is not allowed` 瞬态报错。
 */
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

/**
 * SecureStore key 仅允许 `[A-Za-z0-9._-]`；Convex Auth 内部 key 可能包含冒号/斜杠，
 * 这里做确定性安全编码，保证 iOS/Android SecureStore 永不因非法字符抛错。
 */
function sanitizeSecureStoreKey(rawKey: string): string {
  return `cvx_${rawKey.replace(/[^A-Za-z0-9._-]/g, '_')}`;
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

export const convexSecureStorage: TokenStorage = {
  async getItem(key: string): Promise<string | null> {
    const safeKey = sanitizeSecureStoreKey(key);
    try {
      return await retryKeychainOp(() =>
        KEYCHAIN_OPTIONS
          ? SecureStore.getItemAsync(safeKey, KEYCHAIN_OPTIONS)
          : SecureStore.getItemAsync(safeKey),
      );
    } catch {
      return null;
    }
  },
  async setItem(key: string, value: string): Promise<void> {
    const safeKey = sanitizeSecureStoreKey(key);
    await retryKeychainOp(() =>
      KEYCHAIN_OPTIONS
        ? SecureStore.setItemAsync(safeKey, value, KEYCHAIN_OPTIONS)
        : SecureStore.setItemAsync(safeKey, value),
    );
    mirrorActiveStorageToken(key, value);
  },
  async removeItem(key: string): Promise<void> {
    clearActiveVaultDraft();
    const safeKey = sanitizeSecureStoreKey(key);
    await retryKeychainOp(() =>
      KEYCHAIN_OPTIONS
        ? SecureStore.deleteItemAsync(safeKey, KEYCHAIN_OPTIONS)
        : SecureStore.deleteItemAsync(safeKey),
    );
  },
};

/**
 * 读取当前活跃账号在 `convexSecureStorage` 中的原始双令牌（用于首次升级后把已登录账号立即纳入保险箱）
 */
export async function readActiveConvexStorageTokens(): Promise<{
  accessToken: string;
  refreshToken: string;
} | null> {
  if (!storageNamespaceSuffix) return null;
  const jwtKey = `__convexAuthJWT_${storageNamespaceSuffix}`;
  const refreshKey = `__convexAuthRefreshToken_${storageNamespaceSuffix}`;
  const [accessToken, refreshToken] = await Promise.all([
    convexSecureStorage.getItem(jwtKey),
    convexSecureStorage.getItem(refreshKey),
  ]);
  if (accessToken && refreshToken) {
    return { accessToken, refreshToken };
  }
  return null;
}

export const convexClient: ConvexReactClient | null = convexDeploymentUrl
  ? new ConvexReactClient(convexDeploymentUrl, {
      unsavedChangesWarning: false,
    })
  : null;

interface ReconnectableSyncLike {
  webSocketManager?: {
    tryReconnectImmediately?: () => void;
  };
}

let lastForegroundNudgeAt = 0;

/**
 * 移动端前后台切换快速唤醒 Convex WebSocket：
 * - Convex 内置的 `window.addEventListener('online')` 在 React Native 中不会自动触发，
 *   长后台休眠后容易陷入最长 16~30s 的指数退避等待；
 * - 回前台若连接已断开，立即取消退避并尝试重连（零副作用，不打断健康连接）；
 * - 若后台驻留 ≥ 45s 且连接自称仍在线，发起一次轻量只读探针（4s 超时），
 *   及时发现系统已静默断开的半开 TCP 僵尸连接。
 */
export function nudgeConvexOnForeground(backgroundDurationMs: number = 0): void {
  if (!convexClient) return;
  const now = Date.now();
  if (now - lastForegroundNudgeAt < 1500) return;
  lastForegroundNudgeAt = now;

  try {
    const state = convexClient.connectionState();
    if (!state.isWebSocketConnected) {
      const sync = (convexClient as unknown as { sync?: ReconnectableSyncLike }).sync;
      sync?.webSocketManager?.tryReconnectImmediately?.();
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        try {
          window.dispatchEvent(new Event('online'));
        } catch {}
      }
      return;
    }

    // 长时间后台后探测半开连接：仅发极轻只读心跳，不阻塞主线程
    if (backgroundDurationMs >= 45_000) {
      let timer: ReturnType<typeof setTimeout> | null = null;
      void Promise.race([
        convexClient.query(api.auth.isAuthenticated, {}),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('convex-fg-probe-timeout')), 4000);
        }),
      ])
        .catch(() => {
          try {
            if (!convexClient?.connectionState().isWebSocketConnected) {
              const sync = (convexClient as unknown as { sync?: ReconnectableSyncLike }).sync;
              sync?.webSocketManager?.tryReconnectImmediately?.();
            }
          } catch {}
        })
        .finally(() => {
          if (timer) clearTimeout(timer);
        });
    }
  } catch {
    // 探测异常绝不影响主流程
  }
}

export const convexAuthApi = {
  refreshSession: api.auth.refreshSession,
  signOut: api.auth.signOut,
  isAuthenticated: api.auth.isAuthenticated,
};
