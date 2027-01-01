import { ConvexError, v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { requireUserId } from "./lib/authGuard";

/**
 * Sync 多端数据同步后端（对标微信 / WhatsApp 多端登录自选同步架构）
 *
 * 工作流（后续接前端 UI 时直接调用即可，零额外后端改造）：
 *   1. 新设备（如平板）登录成功后调用 `deviceSync.registerDevice`：
 *      - 自动返回 `isNewDevice`、`hasCloudData`、`otherActiveDevices` 与云端可同步数据统计；
 *      - 前端据此决定是否弹出「检测到来自手机的云端数据，是否同步到此设备？」自选框。
 *   2. 用户自选要同步的范围（如聊天记录近 30 天 / 健康记录 / 私密笔记 / 聊天置顶与背景 / 收藏夹 / 观影记录 / App 设置），
 *      或不勾选直接跳过，调用 `deviceSync.configureDeviceSync` 保存该设备的同步策略。
 *   3. 若用户选择同步，调用 `deviceSync.pullSyncBundle` 按所选 scopes + 聊天时间范围分批拉取数据包，落盘本机。
 *   4. 已开启同步的设备（如手机）在偏好/收藏/观影记录变更时调用 `deviceSync.pushSnapshot` 增量上云。
 *   5. 支持在任意设备调用 `deviceSync.listMyDevices` / `deviceSync.revokeDevice` 查看在线设备与远程下线。
 */

const VALID_SYNC_SCOPES = new Set([
  "chat",
  "chat_prefs",
  "health",
  "private_notes",
  "favorites",
  "watch_history",
  "settings",
]);

const SNAPSHOT_SCOPES = new Set([
  "chat_prefs",
  "favorites",
  "watch_history",
  "settings",
]);

const MAX_SNAPSHOT_JSON_BYTES = 512 * 1024; // 单类快照上限 512KB，防止滥用

export const registerDevice = mutation({
  args: {
    deviceId: v.string(),
    deviceName: v.string(),
    platform: v.union(v.literal("ios"), v.literal("android"), v.literal("web")),
    formFactor: v.union(v.literal("phone"), v.literal("tablet"), v.literal("desktop")),
  },
  handler: async (ctx, args) => {
    const me = await requireUserId(ctx);
    const cleanId = args.deviceId.trim().slice(0, 128);
    if (!cleanId) {
      throw new ConvexError({ code: "INVALID_DEVICE_ID", message: "设备标识无效" });
    }
    const cleanName = args.deviceName.trim().slice(0, 64) || "Sync 设备";
    const now = Date.now();

    const existing = await ctx.db
      .query("userDevices")
      .withIndex("by_user_device", (q) => q.eq("userId", me).eq("deviceId", cleanId))
      .unique();

    let isNewDevice = false;
    if (existing) {
      // 用户重新认证登录后登记本设备，允许解除历史远程下线状态并恢复活跃
      await ctx.db.patch(existing._id, {
        deviceName: cleanName,
        platform: args.platform,
        formFactor: args.formFactor,
        revokedAt: undefined,
        lastActiveAt: now,
      });
    } else {
      isNewDevice = true;
      await ctx.db.insert("userDevices", {
        userId: me,
        deviceId: cleanId,
        deviceName: cleanName,
        platform: args.platform,
        formFactor: args.formFactor,
        syncEnabled: false,
        syncedScopes: [],
        chatSyncRangeDays: 30,
        lastActiveAt: now,
        createdAt: now,
      });
    }

    const [allDevices, snapshots, sentSample, recvSample, healthSample, notesSample] =
      await Promise.all([
        ctx.db.query("userDevices").withIndex("by_user", (q) => q.eq("userId", me)).collect(),
        ctx.db.query("userSyncSnapshots").withIndex("by_user", (q) => q.eq("userId", me)).collect(),
        ctx.db
          .query("chatMessages")
          .withIndex("by_sender_created", (q) => q.eq("senderId", me))
          .order("desc")
          .take(1),
        ctx.db
          .query("chatMessages")
          .withIndex("by_receiver_created", (q) => q.eq("receiverId", me))
          .order("desc")
          .take(1),
        ctx.db
          .query("healthRecordsV2")
          .withIndex("by_user_date", (q) => q.eq("userId", me))
          .take(1),
        ctx.db
          .query("privateNotes")
          .withIndex("by_user_updated", (q) => q.eq("userId", me))
          .take(1),
      ]);

    const otherActiveDevices = allDevices
      .filter((d) => d.deviceId !== cleanId && !d.revokedAt)
      .sort((a, b) => b.lastActiveAt - a.lastActiveAt)
      .map((d) => ({
        deviceId: d.deviceId,
        deviceName: d.deviceName,
        platform: d.platform,
        formFactor: d.formFactor,
        lastActiveAt: d.lastActiveAt,
      }));

    const availableScopes: string[] = [];
    if (sentSample.length > 0 || recvSample.length > 0) availableScopes.push("chat");
    if (healthSample.length > 0) availableScopes.push("health");
    if (notesSample.length > 0) availableScopes.push("private_notes");
    for (const s of snapshots) {
      if (!availableScopes.includes(s.scope)) availableScopes.push(s.scope);
    }

    return {
      ok: true,
      isNewDevice,
      syncEnabled: existing ? existing.syncEnabled : false,
      syncedScopes: existing ? existing.syncedScopes : [],
      chatSyncRangeDays: existing?.chatSyncRangeDays ?? 30,
      hasCloudData: availableScopes.length > 0,
      availableScopes,
      otherActiveDevices,
    };
  },
});

export const getSyncOverview = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireUserId(ctx);
    const [devices, snapshots, sentMsgs, recvMsgs, healthDays, notes] = await Promise.all([
      ctx.db.query("userDevices").withIndex("by_user", (q) => q.eq("userId", me)).collect(),
      ctx.db.query("userSyncSnapshots").withIndex("by_user", (q) => q.eq("userId", me)).collect(),
      ctx.db
        .query("chatMessages")
        .withIndex("by_sender_created", (q) => q.eq("senderId", me))
        .order("desc")
        .take(500),
      ctx.db
        .query("chatMessages")
        .withIndex("by_receiver_created", (q) => q.eq("receiverId", me))
        .order("desc")
        .take(500),
      ctx.db
        .query("healthRecordsV2")
        .withIndex("by_user_date", (q) => q.eq("userId", me))
        .take(1000),
      ctx.db
        .query("privateNotes")
        .withIndex("by_user_updated", (q) => q.eq("userId", me))
        .take(500),
    ]);

    const visibleChatCount = [...sentMsgs, ...recvMsgs].filter(
      (m) => !(m.deletedFor ?? []).includes(me),
    ).length;

    const snapshotMap = new Map(snapshots.map((s) => [s.scope, s]));
    const activeDevices = devices
      .filter((d) => !d.revokedAt)
      .sort((a, b) => b.lastActiveAt - a.lastActiveAt);

    return {
      chatMessageCount: visibleChatCount,
      healthDayCount: healthDays.length,
      privateNoteCount: notes.length,
      hasChatPrefs: snapshotMap.has("chat_prefs"),
      hasFavorites: snapshotMap.has("favorites"),
      hasWatchHistory: snapshotMap.has("watch_history"),
      hasSettings: snapshotMap.has("settings"),
      latestDeviceName: activeDevices[0]?.deviceName ?? null,
      latestUpdatedAt: Math.max(
        0,
        ...snapshots.map((s) => s.updatedAt),
        ...activeDevices.map((d) => d.lastActiveAt),
      ),
      activeDeviceCount: activeDevices.length,
    };
  },
});

export const configureDeviceSync = mutation({
  args: {
    deviceId: v.string(),
    syncEnabled: v.boolean(),
    syncedScopes: v.array(v.string()),
    chatSyncRangeDays: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const me = await requireUserId(ctx);
    const cleanId = args.deviceId.trim().slice(0, 128);
    const existing = await ctx.db
      .query("userDevices")
      .withIndex("by_user_device", (q) => q.eq("userId", me).eq("deviceId", cleanId))
      .unique();
    if (!existing) {
      throw new ConvexError({ code: "DEVICE_NOT_FOUND", message: "请先登记当前设备" });
    }
    if (existing.revokedAt) {
      throw new ConvexError({ code: "DEVICE_REVOKED", message: "该设备已被远程下线" });
    }

    const filteredScopes = Array.from(
      new Set(args.syncedScopes.filter((s) => VALID_SYNC_SCOPES.has(s))),
    );
    const rangeDays =
      typeof args.chatSyncRangeDays === "number" && args.chatSyncRangeDays >= 0
        ? Math.min(Math.round(args.chatSyncRangeDays), 3650)
        : existing.chatSyncRangeDays ?? 30;

    await ctx.db.patch(existing._id, {
      syncEnabled: args.syncEnabled,
      syncedScopes: args.syncEnabled ? filteredScopes : [],
      chatSyncRangeDays: rangeDays,
      lastActiveAt: Date.now(),
    });

    return {
      ok: true,
      syncEnabled: args.syncEnabled,
      syncedScopes: args.syncEnabled ? filteredScopes : [],
      chatSyncRangeDays: rangeDays,
    };
  },
});

export const pushSnapshot = mutation({
  args: {
    deviceId: v.string(),
    scope: v.union(
      v.literal("chat_prefs"),
      v.literal("favorites"),
      v.literal("watch_history"),
      v.literal("settings"),
    ),
    payloadJson: v.string(),
    expectedRevision: v.optional(v.number()),
  },
  handler: async (ctx, { deviceId, scope, payloadJson, expectedRevision }) => {
    const me = await requireUserId(ctx);
    if (!SNAPSHOT_SCOPES.has(scope)) {
      throw new ConvexError({ code: "INVALID_SCOPE", message: "不支持的同步范围" });
    }
    const cleanDeviceId = deviceId.trim().slice(0, 128);
    const device = await ctx.db
      .query("userDevices")
      .withIndex("by_user_device", (q) => q.eq("userId", me).eq("deviceId", cleanDeviceId))
      .unique();
    if (!device || device.revokedAt) {
      throw new ConvexError({ code: "DEVICE_REVOKED", message: "该设备未授权或已被远程下线" });
    }
    const byteLen = new TextEncoder().encode(payloadJson).byteLength;
    if (byteLen > MAX_SNAPSHOT_JSON_BYTES) {
      throw new ConvexError({ code: "PAYLOAD_TOO_LARGE", message: "同步快照超出大小限制" });
    }

    const now = Date.now();
    const existing = await ctx.db
      .query("userSyncSnapshots")
      .withIndex("by_user_scope", (q) => q.eq("userId", me).eq("scope", scope))
      .unique();
    if (
      typeof expectedRevision === "number" &&
      (existing?.revision ?? 0) !== expectedRevision
    ) {
      throw new ConvexError({
        code: "REVISION_CONFLICT",
        message: "云端已有更新版本的同步快照，请先拉取合并",
      });
    }

    const nextRevision = (existing?.revision ?? 0) + 1;
    if (existing) {
      await ctx.db.patch(existing._id, {
        payloadJson,
        revision: nextRevision,
        sourceDeviceId: deviceId.trim().slice(0, 128),
        updatedAt: now,
      });
    } else {
      await ctx.db.insert("userSyncSnapshots", {
        userId: me,
        scope,
        payloadJson,
        revision: nextRevision,
        sourceDeviceId: deviceId.trim().slice(0, 128),
        updatedAt: now,
      });
    }

    return { ok: true, scope, revision: nextRevision, updatedAt: now };
  },
});

export const pullSyncBundle = mutation({
  args: {
    deviceId: v.string(),
    scopes: v.array(v.string()),
    chatSyncRangeDays: v.optional(v.number()),
    chatCursorTs: v.optional(v.number()),
    chatCursorId: v.optional(v.string()),
    chatPageSize: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const me = await requireUserId(ctx);
    const now = Date.now();
    const cleanDeviceId = args.deviceId.trim().slice(0, 128);
    const requested = new Set(args.scopes.filter((s) => VALID_SYNC_SCOPES.has(s)));

    const device = await ctx.db
      .query("userDevices")
      .withIndex("by_user_device", (q) => q.eq("userId", me).eq("deviceId", cleanDeviceId))
      .unique();
    if (!device || device.revokedAt) {
      throw new ConvexError({ code: "DEVICE_REVOKED", message: "该设备未授权或已被远程下线" });
    }

    // 1. 聊天历史分批拉取（支持按天范围过滤 + (createdAt, _id) 复合游标翻页，防同毫秒漏消息及 deletedFor 提前截断）
    let chatBundle: {
      messages: {
        id: string;
        peerId: string;
        type: string;
        subtype: string | null;
        text: string | null;
        mediaUrl: string | null;
        thumbnailUrl: string | null;
        duration: number;
        isMe: boolean;
        isRead: boolean;
        isRecalled: boolean;
        timestamp: number;
      }[];
      nextCursorTs: number | null;
      nextCursorId: string | null;
      hasMore: boolean;
    } | null = null;

    if (requested.has("chat")) {
      const rangeDays =
        typeof args.chatSyncRangeDays === "number"
          ? args.chatSyncRangeDays
          : (device.chatSyncRangeDays ?? 30);
      const minTs = rangeDays > 0 ? now - rangeDays * 24 * 60 * 60 * 1000 : 0;
      const cursorTs = typeof args.chatCursorTs === "number" ? args.chatCursorTs : Number.MAX_SAFE_INTEGER;
      const cursorId = typeof args.chatCursorId === "string" ? args.chatCursorId : null;
      const pageSize = Math.min(Math.max(args.chatPageSize ?? 200, 1), 500);

      const [sentRows, recvRows] = await Promise.all([
        ctx.db
          .query("chatMessages")
          .withIndex("by_sender_created", (q) =>
            q.eq("senderId", me).gte("createdAt", minTs).lte("createdAt", cursorTs),
          )
          .order("desc")
          .take(pageSize + 20),
        ctx.db
          .query("chatMessages")
          .withIndex("by_receiver_created", (q) =>
            q.eq("receiverId", me).gte("createdAt", minTs).lte("createdAt", cursorTs),
          )
          .order("desc")
          .take(pageSize + 20),
      ]);

      const rawSorted = [...sentRows, ...recvRows]
        .filter((r) => {
          if (r.createdAt < cursorTs) return true;
          if (r.createdAt > cursorTs) return false;
          if (!cursorId) return true;
          return String(r._id) < cursorId;
        })
        .sort((a, b) =>
          b.createdAt !== a.createdAt
            ? b.createdAt - a.createdAt
            : String(b._id).localeCompare(String(a._id)),
        );

      const rawPage = rawSorted.slice(0, pageSize);
      const rawHasMore =
        rawSorted.length > pageSize ||
        sentRows.length >= pageSize + 20 ||
        recvRows.length >= pageSize + 20;
      const lastRaw = rawPage.length > 0 ? rawPage[rawPage.length - 1]! : null;
      const visiblePage = rawPage.filter((r) => !(r.deletedFor ?? []).includes(me));

      chatBundle = {
        messages: visiblePage.map((r) => {
          const isMe = r.senderId === me;
          const recalled = Boolean(r.isRecalled);
          return {
            id: r.clientMsgId,
            peerId: String(isMe ? r.receiverId : r.senderId),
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
            isMe,
            isRead: Boolean(r.isRead),
            isRecalled: recalled,
            timestamp: r.createdAt,
          };
        }),
        nextCursorTs: rawHasMore && lastRaw ? lastRaw.createdAt : null,
        nextCursorId: rawHasMore && lastRaw ? String(lastRaw._id) : null,
        hasMore: rawHasMore && lastRaw !== null,
      };
    }

    // 2. 健康中心 V2 记录与长期计划
    let healthBundle: {
      days: unknown[];
      plans: unknown | null;
    } | null = null;
    if (requested.has("health")) {
      const [days, plans] = await Promise.all([
        ctx.db
          .query("healthRecordsV2")
          .withIndex("by_user_date", (q) => q.eq("userId", me))
          .order("desc")
          .take(1000),
        ctx.db
          .query("healthPlans")
          .withIndex("by_user", (q) => q.eq("userId", me))
          .unique(),
      ]);
      healthBundle = { days, plans };
    }

    // 3. 私密笔记
    let privateNotes: unknown[] | null = null;
    if (requested.has("private_notes")) {
      privateNotes = await ctx.db
        .query("privateNotes")
        .withIndex("by_user_updated", (q) => q.eq("userId", me))
        .order("desc")
        .take(500);
    }

    // 4. 偏好类快照（聊天置顶/免打扰/背景、收藏夹、观影记录、App 设置）
    const snapshots: Record<string, { payloadJson: string; revision: number; updatedAt: number }> = {};
    const wantsSnapshots = Array.from(requested).some((s) => SNAPSHOT_SCOPES.has(s));
    if (wantsSnapshots) {
      const rows = await ctx.db
        .query("userSyncSnapshots")
        .withIndex("by_user", (q) => q.eq("userId", me))
        .collect();
      for (const r of rows) {
        if (requested.has(r.scope)) {
          snapshots[r.scope] = {
            payloadJson: r.payloadJson,
            revision: r.revision,
            updatedAt: r.updatedAt,
          };
        }
      }
    }

    if (device) {
      await ctx.db.patch(device._id, {
        lastSyncedAt: now,
        lastActiveAt: now,
      });
    }

    return {
      ok: true,
      syncedAt: now,
      chat: chatBundle,
      health: healthBundle,
      privateNotes,
      snapshots,
    };
  },
});

export const listMyDevices = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireUserId(ctx);
    const rows = await ctx.db
      .query("userDevices")
      .withIndex("by_user", (q) => q.eq("userId", me))
      .collect();
    return rows
      .filter((d) => !d.revokedAt)
      .sort((a, b) => b.lastActiveAt - a.lastActiveAt)
      .map((d) => ({
        deviceId: d.deviceId,
        deviceName: d.deviceName,
        platform: d.platform,
        formFactor: d.formFactor,
        syncEnabled: d.syncEnabled,
        syncedScopes: d.syncedScopes,
        chatSyncRangeDays: d.chatSyncRangeDays ?? 30,
        lastSyncedAt: d.lastSyncedAt ?? null,
        lastActiveAt: d.lastActiveAt,
        createdAt: d.createdAt,
      }));
  },
});

export const revokeDevice = mutation({
  args: { deviceId: v.string() },
  handler: async (ctx, { deviceId }) => {
    const me = await requireUserId(ctx);
    const cleanId = deviceId.trim().slice(0, 128);
    const row = await ctx.db
      .query("userDevices")
      .withIndex("by_user_device", (q) => q.eq("userId", me).eq("deviceId", cleanId))
      .unique();
    if (!row) return { ok: true };
    await ctx.db.patch(row._id, {
      syncEnabled: false,
      revokedAt: Date.now(),
    });
    return { ok: true };
  },
});
