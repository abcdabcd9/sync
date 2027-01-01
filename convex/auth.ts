import { v } from "convex/values";
import type { RegisteredMutation } from "convex/server";
import { getAuthUserId, setupConvexAuth } from "@convex-dev/auth/server";
import { components, internal } from "./_generated/api";
import type { MutationCtx } from "./_generated/server";

const MIN_PASSWORD_LEN = 8;
const MAX_PASSWORD_LEN = 100;

const auth = setupConvexAuth({
  component: components.auth,
  usersTable: "users",
  // 合理延长访问令牌有效期减少移动端高频刷新，同时保持 30 天会话刷新周期
  accessTokenTtlSeconds: 300,
});

export const { signOut, refreshSession, isAuthenticated } = auth;

type AuthTokens = {
  accessToken: string;
  refreshToken: string;
  refreshTokenExpiresAt: number;
  userId: string;
};

type AuthMutationCtx = MutationCtx & {
  convexAuth: {
    completeSignUp: (args: {
      profile: Record<string, unknown>;
      authenticatedBy: unknown;
    }) => Promise<AuthTokens>;
    completeSignIn: (args: {
      userId: string;
      profile: Record<string, unknown>;
      authenticatedBy: unknown;
    }) => Promise<AuthTokens>;
    revokeOtherSessions: () => Promise<number>;
  };
};

type BindMethodFn = (opts: {
  name: string;
  createUser: unknown;
}) => {
  authMutation: <Args extends Record<string, unknown>, Ret>(def: {
    args: unknown;
    returns: unknown;
    handler: (ctx: AuthMutationCtx, args: Args) => Promise<Ret>;
  }) => RegisteredMutation<"public", Args, Promise<Ret>>;
};

const { authMutation } = (auth as unknown as { bindMethod: BindMethodFn }).bindMethod({
  name: "usernamePassword",
  createUser: internal.users.createUserFromAuth,
});

type PasswordFormatError =
  | { error: "PASSWORD_TOO_SHORT"; minimumLength: number }
  | { error: "PASSWORD_TOO_LONG"; maximumLength: number }
  | { error: "PASSWORD_HAS_SURROUNDING_WHITESPACE" };

type PasswordUserError = PasswordFormatError | { error: "PASSWORD_TOO_COMMON" };

type UsernameUserError =
  | { error: "USERNAME_TAKEN" }
  | { error: "USERNAME_TOO_SHORT"; minimumLength: number }
  | { error: "USERNAME_TOO_LONG"; maximumLength: number }
  | { error: "USERNAME_HAS_SURROUNDING_WHITESPACE" }
  | { error: "USERNAME_HAS_INVALID_CHARACTERS" };

type VerifyPasswordError =
  | PasswordFormatError
  | { error: "INVALID_CREDENTIALS" }
  | { error: "RATE_LIMITED"; retryAfterMs: number }
  | { error: "USER_NOT_FOUND" };

type SignUpResult =
  | { status: "complete"; tokens: AuthTokens }
  | { status: "error"; userError: PasswordUserError | UsernameUserError };

type SignInResult =
  | { status: "complete"; tokens: AuthTokens }
  | { status: "error"; userError: VerifyPasswordError };

type ChangePasswordResult =
  | { success: true }
  | {
      success: false;
      userError:
        | { error: "NOT_LOGGED_IN" }
        | { error: "INVALID_CREDENTIALS" }
        | { error: "RATE_LIMITED"; retryAfterMs: number }
        | PasswordUserError;
    };

function precheckPassword(password: string): PasswordFormatError | null {
  const len = [...password].length;
  if (len < MIN_PASSWORD_LEN) {
    return { error: "PASSWORD_TOO_SHORT", minimumLength: MIN_PASSWORD_LEN };
  }
  if (len > MAX_PASSWORD_LEN) {
    return { error: "PASSWORD_TOO_LONG", maximumLength: MAX_PASSWORD_LEN };
  }
  if (/^\s|\s$/u.test(password)) {
    return { error: "PASSWORD_HAS_SURROUNDING_WHITESPACE" };
  }
  return null;
}

const vPasswordFormatError = v.union(
  v.object({ error: v.literal("PASSWORD_TOO_SHORT"), minimumLength: v.number() }),
  v.object({ error: v.literal("PASSWORD_TOO_LONG"), maximumLength: v.number() }),
  v.object({ error: v.literal("PASSWORD_HAS_SURROUNDING_WHITESPACE") }),
);

const vPasswordUserError = v.union(
  vPasswordFormatError,
  v.object({ error: v.literal("PASSWORD_TOO_COMMON") }),
);

const vVerifyPasswordError = v.union(
  vPasswordFormatError,
  v.object({ error: v.literal("INVALID_CREDENTIALS") }),
  v.object({ error: v.literal("RATE_LIMITED"), retryAfterMs: v.number() }),
  v.object({ error: v.literal("USER_NOT_FOUND") }),
);

const vUsernameUserError = v.union(
  v.object({ error: v.literal("USERNAME_TAKEN") }),
  v.object({ error: v.literal("USERNAME_TOO_SHORT"), minimumLength: v.number() }),
  v.object({ error: v.literal("USERNAME_TOO_LONG"), maximumLength: v.number() }),
  v.object({ error: v.literal("USERNAME_HAS_SURROUNDING_WHITESPACE") }),
  v.object({ error: v.literal("USERNAME_HAS_INVALID_CHARACTERS") }),
);

const vTokens = v.object({
  accessToken: v.string(),
  refreshToken: v.string(),
  refreshTokenExpiresAt: v.number(),
  userId: v.string(),
});

/**
 * 8 位起账号密码注册（底层完全复用 @convex-dev/auth 官方 password/username 组件，
 * 将最低密码长度由默认 10 位调整为组件原生支持的 8 位）。
 */
export const signUpWithUsernamePassword: RegisteredMutation<
  "public",
  { username: string; password: string },
  Promise<SignUpResult>
> = authMutation<{ username: string; password: string }, SignUpResult>({
  args: { username: v.string(), password: v.string() },
  returns: v.union(
    v.object({ status: v.literal("complete"), tokens: vTokens }),
    v.object({
      status: v.literal("error"),
      userError: v.union(vPasswordUserError, vUsernameUserError),
    }),
  ),
  handler: async (ctx, { username, password }) => {
    const pwdErr = precheckPassword(password);
    if (pwdErr !== null) {
      return { status: "error", userError: pwdErr };
    }
    const existing = await ctx.runQuery(
      components.authUsername.public.getUserIdByUsername,
      { username },
    );
    if (existing !== null) {
      return { status: "error", userError: { error: "USERNAME_TAKEN" } };
    }

    const tokens = await ctx.convexAuth.completeSignUp({
      profile: {},
      authenticatedBy: components.authPassword,
    });

    const cleanupOnError = async () => {
      try {
        await ctx.runMutation(components.authUsername.public.deleteUsername, {
          userId: tokens.userId,
        });
      } catch {}
      try {
        const sessions = await ctx.runQuery(components.auth.public.listSessions, {
          userId: tokens.userId,
        });
        if (sessions.length > 0) {
          await ctx.runMutation(components.auth.public.revokeSessions, {
            sessionIds: sessions.map((s) => s.sessionId),
          });
        }
      } catch {}
      try {
        await ctx.db.delete(tokens.userId as never);
      } catch {}
    };

    const setUsernameResult = await ctx.runMutation(
      components.authUsername.public.setUsername,
      { userId: tokens.userId, username },
    );
    if (!setUsernameResult.success) {
      await cleanupOnError();
      return { status: "error", userError: setUsernameResult.userError };
    }

    const setPasswordResult = await ctx.runMutation(
      components.authPassword.public._internal_dangerous_setPassword,
      {
        userId: tokens.userId,
        password,
        minimumLength: MIN_PASSWORD_LEN,
      },
    );
    if (!setPasswordResult.success) {
      await cleanupOnError();
      return { status: "error", userError: setPasswordResult.userError };
    }

    return { status: "complete", tokens };
  },
});

export const signInWithUsernamePassword: RegisteredMutation<
  "public",
  { username: string; password: string },
  Promise<SignInResult>
> = authMutation<{ username: string; password: string }, SignInResult>({
  args: { username: v.string(), password: v.string() },
  returns: v.union(
    v.object({ status: v.literal("complete"), tokens: vTokens }),
    v.object({ status: v.literal("error"), userError: vVerifyPasswordError }),
  ),
  handler: async (ctx, { username, password }) => {
    const userId = await ctx.runQuery(
      components.authUsername.public.getUserIdByUsername,
      { username },
    );
    if (userId === null) {
      return { status: "error", userError: { error: "USER_NOT_FOUND" } };
    }
    const verifyResult = await ctx.runMutation(
      components.authPassword.public.verifyPassword,
      { userId, password },
    );
    if (!verifyResult.success) {
      return { status: "error", userError: verifyResult.userError };
    }
    const tokens = await ctx.convexAuth.completeSignIn({
      userId,
      profile: {},
      authenticatedBy: components.authPassword,
    });
    return { status: "complete", tokens };
  },
});

export const changePassword: RegisteredMutation<
  "public",
  { currentPassword: string; newPassword: string; signOutOtherSessions?: boolean },
  Promise<ChangePasswordResult>
> = authMutation<
  { currentPassword: string; newPassword: string; signOutOtherSessions?: boolean },
  ChangePasswordResult
>({
  args: {
    currentPassword: v.string(),
    newPassword: v.string(),
    signOutOtherSessions: v.optional(v.boolean()),
  },
  returns: v.union(
    v.object({ success: v.literal(true) }),
    v.object({
      success: v.literal(false),
      userError: v.union(
        v.object({ error: v.literal("NOT_LOGGED_IN") }),
        v.object({ error: v.literal("INVALID_CREDENTIALS") }),
        v.object({ error: v.literal("RATE_LIMITED"), retryAfterMs: v.number() }),
        vPasswordUserError,
      ),
    }),
  ),
  handler: async (ctx, { currentPassword, newPassword, signOutOtherSessions = false }) => {
    const userId = await getAuthUserId(ctx, components.auth);
    if (userId === null) {
      return { success: false, userError: { error: "NOT_LOGGED_IN" } };
    }
    const pwdErr = precheckPassword(newPassword);
    if (pwdErr !== null) {
      return { success: false, userError: pwdErr };
    }
    const verifyResult = await ctx.runMutation(
      components.authPassword.public.verifyPassword,
      { userId, password: currentPassword },
    );
    if (!verifyResult.success) {
      if (verifyResult.userError.error === "RATE_LIMITED") {
        return { success: false, userError: verifyResult.userError };
      }
      return { success: false, userError: { error: "INVALID_CREDENTIALS" } };
    }
    const setResult = await ctx.runMutation(
      components.authPassword.public._internal_dangerous_setPassword,
      {
        userId,
        password: newPassword,
        minimumLength: MIN_PASSWORD_LEN,
      },
    );
    if (!setResult.success) {
      return { success: false, userError: setResult.userError };
    }
    if (signOutOtherSessions) {
      await ctx.convexAuth.revokeOtherSessions();
    }
    return { success: true };
  },
});
