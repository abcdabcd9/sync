// --- START OF FILE src/hooks/useAuth.tsx ---
import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useLayoutEffect,
  useMemo,
  useCallback,
  useRef,
} from 'react';
import type { ReactNode } from 'react';
import { ConvexHttpClient } from 'convex/browser';
import { useConvexAuth, useMutation, useQuery } from 'convex/react';
import { useAuthActions, useAuthToken } from '@convex-dev/auth/react';
import {
  useSignInWithUsernamePassword,
  useSignUpWithUsernamePassword,
} from '@convex-dev/auth/methods/username-password/react';
import { api } from '../../convex/_generated/api';
import {
  convexClient,
  convexDeploymentUrl,
  readActiveConvexStorageTokens,
} from '../services/convex';
import {
  clearActiveVaultDraft,
  getAccountTokens,
  refreshVaultAccountTokens,
  removeAccountTokens,
  saveAccountTokens,
  setActiveVaultUserId,
} from '../services/accountSessionVault';
import {
  pauseSecondaryWatcher,
  resyncSecondaryWatchers,
} from '../services/multiAccountWatcher';
import { rememberAccountGlobal } from './useAccountSwitcher';
import { ensureAgoraChatConnected, logoutAgoraChat } from '../services/agoraChat';
import { leaveAgoraRtcCall } from '../services/agoraRtc';
import { setSignedUrlOwner } from './chat/useSignedMediaUrl';
import { setProfileCacheOwner } from './profile/useProfileCache';
import { setMediaCacheOwner } from '../services/mediaCache';
import { flushHealthV2ForSignOut, setHealthV2Owner } from './health/useHealthV2Store';
import { flushHealthCloudForOwner } from './health/useHealthCloud';
import { setAppSettingsOwner } from './useAppSettings';
import { flushOutboxNow, setOutboxOwner } from '../services/offlineOutbox';
import { prefetchChatPrefs } from './chat/useChatPrefs';
import { clearRemotePushBoundForUser } from './usePushNotifications';
import { clearPendingChatLocation } from '../utils/location';
import type {
  AuthContextValue,
  AuthCredentialsResult,
  AuthErrorLike,
  AuthSession,
  AuthUser,
  SignOutResult,
} from '../types/auth';

const AuthContext = createContext<AuthContextValue | undefined>(undefined);

export interface AuthProviderProps {
  children?: ReactNode;
}

function readErrField(e: unknown, key: 'code' | 'message'): unknown {
  return (e as { code?: unknown; message?: unknown } | null | undefined)?.[key];
}

function isConvexOnline(): boolean {
  try {
    return Boolean(convexClient?.connectionState().isWebSocketConnected);
  } catch {
    return false;
  }
}

async function withTimeout<T>(promise: Promise<T>, ms: number, code: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject({ code, message: '网络连接超时，请稍后重试' }), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function mapConvexUserError(code: string, minimumLength?: number): AuthErrorLike {
  switch (code) {
    case 'INVALID_CREDENTIALS':
    case 'USER_NOT_FOUND':
      return { code: 'invalid_credentials', message: '登录失败，请检查账号密码' };
    case 'USERNAME_TAKEN':
      return { code: 'user_already_exists', message: '该邮箱已被注册，请直接登录' };
    case 'PASSWORD_TOO_SHORT': {
      const minLen = typeof minimumLength === 'number' && minimumLength > 0 ? minimumLength : 8;
      return { code: 'weak_password', message: `密码至少需要 ${minLen} 位字符` };
    }
    case 'PASSWORD_TOO_COMMON':
      return { code: 'weak_password', message: '该密码过于常见，请更换更复杂的密码' };
    case 'PASSWORD_TOO_LONG':
      return { code: 'weak_password', message: '密码过长，请缩短后重试' };
    case 'PASSWORD_HAS_SURROUNDING_WHITESPACE':
      return { code: 'weak_password', message: '密码首尾不能包含空格' };
    case 'USERNAME_TOO_SHORT':
    case 'USERNAME_TOO_LONG':
    case 'USERNAME_HAS_SURROUNDING_WHITESPACE':
    case 'USERNAME_HAS_INVALID_CHARACTERS':
      return { code: 'invalid_email', message: '邮箱格式无效，请检查后重试' };
    case 'RATE_LIMITED':
      return { code: 'over_email_send_rate_limit', message: '操作过于频繁，请稍后再试' };
    default:
      return { code: code || 'AUTH_FAILED', message: '认证失败，请稍后重试' };
  }
}

export function AuthProvider({ children }: AuthProviderProps) {
  const { isLoading: convexAuthLoading, isAuthenticated } = useConvexAuth();
  const authToken = useAuthToken();
  const { setSession: convexSetSession, signOut: convexSignOut } = useAuthActions();
  const { signIn: convexSignIn } = useSignInWithUsernamePassword(api.auth);
  const { signUp: convexSignUp } = useSignUpWithUsernamePassword(api.auth);
  const updateProfile = useMutation(api.users.updateProfile);

  const me = useQuery(api.users.getMe, isAuthenticated ? {} : 'skip');

  const [authError, setAuthError] = useState<AuthErrorLike | null>(null);
  const [authEpoch, setAuthEpoch] = useState(0);
  const [isIdentityTransitioning, setIsIdentityTransitioning] = useState(false);
  const [signOutError, setSignOutError] = useState<AuthErrorLike | null>(null);

  const authEpochRef = useRef(0);
  const ownerIdRef = useRef<string | null>(null);
  const signOutInFlightRef = useRef(false);
  const switchInFlightRef = useRef(false);
  const isAuthenticatedRef = useRef(isAuthenticated);
  const unauthenticatedWaitersRef = useRef<(() => void)[]>([]);

  useLayoutEffect(() => {
    isAuthenticatedRef.current = isAuthenticated;
    if (!isAuthenticated && unauthenticatedWaitersRef.current.length > 0) {
      const waiters = unauthenticatedWaitersRef.current.splice(0);
      for (const resolve of waiters) resolve();
    }
  }, [isAuthenticated]);

  const waitForUnauthenticatedFrame = useCallback((): Promise<void> => {
    if (!isAuthenticatedRef.current) return Promise.resolve();
    return new Promise<void>((resolve) => {
      let done = false;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(finish, 450);
      unauthenticatedWaitersRef.current.push(finish);
    });
  }, []);

  /**
   * 强制驱动 ConvexProviderWithAuth 重新执行 `client.setAuth` 切换 WebSocket 身份：
   * `@convex-dev/auth` 在已登录态（isAuthenticated=true）直接 `setSession(B)` 时不会改变
   * `isAuthenticated` / `fetchAccessToken` 引用，导致 Convex WS 停留在旧账号长达 5 分钟。
   * 这里先通过 `setSession(null)`（仅清本地状态，绝不吊销旧账号服务端会话）触发一次 true→false，
   * 驱动 `client.clearAuth()` 后立刻 `setSession(tokens)` 触发 false→true，秒切 WebSocket 身份。
   */
  const applySessionTransition = useCallback(
    async (tokens: {
      accessToken: string;
      refreshToken: string;
      refreshTokenExpiresAt?: number;
      userId: string;
    }): Promise<void> => {
      setActiveVaultUserId(null);
      clearActiveVaultDraft();
      if (isAuthenticatedRef.current) {
        try {
          await convexSetSession(null as never);
          await waitForUnauthenticatedFrame();
        } catch {}
      }
      await withTimeout(
        convexSetSession({
          accessToken: tokens.accessToken,
          refreshToken: tokens.refreshToken,
          refreshTokenExpiresAt:
            tokens.refreshTokenExpiresAt ?? Date.now() + 30 * 24 * 60 * 60 * 1000,
          userId: tokens.userId,
        }),
        8000,
        'SET_SESSION_TIMEOUT',
      );
      setActiveVaultUserId(tokens.userId);
      await saveAccountTokens(tokens.userId, tokens).catch(() => {});
    },
    [convexSetSession, waitForUnauthenticatedFrame],
  );

  const waitForOnlineIfNeeded = useCallback(async (maxWaitMs: number): Promise<boolean> => {
    if (isConvexOnline()) return true;
    if (maxWaitMs <= 0) return false;
    const deadline = Date.now() + maxWaitMs;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 150));
      if (isConvexOnline()) return true;
    }
    return isConvexOnline();
  }, []);

  const bumpAuthEpoch = useCallback(() => {
    authEpochRef.current += 1;
    const next = authEpochRef.current;
    setAuthEpoch(next);
    return next;
  }, []);

  const user = useMemo<AuthUser | null>(() => {
    if (!isAuthenticated || !me) return null;
    return {
      id: me.id,
      email: me.email ?? (me.username?.includes('@') ? me.username : null),
      created_at: new Date(me.createdAt).toISOString(),
      user_metadata: {
        nickname: me.nickname,
        sync_id: me.syncId,
        avatar_url: me.avatarUrl ?? null,
      },
    };
  }, [isAuthenticated, me]);

  const session = useMemo<AuthSession | null>(() => {
    if (!isAuthenticated || !user) return null;
    return {
      access_token: authToken ?? 'convex-session',
      refresh_token: 'convex-managed',
      token_type: 'bearer',
      user,
    };
  }, [isAuthenticated, user, authToken]);

  // 当已认证但 `getMe` 尚未首屏返回时保持 loading，防止未拿到 userId 就进入业务页
  const isAuthLoading = convexAuthLoading || (isAuthenticated && me === undefined);

  // 使用 useLayoutEffect 先于所有子组件 useEffect 推进身份代际与缓存 owner，彻底消除父子挂载竞态
  useLayoutEffect(() => {
    if (isAuthLoading) return;
    const nextOwnerId = user?.id ?? null;
    if (nextOwnerId !== ownerIdRef.current) {
      // 切号过渡态的瞬时 null 不清掉旧账号的 owner 直到目标账号确认或显式登出
      if (nextOwnerId === null && switchInFlightRef.current) {
        return;
      }
      ownerIdRef.current = nextOwnerId;
      clearPendingChatLocation();
      setActiveVaultUserId(nextOwnerId);
      bumpAuthEpoch();
      setSignedUrlOwner(nextOwnerId);
      setProfileCacheOwner(nextOwnerId);
      setMediaCacheOwner(nextOwnerId);
      setHealthV2Owner(nextOwnerId, true);
      setAppSettingsOwner(nextOwnerId);
      setOutboxOwner(nextOwnerId);
      if (nextOwnerId) {
        pauseSecondaryWatcher(nextOwnerId);
        prefetchChatPrefs(nextOwnerId);
        void ensureAgoraChatConnected(nextOwnerId);
      } else {
        void leaveAgoraRtcCall();
        void logoutAgoraChat();
      }
    }
  }, [user?.id, isAuthLoading, bumpAuthEpoch]);

  // 自动将当前登录账号的会话双令牌镜像到硬件加密保险箱，并保持本地账号档案（昵称/Sync ID/头像）实时新鲜
  useEffect(() => {
    if (!user?.id || !me || switchInFlightRef.current || signOutInFlightRef.current) return;
    setActiveVaultUserId(user.id);
    const uid = user.id;
    void readActiveConvexStorageTokens().then((tokens) => {
      if (
        tokens &&
        !switchInFlightRef.current &&
        !signOutInFlightRef.current &&
        ownerIdRef.current === uid
      ) {
        void saveAccountTokens(uid, tokens).catch(() => {});
      }
    });
    void rememberAccountGlobal({
      id: user.id,
      email: user.email ?? undefined,
      nickname: me.nickname,
      syncId: me.syncId,
      avatarUrl: me.avatarUrl ?? null,
    });
  }, [user?.id, user?.email, me]);

  const retrySession = useCallback(async () => {
    setAuthError(null);
    if (!convexClient) return;
    if (!isConvexOnline()) {
      setAuthError({ code: 'NETWORK_OFFLINE', message: '当前处于离线状态，请连接网络后重试' });
      return;
    }
    try {
      await withTimeout(convexClient.query(api.users.getMe, {}), 6000, 'RETRY_TIMEOUT');
    } catch (e) {
      // 未登录抛 UNAUTHORIZED 属于正常态，只有存储/底层异常才报 authError
      const msg = String(readErrField(e, 'message') ?? e ?? '');
      if (!/UNAUTHORIZED|未登录/i.test(msg)) {
        setAuthError({
          code: String(readErrField(e, 'code') ?? 'AUTH_SESSION_RESTORE_FAILED'),
          message: msg || '会话恢复失败，请重试',
        });
      }
    }
  }, []);

  const waitForAuthenticatedMe = useCallback(async (expectedUserId?: string) => {
    if (!convexClient) return null;
    for (let attempt = 0; attempt < 15; attempt += 1) {
      if (!isConvexOnline()) return null;
      try {
        const fetched = await withTimeout(
          convexClient.query(api.users.getMe, {}),
          3000,
          'GET_ME_TIMEOUT',
        );
        if (fetched?.id && (!expectedUserId || fetched.id === expectedUserId)) {
          return fetched;
        }
      } catch {
        // 新签发的 JWT 同步到 WebSocket 可能需要 50~300ms
      }
      await new Promise((resolve) => setTimeout(resolve, 140));
    }
    return null;
  }, []);

  const signIn = useCallback(
    async (email: string, password: string): Promise<AuthCredentialsResult> => {
      const normalized = email.trim().toLowerCase();
      if (!isConvexOnline()) {
        return {
          data: { user: null, session: null },
          error: { code: 'NETWORK_OFFLINE', message: '当前处于离线状态，请连接网络后登录' },
        };
      }
      if (switchInFlightRef.current || signOutInFlightRef.current) {
        return {
          data: { user: null, session: null },
          error: { code: 'SWITCH_IN_PROGRESS', message: '正在切换账号，请稍候' },
        };
      }
      const prevUid = ownerIdRef.current;
      let switchedAwayFromPrev = false;
      switchInFlightRef.current = true;
      if (prevUid) setIsIdentityTransitioning(true);
      try {
        let rawTokens:
          | { accessToken?: string; refreshToken?: string; refreshTokenExpiresAt?: number; userId?: string }
          | undefined;

        if (prevUid && convexDeploymentUrl) {
          // 已登录状态（如「添加账号」页）：通过独立 HTTP 客户端先校验密码，
          // 输错密码或网络超时绝不触碰当前已登录账号的会话、保险箱与 Agora 通道！
          const httpClient = new ConvexHttpClient(convexDeploymentUrl);
          const httpRes = (await withTimeout(
            httpClient.mutation(api.auth.signInWithUsernamePassword, {
              username: normalized,
              password,
            }),
            12000,
            'SIGN_IN_TIMEOUT',
          )) as {
            status: string;
            userError?: { error?: string; minimumLength?: number };
            tokens?: {
              accessToken?: string;
              refreshToken?: string;
              refreshTokenExpiresAt?: number;
              userId?: string;
            };
          };
          if (httpRes.status !== 'complete' || !httpRes.tokens?.accessToken || !httpRes.tokens?.refreshToken) {
            const code = httpRes.userError?.error ?? 'INVALID_CREDENTIALS';
            return {
              data: { user: null, session: null },
              error: mapConvexUserError(code, httpRes.userError?.minimumLength),
            };
          }
          const checkedAccessToken = httpRes.tokens.accessToken;
          const checkedRefreshToken = httpRes.tokens.refreshToken;
          rawTokens = httpRes.tokens;

          // 密码校验通过后才安全保存旧账号会话、刷出队列、切换 WebSocket 身份
          const prevTokens = await readActiveConvexStorageTokens();
          if (prevTokens) {
            await saveAccountTokens(prevUid, prevTokens).catch(() => {});
          }
          await Promise.race([
            Promise.allSettled([
              flushOutboxNow(prevUid),
              flushHealthV2ForSignOut(prevUid),
              flushHealthCloudForOwner(prevUid),
            ]),
            new Promise<void>((resolve) => setTimeout(resolve, 2500)),
          ]);
          if (rawTokens.userId) pauseSecondaryWatcher(rawTokens.userId);
          switchedAwayFromPrev = true;
          await leaveAgoraRtcCall().catch(() => {});
          await logoutAgoraChat().catch(() => {});
          await applySessionTransition({
            accessToken: checkedAccessToken,
            refreshToken: checkedRefreshToken,
            refreshTokenExpiresAt: rawTokens.refreshTokenExpiresAt,
            userId: rawTokens.userId || '',
          });
        } else {
          const res = await withTimeout(
            convexSignIn({ username: normalized, password }),
            12000,
            'SIGN_IN_TIMEOUT',
          );
          if (res.status === 'error') {
            const errObj = res.userError as { error?: string; minimumLength?: number } | undefined;
            const code = errObj?.error ?? 'INVALID_CREDENTIALS';
            return {
              data: { user: null, session: null },
              error: mapConvexUserError(code, errObj?.minimumLength),
            };
          }
          rawTokens = res.tokens as unknown as {
            accessToken?: string;
            refreshToken?: string;
            refreshTokenExpiresAt?: number;
            userId?: string;
          } | undefined;
        }

        const targetUidHint = rawTokens?.userId;
        if (targetUidHint) {
          pauseSecondaryWatcher(targetUidHint);
          setActiveVaultUserId(targetUidHint);
          if (rawTokens?.accessToken && rawTokens?.refreshToken) {
            await saveAccountTokens(targetUidHint, {
              accessToken: rawTokens.accessToken,
              refreshToken: rawTokens.refreshToken,
              refreshTokenExpiresAt: rawTokens.refreshTokenExpiresAt,
            }).catch(() => {});
          }
        }
        const fetchedMe = await waitForAuthenticatedMe(targetUidHint);
        const uid = fetchedMe?.id ?? targetUidHint ?? '';
        if (!uid || (targetUidHint && fetchedMe && fetchedMe.id !== targetUidHint)) {
          if (prevUid) {
            const prevVault = await getAccountTokens(prevUid);
            if (prevVault) {
              await applySessionTransition({ ...prevVault, userId: prevUid }).catch(() => {});
            } else {
              setActiveVaultUserId(prevUid);
            }
            void ensureAgoraChatConnected(prevUid);
            resyncSecondaryWatchers(prevUid);
          }
          return {
            data: { user: null, session: null },
            error: { code: 'AUTH_NO_USER', message: '服务器未返回有效用户信息，请重试' },
          };
        }
        setActiveVaultUserId(uid);
        if (rawTokens?.accessToken && rawTokens?.refreshToken) {
          await saveAccountTokens(uid, {
            accessToken: rawTokens.accessToken,
            refreshToken: rawTokens.refreshToken,
            refreshTokenExpiresAt: rawTokens.refreshTokenExpiresAt,
          }).catch(() => {});
        }
        await rememberAccountGlobal({
          id: uid,
          email: fetchedMe?.email ?? normalized,
          nickname: fetchedMe?.nickname ?? '',
          syncId: fetchedMe?.syncId ?? '',
          avatarUrl: fetchedMe?.avatarUrl ?? null,
        });
        const nextUser: AuthUser = {
          id: uid,
          email: fetchedMe?.email ?? normalized,
          user_metadata: {
            nickname: fetchedMe?.nickname ?? '',
            sync_id: fetchedMe?.syncId ?? '',
            avatar_url: fetchedMe?.avatarUrl ?? null,
          },
        };
        const nextSession: AuthSession = {
          access_token: rawTokens?.accessToken ?? 'convex-session',
          refresh_token: rawTokens?.refreshToken ?? 'convex-managed',
          token_type: 'bearer',
          user: nextUser,
        };
        // 同账号重新登录也要强制刷新下游缓存代际
        if (ownerIdRef.current === uid) {
          bumpAuthEpoch();
          setSignedUrlOwner(uid, true);
          setProfileCacheOwner(uid, true);
          setMediaCacheOwner(uid, true);
          setHealthV2Owner(uid, true);
          setOutboxOwner(uid);
          void ensureAgoraChatConnected(uid);
        }
        return { data: { user: nextUser, session: nextSession }, error: null };
      } catch (e) {
        if (prevUid) {
          if (switchedAwayFromPrev) {
            const prevVault = await getAccountTokens(prevUid).catch(() => null);
            if (prevVault) {
              await applySessionTransition({ ...prevVault, userId: prevUid }).catch(() => {});
            } else {
              setActiveVaultUserId(prevUid);
            }
            void ensureAgoraChatConnected(prevUid);
          } else {
            setActiveVaultUserId(prevUid);
          }
          resyncSecondaryWatchers(prevUid);
        }
        return {
          data: { user: null, session: null },
          error: {
            code: String(readErrField(e, 'code') ?? 'NETWORK_ERROR'),
            message: String(readErrField(e, 'message') ?? '网络连接失败，请稍后重试'),
          },
        };
      } finally {
        switchInFlightRef.current = false;
        setIsIdentityTransitioning(false);
      }
    },
    [convexSignIn, applySessionTransition, waitForAuthenticatedMe, bumpAuthEpoch],
  );

  const signUp = useCallback(
    async (email: string, password: string): Promise<AuthCredentialsResult> => {
      const normalized = email.trim().toLowerCase();
      if (!isConvexOnline()) {
        return {
          data: { user: null, session: null },
          error: { code: 'NETWORK_OFFLINE', message: '当前处于离线状态，请连接网络后注册' },
        };
      }
      if (switchInFlightRef.current || signOutInFlightRef.current) {
        return {
          data: { user: null, session: null },
          error: { code: 'SWITCH_IN_PROGRESS', message: '正在切换账号，请稍候' },
        };
      }
      const prevUid = ownerIdRef.current;
      let switchedAwayFromPrev = false;
      switchInFlightRef.current = true;
      if (prevUid) setIsIdentityTransitioning(true);
      try {
        let rawTokens:
          | { accessToken?: string; refreshToken?: string; refreshTokenExpiresAt?: number; userId?: string }
          | undefined;

        if (prevUid && convexDeploymentUrl) {
          const httpClient = new ConvexHttpClient(convexDeploymentUrl);
          const httpRes = (await withTimeout(
            httpClient.mutation(api.auth.signUpWithUsernamePassword, {
              username: normalized,
              password,
            }),
            12000,
            'SIGN_UP_TIMEOUT',
          )) as {
            status: string;
            userError?: { error?: string; minimumLength?: number };
            tokens?: {
              accessToken?: string;
              refreshToken?: string;
              refreshTokenExpiresAt?: number;
              userId?: string;
            };
          };
          if (httpRes.status !== 'complete' || !httpRes.tokens?.accessToken || !httpRes.tokens?.refreshToken) {
            const code = httpRes.userError?.error ?? 'SIGNUP_FAILED';
            return {
              data: { user: null, session: null },
              error: mapConvexUserError(code, httpRes.userError?.minimumLength),
            };
          }
          const checkedAccessToken = httpRes.tokens.accessToken;
          const checkedRefreshToken = httpRes.tokens.refreshToken;
          rawTokens = httpRes.tokens;

          const prevTokens = await readActiveConvexStorageTokens();
          if (prevTokens) {
            await saveAccountTokens(prevUid, prevTokens).catch(() => {});
          }
          await Promise.race([
            Promise.allSettled([
              flushOutboxNow(prevUid),
              flushHealthV2ForSignOut(prevUid),
              flushHealthCloudForOwner(prevUid),
            ]),
            new Promise<void>((resolve) => setTimeout(resolve, 2500)),
          ]);
          switchedAwayFromPrev = true;
          await leaveAgoraRtcCall().catch(() => {});
          await logoutAgoraChat().catch(() => {});
          await applySessionTransition({
            accessToken: checkedAccessToken,
            refreshToken: checkedRefreshToken,
            refreshTokenExpiresAt: rawTokens.refreshTokenExpiresAt,
            userId: rawTokens.userId || '',
          });
        } else {
          const res = await withTimeout(
            convexSignUp({ username: normalized, password }),
            12000,
            'SIGN_UP_TIMEOUT',
          );
          if (res.status === 'error') {
            const errObj = res.userError as { error?: string; minimumLength?: number } | undefined;
            const code = errObj?.error ?? 'SIGNUP_FAILED';
            return {
              data: { user: null, session: null },
              error: mapConvexUserError(code, errObj?.minimumLength),
            };
          }
          rawTokens = res.tokens as unknown as {
            accessToken?: string;
            refreshToken?: string;
            refreshTokenExpiresAt?: number;
            userId?: string;
          } | undefined;
        }

        const targetUidHint = rawTokens?.userId;
        if (targetUidHint) {
          setActiveVaultUserId(targetUidHint);
          if (rawTokens?.accessToken && rawTokens?.refreshToken) {
            await saveAccountTokens(targetUidHint, {
              accessToken: rawTokens.accessToken,
              refreshToken: rawTokens.refreshToken,
              refreshTokenExpiresAt: rawTokens.refreshTokenExpiresAt,
            }).catch(() => {});
          }
        }
        // 先等待新会话 JWT 在 Convex WebSocket 侧生效，再写入 email 与默认昵称，避免 UNAUTHORIZED 竞态
        const fetchedMe = await waitForAuthenticatedMe(targetUidHint);
        const defaultNick = normalized.split('@')[0]?.slice(0, 20) || 'Sync 用户';
        if (fetchedMe?.id) {
          await withTimeout(
            updateProfile({ email: normalized, username: normalized, nickname: defaultNick }),
            5000,
            'INIT_PROFILE_TIMEOUT',
          ).catch(() => {});
        }
        const uid = fetchedMe?.id ?? targetUidHint ?? '';
        if (!uid) {
          if (prevUid) {
            const prevVault = await getAccountTokens(prevUid).catch(() => null);
            if (prevVault) {
              await applySessionTransition({ ...prevVault, userId: prevUid }).catch(() => {});
            } else {
              setActiveVaultUserId(prevUid);
            }
            void ensureAgoraChatConnected(prevUid);
            resyncSecondaryWatchers(prevUid);
          }
          return {
            data: { user: null, session: null },
            error: { code: 'AUTH_NO_USER', message: '注册已完成但会话同步超时，请直接登录' },
          };
        }
        setActiveVaultUserId(uid);
        if (rawTokens?.accessToken && rawTokens?.refreshToken) {
          await saveAccountTokens(uid, {
            accessToken: rawTokens.accessToken,
            refreshToken: rawTokens.refreshToken,
            refreshTokenExpiresAt: rawTokens.refreshTokenExpiresAt,
          }).catch(() => {});
        }
        await rememberAccountGlobal({
          id: uid,
          email: normalized,
          nickname: defaultNick,
          syncId: fetchedMe?.syncId ?? '',
          avatarUrl: fetchedMe?.avatarUrl ?? null,
        });
        const nextUser: AuthUser = {
          id: uid,
          email: normalized,
          user_metadata: {
            nickname: defaultNick,
            sync_id: fetchedMe?.syncId ?? '',
          },
        };
        const nextSession: AuthSession = {
          access_token: rawTokens?.accessToken ?? 'convex-session',
          refresh_token: rawTokens?.refreshToken ?? 'convex-managed',
          token_type: 'bearer',
          user: nextUser,
        };
        return { data: { user: nextUser, session: nextSession }, error: null };
      } catch (e) {
        if (prevUid) {
          if (switchedAwayFromPrev) {
            const prevVault = await getAccountTokens(prevUid).catch(() => null);
            if (prevVault) {
              await applySessionTransition({ ...prevVault, userId: prevUid }).catch(() => {});
            } else {
              setActiveVaultUserId(prevUid);
            }
            void ensureAgoraChatConnected(prevUid);
          } else {
            setActiveVaultUserId(prevUid);
          }
          resyncSecondaryWatchers(prevUid);
        }
        return {
          data: { user: null, session: null },
          error: {
            code: String(readErrField(e, 'code') ?? 'NETWORK_ERROR'),
            message: String(readErrField(e, 'message') ?? '网络连接失败，请稍后重试'),
          },
        };
      } finally {
        switchInFlightRef.current = false;
        setIsIdentityTransitioning(false);
      }
    },
    [convexSignUp, applySessionTransition, waitForAuthenticatedMe, updateProfile],
  );

  /**
   * 抖音式一键免密无缝切号：
   * - 不吊销旧账号会话、不清空旧账号推送令牌（旧账号切到后台仍可实时接收带账号标注的消息提醒）；
   * - 从硬件加密保险箱读取目标账号会话令牌并通过独立 HTTP 客户端安全刷新，再经由 `applySessionTransition`
   *   强制驱动 Convex WebSocket 立即切换身份并校验 `confirmedMe.id === targetUserId`。
   */
  const switchAccount = useCallback(
    async (
      targetUserId: string,
      options?: { waitForOnlineMs?: number },
    ): Promise<{ ok: boolean; error?: AuthErrorLike }> => {
      if (!targetUserId) {
        return { ok: false, error: { code: 'INVALID_TARGET', message: '目标账号无效' } };
      }
      if (targetUserId === ownerIdRef.current) {
        return { ok: true };
      }
      if (switchInFlightRef.current || signOutInFlightRef.current) {
        return { ok: false, error: { code: 'SWITCH_IN_PROGRESS', message: '正在切换账号，请稍候' } };
      }
      if (!convexClient || !convexDeploymentUrl) {
        return { ok: false, error: { code: 'NO_CLIENT', message: '服务尚未初始化' } };
      }
      const online = await waitForOnlineIfNeeded(options?.waitForOnlineMs ?? 0);
      if (!online) {
        return { ok: false, error: { code: 'NETWORK_OFFLINE', message: '当前处于离线状态，联网后即可切换账号' } };
      }

      switchInFlightRef.current = true;
      setIsIdentityTransitioning(true);
      const prevUid = ownerIdRef.current;
      let disconnectedPrevChat = false;
      let switchedSession = false;

      try {
        // 1. 先停掉目标账号的副号后台监听，彻底杜绝 RefreshToken 并发轮转竞争
        pauseSecondaryWatcher(targetUserId);

        // 2. 先校验目标账号保险箱里存在有效会话，再动当前账号
        const vaulted = await getAccountTokens(targetUserId);
        if (!vaulted?.refreshToken) {
          resyncSecondaryWatchers(prevUid);
          return {
            ok: false,
            error: { code: 'SESSION_EXPIRED', message: '该账号尚未保存免密会话，请先登录一次' },
          };
        }

        // 3. 通过独立 HTTP 客户端刷新目标账号会话（不占主 WS 队列，绝不作废 RT）
        const fresh = await refreshVaultAccountTokens(targetUserId, convexDeploymentUrl, {
          allowCachedOnNetworkError: false,
        });
        if (!fresh?.accessToken || !fresh?.refreshToken) {
          resyncSecondaryWatchers(prevUid);
          const stillHasVault = await getAccountTokens(targetUserId);
          return {
            ok: false,
            error: stillHasVault
              ? { code: 'NETWORK_ERROR', message: '网络波动，请稍后重试切换' }
              : { code: 'SESSION_EXPIRED', message: '该账号登录状态已过期，请重新输入密码验证' },
          };
        }

        // 4. 安全保存当前账号双令牌并短时限刷出待同步队列，断开当前账号音视频/Agora（不吊销会话、不清除推送令牌）
        if (prevUid) {
          const prevTokens = await readActiveConvexStorageTokens();
          if (prevTokens) {
            await saveAccountTokens(prevUid, prevTokens).catch(() => {});
          }
          await Promise.race([
            Promise.allSettled([
              flushOutboxNow(prevUid),
              flushHealthV2ForSignOut(prevUid),
              flushHealthCloudForOwner(prevUid),
            ]),
            new Promise<void>((resolve) => setTimeout(resolve, 2500)),
          ]);
        }
        await leaveAgoraRtcCall().catch(() => {});
        await logoutAgoraChat().catch(() => {});
        disconnectedPrevChat = true;

        // 5. 强制切换 Convex WebSocket 身份至目标账号，并严格校验服务端已切换成功
        switchedSession = true;
        await applySessionTransition({
          accessToken: fresh.accessToken,
          refreshToken: fresh.refreshToken,
          refreshTokenExpiresAt: fresh.refreshTokenExpiresAt,
          userId: targetUserId,
        });

        const confirmedMe = await waitForAuthenticatedMe(targetUserId);
        if (!confirmedMe?.id || confirmedMe.id !== targetUserId) {
          throw { code: 'SWITCH_VERIFY_FAILED', message: '账号切换验证超时，已恢复原账号' };
        }
        await rememberAccountGlobal({
          id: confirmedMe.id,
          email: confirmedMe.email ?? undefined,
          nickname: confirmedMe.nickname,
          syncId: confirmedMe.syncId,
          avatarUrl: confirmedMe.avatarUrl ?? null,
        });
        return { ok: true };
      } catch (e) {
        if (prevUid) {
          if (switchedSession) {
            const prevVault = await getAccountTokens(prevUid).catch(() => null);
            if (prevVault) {
              await applySessionTransition({ ...prevVault, userId: prevUid }).catch(() => {});
            } else {
              setActiveVaultUserId(prevUid);
            }
          } else {
            setActiveVaultUserId(prevUid);
          }
          if (disconnectedPrevChat) void ensureAgoraChatConnected(prevUid);
          resyncSecondaryWatchers(prevUid);
        }
        return {
          ok: false,
          error: {
            code: String(readErrField(e, 'code') ?? 'SWITCH_FAILED'),
            message: String(readErrField(e, 'message') ?? '切换账号失败，请稍后重试'),
          },
        };
      } finally {
        switchInFlightRef.current = false;
        setIsIdentityTransitioning(false);
      }
    },
    [applySessionTransition, waitForAuthenticatedMe, waitForOnlineIfNeeded],
  );

  const signOut = useCallback(async (): Promise<SignOutResult> => {
    if (signOutInFlightRef.current) {
      return { error: { code: 'AUTH_SIGN_OUT_IN_PROGRESS', message: '登出正在进行中' } };
    }
    signOutInFlightRef.current = true;
    setIsIdentityTransitioning(true);
    setSignOutError(null);
    const exitingUid = ownerIdRef.current;
    const online = isConvexOnline();
    try {
      // 在线时短时限刷完待同步队列并清除设备推送令牌；离线时直接跳过网络等待避免永久卡死
      if (exitingUid && online) {
        await Promise.race([
          Promise.allSettled([
            flushOutboxNow(exitingUid),
            flushHealthV2ForSignOut(exitingUid),
            flushHealthCloudForOwner(exitingUid),
          ]),
          new Promise<void>((resolve) => setTimeout(resolve, 2500)),
        ]);
      }
      await leaveAgoraRtcCall().catch(() => {});
      await logoutAgoraChat().catch(() => {});
      if (convexClient && exitingUid && online) {
        await Promise.race([
          convexClient.mutation(api.users.savePushToken, { expoPushToken: null }),
          new Promise<void>((resolve) => setTimeout(resolve, 2000)),
        ]).catch(() => {});
      }
      if (exitingUid) {
        clearRemotePushBoundForUser(exitingUid);
      }
      setActiveVaultUserId(null);
      clearActiveVaultDraft();
      if (exitingUid) {
        await removeAccountTokens(exitingUid).catch(() => {});
      }
      await Promise.race([
        convexSignOut(),
        new Promise<void>((resolve) => setTimeout(resolve, 3000)),
      ]).catch(() => {});
      bumpAuthEpoch();
      setSignedUrlOwner(null);
      setProfileCacheOwner(null);
      setMediaCacheOwner(null);
      setHealthV2Owner(null, true);
      setAppSettingsOwner(null);
      setOutboxOwner(null);
      ownerIdRef.current = null;
      setSignOutError(null);
      return { error: null };
    } catch (e) {
      const err: AuthErrorLike = {
        code: String(readErrField(e, 'code') ?? 'AUTH_SIGN_OUT_FAILED'),
        message: String(readErrField(e, 'message') ?? String(e)),
      };
      console.error('🔒 登出失败:', err.code, err.message);
      setAuthError(err);
      setSignOutError(err);
      return { error: err };
    } finally {
      signOutInFlightRef.current = false;
      setIsIdentityTransitioning(false);
    }
  }, [convexSignOut, bumpAuthEpoch]);

  const value = useMemo<AuthContextValue>(
    () => ({
      user,
      session,
      isAuthLoading,
      authError,
      retrySession,
      ownerId: user?.id ?? null,
      authEpoch,
      isIdentityTransitioning,
      signOutError,
      signIn,
      signUp,
      signOut,
      switchAccount,
    }),
    [
      user,
      session,
      isAuthLoading,
      authError,
      retrySession,
      authEpoch,
      isIdentityTransitioning,
      signOutError,
      signIn,
      signUp,
      signOut,
      switchAccount,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export const useAuth = () => useContext(AuthContext);
// --- END OF FILE src/hooks/useAuth.tsx ---
