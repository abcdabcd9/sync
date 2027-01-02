import { ConvexError, v } from "convex/values";
import type { Id } from "./_generated/dataModel";
import { mutation, query } from "./_generated/server";
import { areFriends, isBlockedBetween, normalizePair, requireUserId } from "./lib/authGuard";

function buildPairKey(a: Id<"users">, b: Id<"users">): string {
  const [low, high] = normalizePair(a, b);
  return `${low}::${high}`;
}

/** 按字段限长并重新序列化 replyToJson，杜绝裸 slice 截断破坏 JSON 结构 */
function sanitizeReplyToJson(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown> | null;
    if (!parsed || typeof parsed !== "object") return undefined;
    const msgId = typeof parsed.msgId === "string" ? parsed.msgId.trim().slice(0, 128) : "";
    if (!msgId) return undefined;
    const senderName = typeof parsed.senderName === "string" ? parsed.senderName.trim().slice(0, 48) : "";
    const type = typeof parsed.type === "string" ? parsed.type.trim().slice(0, 32) : "text";
    const preview = typeof parsed.preview === "string" ? parsed.preview.trim().slice(0, 500) : "";
    const contextBefore =
      typeof parsed.contextBefore === "string" ? parsed.contextBefore.slice(0, 48) : undefined;
    const contextAfter =
      typeof parsed.contextAfter === "string" ? parsed.contextAfter.slice(0, 48) : undefined;
    return JSON.stringify({
      msgId,
      senderName,
      type,
      preview,
      ...(contextBefore ? { contextBefore } : {}),
      ...(contextAfter ? { contextAfter } : {}),
    });
  } catch {
    return undefined;
  }
}

export const sendMessage = mutation({
  args: {
    targetUserId: v.id("users"),
    clientMsgId: v.string(),
    type: v.string(),
    subtype: v.optional(v.string()),
    text: v.optional(v.string()),
    mediaUrl: v.optional(v.string()),
    thumbnailUrl: v.optional(v.string()),
    duration: v.optional(v.number()),
    replyToJson: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const me = await requireUserId(ctx);
    if (me === args.targetUserId) {
      throw new ConvexError({ code: "INVALID_TARGET", message: "不能给自己发消息" });
    }
    const [friends, blocked] = await Promise.all([
      areFriends(ctx, me, args.targetUserId),
      isBlockedBetween(ctx, me, args.targetUserId),
    ]);
    if (!friends) {
      throw new ConvexError({ code: "NOT_FRIENDS", message: "你们还不是好友" });
    }
    if (blocked) {
      throw new ConvexError({ code: "BLOCKED", message: "消息发送受限" });
    }

    const pairKey = buildPairKey(me, args.targetUserId);
    let cleanClientId = args.clientMsgId.trim().slice(0, 128);
    if (cleanClientId) {
      const existing = await ctx.db
        .query("chatMessages")
        .withIndex("by_pair_clientMsgId", (q) =>
          q.eq("pairKey", pairKey).eq("clientMsgId", cleanClientId),
        )
        .first();
      if (existing) {
        if (existing.senderId === me) {
          return { ok: true, msgId: existing.clientMsgId, createdAt: existing.createdAt };
        }
        // 防止同 pairKey 下对方复用同一 clientMsgId 导致撤回索引碰撞
        cleanClientId = `${cleanClientId}_${Math.random().toString(36).slice(2, 6)}`;
      }
    }

    const now = Date.now();
    const id = await ctx.db.insert("chatMessages", {
      pairKey,
      clientMsgId: cleanClientId || `cvx_${now}_${Math.random().toString(36).slice(2, 8)}`,
      senderId: me,
      receiverId: args.targetUserId,
      type: args.type.slice(0, 32),
      subtype: args.subtype?.slice(0, 64),
      text: args.text?.slice(0, 4000),
      mediaUrl: args.mediaUrl?.slice(0, 1024),
      thumbnailUrl: args.thumbnailUrl?.slice(0, 1024),
      duration: typeof args.duration === "number" ? args.duration : undefined,
      replyToJson: sanitizeReplyToJson(args.replyToJson),
      isRead: false,
      isRecalled: false,
      deletedFor: [],
      createdAt: now,
      updatedAt: now,
    });
    const inserted = await ctx.db.get(id);
    return {
      ok: true,
      msgId: inserted?.clientMsgId ?? cleanClientId,
      createdAt: now,
    };
  },
});

export const listConversation = query({
  args: {
    targetUserId: v.id("users"),
    limit: v.optional(v.number()),
    beforeTimestamp: v.optional(v.number()),
  },
  handler: async (ctx, { targetUserId, limit, beforeTimestamp }) => {
    const me = await requireUserId(ctx);
    const pairKey = buildPairKey(me, targetUserId);
    const takeCount = Math.min(Math.max(limit ?? 60, 1), 200);
    // 多取一倍缓冲，防止大量单边 deletedFor 过滤后返回条数远小于 takeCount
    const scanCount = Math.min(takeCount * 2, 300);
    const rows = await ctx.db
      .query("chatMessages")
      .withIndex("by_pair_created", (q) =>
        typeof beforeTimestamp === "number"
          ? q.eq("pairKey", pairKey).lt("createdAt", beforeTimestamp)
          : q.eq("pairKey", pairKey),
      )
      .order("desc")
      .take(scanCount);

    return rows
      .filter((r) => !(r.deletedFor ?? []).includes(me))
      .slice(0, takeCount)
      .map((r) => {
        const isMe = r.senderId === me;
        const recalled = Boolean(r.isRecalled);
        return {
          id: r.clientMsgId,
          type: recalled ? "action" : r.type,
          subtype: recalled ? null : (r.subtype ?? null),
          text: recalled
            ? isMe
              ? "你撤回了一条消息"
              : "对方撤回了一条消息"
            : (r.text ?? null),
          mediaUrl: recalled ? null : (r.mediaUrl ?? null),
          thumbnailUrl: recalled ? null : (r.thumbnailUrl ?? null),
          duration: r.duration ?? 0,
          replyToJson: recalled ? null : (r.replyToJson ?? null),
          isMe,
          isRead: Boolean(r.isRead),
          isRecalled: recalled,
          timestamp: r.createdAt,
        };
      });
  },
});

export const listSummaries = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireUserId(ctx);
    const [lows, highs, sentRows, recvRows] = await Promise.all([
      ctx.db.query("friendships").withIndex("by_low", (q) => q.eq("userLow", me)).collect(),
      ctx.db.query("friendships").withIndex("by_high", (q) => q.eq("userHigh", me)).collect(),
      ctx.db
        .query("chatMessages")
        .withIndex("by_sender_created", (q) => q.eq("senderId", me))
        .order("desc")
        .take(200),
      ctx.db
        .query("chatMessages")
        .withIndex("by_receiver_created", (q) => q.eq("receiverId", me))
        .order("desc")
        .take(200),
    ]);

    const merged = [...sentRows, ...recvRows]
      .filter((r) => !(r.deletedFor ?? []).includes(me))
      .sort((a, b) => b.createdAt - a.createdAt);

    const summaries: Record<
      string,
      {
        peerId: string;
        latestId: string;
        type: string;
        subtype: string | null;
        text: string | null;
        isMe: boolean;
        isRecalled: boolean;
        lastTimestamp: number;
        unreadCount: number;
      }
    > = {};

    for (const r of merged) {
      const peerId = r.senderId === me ? r.receiverId : r.senderId;
      const key = String(peerId);
      const isMe = r.senderId === me;
      const recalled = Boolean(r.isRecalled);
      const existing = summaries[key];
      if (!existing) {
        summaries[key] = {
          peerId: key,
          latestId: r.clientMsgId,
          type: recalled ? "action" : r.type,
          subtype: recalled ? null : (r.subtype ?? null),
          text: recalled
            ? isMe
              ? "你撤回了一条消息"
              : "对方撤回了一条消息"
            : (r.text ?? null),
          isMe,
          isRecalled: recalled,
          lastTimestamp: r.createdAt,
          unreadCount: !isMe && !r.isRead ? 1 : 0,
        };
      } else if (!isMe && !r.isRead) {
        existing.unreadCount += 1;
      }
    }

    // 兜底补全被高频单聊挤出 200 条窗口的其他好友会话摘要与精确未读数
    const friendIds = [...lows.map((f) => f.userHigh), ...highs.map((f) => f.userLow)];
    await Promise.all(
      friendIds.map(async (fid) => {
        const key = String(fid);
        const pairKey = buildPairKey(me, fid);
        const unreadRows = await ctx.db
          .query("chatMessages")
          .withIndex("by_pair_receiver_read", (q) =>
            q.eq("pairKey", pairKey).eq("receiverId", me).eq("isRead", false),
          )
          .take(200);
        const exactUnread = unreadRows.filter((r) => !(r.deletedFor ?? []).includes(me)).length;
        if (summaries[key]) {
          summaries[key].unreadCount = exactUnread;
          return;
        }
        const recentPair = await ctx.db
          .query("chatMessages")
          .withIndex("by_pair_created", (q) => q.eq("pairKey", pairKey))
          .order("desc")
          .take(15);
        const latest = recentPair.find((r) => !(r.deletedFor ?? []).includes(me));
        if (!latest) return;
        const isMe = latest.senderId === me;
        const recalled = Boolean(latest.isRecalled);
        summaries[key] = {
          peerId: key,
          latestId: latest.clientMsgId,
          type: recalled ? "action" : latest.type,
          subtype: recalled ? null : (latest.subtype ?? null),
          text: recalled
            ? isMe
              ? "你撤回了一条消息"
              : "对方撤回了一条消息"
            : (latest.text ?? null),
          isMe,
          isRecalled: recalled,
          lastTimestamp: latest.createdAt,
          unreadCount: exactUnread,
        };
      }),
    );

    return summaries;
  },
});

export const markConversationRead = mutation({
  args: { targetUserId: v.id("users") },
  handler: async (ctx, { targetUserId }) => {
    const me = await requireUserId(ctx);
    const pairKey = buildPairKey(me, targetUserId);
    // 直接按 (pairKey, receiverId, isRead=false) 索引精确扫描全部未读消息，避免 >150 条红点永不消
    const unreadRows = await ctx.db
      .query("chatMessages")
      .withIndex("by_pair_receiver_read", (q) =>
        q.eq("pairKey", pairKey).eq("receiverId", me).eq("isRead", false),
      )
      .take(500);

    const now = Date.now();
    let updated = 0;
    for (const r of unreadRows) {
      await ctx.db.patch(r._id, { isRead: true, updatedAt: now });
      updated += 1;
    }
    return { ok: true, updated };
  },
});

const RECALL_WINDOW_MS = 2 * 60 * 1000;

export const recallMessage = mutation({
  args: { clientMsgId: v.string(), targetUserId: v.optional(v.id("users")) },
  handler: async (ctx, { clientMsgId, targetUserId }) => {
    const me = await requireUserId(ctx);
    let row = null;
    if (targetUserId) {
      const pairKey = buildPairKey(me, targetUserId);
      row = await ctx.db
        .query("chatMessages")
        .withIndex("by_pair_clientMsgId", (q) =>
          q.eq("pairKey", pairKey).eq("clientMsgId", clientMsgId),
        )
        .first();
    } else {
      const candidates = await ctx.db
        .query("chatMessages")
        .withIndex("by_clientMsgId", (q) => q.eq("clientMsgId", clientMsgId))
        .take(20);
      row = candidates.find((c) => c.senderId === me) ?? null;
    }
    if (!row) return { ok: false, error: "消息不存在" };
    if (row.senderId !== me) {
      throw new ConvexError({ code: "FORBIDDEN", message: "只能撤回自己发送的消息" });
    }
    if (row.isRecalled) return { ok: true };
    if (Date.now() - row.createdAt > RECALL_WINDOW_MS) {
      return { ok: false, error: "超过 2 分钟无法撤回" };
    }
    await ctx.db.patch(row._id, {
      isRecalled: true,
      isRead: true,
      text: undefined,
      mediaUrl: undefined,
      thumbnailUrl: undefined,
      replyToJson: undefined,
      updatedAt: Date.now(),
    });
    return { ok: true };
  },
});

export const updatePartnerInviteSubtype = mutation({
  args: {
    clientMsgId: v.string(),
    targetUserId: v.id("users"),
    subtype: v.union(v.literal("SYNC_PARTNER_ACCEPTED"), v.literal("SYNC_PARTNER_REJECTED")),
  },
  handler: async (ctx, { clientMsgId, targetUserId, subtype }) => {
    const me = await requireUserId(ctx);
    const pairKey = buildPairKey(me, targetUserId);
    const row = await ctx.db
      .query("chatMessages")
      .withIndex("by_pair_clientMsgId", (q) =>
        q.eq("pairKey", pairKey).eq("clientMsgId", clientMsgId),
      )
      .first();
    if (!row) return { ok: false };
    if (row.receiverId !== me) {
      throw new ConvexError({ code: "FORBIDDEN", message: "仅被邀请方可更新搭子邀请状态" });
    }
    if (row.subtype !== "SYNC_PARTNER_INVITE") {
      return { ok: true };
    }
    await ctx.db.patch(row._id, {
      subtype,
      updatedAt: Date.now(),
    });
    return { ok: true };
  },
});

export const deleteSingleMessage = mutation({
  args: { clientMsgId: v.string(), targetUserId: v.optional(v.id("users")) },
  handler: async (ctx, { clientMsgId, targetUserId }) => {
    const me = await requireUserId(ctx);
    let row = null;
    if (targetUserId) {
      const pairKey = buildPairKey(me, targetUserId);
      row = await ctx.db
        .query("chatMessages")
        .withIndex("by_pair_clientMsgId", (q) =>
          q.eq("pairKey", pairKey).eq("clientMsgId", clientMsgId),
        )
        .first();
    } else {
      const candidates = await ctx.db
        .query("chatMessages")
        .withIndex("by_clientMsgId", (q) => q.eq("clientMsgId", clientMsgId))
        .take(20);
      row = candidates.find((c) => c.senderId === me || c.receiverId === me) ?? null;
    }
    if (!row) return { ok: true };
    if (row.senderId !== me && row.receiverId !== me) {
      throw new ConvexError({ code: "FORBIDDEN", message: "无权操作该消息" });
    }
    const prev = row.deletedFor ?? [];
    if (!prev.includes(me)) {
      await ctx.db.patch(row._id, {
        deletedFor: [...prev, me],
        updatedAt: Date.now(),
      });
    }
    return { ok: true };
  },
});

export const clearConversation = mutation({
  args: { targetUserId: v.id("users") },
  handler: async (ctx, { targetUserId }) => {
    const me = await requireUserId(ctx);
    const pairKey = buildPairKey(me, targetUserId);
    const [rows, remainingUnread] = await Promise.all([
      ctx.db
        .query("chatMessages")
        .withIndex("by_pair_created", (q) => q.eq("pairKey", pairKey))
        .order("desc")
        .take(500),
      ctx.db
        .query("chatMessages")
        .withIndex("by_pair_receiver_read", (q) =>
          q.eq("pairKey", pairKey).eq("receiverId", me).eq("isRead", false),
        )
        .take(500),
    ]);

    const now = Date.now();
    const touchedIds = new Set<string>();
    for (const r of rows) {
      touchedIds.add(String(r._id));
      const prev = r.deletedFor ?? [];
      const needMarkRead = r.receiverId === me && !r.isRead;
      if (!prev.includes(me) || needMarkRead) {
        await ctx.db.patch(r._id, {
          ...(prev.includes(me) ? {} : { deletedFor: [...prev, me] }),
          ...(needMarkRead ? { isRead: true } : {}),
          updatedAt: now,
        });
      }
    }
    // 兜底清零超过 500 条历史窗口之外的旧未读消息，防止出现无法消除的幽灵红点
    for (const r of remainingUnread) {
      if (touchedIds.has(String(r._id))) continue;
      const prev = r.deletedFor ?? [];
      await ctx.db.patch(r._id, {
        ...(prev.includes(me) ? {} : { deletedFor: [...prev, me] }),
        isRead: true,
        updatedAt: now,
      });
    }
    return { ok: true };
  },
});

export const searchMessages = query({
  args: {
    targetUserId: v.id("users"),
    keyword: v.string(),
  },
  handler: async (ctx, { targetUserId, keyword }) => {
    const me = await requireUserId(ctx);
    const kw = keyword.trim().toLowerCase();
    if (!kw) return [];
    const pairKey = buildPairKey(me, targetUserId);
    const rows = await ctx.db
      .query("chatMessages")
      .withIndex("by_pair_created", (q) => q.eq("pairKey", pairKey))
      .order("desc")
      .take(300);

    return rows
      .filter((r) => {
        if (r.isRecalled) return false;
        if ((r.deletedFor ?? []).includes(me)) return false;
        return typeof r.text === "string" && r.text.toLowerCase().includes(kw);
      })
      .slice(0, 50)
      .map((r) => ({
        id: r.clientMsgId,
        type: r.type,
        subtype: r.subtype ?? null,
        text: r.text ?? null,
        mediaUrl: r.mediaUrl ?? null,
        thumbnailUrl: r.thumbnailUrl ?? null,
        duration: r.duration ?? 0,
        isMe: r.senderId === me,
        isRead: Boolean(r.isRead),
        timestamp: r.createdAt,
      }));
  },
});

export const getTotalUnread = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireUserId(ctx);
    const unread = await ctx.db
      .query("chatMessages")
      .withIndex("by_receiver_read", (q) => q.eq("receiverId", me).eq("isRead", false))
      .take(500);
    return unread.filter((r) => !(r.deletedFor ?? []).includes(me)).length;
  },
});

/**
 * 实时事件订阅源：供前端 `watchQuery` 零轮询监听新消息、撤回与已读回执
 *（Expo Go 依赖此通道实现完整实时聊天；Dev Build 同时监听此通道以与 Expo Go 对端互通）。
 */
export const listRecentActivity = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireUserId(ctx);
    const now = Date.now();
    const [recv, sent, unreadRows, pendingReqs, ringingCalls] = await Promise.all([
      ctx.db
        .query("chatMessages")
        .withIndex("by_receiver_created", (q) => q.eq("receiverId", me))
        .order("desc")
        .take(40),
      ctx.db
        .query("chatMessages")
        .withIndex("by_sender_created", (q) => q.eq("senderId", me))
        .order("desc")
        .take(40),
      ctx.db
        .query("chatMessages")
        .withIndex("by_receiver_read", (q) => q.eq("receiverId", me).eq("isRead", false))
        .take(200),
      ctx.db
        .query("friendRequests")
        .withIndex("by_to_status", (q) => q.eq("toUserId", me).eq("status", "pending"))
        .take(20),
      ctx.db
        .query("callSignals")
        .withIndex("by_callee_status", (q) => q.eq("calleeId", me).eq("status", "ringing"))
        .take(5),
    ]);

    const visibleRecv = recv.filter((r) => !(r.deletedFor ?? []).includes(me));
    const visibleSent = sent.filter((r) => !(r.deletedFor ?? []).includes(me));
    const unreadCount = unreadRows.filter((r) => !(r.deletedFor ?? []).includes(me)).length;

    const latestCall = ringingCalls
      .filter((c) => now - c.createdAt <= 60_000)
      .sort((a, b) => b.createdAt - a.createdAt)[0] ?? null;

    // 批量解析来信发送者、好友申请发起人、响铃主叫方的显示名/头像/免打扰态
    const relatedUserIds = new Set<typeof me>();
    for (const r of visibleRecv) relatedUserIds.add(r.senderId);
    for (const req of pendingReqs) relatedUserIds.add(req.fromUserId);
    if (latestCall) relatedUserIds.add(latestCall.callerId);

    const senderInfoMap = new Map<string, { name: string; avatarUrl: string | null; muted: boolean }>();
    await Promise.all(
      Array.from(relatedUserIds).map(async (sid) => {
        const [u, meta] = await Promise.all([
          ctx.db.get(sid),
          ctx.db
            .query("friendMeta")
            .withIndex("by_owner_friend", (q) => q.eq("ownerId", me).eq("friendId", sid))
            .unique(),
        ]);
        const rawUsername = u?.username?.trim() || "";
        const cleanUsername = rawUsername.includes("@") ? rawUsername.split("@")[0]! : rawUsername;
        const name =
          meta?.remark?.trim() || u?.nickname?.trim() || cleanUsername || u?.syncId || "Sync 好友";
        const avatarUrl = u?.avatarStorageId
          ? (await ctx.storage.getUrl(u.avatarStorageId)) ?? u?.avatarUrl ?? null
          : u?.avatarUrl ?? null;
        senderInfoMap.set(String(sid), {
          name,
          avatarUrl,
          muted: Boolean(meta?.isMuted),
        });
      }),
    );

    const incomingCall = latestCall
      ? (() => {
          const cInfo = senderInfoMap.get(String(latestCall.callerId));
          return {
            callId: String(latestCall._id),
            callerId: String(latestCall.callerId),
            callerName: cInfo?.name ?? "Sync 好友",
            callerAvatarUrl: cInfo?.avatarUrl ?? null,
            kind: latestCall.kind,
            createdAt: latestCall.createdAt,
          };
        })()
      : null;

    return {
      ownerId: String(me),
      unreadCount,
      incoming: visibleRecv.map((r) => {
        const sInfo = senderInfoMap.get(String(r.senderId));
        return {
          id: r.clientMsgId,
          peerId: String(r.senderId),
          senderName: sInfo?.name ?? "Sync 好友",
          senderAvatarUrl: sInfo?.avatarUrl ?? null,
          senderMuted: Boolean(sInfo?.muted),
          type: r.isRecalled ? "action" : r.type,
          subtype: r.isRecalled ? null : (r.subtype ?? null),
          text: r.isRecalled ? "对方撤回了一条消息" : (r.text ?? null),
          mediaUrl: r.isRecalled ? null : (r.mediaUrl ?? null),
          thumbnailUrl: r.isRecalled ? null : (r.thumbnailUrl ?? null),
          duration: r.duration ?? 0,
          replyToJson: r.isRecalled ? null : (r.replyToJson ?? null),
          isRead: Boolean(r.isRead),
          isRecalled: Boolean(r.isRecalled),
          timestamp: r.createdAt,
        };
      }),
      pendingFriendRequests: pendingReqs.map((req) => {
        const rInfo = senderInfoMap.get(String(req.fromUserId));
        return {
          id: String(req._id),
          fromUserId: String(req.fromUserId),
          senderName: rInfo?.name ?? "Sync 用户",
          senderAvatarUrl: rInfo?.avatarUrl ?? null,
          message: req.message ?? null,
          createdAt: req.createdAt,
        };
      }),
      incomingCall,
      sentReceipts: visibleSent.map((r) => ({
        id: r.clientMsgId,
        peerId: String(r.receiverId),
        isRead: Boolean(r.isRead),
        isRecalled: Boolean(r.isRecalled),
      })),
    };
  },
});
