import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation, internalQuery, mutation, query } from "./_generated/server";
import { areFriends, isBlockedBetween, requireUserId } from "./lib/authGuard";

const RINGING_TTL_MS = 45_000;

export const expireRingingCall = internalMutation({
  args: { callId: v.id("callSignals") },
  handler: async (ctx, { callId }) => {
    const call = await ctx.db.get(callId);
    if (call && call.status === "ringing") {
      await ctx.db.patch(callId, { status: "ended", updatedAt: Date.now() });
    }
  },
});

export const internalCanJoinChannel = internalQuery({
  args: {
    userId: v.id("users"),
    channelName: v.string(),
  },
  handler: async (ctx, { userId, channelName }) => {
    const call = await ctx.db
      .query("callSignals")
      .withIndex("by_channel", (q) => q.eq("channelName", channelName))
      .first();
    if (!call) return false;
    if (call.callerId !== userId && call.calleeId !== userId) return false;
    return call.status === "ringing" || call.status === "accepted";
  },
});

export const startCall = mutation({
  args: {
    calleeId: v.id("users"),
    kind: v.union(v.literal("audio"), v.literal("video")),
  },
  handler: async (ctx, { calleeId, kind }) => {
    const me = await requireUserId(ctx);
    if (me === calleeId) {
      throw new ConvexError({ code: "INVALID", message: "不能呼叫自己" });
    }
    if (!(await areFriends(ctx, me, calleeId))) {
      throw new ConvexError({ code: "FORBIDDEN", message: "仅可向好友发起通话" });
    }
    if (await isBlockedBetween(ctx, me, calleeId)) {
      throw new ConvexError({ code: "BLOCKED", message: "无法向对方发起通话" });
    }
    const now = Date.now();
    // 清理旧的未应答振铃
    const stale = await ctx.db
      .query("callSignals")
      .withIndex("by_callee_status", (q) => q.eq("calleeId", calleeId).eq("status", "ringing"))
      .collect();
    for (const s of stale) {
      if (s.callerId === me || now - s.createdAt > RINGING_TTL_MS) {
        await ctx.db.patch(s._id, { status: "ended", updatedAt: now });
      }
    }
    const channelName = `sync_call_${now.toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`;
    const callId = await ctx.db.insert("callSignals", {
      callerId: me,
      calleeId,
      channelName,
      kind,
      status: "ringing",
      createdAt: now,
      updatedAt: now,
    });
    // 45s 无人接听自动结束，保证响应式查询及时收起振铃界面
    await ctx.scheduler.runAfter(RINGING_TTL_MS, internal.calls.expireRingingCall, { callId });
    return { callId, channelName };
  },
});

export const updateCallStatus = mutation({
  args: {
    callId: v.id("callSignals"),
    status: v.union(
      v.literal("accepted"),
      v.literal("declined"),
      v.literal("ended"),
      v.literal("cancelled"),
    ),
  },
  handler: async (ctx, { callId, status }) => {
    const me = await requireUserId(ctx);
    const call = await ctx.db.get(callId);
    if (!call) return { ok: false };
    if (call.callerId !== me && call.calleeId !== me) {
      throw new ConvexError({ code: "FORBIDDEN", message: "无权操作该通话" });
    }
    // 已终结的通话不可逆转回振铃/接通态；若被叫在对方取消瞬间点接听，必须显式报错避免客户端继续进房
    if (call.status === "ended" || call.status === "declined" || call.status === "cancelled") {
      if (status === "accepted") {
        throw new ConvexError({ code: "INVALID_TRANSITION", message: "通话已结束或已被取消" });
      }
      return { ok: true };
    }
    if (status === "accepted" || status === "declined") {
      if (call.calleeId !== me || call.status !== "ringing") {
        throw new ConvexError({ code: "INVALID_TRANSITION", message: "仅被叫方可在振铃阶段接听或拒绝" });
      }
    }
    if (status === "cancelled") {
      if (call.callerId !== me) {
        throw new ConvexError({ code: "INVALID_TRANSITION", message: "仅主叫方可取消呼叫" });
      }
      // 并发竞态保护：若被叫刚刚接通，迟到的 cancelled 不得覆盖 accepted
      if (call.status !== "ringing") {
        return { ok: true };
      }
    }
    await ctx.db.patch(callId, { status, updatedAt: Date.now() });
    return { ok: true };
  },
});

export const upgradeCallToVideo = mutation({
  args: { callId: v.id("callSignals") },
  handler: async (ctx, { callId }) => {
    const me = await requireUserId(ctx);
    const call = await ctx.db.get(callId);
    if (!call) return { ok: false };
    if (call.callerId !== me && call.calleeId !== me) {
      throw new ConvexError({ code: "FORBIDDEN", message: "无权操作该通话" });
    }
    if (call.status !== "accepted" && call.status !== "ringing") {
      return { ok: false };
    }
    if (call.kind !== "video") {
      await ctx.db.patch(callId, { kind: "video", updatedAt: Date.now() });
    }
    return { ok: true };
  },
});

export const getCallById = query({
  args: { callId: v.id("callSignals") },
  handler: async (ctx, { callId }) => {
    const me = await requireUserId(ctx);
    const call = await ctx.db.get(callId);
    if (!call || (call.callerId !== me && call.calleeId !== me)) return null;
    return call;
  },
});

export const getIncomingCall = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireUserId(ctx);
    const now = Date.now();
    const ringing = await ctx.db
      .query("callSignals")
      .withIndex("by_callee_status", (q) => q.eq("calleeId", me).eq("status", "ringing"))
      .order("desc")
      .first();
    if (!ringing || now - ringing.createdAt > RINGING_TTL_MS) return null;
    const caller = await ctx.db.get(ringing.callerId);
    return {
      callId: ringing._id,
      callerId: ringing.callerId,
      callerName: caller?.nickname?.trim() || caller?.username?.trim() || "Sync 好友",
      channelName: ringing.channelName,
      kind: ringing.kind,
      createdAt: ringing.createdAt,
    };
  },
});
