import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

/**
 * Sync 统一强类型后端 Schema（Convex · 欧洲 aws-eu-west-1）
 * 彻底替代旧 34 个 SQL 迁移与 Postgres RLS，所有鉴权与隔离在函数层显式强制校验。
 */
export default defineSchema({
  // 1. 用户档案与伴侣关系
  users: defineTable({
    username: v.string(),
    email: v.optional(v.string()),
    syncId: v.string(),
    syncIdUpdatedAt: v.optional(v.number()),
    nickname: v.string(),
    bio: v.optional(v.string()),
    avatarStorageId: v.optional(v.id("_storage")),
    avatarUrl: v.optional(v.string()),
    coverStorageId: v.optional(v.id("_storage")),
    coverUrl: v.optional(v.string()),
    partnerId: v.optional(v.id("users")),
    expoPushToken: v.optional(v.string()),
    agoraChatUser: v.optional(v.string()),
    agoraChatUuid: v.optional(v.string()),
    allowSearch: v.optional(v.boolean()),
    allowFriendRequest: v.optional(v.boolean()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_syncId", ["syncId"])
    .index("by_username", ["username"])
    .index("by_expoPushToken", ["expoPushToken"]),

  // 2. 双向规范化好友关系（始终 userLow < userHigh，防重复行）
  friendships: defineTable({
    userLow: v.id("users"),
    userHigh: v.id("users"),
    createdAt: v.number(),
  })
    .index("by_pair", ["userLow", "userHigh"])
    .index("by_low", ["userLow"])
    .index("by_high", ["userHigh"]),

  // 3. 单边好友元信息（备注、星标、免打扰、拉黑、朋友圈权限——彻底替代旧 FIX-A）
  friendMeta: defineTable({
    ownerId: v.id("users"),
    friendId: v.id("users"),
    remark: v.optional(v.string()),
    isStarred: v.optional(v.boolean()),
    isMuted: v.optional(v.boolean()),
    isBlocked: v.optional(v.boolean()),
    hideMyMoments: v.optional(v.boolean()),
    hideTheirMoments: v.optional(v.boolean()),
    updatedAt: v.number(),
  })
    .index("by_owner", ["ownerId"])
    .index("by_owner_friend", ["ownerId", "friendId"]),

  // 4. 好友申请状态机
  friendRequests: defineTable({
    fromUserId: v.id("users"),
    toUserId: v.id("users"),
    message: v.optional(v.string()),
    status: v.union(v.literal("pending"), v.literal("accepted"), v.literal("rejected")),
    createdAt: v.number(),
    respondedAt: v.optional(v.number()),
  })
    .index("by_to_status", ["toUserId", "status"])
    .index("by_from_to", ["fromUserId", "toUserId"]),

  // 4b. 健康搭子邀请状态机（必须经受邀方显式确认，严禁单方面强绑）
  partnerInvites: defineTable({
    fromUserId: v.id("users"),
    toUserId: v.id("users"),
    clientMsgId: v.optional(v.string()),
    status: v.union(
      v.literal("pending"),
      v.literal("accepted"),
      v.literal("rejected"),
      v.literal("cancelled"),
    ),
    createdAt: v.number(),
    respondedAt: v.optional(v.number()),
  })
    .index("by_from_status", ["fromUserId", "status"])
    .index("by_to_status", ["toUserId", "status"])
    .index("by_pair", ["fromUserId", "toUserId"]),

  // 5. 独立健康数据授权（granterId 授权 granteeId 查看指定健康分类）
  healthAuthorizations: defineTable({
    granterId: v.id("users"),
    granteeId: v.id("users"),
    allowedCategories: v.array(v.string()),
    active: v.boolean(),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_granter", ["granterId"])
    .index("by_grantee", ["granteeId"])
    .index("by_pair", ["granterId", "granteeId"]),

  // 6. 健康中心 V2 每日核心记录（含传统饮水/三餐 + 9 大分类结构化数据）
  healthRecordsV2: defineTable({
    userId: v.id("users"),
    date: v.string(), // YYYY-MM-DD
    waterMl: v.number(),
    waterGoalMl: v.number(),
    meals: v.object({
      breakfast: v.boolean(),
      lunch: v.boolean(),
      dinner: v.boolean(),
    }),
    steps: v.number(),
    distanceKm: v.number(),
    activeMinutes: v.number(),
    sleepHours: v.number(),
    sleepMinutes: v.number(),
    bedTime: v.optional(v.string()),
    wakeTime: v.optional(v.string()),
    weightKg: v.optional(v.string()),
    heightCm: v.optional(v.string()),
    mood: v.optional(v.string()),
    moodNote: v.optional(v.string()),
    completedHabitIds: v.array(v.string()),
    takenMedIds: v.array(v.string()),
    cycleStatus: v.optional(v.string()),
    cycleSymptoms: v.array(v.string()),
    logsJson: v.optional(v.string()), // 细粒度流水 JSON（兼容前端 HealthLogEntry[]）
    updatedAt: v.number(),
  })
    .index("by_user_date", ["userId", "date"]),

  // 7. 健康中心 V2 长期计划与目标（习惯列表、用药计划、经期配置、共同目标、寄语与最新身高体重）
  healthPlans: defineTable({
    userId: v.id("users"),
    stepGoal: v.number(),
    distanceGoalKm: v.number(),
    activeMinutesGoal: v.number(),
    sleepGoalHours: v.number(),
    waterGoalMl: v.number(),
    motto: v.optional(v.string()),
    latestWeightKg: v.optional(v.string()),
    latestHeightCm: v.optional(v.string()),
    habitsJson: v.string(),
    medsEnabled: v.boolean(),
    medPlansJson: v.string(),
    cycleEnabled: v.boolean(),
    cycleDaysInMonth: v.array(v.number()),
    dietMealsEnabledJson: v.string(),
    dietNutritionGoalsJson: v.string(),
    sharedGoalsJson: v.string(),
    updatedAt: v.number(),
  }).index("by_user", ["userId"]),

  // 8. 同步放映厅持久化房间状态（彻底消除广播丢包失联）
  cinemaRooms: defineTable({
    roomId: v.string(),
    hostUserId: v.id("users"),
    mediaUrl: v.optional(v.string()),
    pageUrl: v.optional(v.string()),
    title: v.optional(v.string()),
    episodeLabel: v.optional(v.string()),
    positionSec: v.number(),
    isPlaying: v.boolean(),
    lastAction: v.string(), // PLAY | PAUSE | FORCE_SYNC | AUTO_SYNC | SEEK | INIT
    lastActorId: v.id("users"),
    lastActorDeviceId: v.optional(v.string()),
    stateSeq: v.number(),
    endedAt: v.optional(v.number()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_roomId", ["roomId"]),

  // 9. 同步放映厅在线成员心跳
  cinemaMembers: defineTable({
    roomId: v.string(),
    userId: v.id("users"),
    deviceId: v.string(),
    lastSeenAt: v.number(),
  })
    .index("by_room", ["roomId"])
    .index("by_room_user", ["roomId", "userId"])
    .index("by_room_device", ["roomId", "deviceId"]),

  // 10. 同步放映厅实时弹幕
  cinemaDanmaku: defineTable({
    roomId: v.string(),
    userId: v.id("users"),
    senderDeviceId: v.string(),
    text: v.string(),
    color: v.string(),
    createdAt: v.number(),
  }).index("by_room_time", ["roomId", "createdAt"]),

  // 11. 朋友圈动态
  moments: defineTable({
    authorId: v.id("users"),
    content: v.string(),
    mediaStorageIds: v.array(v.id("_storage")),
    mediaR2Keys: v.optional(v.array(v.string())),
    visibility: v.union(
      v.literal("all"),
      v.literal("friends"),
      v.literal("partner"),
      v.literal("self"),
    ),
    createdAt: v.number(),
  })
    .index("by_author_time", ["authorId", "createdAt"])
    .index("by_time", ["createdAt"]),

  // 12. 朋友圈互动（点赞与评论）
  momentInteractions: defineTable({
    momentId: v.id("moments"),
    userId: v.id("users"),
    kind: v.union(v.literal("like"), v.literal("comment")),
    content: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_moment", ["momentId", "createdAt"])
    .index("by_moment_user_kind", ["momentId", "userId", "kind"]),

  // 13. 私密空间笔记（严格仅本人可读可写）
  privateNotes: defineTable({
    userId: v.id("users"),
    title: v.string(),
    content: v.string(),
    pinned: v.optional(v.boolean()),
    createdAt: v.number(),
    updatedAt: v.number(),
  }).index("by_user_updated", ["userId", "updatedAt"]),

  // 14. 举报记录
  complaints: defineTable({
    reporterId: v.id("users"),
    targetUserId: v.optional(v.id("users")),
    reason: v.string(),
    detail: v.optional(v.string()),
    createdAt: v.number(),
  }).index("by_reporter", ["reporterId"]),

  // 15. 语音转写每日配额（防止滥用 Groq API）
  transcribeQuota: defineTable({
    userId: v.id("users"),
    date: v.string(), // YYYY-MM-DD
    count: v.number(),
    updatedAt: v.number(),
  }).index("by_user_date", ["userId", "date"]),

  // 16. 受控媒体索引（同时支持 Cloudflare R2 对象键与 Convex Storage，校验归属与好友关系后再签发访问链接）
  mediaObjects: defineTable({
    ownerId: v.id("users"),
    storageId: v.optional(v.id("_storage")),
    r2Key: v.optional(v.string()),
    scope: v.union(v.literal("avatar"), v.literal("cover"), v.literal("moment"), v.literal("chat")),
    mimeType: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_storage", ["storageId"])
    .index("by_r2Key", ["r2Key"])
    .index("by_owner", ["ownerId"]),

  // 17. 实时音视频通话信令（配合 Agora RTC，支持全 App 任意页面弹出接听界面）
  callSignals: defineTable({
    callerId: v.id("users"),
    calleeId: v.id("users"),
    channelName: v.string(),
    kind: v.union(v.literal("audio"), v.literal("video")),
    status: v.union(
      v.literal("ringing"),
      v.literal("accepted"),
      v.literal("declined"),
      v.literal("ended"),
      v.literal("cancelled"),
    ),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_callee_status", ["calleeId", "status"])
    .index("by_channel", ["channelName"]),

  // 18. 通用单聊云端消息通道（供 Expo Go 零原生依赖自动降级，并与 Agora Chat 互通去重）
  chatMessages: defineTable({
    pairKey: v.string(),
    clientMsgId: v.string(),
    senderId: v.id("users"),
    receiverId: v.id("users"),
    type: v.string(),
    subtype: v.optional(v.string()),
    text: v.optional(v.string()),
    mediaUrl: v.optional(v.string()),
    thumbnailUrl: v.optional(v.string()),
    duration: v.optional(v.number()),
    replyToJson: v.optional(v.string()),
    isRead: v.boolean(),
    isRecalled: v.optional(v.boolean()),
    deletedFor: v.optional(v.array(v.id("users"))),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_pair_created", ["pairKey", "createdAt"])
    .index("by_pair_clientMsgId", ["pairKey", "clientMsgId"])
    .index("by_pair_receiver_read", ["pairKey", "receiverId", "isRead"])
    .index("by_receiver_read", ["receiverId", "isRead"])
    .index("by_sender_created", ["senderId", "createdAt"])
    .index("by_receiver_created", ["receiverId", "createdAt"])
    .index("by_clientMsgId", ["clientMsgId"]),

  // 19. 多端登录设备注册与同步偏好（支持微信/WhatsApp 式“登录时自选是否同步手机数据到平板”）
  userDevices: defineTable({
    userId: v.id("users"),
    deviceId: v.string(),
    deviceName: v.string(),
    platform: v.union(v.literal("ios"), v.literal("android"), v.literal("web")),
    formFactor: v.union(v.literal("phone"), v.literal("tablet"), v.literal("desktop")),
    syncEnabled: v.boolean(),
    syncedScopes: v.array(v.string()),
    chatSyncRangeDays: v.optional(v.number()), // 0 = 全部历史；7 / 30 / 90 = 最近 N 天
    lastSyncedAt: v.optional(v.number()),
    lastActiveAt: v.number(),
    revokedAt: v.optional(v.number()),
    createdAt: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_user_device", ["userId", "deviceId"]),

  // 20. 多端可选同步的客户端偏好快照（聊天置顶/免打扰/背景、收藏夹、观影记录、App 设置）
  userSyncSnapshots: defineTable({
    userId: v.id("users"),
    scope: v.union(
      v.literal("chat_prefs"),
      v.literal("favorites"),
      v.literal("watch_history"),
      v.literal("settings"),
    ),
    payloadJson: v.string(),
    revision: v.number(),
    sourceDeviceId: v.string(),
    updatedAt: v.number(),
  })
    .index("by_user", ["userId"])
    .index("by_user_scope", ["userId", "scope"]),
});
