import { v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { requireUserId } from "./lib/authGuard";

const MEMBER_ONLINE_TTL_MS = 35_000;
const MAX_DANMAKU_RETURN = 100;

export const joinOrCreateRoom = mutation({
  args: {
    roomId: v.string(),
    deviceId: v.string(),
  },
  handler: async (ctx, { roomId, deviceId }) => {
    const me = await requireUserId(ctx);
    const now = Date.now();
    let room = await ctx.db
      .query("cinemaRooms")
      .withIndex("by_roomId", (q) => q.eq("roomId", roomId))
      .unique();
    if (!room) {
      const id = await ctx.db.insert("cinemaRooms", {
        roomId,
        hostUserId: me,
        positionSec: 0,
        isPlaying: false,
        lastAction: "INIT",
        lastActorId: me,
        stateSeq: 0,
        createdAt: now,
        updatedAt: now,
      });
      room = await ctx.db.get(id);
    } else if (room.endedAt && now - room.endedAt > 5_000) {
      // 复用已结束的房间号开启新一轮放映：自动清除旧结束标记，确保新场次可正常同步
      await ctx.db.patch(room._id, {
        hostUserId: me,
        endedAt: undefined,
        isPlaying: false,
        positionSec: 0,
        lastAction: "INIT",
        lastActorId: me,
        stateSeq: 0,
        updatedAt: now,
      });
      room = await ctx.db.get(room._id);
    }
    const existingMember = await ctx.db
      .query("cinemaMembers")
      .withIndex("by_room_device", (q) => q.eq("roomId", roomId).eq("deviceId", deviceId))
      .unique();
    if (existingMember) {
      await ctx.db.patch(existingMember._id, { userId: me, lastSeenAt: now });
    } else {
      await ctx.db.insert("cinemaMembers", { roomId, userId: me, deviceId, lastSeenAt: now });
    }
    return room;
  },
});

export const heartbeatMember = mutation({
  args: {
    roomId: v.string(),
    deviceId: v.string(),
  },
  handler: async (ctx, { roomId, deviceId }) => {
    const me = await requireUserId(ctx);
    const now = Date.now();
    const existing = await ctx.db
      .query("cinemaMembers")
      .withIndex("by_room_device", (q) => q.eq("roomId", roomId).eq("deviceId", deviceId))
      .unique();
    if (existing) {
      await ctx.db.patch(existing._id, { userId: me, lastSeenAt: now });
    } else {
      await ctx.db.insert("cinemaMembers", { roomId, userId: me, deviceId, lastSeenAt: now });
    }
    return { ok: true, serverNow: now };
  },
});

export const leaveRoom = mutation({
  args: { roomId: v.string(), deviceId: v.optional(v.string()) },
  handler: async (ctx, { roomId, deviceId }) => {
    const me = await requireUserId(ctx);
    if (deviceId) {
      const existing = await ctx.db
        .query("cinemaMembers")
        .withIndex("by_room_device", (q) => q.eq("roomId", roomId).eq("deviceId", deviceId))
        .unique();
      if (existing && existing.userId === me) await ctx.db.delete(existing._id);
      return { ok: true };
    }
    const rows = await ctx.db
      .query("cinemaMembers")
      .withIndex("by_room_user", (q) => q.eq("roomId", roomId).eq("userId", me))
      .collect();
    for (const r of rows) await ctx.db.delete(r._id);
    return { ok: true };
  },
});

export const updateRoomState = mutation({
  args: {
    roomId: v.string(),
    action: v.string(), // PLAY | PAUSE | FORCE_SYNC | AUTO_SYNC | SEEK
    positionSec: v.number(),
    isPlaying: v.optional(v.boolean()),
    mediaUrl: v.optional(v.string()),
    pageUrl: v.optional(v.string()),
    title: v.optional(v.string()),
    episodeLabel: v.optional(v.string()),
    senderDeviceId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const me = await requireUserId(ctx);
    const now = Date.now();
    const room = await ctx.db
      .query("cinemaRooms")
      .withIndex("by_roomId", (q) => q.eq("roomId", args.roomId))
      .unique();
    const nextPlaying =
      args.isPlaying !== undefined
        ? args.isPlaying
        : args.action === "PLAY"
          ? true
          : args.action === "PAUSE"
            ? false
            : (room?.isPlaying ?? false);

    if (!room) {
      await ctx.db.insert("cinemaRooms", {
        roomId: args.roomId,
        hostUserId: me,
        mediaUrl: args.mediaUrl,
        pageUrl: args.pageUrl,
        title: args.title,
        episodeLabel: args.episodeLabel,
        positionSec: Math.max(0, args.positionSec),
        isPlaying: nextPlaying,
        lastAction: args.action,
        lastActorId: me,
        lastActorDeviceId: args.senderDeviceId,
        stateSeq: 1,
        createdAt: now,
        updatedAt: now,
      });
      return { ok: true, stateSeq: 1, serverNow: now };
    }

    const nextSeq = room.stateSeq + 1;
    await ctx.db.patch(room._id, {
      ...(args.mediaUrl !== undefined ? { mediaUrl: args.mediaUrl } : {}),
      ...(args.pageUrl !== undefined ? { pageUrl: args.pageUrl } : {}),
      ...(args.title !== undefined ? { title: args.title } : {}),
      ...(args.episodeLabel !== undefined ? { episodeLabel: args.episodeLabel } : {}),
      positionSec: Math.max(0, args.positionSec),
      isPlaying: nextPlaying,
      lastAction: args.action,
      lastActorId: me,
      ...(args.senderDeviceId !== undefined ? { lastActorDeviceId: args.senderDeviceId } : {}),
      stateSeq: nextSeq,
      endedAt: undefined,
      updatedAt: now,
    });
    return { ok: true, stateSeq: nextSeq, serverNow: now };
  },
});

export const endRoom = mutation({
  args: { roomId: v.string() },
  handler: async (ctx, { roomId }) => {
    const me = await requireUserId(ctx);
    const room = await ctx.db
      .query("cinemaRooms")
      .withIndex("by_roomId", (q) => q.eq("roomId", roomId))
      .unique();
    if (room && room.hostUserId === me) {
      await ctx.db.patch(room._id, { endedAt: Date.now(), isPlaying: false, updatedAt: Date.now() });
    }
    const existingMembers = await ctx.db
      .query("cinemaMembers")
      .withIndex("by_room_user", (q) => q.eq("roomId", roomId).eq("userId", me))
      .collect();
    for (const m of existingMembers) await ctx.db.delete(m._id);
    return { ok: true };
  },
});

export const getRoomSnapshot = query({
  args: { roomId: v.string() },
  handler: async (ctx, { roomId }) => {
    const me = await requireUserId(ctx);
    const now = Date.now();
    const [room, rawMembers, rawDanmaku] = await Promise.all([
      ctx.db.query("cinemaRooms").withIndex("by_roomId", (q) => q.eq("roomId", roomId)).unique(),
      ctx.db.query("cinemaMembers").withIndex("by_room", (q) => q.eq("roomId", roomId)).collect(),
      ctx.db
        .query("cinemaDanmaku")
        .withIndex("by_room_time", (q) => q.eq("roomId", roomId))
        .order("desc")
        .take(MAX_DANMAKU_RETURN),
    ]);

    const activeMembers = rawMembers.filter((m) => now - m.lastSeenAt <= MEMBER_ONLINE_TTL_MS);
    const members = await Promise.all(
      activeMembers.map(async (m) => {
        const u = await ctx.db.get(m.userId);
        const avatarUrl = u?.avatarStorageId
          ? (await ctx.storage.getUrl(u.avatarStorageId)) ?? u?.avatarUrl ?? null
          : u?.avatarUrl ?? null;
        return {
          id: m.userId,
          deviceId: m.deviceId,
          name: u?.nickname?.trim() || u?.username?.trim() || "房间成员",
          avatarUrl,
          isSelf: m.userId === me,
        };
      }),
    );

    return {
      room,
      members,
      danmaku: rawDanmaku.reverse().map((d) => ({
        id: d._id,
        senderId: d.senderDeviceId,
        text: d.text,
        color: d.color,
        timestamp: d.createdAt,
      })),
      serverNow: now,
    };
  },
});

export const sendDanmaku = mutation({
  args: {
    roomId: v.string(),
    senderDeviceId: v.string(),
    text: v.string(),
    color: v.string(),
  },
  handler: async (ctx, { roomId, senderDeviceId, text, color }) => {
    const me = await requireUserId(ctx);
    const clean = text.trim().slice(0, 120);
    if (!clean) return { ok: false };
    await ctx.db.insert("cinemaDanmaku", {
      roomId,
      userId: me,
      senderDeviceId,
      text: clean,
      color: color || "#FFFFFF",
      createdAt: Date.now(),
    });
    return { ok: true };
  },
});
