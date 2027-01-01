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
import { useConvexAuth, useMutation, useQuery } from 'convex/react';
import { useAuthActions, useAuthToken } from '@convex-dev/auth/react';
import {
  useSignInWithUsernamePassword,
  useSignUpWithUsernamePassword,
} from '@convex-dev/auth/methods/username-password/react';
import { api } from '../../convex/_generated/api';
import { convexClient, readActiveConvexStorageTokens } from '../services/convex';
import {
  getAccountTokens,
  refreshVaultAccountTokens,
  removeAccountTokens,
  saveAccountTokens,
  setActiveVaultUserId,
} from '../services/accountSessionVault';
import { pauseSecondaryWatcher } from '../services/multiAccountWatcher';
import { rememberAccountGlobal } from './useAccountSwitcher';
import { ensureAgoraChatConnected, logoutAgoraChat } from '../services/agoraChat';
import { leaveAgoraRtcCall } from '../services/agoraRtc';
import { setSignedUrlOwner } from './chat/useSignedMediaUrl';
import { setProfileCacheOwner } from './profile/useProfileCache';
import { setMediaCacheOwner } from '../services/mediaCache';
import { flushHealthV2ForSignOut, setHealthV2Owner } from './health/useHealthV2Store';
import { flushOutboxNow, setOutboxOwner } from '../services/offlineOutbox';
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
      ownerIdRef.current = nextOwnerId;
      setActiveVaultUserId(nextOwnerId);
      bumpAuthEpoch();
      setSignedUrlOwner(nextOwnerId);
      setProfileCacheOwner(nextOwnerId);
      setMediaCacheOwner(nextOwnerId);
      setHealthV2Owner(nextOwnerId);
      setOutboxOwner(nextOwnerId);
      if (nextOwnerId) {
        pauseSecondaryWatcher(nextOwnerId);
        void ensureAgoraChatConnected(nextOwnerId);
      } else {
        void leaveAgoraRtcCall();
        void logoutAgoraChat();
      }
    }
  }, [user?.id, isAuthLoading, bumpAuthEpoch]);

  // 自动将当前登录账号的会话双令牌镜像到硬件加密保险箱，并保持本地账号档案（昵称/Sync ID/头像）实时新鲜
  useEffect(() => {
    if (!user?.id || !me) return;
    setActiveVaultUserId(user.id);
    void readActiveConvexStorageTokens().then((tokens) => {
      if (tokens && ownerIdRef.current === user.id) {
        void saveAccountTokens(user.id, tokens);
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
    try {
      await convexClient.query(api.users.getMe, {});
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
    for (let attempt = 0; attempt < 20; attempt += 1) {
      try {
        const fetched = await convexClient.query(api.users.getMe, {});
        if (fetched?.id && (!expectedUserId || fetched.id === expectedUserId)) {
          return fetched;
        }
      } catch {
        // 新签发的 JWT 同步到 WebSocket 可能需要 50~300ms
      }
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
    return null;
  }, []);

  const signIn = useCallback(
    async (email: string, password: string): Promise<AuthCredentialsResult> => {
      const normalized = email.trim().toLowerCase();
      try {
        // 若当前已有登录账号（例如从「添加账号」进入），先安全快照旧账号会话并刷出待同步队列，绝不吊销旧账号会话
        const prevUid = ownerIdRef.current;
        if (prevUid) {
          const prevTokens = await readActiveConvexStorageTokens();
          if (prevTokens) {
            await saveAccountTokens(prevUid, prevTokens).catch(() => {});
          }
          await flushOutboxNow(prevUid).catch(() => {});
          await flushHealthV2ForSignOut(prevUid).catch(() => {});
          await leaveAgoraRtcCall().catch(() => {});
          await logoutAgoraChat().catch(() => {});
          // 暂停自动镜像直到新账号 uid 确定，避免新 token 错写到旧账号保险箱槽位
          setActiveVaultUserId(null);
        }

        const res = await convexSignIn({ username: normalized, password });
        if (res.status === 'error') {
          if (prevUid) setActiveVaultUserId(prevUid);
          const errObj = res.userError as { error?: string; minimumLength?: number } | undefined;
          const code = errObj?.error ?? 'INVALID_CREDENTIALS';
          return {
            data: { user: null, session: null },
            error: mapConvexUserError(code, errObj?.minimumLength),
          };
        }
        const rawTokens = res.tokens as unknown as {
          accessToken?: string;
          refreshToken?: string;
          userId?: string;
        } | undefined;
        const targetUidHint = rawTokens?.userId;
        if (targetUidHint) {
          pauseSecondaryWatcher(targetUidHint);
          setActiveVaultUserId(targetUidHint);
          if (rawTokens?.accessToken && rawTokens?.refreshToken) {
            await saveAccountTokens(targetUidHint, {
              accessToken: rawTokens.accessToken,
              refreshToken: rawTokens.refreshToken,
            }).catch(() => {});
          }
        }
        const fetchedMe = await waitForAuthenticatedMe(targetUidHint);
        const uid = fetchedMe?.id ?? targetUidHint ?? '';
        if (!uid) {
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
          setHealthV2Owner(uid);
          setOutboxOwner(uid);
        }
        return { data: { user: nextUser, session: nextSession }, error: null };
      } catch (e) {
        return {
          data: { user: null, session: null },
          error: {
            code: String(readErrField(e, 'code') ?? 'NETWORK_ERROR'),
            message: String(readErrField(e, 'message') ?? '网络连接失败，请稍后重试'),
          },
        };
      }
    },
    [convexSignIn, waitForAuthenticatedMe, bumpAuthEpoch],
  );

  const signUp = useCallback(
    async (email: string, password: string): Promise<AuthCredentialsResult> => {
      const normalized = email.trim().toLowerCase();
      try {
        const prevUid = ownerIdRef.current;
        if (prevUid) {
          const prevTokens = await readActiveConvexStorageTokens();
          if (prevTokens) {
            await saveAccountTokens(prevUid, prevTokens).catch(() => {});
          }
          await flushOutboxNow(prevUid).catch(() => {});
          await flushHealthV2ForSignOut(prevUid).catch(() => {});
          await leaveAgoraRtcCall().catch(() => {});
          await logoutAgoraChat().catch(() => {});
          setActiveVaultUserId(null);
        }

        const res = await convexSignUp({ username: normalized, password });
        if (res.status === 'error') {
          if (prevUid) setActiveVaultUserId(prevUid);
          const errObj = res.userError as { error?: string; minimumLength?: number } | undefined;
          const code = errObj?.error ?? 'SIGNUP_FAILED';
          return {
            data: { user: null, session: null },
            error: mapConvexUserError(code, errObj?.minimumLength),
          };
        }
        const rawTokens = res.tokens as unknown as {
          accessToken?: string;
          refreshToken?: string;
          userId?: string;
        } | undefined;
        const targetUidHint = rawTokens?.userId;
        if (targetUidHint) {
          setActiveVaultUserId(targetUidHint);
          if (rawTokens?.accessToken && rawTokens?.refreshToken) {
            await saveAccountTokens(targetUidHint, {
              accessToken: rawTokens.accessToken,
              refreshToken: rawTokens.refreshToken,
            }).catch(() => {});
          }
        }
        // 先等待新会话 JWT 在 Convex WebSocket 侧生效，再写入 email 与默认昵称，避免 UNAUTHORIZED 竞态
        const fetchedMe = await waitForAuthenticatedMe(targetUidHint);
        const defaultNick = normalized.split('@')[0]?.slice(0, 20) || 'Sync 用户';
        if (fetchedMe?.id) {
          await updateProfile({ email: normalized, username: normalized, nickname: defaultNick }).catch(
            () => {},
          );
        }
        const uid = fetchedMe?.id ?? targetUidHint ?? '';
        if (!uid) {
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
        return {
          data: { user: null, session: null },
          error: {
            code: String(readErrField(e, 'code') ?? 'NETWORK_ERROR'),
            message: String(readErrField(e, 'message') ?? '网络连接失败，请稍后重试'),
          },
        };
      }
    },
    [convexSignUp, waitForAuthenticatedMe, updateProfile],
  );

  /**
   * 抖音式一键免密无缝切号：
   * - 不吊销旧账号会话、不清空旧账号推送令牌（旧账号切到后台仍可实时接收带账号标注的消息提醒）；
   * - 从硬件加密保险箱读取目标账号会话令牌并安全刷新，直接调用 `setSession` 切换 Convex 身份。
   */
  const switchAccount = useCallback(
    async (targetUserId: string): Promise<{ ok: boolean; error?: AuthErrorLike }> => {
      if (!targetUserId) {
        return { ok: false, error: { code: 'INVALID_TARGET', message: '目标账号无效' } };
      }
      if (targetUserId === ownerIdRef.current) {
        return { ok: true };
      }
      if (switchInFlightRef.current || signOutInFlightRef.current) {
        return { ok: false, error: { code: 'SWITCH_IN_PROGRESS', message: '正在切换账号，请稍候' } };
      }
      if (!convexClient) {
        return { ok: false, error: { code: 'NO_CLIENT', message: '服务尚未初始化' } };
      }

      switchInFlightRef.current = true;
      setIsIdentityTransitioning(true);
      const prevUid = ownerIdRef.current;

      try {
        // 1. 先停掉目标账号的副号后台监听，彻底杜绝 RefreshToken 并发轮转竞争
        pauseSecondaryWatcher(targetUserId);

        // 2. 先校验目标账号保险箱里存在有效会话，再动当前账号
        const vaulted = await getAccountTokens(targetUserId);
        if (!vaulted?.refreshToken) {
          return {
            ok: false,
            error: { code: 'SESSION_EXPIRED', message: '该账号尚未保存免密会话，请先登录一次' },
          };
        }

        // 3. 刷新目标账号会话以获取最新 JWT（同时落盘轮转后的 RefreshToken）
        const fresh = await refreshVaultAccountTokens(targetUserId, convexClient);
        if (!fresh?.accessToken || !fresh?.refreshToken) {
          return {
            ok: false,
            error: { code: 'SESSION_EXPIRED', message: '该账号登录状态已过期，请重新输入密码验证' },
          };
        }

        // 4. 安全保存当前账号双令牌并刷出待同步队列，断开当前账号音视频/Agora（不吊销会话、不清除推送令牌）
        if (prevUid) {
          const prevTokens = await readActiveConvexStorageTokens();
          if (prevTokens) {
            await saveAccountTokens(prevUid, prevTokens).catch(() => {});
          }
          await flushOutboxNow(prevUid).catch(() => {});
          await flushHealthV2ForSignOut(prevUid).catch(() => {});
        }
        await leaveAgoraRtcCall().catch(() => {});
        await logoutAgoraChat().catch(() => {});

        // 5. 原子切换 Convex 会话至目标账号
        setActiveVaultUserId(targetUserId);
        await convexSetSession({
          accessToken: fresh.accessToken,
          refreshToken: fresh.refreshToken,
          refreshTokenExpiresAt:
            fresh.refreshTokenExpiresAt ?? Date.now() + 30 * 24 * 60 * 60 * 1000,
          userId: targetUserId,
        });

        const confirmedMe = await waitForAuthenticatedMe(targetUserId);
        if (confirmedMe?.id) {
          await rememberAccountGlobal({
            id: confirmedMe.id,
            email: confirmedMe.email ?? undefined,
            nickname: confirmedMe.nickname,
            syncId: confirmedMe.syncId,
            avatarUrl: confirmedMe.avatarUrl ?? null,
          });
        }
        return { ok: true };
      } catch (e) {
        if (prevUid) setActiveVaultUserId(prevUid);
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
    [convexSetSession, waitForAuthenticatedMe],
  );

  const signOut = useCallback(async (): Promise<SignOutResult> => {
    if (signOutInFlightRef.current) {
      return { error: { code: 'AUTH_SIGN_OUT_IN_PROGRESS', message: '登出正在进行中' } };
    }
    signOutInFlightRef.current = true;
    setIsIdentityTransitioning(true);
    setSignOutError(null);
    const exitingUid = ownerIdRef.current;
    try {
      // 退出登录前先刷完当前账号待同步离线队列与健康 V2 数据，再挂断音视频、断开 Agora Chat 并抹除设备推送令牌
      if (exitingUid) {
        await flushOutboxNow(exitingUid).catch(() => {});
        await flushHealthV2ForSignOut(exitingUid).catch(() => {});
      }
      await leaveAgoraRtcCall().catch(() => {});
      await logoutAgoraChat().catch(() => {});
      if (convexClient && exitingUid) {
        await convexClient.mutation(api.users.savePushToken, { expoPushToken: null }).catch(() => {});
      }
      setActiveVaultUserId(null);
      if (exitingUid) {
        await removeAccountTokens(exitingUid).catch(() => {});
      }
      await convexSignOut();
      bumpAuthEpoch();
      setSignedUrlOwner(null);
      setProfileCacheOwner(null);
      setMediaCacheOwner(null);
      setHealthV2Owner(null);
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
