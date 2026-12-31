import { ConvexError, v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { areFriends, isBlockedBetween, normalizePair, requireUserId } from "./lib/authGuard";

export const listFriends = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireUserId(ctx);
    const [lows, highs, metas] = await Promise.all([
      ctx.db.query("friendships").withIndex("by_low", (q) => q.eq("userLow", me)).collect(),
      ctx.db.query("friendships").withIndex("by_high", (q) => q.eq("userHigh", me)).collect(),
      ctx.db.query("friendMeta").withIndex("by_owner", (q) => q.eq("ownerId", me)).collect(),
    ]);
    const metaMap = new Map(metas.map((m) => [m.friendId, m]));
    const friendIds = [
      ...lows.map((f) => f.userHigh),
      ...highs.map((f) => f.userLow),
    ];

    const profiles = await Promise.all(
      friendIds.map(async (fid) => {
        const u = await ctx.db.get(fid);
        if (!u) return null;
        const m = metaMap.get(fid);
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
          remark: m?.remark ?? null,
          isStarred: Boolean(m?.isStarred),
          isMuted: Boolean(m?.isMuted),
          isBlocked: Boolean(m?.isBlocked),
          hideMyMoments: Boolean(m?.hideMyMoments),
          hideTheirMoments: Boolean(m?.hideTheirMoments),
        };
      }),
    );
    return profiles.filter((x): x is NonNullable<typeof x> => x !== null);
  },
});

export const listPendingRequests = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireUserId(ctx);
    const reqs = await ctx.db
      .query("friendRequests")
      .withIndex("by_to_status", (q) => q.eq("toUserId", me).eq("status", "pending"))
      .collect();
    const enriched = await Promise.all(
      reqs.map(async (r) => {
        const from = await ctx.db.get(r.fromUserId);
        if (!from) return null;
        const avatarUrl = from.avatarStorageId
          ? (await ctx.storage.getUrl(from.avatarStorageId)) ?? from.avatarUrl ?? null
          : from.avatarUrl ?? null;
        return {
          id: r._id,
          fromUserId: r.fromUserId,
          fromNickname: from.nickname,
          fromSyncId: from.syncId,
          fromAvatarUrl: avatarUrl,
          message: r.message ?? "",
          createdAt: r.createdAt,
        };
      }),
    );
    return enriched.filter((x): x is NonNullable<typeof x> => x !== null);
  },
});

export const sendRequest = mutation({
  args: {
    toUserId: v.id("users"),
    message: v.optional(v.string()),
  },
  handler: async (ctx, { toUserId, message }) => {
    const me = await requireUserId(ctx);
    if (me === toUserId) {
      throw new ConvexError({ code: "SELF_REQUEST", message: "不能添加自己为好友" });
    }
    const target = await ctx.db.get(toUserId);
    if (!target) throw new ConvexError({ code: "NOT_FOUND", message: "目标用户不存在" });
    if (target.allowFriendRequest === false) {
      throw new ConvexError({ code: "FORBIDDEN", message: "对方暂不接受好友申请" });
    }
    if (await isBlockedBetween(ctx, me, toUserId)) {
      throw new ConvexError({ code: "BLOCKED", message: "无法发送好友申请" });
    }
    if (await areFriends(ctx, me, toUserId)) {
      return { ok: true, alreadyFriends: true };
    }
    // 若对方已发来反向待审好友申请，直接双向自动通过，避免产生重复待审
    const reverseReqs = await ctx.db
      .query("friendRequests")
      .withIndex("by_from_to", (q) => q.eq("fromUserId", toUserId).eq("toUserId", me))
      .collect();
    const reversePending = reverseReqs.find((r) => r.status === "pending");
    if (reversePending) {
      const now = Date.now();
      await ctx.db.patch(reversePending._id, { status: "accepted", respondedAt: now });
      const [userLow, userHigh] = normalizePair(me, toUserId);
      const exists = await ctx.db
        .query("friendships")
        .withIndex("by_pair", (q) => q.eq("userLow", userLow).eq("userHigh", userHigh))
        .unique();
      if (!exists) {
        await ctx.db.insert("friendships", { userLow, userHigh, createdAt: now });
      }
      return { ok: true, alreadyFriends: true, autoAccepted: true };
    }

    const existing = await ctx.db
      .query("friendRequests")
      .withIndex("by_from_to", (q) => q.eq("fromUserId", me).eq("toUserId", toUserId))
      .collect();
    const pending = existing.find((r) => r.status === "pending");
    if (pending) return { ok: true, requestId: pending._id };

    const requestId = await ctx.db.insert("friendRequests", {
      fromUserId: me,
      toUserId,
      message: message?.trim().slice(0, 120),
      status: "pending",
      createdAt: Date.now(),
    });
    return { ok: true, requestId };
  },
});

export const respondRequest = mutation({
  args: {
    requestId: v.id("friendRequests"),
    accept: v.boolean(),
  },
  handler: async (ctx, { requestId, accept }) => {
    const me = await requireUserId(ctx);
    const req = await ctx.db.get(requestId);
    if (!req) throw new ConvexError({ code: "NOT_FOUND", message: "申请不存在" });
    // 🔒 严格防自批：只有接收方本人可以审批
    if (req.toUserId !== me) {
      throw new ConvexError({ code: "FORBIDDEN", message: "无权审批该好友申请" });
    }
    if (req.status !== "pending") return { ok: true };
    const now = Date.now();
    await ctx.db.patch(requestId, {
      status: accept ? "accepted" : "rejected",
      respondedAt: now,
    });
    if (accept) {
      if (await isBlockedBetween(ctx, req.fromUserId, req.toUserId)) {
        throw new ConvexError({ code: "BLOCKED", message: "双方存在拉黑关系，无法通过申请" });
      }
      const [userLow, userHigh] = normalizePair(req.fromUserId, req.toUserId);
      const exists = await ctx.db
        .query("friendships")
        .withIndex("by_pair", (q) => q.eq("userLow", userLow).eq("userHigh", userHigh))
        .unique();
      if (!exists) {
        await ctx.db.insert("friendships", { userLow, userHigh, createdAt: now });
      }
    }
    return { ok: true };
  },
});

export const removeFriend = mutation({
  args: { friendId: v.id("users") },
  handler: async (ctx, { friendId }) => {
    const me = await requireUserId(ctx);
    const [userLow, userHigh] = normalizePair(me, friendId);
    const link = await ctx.db
      .query("friendships")
      .withIndex("by_pair", (q) => q.eq("userLow", userLow).eq("userHigh", userHigh))
      .unique();
    if (link) await ctx.db.delete(link._id);
    // 若同时是伴侣，原子解除双方绑定并撤销健康授权
    const myDoc = await ctx.db.get(me);
    const otherDoc = await ctx.db.get(friendId);
    const now = Date.now();
    if (myDoc?.partnerId === friendId) {
      await ctx.db.patch(me, { partnerId: undefined, updatedAt: now });
    }
    if (otherDoc?.partnerId === me) {
      await ctx.db.patch(friendId, { partnerId: undefined, updatedAt: now });
    }
    const [g1, g2] = await Promise.all([
      ctx.db.query("healthAuthorizations").withIndex("by_pair", (q) => q.eq("granterId", me).eq("granteeId", friendId)).unique(),
      ctx.db.query("healthAuthorizations").withIndex("by_pair", (q) => q.eq("granterId", friendId).eq("granteeId", me)).unique(),
    ]);
    if (g1) await ctx.db.patch(g1._id, { active: false, updatedAt: now });
    if (g2) await ctx.db.patch(g2._id, { active: false, updatedAt: now });
    return { ok: true };
  },
});

export const updateFriendMeta = mutation({
  args: {
    friendId: v.id("users"),
    remark: v.optional(v.string()),
    isStarred: v.optional(v.boolean()),
    isMuted: v.optional(v.boolean()),
    isBlocked: v.optional(v.boolean()),
    hideMyMoments: v.optional(v.boolean()),
    hideTheirMoments: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const me = await requireUserId(ctx);
    const isFriend = await areFriends(ctx, me, args.friendId);
    const hasNonBlockFields =
      args.remark !== undefined ||
      args.isStarred !== undefined ||
      args.isMuted !== undefined ||
      args.hideMyMoments !== undefined ||
      args.hideTheirMoments !== undefined;
    if (!isFriend && (args.isBlocked === undefined || hasNonBlockFields)) {
      throw new ConvexError({ code: "FORBIDDEN", message: "仅可更新好友设置" });
    }
    const existing = await ctx.db
      .query("friendMeta")
      .withIndex("by_owner_friend", (q) => q.eq("ownerId", me).eq("friendId", args.friendId))
      .unique();
    const now = Date.now();
    const patch: Record<string, unknown> = { updatedAt: now };
    if (args.remark !== undefined) patch.remark = args.remark.trim().slice(0, 32);
    if (args.isStarred !== undefined) patch.isStarred = args.isStarred;
    if (args.isMuted !== undefined) patch.isMuted = args.isMuted;
    if (args.isBlocked !== undefined) patch.isBlocked = args.isBlocked;
    if (args.hideMyMoments !== undefined) patch.hideMyMoments = args.hideMyMoments;
    if (args.hideTheirMoments !== undefined) patch.hideTheirMoments = args.hideTheirMoments;

    if (existing) {
      await ctx.db.patch(existing._id, patch);
    } else {
      await ctx.db.insert("friendMeta", {
        ownerId: me,
        friendId: args.friendId,
        remark: args.remark?.trim().slice(0, 32),
        isStarred: args.isStarred,
        isMuted: args.isMuted,
        isBlocked: args.isBlocked,
        hideMyMoments: args.hideMyMoments,
        hideTheirMoments: args.hideTheirMoments,
        updatedAt: now,
      });
    }
    return { ok: true };
  },
});

export const bindPartner = mutation({
  args: { partnerId: v.id("users") },
  handler: async (ctx, { partnerId }) => {
    const me = await requireUserId(ctx);
    if (me === partnerId) throw new ConvexError({ code: "INVALID", message: "不能绑定自己" });
    if (!(await areFriends(ctx, me, partnerId))) {
      throw new ConvexError({ code: "FORBIDDEN", message: "请先成为好友后再绑定健康搭子" });
    }
    if (await isBlockedBetween(ctx, me, partnerId)) {
      throw new ConvexError({ code: "BLOCKED", message: "双方存在拉黑关系，无法绑定搭子" });
    }
    const [myDoc, targetDoc] = await Promise.all([ctx.db.get(me), ctx.db.get(partnerId)]);
    if (!myDoc || !targetDoc) {
      throw new ConvexError({ code: "NOT_FOUND", message: "用户不存在" });
    }
    // 🔒 防三角悬空绑定：若任一方已绑定其他搭子，必须先解绑
    if (myDoc.partnerId && myDoc.partnerId !== partnerId) {
      throw new ConvexError({ code: "ALREADY_BOUND", message: "你已绑定其他搭子，请先解除现有绑定" });
    }
    if (targetDoc.partnerId && targetDoc.partnerId !== me) {
      throw new ConvexError({ code: "PARTNER_BUSY", message: "对方已绑定其他健康搭子" });
    }
    const now = Date.now();
    await ctx.db.patch(me, { partnerId, updatedAt: now });
    await ctx.db.patch(partnerId, { partnerId: me, updatedAt: now });
    return { ok: true };
  },
});

export const unbindPartner = mutation({
  args: {},
  handler: async (ctx) => {
    const me = await requireUserId(ctx);
    const myDoc = await ctx.db.get(me);
    const partnerId = myDoc?.partnerId;
    if (!partnerId) return { ok: true };
    const now = Date.now();
    await ctx.db.patch(me, { partnerId: undefined, updatedAt: now });
    const otherDoc = await ctx.db.get(partnerId);
    if (otherDoc?.partnerId === me) {
      await ctx.db.patch(partnerId, { partnerId: undefined, updatedAt: now });
    }
    // 双向撤销健康授权，防止解绑后继续查看历史数据
    const [g1, g2] = await Promise.all([
      ctx.db.query("healthAuthorizations").withIndex("by_pair", (q) => q.eq("granterId", me).eq("granteeId", partnerId)).unique(),
      ctx.db.query("healthAuthorizations").withIndex("by_pair", (q) => q.eq("granterId", partnerId).eq("granteeId", me)).unique(),
    ]);
    if (g1) await ctx.db.patch(g1._id, { active: false, updatedAt: now });
    if (g2) await ctx.db.patch(g2._id, { active: false, updatedAt: now });
    return { ok: true };
  },
});
