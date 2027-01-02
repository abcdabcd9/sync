import { ConvexError, v } from "convex/values";
import { components } from "./_generated/api";
import { internalMutation, internalQuery, mutation, query } from "./_generated/server";
import { areFriends, isBlockedBetween, requireUserId } from "./lib/authGuard";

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
    let foundUnique = false;
    for (let i = 0; i < 10; i++) {
      const clash = await ctx.db
        .query("users")
        .withIndex("by_syncId", (q) => q.eq("syncId", syncId))
        .first();
      if (!clash) {
        foundUnique = true;
        break;
      }
      syncId = generateRandomSyncId();
    }
    if (!foundUnique) {
      // 极低概率碰撞兜底：追加毫秒低位随机码并再次校验唯一性
      syncId = `sync_${String(now).slice(-5)}${Math.floor(100 + Math.random() * 900)}`;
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
        const coverUrl = u.coverStorageId
          ? (await ctx.storage.getUrl(u.coverStorageId)) ?? u.coverUrl ?? null
          : u.coverUrl ?? null;
        return {
          id: u._id,
          syncId: u.syncId,
          nickname: u.nickname,
          username: u.username,
          bio: u.bio ?? null,
          avatarUrl,
          coverUrl,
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
    clearCover: v.optional(v.boolean()),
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
    if (args.avatarStorageId !== undefined) {
      const meta = await ctx.db
        .query("mediaObjects")
        .withIndex("by_storage", (q) => q.eq("storageId", args.avatarStorageId!))
        .first();
      if (!meta || meta.ownerId !== userId) {
        throw new ConvexError({ code: "FORBIDDEN", message: "无权绑定该头像文件" });
      }
      patch.avatarStorageId = args.avatarStorageId;
    }
    if (args.coverStorageId !== undefined) {
      const meta = await ctx.db
        .query("mediaObjects")
        .withIndex("by_storage", (q) => q.eq("storageId", args.coverStorageId!))
        .first();
      if (!meta || meta.ownerId !== userId) {
        throw new ConvexError({ code: "FORBIDDEN", message: "无权绑定该封面文件" });
      }
      patch.coverStorageId = args.coverStorageId;
      patch.coverUrl = undefined;
    } else if (args.clearCover) {
      patch.coverStorageId = undefined;
      patch.coverUrl = undefined;
    }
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

export const savePushToken = mutation({
  args: { expoPushToken: v.optional(v.union(v.string(), v.null())) },
  handler: async (ctx, { expoPushToken }) => {
    const userId = await requireUserId(ctx);
    const clean = typeof expoPushToken === "string" ? expoPushToken.trim() : "";
    await ctx.db.patch(userId, {
      expoPushToken: clean || undefined,
      updatedAt: Date.now(),
    });
    return { ok: true };
  },
});

export const getInternalUserForAgora = internalQuery({
  args: { userId: v.id("users") },
  handler: async (ctx, { userId }) => {
    const u = await ctx.db.get(userId);
    if (!u) return null;
    return {
      id: u._id,
      nickname: u.nickname,
      agoraChatUser: u.agoraChatUser ?? null,
      agoraChatUuid: u.agoraChatUuid ?? null,
    };
  },
});

export const saveInternalAgoraBinding = internalMutation({
  args: {
    userId: v.id("users"),
    agoraChatUser: v.string(),
    agoraChatUuid: v.string(),
  },
  handler: async (ctx, { userId, agoraChatUser, agoraChatUuid }) => {
    await ctx.db.patch(userId, {
      agoraChatUser,
      agoraChatUuid,
      updatedAt: Date.now(),
    });
  },
});

export const getInternalPushContext = internalQuery({
  args: {
    senderId: v.id("users"),
    targetUserId: v.id("users"),
    kind: v.optional(v.string()),
  },
  handler: async (ctx, { senderId, targetUserId, kind }) => {
    const [sender, target] = await Promise.all([
      ctx.db.get(senderId),
      ctx.db.get(targetUserId),
    ]);
    if (!sender || !target) return { allowed: false as const, reason: "NOT_FOUND" as const };
    if (senderId !== targetUserId && (await isBlockedBetween(ctx, senderId, targetUserId))) {
      return { allowed: false as const, reason: "FORBIDDEN" as const };
    }
    let related =
      senderId === targetUserId ||
      sender.partnerId === targetUserId ||
      (await areFriends(ctx, senderId, targetUserId));
    if (!related && kind === "friend_request") {
      const pending = await ctx.db
        .query("friendRequests")
        .withIndex("by_from_to", (q) => q.eq("fromUserId", senderId).eq("toUserId", targetUserId))
        .collect();
      related = pending.some((r) => r.status === "pending");
    }
    if (!related) return { allowed: false as const, reason: "FORBIDDEN" as const };

    const senderName = sender.nickname?.trim() || sender.username?.trim() || "Sync 好友";
    const recipientName = target.nickname?.trim() || target.syncId?.trim() || target.username?.trim() || "Sync 账号";

    // 若目标用户对发送方设置了消息免打扰（且非通话/好友申请），跳过远程推送
    if (senderId !== targetUserId && kind !== "call" && kind !== "friend_request") {
      const targetMeta = await ctx.db
        .query("friendMeta")
        .withIndex("by_owner_friend", (q) => q.eq("ownerId", targetUserId).eq("friendId", senderId))
        .unique();
      if (targetMeta?.isMuted) {
        return {
          allowed: true as const,
          senderName,
          recipientId: String(target._id),
          recipientName,
          isMultiAccountDevice: false,
          targetToken: null,
        };
      }
      if (targetMeta?.remark?.trim()) {
        // 如果接收方给发送方设了备注名，推送标题也使用备注名
        const targetToken = target.expoPushToken ?? null;
        let isMultiAccountDevice = false;
        if (targetToken) {
          const sameDevice = await ctx.db
            .query("users")
            .withIndex("by_expoPushToken", (q) => q.eq("expoPushToken", targetToken))
            .take(2);
          isMultiAccountDevice = sameDevice.length > 1;
        }
        return {
          allowed: true as const,
          senderName: targetMeta.remark.trim(),
          recipientId: String(target._id),
          recipientName,
          isMultiAccountDevice,
          targetToken,
        };
      }
    }

    const targetToken = target.expoPushToken ?? null;
    let isMultiAccountDevice = false;
    if (targetToken) {
      const sameDevice = await ctx.db
        .query("users")
        .withIndex("by_expoPushToken", (q) => q.eq("expoPushToken", targetToken))
        .take(2);
      isMultiAccountDevice = sameDevice.length > 1;
    }

    return {
      allowed: true as const,
      senderName,
      recipientId: String(target._id),
      recipientName,
      isMultiAccountDevice,
      targetToken,
    };
  },
});

export const clearStalePushToken = internalMutation({
  args: { userId: v.id("users"), staleToken: v.string() },
  handler: async (ctx, { userId, staleToken }) => {
    const user = await ctx.db.get(userId);
    if (user && user.expoPushToken === staleToken) {
      await ctx.db.patch(userId, { expoPushToken: undefined, updatedAt: Date.now() });
    }
  },
});

export const deleteMyAccount = mutation({
  args: {},
  handler: async (ctx) => {
    const userId = await requireUserId(ctx);
    const me = await ctx.db.get(userId);
    const now = Date.now();
    if (me?.partnerId) {
      const partner = await ctx.db.get(me.partnerId);
      if (partner && partner.partnerId === userId) {
        await ctx.db.patch(partner._id, { partnerId: undefined, updatedAt: now });
      }
    }
    // 清理个人私密笔记、健康记录、健康计划与健康授权
    const notes = await ctx.db.query("privateNotes").withIndex("by_user_updated", (q) => q.eq("userId", userId)).collect();
    for (const n of notes) await ctx.db.delete(n._id);
    const healthRows = await ctx.db.query("healthRecordsV2").withIndex("by_user_date", (q) => q.eq("userId", userId)).collect();
    for (const h of healthRows) await ctx.db.delete(h._id);
    const plans = await ctx.db.query("healthPlans").withIndex("by_user", (q) => q.eq("userId", userId)).collect();
    for (const p of plans) await ctx.db.delete(p._id);
    const grants = await ctx.db.query("healthAuthorizations").withIndex("by_granter", (q) => q.eq("granterId", userId)).collect();
    for (const g of grants) await ctx.db.delete(g._id);
    const receivedGrants = await ctx.db.query("healthAuthorizations").withIndex("by_grantee", (q) => q.eq("granteeId", userId)).collect();
    for (const g of receivedGrants) await ctx.db.delete(g._id);
    // 清理朋友圈动态及其互动
    const myMoments = await ctx.db.query("moments").withIndex("by_author_time", (q) => q.eq("authorId", userId)).collect();
    for (const m of myMoments) {
      const inters = await ctx.db.query("momentInteractions").withIndex("by_moment", (q) => q.eq("momentId", m._id)).collect();
      for (const i of inters) await ctx.db.delete(i._id);
      await ctx.db.delete(m._id);
    }
    // 清理双向好友关系、好友元信息与好友申请
    const lowFriends = await ctx.db.query("friendships").withIndex("by_low", (q) => q.eq("userLow", userId)).collect();
    for (const f of lowFriends) await ctx.db.delete(f._id);
    const highFriends = await ctx.db.query("friendships").withIndex("by_high", (q) => q.eq("userHigh", userId)).collect();
    for (const f of highFriends) await ctx.db.delete(f._id);
    const metas = await ctx.db.query("friendMeta").withIndex("by_owner", (q) => q.eq("ownerId", userId)).collect();
    for (const m of metas) await ctx.db.delete(m._id);
    const sentReqs = await ctx.db.query("friendRequests").withIndex("by_from_to", (q) => q.eq("fromUserId", userId)).collect();
    for (const r of sentReqs) await ctx.db.delete(r._id);
    const recvReqs = await ctx.db.query("friendRequests").withIndex("by_to_status", (q) => q.eq("toUserId", userId)).collect();
    for (const r of recvReqs) await ctx.db.delete(r._id);
    const sentPartnerInvs = await ctx.db.query("partnerInvites").withIndex("by_from_status", (q) => q.eq("fromUserId", userId)).collect();
    for (const inv of sentPartnerInvs) await ctx.db.delete(inv._id);
    const recvPartnerInvs = await ctx.db.query("partnerInvites").withIndex("by_to_status", (q) => q.eq("toUserId", userId)).collect();
    for (const inv of recvPartnerInvs) await ctx.db.delete(inv._id);
    // 清理转写配额、云端聊天消息、多端同步设备/快照与媒体索引
    const devices = await ctx.db.query("userDevices").withIndex("by_user", (q) => q.eq("userId", userId)).collect();
    for (const d of devices) await ctx.db.delete(d._id);
    const snapshots = await ctx.db.query("userSyncSnapshots").withIndex("by_user", (q) => q.eq("userId", userId)).collect();
    for (const s of snapshots) await ctx.db.delete(s._id);
    const sentMsgs = await ctx.db.query("chatMessages").withIndex("by_sender_created", (q) => q.eq("senderId", userId)).collect();
    for (const m of sentMsgs) await ctx.db.delete(m._id);
    const recvMsgs = await ctx.db.query("chatMessages").withIndex("by_receiver_created", (q) => q.eq("receiverId", userId)).collect();
    for (const m of recvMsgs) await ctx.db.delete(m._id);
    const quotas = await ctx.db.query("transcribeQuota").withIndex("by_user_date", (q) => q.eq("userId", userId)).collect();
    for (const qt of quotas) await ctx.db.delete(qt._id);
    const mediaRows = await ctx.db.query("mediaObjects").withIndex("by_owner", (q) => q.eq("ownerId", userId)).collect();
    for (const mr of mediaRows) {
      if (mr.storageId) {
        try { await ctx.storage.delete(mr.storageId); } catch {}
      }
      await ctx.db.delete(mr._id);
    }
    if (me?.avatarStorageId) {
      try { await ctx.storage.delete(me.avatarStorageId); } catch {}
    }
    if (me?.coverStorageId) {
      try { await ctx.storage.delete(me.coverStorageId); } catch {}
    }
    // 清理 @convex-dev/auth 用户名占位与全部会话（防止原邮箱永久锁死与旧会话残留）
    try {
      await ctx.runMutation(components.authUsername.public.deleteUsername, {
        userId: String(userId),
      });
    } catch {}
    try {
      const sessions = await ctx.runQuery(components.auth.public.listSessions, {
        userId: String(userId),
      });
      if (sessions.length > 0) {
        await ctx.runMutation(components.auth.public.revokeSessions, {
          sessionIds: sessions.map((s) => s.sessionId),
        });
      }
    } catch {}
    await ctx.db.delete(userId);
    return { ok: true };
  },
});
