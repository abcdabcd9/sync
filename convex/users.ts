import { ConvexError, v } from "convex/values";
import { internalMutation, mutation, query } from "./_generated/server";
import { requireUserId } from "./lib/authGuard";

const SYNC_ID_COOLDOWN_MS = 365 * 24 * 60 * 60 * 1000;

function generateRandomSyncId(): string {
  const digits = Math.floor(100000 + Math.random() * 900000);
  return `sync_${digits}`;
}

/**
 * Convex Auth 注册回调：自动创建 users 档案并生成唯一 syncId。
 */
export const createUserFromAuth = internalMutation({
  args: {
    method: v.object({
      name: v.literal("usernamePassword"),
      profile: v.object({}),
    }),
  },
  returns: v.id("users"),
  handler: async (ctx) => {
    const now = Date.now();
    let syncId = generateRandomSyncId();
    for (let i = 0; i < 6; i++) {
      const clash = await ctx.db
        .query("users")
        .withIndex("by_syncId", (q) => q.eq("syncId", syncId))
        .unique();
      if (!clash) break;
      syncId = generateRandomSyncId();
    }
    return await ctx.db.insert("users", {
      username: syncId,
      syncId,
      nickname: "Sync 用户",
      allowSearch: true,
      allowFriendRequest: true,
      createdAt: now,
      updatedAt: now,
    });
  },
});

export const getMe = query({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUserId(ctx);
    const user = await ctx.db.get(userId);
    if (!user) return null;
    const avatarUrl = user.avatarStorageId
      ? (await ctx.storage.getUrl(user.avatarStorageId)) ?? user.avatarUrl ?? null
      : user.avatarUrl ?? null;
    const coverUrl = user.coverStorageId
      ? (await ctx.storage.getUrl(user.coverStorageId)) ?? user.coverUrl ?? null
      : user.coverUrl ?? null;
    return {
      ...user,
      id: user._id,
      avatarUrl,
      coverUrl,
    };
  },
});

export const getProfilesByIds = query({
  args: { ids: v.array(v.id("users")) },
  handler: async (ctx, { ids }) => {
    await requireUserId(ctx);
    const unique = Array.from(new Set(ids)).slice(0, 50);
    const results = await Promise.all(
      unique.map(async (id) => {
        const u = await ctx.db.get(id);
        if (!u) return null;
        const avatarUrl = u.avatarStorageId
          ? (await ctx.storage.getUrl(u.avatarStorageId)) ?? u.avatarUrl ?? null
          : u.avatarUrl ?? null;
        return {
          id: u._id,
          syncId: u.syncId,
          nickname: u.nickname,
          username: u.username,
          avatarUrl,
          partnerId: u.partnerId ?? null,
        };
      }),
    );
    return results.filter((x): x is NonNullable<typeof x> => x !== null);
  },
});

export const searchBySyncId = query({
  args: { keyword: v.string() },
  handler: async (ctx, { keyword }) => {
    const me = await requireUserId(ctx);
    const clean = keyword.trim();
    if (!clean) return null;
    const found = await ctx.db
      .query("users")
      .withIndex("by_syncId", (q) => q.eq("syncId", clean))
      .unique();
    if (!found || found._id === me || found.allowSearch === false) return null;
    const avatarUrl = found.avatarStorageId
      ? (await ctx.storage.getUrl(found.avatarStorageId)) ?? found.avatarUrl ?? null
      : found.avatarUrl ?? null;
    return {
      id: found._id,
      syncId: found.syncId,
      nickname: found.nickname,
      avatarUrl,
      allowFriendRequest: found.allowFriendRequest !== false,
    };
  },
});

export const updateProfile = mutation({
  args: {
    nickname: v.optional(v.string()),
    username: v.optional(v.string()),
    email: v.optional(v.string()),
    bio: v.optional(v.string()),
    avatarStorageId: v.optional(v.id("_storage")),
    coverStorageId: v.optional(v.id("_storage")),
    allowSearch: v.optional(v.boolean()),
    allowFriendRequest: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const userId = await requireUserId(ctx);
    const patch: Record<string, unknown> = { updatedAt: Date.now() };
    if (args.nickname !== undefined) patch.nickname = args.nickname.trim().slice(0, 32) || "Sync 用户";
    if (args.username !== undefined) patch.username = args.username.trim().slice(0, 64);
    if (args.email !== undefined) patch.email = args.email.trim().toLowerCase();
    if (args.bio !== undefined) patch.bio = args.bio.trim().slice(0, 160);
    if (args.avatarStorageId !== undefined) patch.avatarStorageId = args.avatarStorageId;
    if (args.coverStorageId !== undefined) patch.coverStorageId = args.coverStorageId;
    if (args.allowSearch !== undefined) patch.allowSearch = args.allowSearch;
    if (args.allowFriendRequest !== undefined) patch.allowFriendRequest = args.allowFriendRequest;
    await ctx.db.patch(userId, patch);
    return { ok: true };
  },
});

export const updateSyncId = mutation({
  args: { newSyncId: v.string() },
  handler: async (ctx, { newSyncId }) => {
    const userId = await requireUserId(ctx);
    const clean = newSyncId.trim();
    if (!/^[a-zA-Z0-9_-]{4,24}$/.test(clean)) {
      throw new ConvexError({ code: "INVALID_SYNC_ID", message: "Sync ID 仅支持 4-24 位字母、数字、下划线或短横线" });
    }
    const me = await ctx.db.get(userId);
    if (!me) throw new ConvexError({ code: "NOT_FOUND", message: "用户不存在" });
    if (me.syncId === clean) return { ok: true };
    const now = Date.now();
    if (me.syncIdUpdatedAt && now - me.syncIdUpdatedAt < SYNC_ID_COOLDOWN_MS) {
      throw new ConvexError({ code: "RATE_LIMITED", message: "Sync ID 每年仅支持修改一次" });
    }
    const clash = await ctx.db
      .query("users")
      .withIndex("by_syncId", (q) => q.eq("syncId", clean))
      .unique();
    if (clash) {
      throw new ConvexError({ code: "SYNC_ID_TAKEN", message: "该 Sync ID 已被占用" });
    }
    await ctx.db.patch(userId, { syncId: clean, syncIdUpdatedAt: now, updatedAt: now });
    return { ok: true, syncId: clean };
  },
});

export const deleteMyAccount = mutation({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUserId(ctx);
    const me = await ctx.db.get(userId);
    if (me?.partnerId) {
      const partner = await ctx.db.get(me.partnerId);
      if (partner && partner.partnerId === userId) {
        await ctx.db.patch(partner._id, { partnerId: undefined, updatedAt: Date.now() });
      }
    }
    // 清理个人私密笔记、健康计划与健康授权
    const notes = await ctx.db.query("privateNotes").withIndex("by_user_updated", (q) => q.eq("userId", userId)).collect();
    for (const n of notes) await ctx.db.delete(n._id);
    const plans = await ctx.db.query("healthPlans").withIndex("by_user", (q) => q.eq("userId", userId)).collect();
    for (const p of plans) await ctx.db.delete(p._id);
    const grants = await ctx.db.query("healthAuthorizations").withIndex("by_granter", (q) => q.eq("granterId", userId)).collect();
    for (const g of grants) await ctx.db.delete(g._id);
    const receivedGrants = await ctx.db.query("healthAuthorizations").withIndex("by_grantee", (q) => q.eq("granteeId", userId)).collect();
    for (const g of receivedGrants) await ctx.db.delete(g._id);
    // 清理双向好友关系
    const lowFriends = await ctx.db.query("friendships").withIndex("by_low", (q) => q.eq("userLow", userId)).collect();
    for (const f of lowFriends) await ctx.db.delete(f._id);
    const highFriends = await ctx.db.query("friendships").withIndex("by_high", (q) => q.eq("userHigh", userId)).collect();
    for (const f of highFriends) await ctx.db.delete(f._id);
    const metas = await ctx.db.query("friendMeta").withIndex("by_owner", (q) => q.eq("ownerId", userId)).collect();
    for (const m of metas) await ctx.db.delete(m._id);
    await ctx.db.delete(userId);
    return { ok: true };
  },
});
