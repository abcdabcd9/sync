import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { areFriends, isBlockedBetween, requireUserId } from "./lib/authGuard";

const MEMBER_ONLINE_TTL_MS = 25_000;
const STALE_MEMBER_PRUNE_MS = 120_000;
const MAX_DANMAKU_RETURN = 100;
const VALID_ROOM_ACTIONS = new Set([
  "PLAY",
  "PAUSE",
  "SEEK",
  "FORCE_SYNC",
  "AUTO_SYNC",
  "SYNC_REQUEST",
]);

async function upsertMemberPresence(
  ctx: MutationCtx,
  roomId: string,
  userId: Id<"users">,
  deviceId: string,
  now: number,
): Promise<void> {
  const rows = await ctx.db
    .query("cinemaMembers")
    .withIndex("by_room_device", (q) => q.eq("roomId", roomId).eq("deviceId", deviceId))
    .collect();
  const primary = rows[0];
  if (!primary) {
    await ctx.db.insert("cinemaMembers", { roomId, userId, deviceId, lastSeenAt: now });
  } else {
    await ctx.db.patch(primary._id, { userId, lastSeenAt: now });
    for (let i = 1; i < rows.length; i += 1) {
      const dup = rows[i];
      if (dup) await ctx.db.delete(dup._id);
    }
  }
  // 顺手清理超过 120s 的僵尸成员行，避免房间成员表长期堆积
  const roomRows = await ctx.db
    .query("cinemaMembers")
    .withIndex("by_room", (q) => q.eq("roomId", roomId))
    .take(30);
  for (const row of roomRows) {
    if (row.deviceId !== deviceId && now - row.lastSeenAt > STALE_MEMBER_PRUNE_MS) {
      await ctx.db.delete(row._id);
    }
  }
}

async function canAccessRoom(
  ctx: QueryCtx | MutationCtx,
  me: Id<"users">,
  room: Doc<"cinemaRooms">,
): Promise<boolean> {
  if (room.hostUserId === me) return true;
  if (await isBlockedBetween(ctx, me, room.hostUserId)) return false;
  return await areFriends(ctx, me, room.hostUserId);
}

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
    } else {
      if (!(await canAccessRoom(ctx, me, room))) {
        throw new ConvexError({ code: "FORBIDDEN", message: "仅房主与好友可加入该放映厅" });
      }
      if (room.endedAt && room.hostUserId === me && now - room.endedAt > 5_000) {
        // 房主复用已结束的房间号开启新一轮放映：自动清除旧结束标记
        await ctx.db.patch(room._id, {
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
    }
    await upsertMemberPresence(ctx, roomId, me, deviceId, now);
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
    const room = await ctx.db
      .query("cinemaRooms")
      .withIndex("by_roomId", (q) => q.eq("roomId", roomId))
      .first();
    if (!room || !(await canAccessRoom(ctx, me, room))) {
      throw new ConvexError({ code: "FORBIDDEN", message: "无权访问该放映厅" });
    }
    const now = Date.now();
    if (room.endedAt) {
      return { ok: false, ended: true, serverNow: now };
    }
    await upsertMemberPresence(ctx, roomId, me, deviceId, now);
    return { ok: true, serverNow: now };
  },
});

export const leaveRoom = mutation({
  args: { roomId: v.string(), deviceId: v.optional(v.string()) },
  handler: async (ctx, { roomId, deviceId }) => {
    const me = await requireUserId(ctx);
    if (deviceId) {
      const existingRows = await ctx.db
        .query("cinemaMembers")
        .withIndex("by_room_device", (q) => q.eq("roomId", roomId).eq("deviceId", deviceId))
        .collect();
      for (const existing of existingRows) {
        if (existing.userId === me) await ctx.db.delete(existing._id);
      }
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
    const safeAction = VALID_ROOM_ACTIONS.has(args.action) ? args.action : "FORCE_SYNC";
    const safePositionSec =
      Number.isFinite(args.positionSec) && args.positionSec >= 0 ? args.positionSec : 0;
    const room = await ctx.db
      .query("cinemaRooms")
      .withIndex("by_roomId", (q) => q.eq("roomId", args.roomId))
      .unique();
    const nextPlaying =
      args.isPlaying !== undefined
        ? args.isPlaying
        : safeAction === "PLAY"
          ? true
          : safeAction === "PAUSE"
            ? false
            : (room?.isPlaying ?? false);

    if (room) {
      if (!(await canAccessRoom(ctx, me, room))) {
        throw new ConvexError({ code: "FORBIDDEN", message: "无权操作该放映厅" });
      }
      // 已结束的放映厅不再接受在途播放/同步指令（防止退房瞬间残留 AUTO_SYNC/PAUSE 误复活房间）
      if (room.endedAt) {
        return { ok: false, stateSeq: room.stateSeq, serverNow: now };
      }
    }

    const nextSeq = room ? room.stateSeq + 1 : 1;
    if (!room) {
      await ctx.db.insert("cinemaRooms", {
        roomId: args.roomId,
        hostUserId: me,
        mediaUrl: args.mediaUrl,
        pageUrl: args.pageUrl,
        title: args.title,
        episodeLabel: args.episodeLabel,
        positionSec: safePositionSec,
        isPlaying: nextPlaying,
        lastAction: safeAction,
        lastActorId: me,
        lastActorDeviceId: args.senderDeviceId,
        stateSeq: 1,
        createdAt: now,
        updatedAt: now,
      });
      if (args.senderDeviceId) {
        await upsertMemberPresence(ctx, args.roomId, me, args.senderDeviceId, now);
      }
      return { ok: true, stateSeq: 1, serverNow: now };
    }

    await ctx.db.patch(room._id, {
      ...(args.mediaUrl !== undefined ? { mediaUrl: args.mediaUrl } : {}),
      ...(args.pageUrl !== undefined ? { pageUrl: args.pageUrl } : {}),
      ...(args.title !== undefined ? { title: args.title } : {}),
      ...(args.episodeLabel !== undefined ? { episodeLabel: args.episodeLabel } : {}),
      positionSec: safePositionSec,
      isPlaying: nextPlaying,
      lastAction: safeAction,
      lastActorId: me,
      ...(args.senderDeviceId !== undefined ? { lastActorDeviceId: args.senderDeviceId } : {}),
      stateSeq: nextSeq,
      updatedAt: now,
    });
    if (args.senderDeviceId) {
      await upsertMemberPresence(ctx, args.roomId, me, args.senderDeviceId, now);
    }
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
      const now = Date.now();
      await ctx.db.patch(room._id, { endedAt: now, isPlaying: false, updatedAt: now });
      // 将房主发出的对应影院邀请卡片标记为已失效，好友端即时置灰（扩大扫描窗口以覆盖长对话后的邀请卡）
      const recentSent = await ctx.db
        .query("chatMessages")
        .withIndex("by_sender_created", (q) => q.eq("senderId", me))
        .order("desc")
        .take(150);
      for (const msg of recentSent) {
        if (msg.type === "cinema_invite" && msg.text === roomId && msg.subtype !== "SYNC_CINEMA_ENDED") {
          await ctx.db.patch(msg._id, { subtype: "SYNC_CINEMA_ENDED", updatedAt: now });
        }
      }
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
    const room = await ctx.db
      .query("cinemaRooms")
      .withIndex("by_roomId", (q) => q.eq("roomId", roomId))
      .unique();
    if (!room || !(await canAccessRoom(ctx, me, room))) {
      return { room: null, members: [], danmaku: [], serverNow: now };
    }
    const [rawMembers, rawDanmaku] = await Promise.all([
      ctx.db.query("cinemaMembers").withIndex("by_room", (q) => q.eq("roomId", roomId)).collect(),
      ctx.db
        .query("cinemaDanmaku")
        .withIndex("by_room_time", (q) => q.eq("roomId", roomId))
        .order("desc")
        .take(MAX_DANMAKU_RETURN),
    ]);

    const latestByDevice = new Map<string, Doc<"cinemaMembers">>();
    for (const m of rawMembers) {
      if (now - m.lastSeenAt > MEMBER_ONLINE_TTL_MS) continue;
      const prev = latestByDevice.get(m.deviceId);
      if (!prev || m.lastSeenAt > prev.lastSeenAt) {
        latestByDevice.set(m.deviceId, m);
      }
    }
    const activeMembers = Array.from(latestByDevice.values());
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
    const room = await ctx.db
      .query("cinemaRooms")
      .withIndex("by_roomId", (q) => q.eq("roomId", roomId))
      .unique();
    if (!room || !(await canAccessRoom(ctx, me, room))) {
      throw new ConvexError({ code: "FORBIDDEN", message: "无权向该放映厅发送弹幕" });
    }
    if (room.endedAt) {
      return { ok: false };
    }
    const clean = text.trim().slice(0, 120);
    if (!clean) return { ok: false };
    const now = Date.now();
    await ctx.db.insert("cinemaDanmaku", {
      roomId,
      userId: me,
      senderDeviceId,
      text: clean,
      color: color || "#FFFFFF",
      createdAt: now,
    });
    if (!room.endedAt && senderDeviceId) {
      await upsertMemberPresence(ctx, roomId, me, senderDeviceId, now);
    }
    return { ok: true };
  },
});
