import { ConvexError, v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { areFriends, isBlockedBetween, requireUserId } from "./lib/authGuard";

const ALL_CATEGORIES = [
  "water",
  "diet",
  "activity",
  "sleep",
  "body",
  "mental",
  "habits",
  "medication",
  "cycle",
] as const;

export const getServerTime = query({
  args: {},
  handler: async () => {
    const now = Date.now();
    return { serverTimeMs: now, iso: new Date(now).toISOString() };
  },
});

export const getMyDay = query({
  args: { date: v.string() },
  handler: async (ctx, { date }) => {
    const me = await requireUserId(ctx);
    const [record, plans] = await Promise.all([
      ctx.db
        .query("healthRecordsV2")
        .withIndex("by_user_date", (q) => q.eq("userId", me).eq("date", date))
        .unique(),
      ctx.db
        .query("healthPlans")
        .withIndex("by_user", (q) => q.eq("userId", me))
        .unique(),
    ]);
    return { record, plans };
  },
});

export const listMyHistory = query({
  args: {
    startDate: v.string(),
    endDate: v.string(),
  },
  handler: async (ctx, { startDate, endDate }) => {
    const me = await requireUserId(ctx);
    return await ctx.db
      .query("healthRecordsV2")
      .withIndex("by_user_date", (q) =>
        q.eq("userId", me).gte("date", startDate).lte("date", endDate),
      )
      .order("desc")
      .take(366);
  },
});

export const upsertMyDay = mutation({
  args: {
    date: v.string(),
    waterMl: v.optional(v.number()),
    waterGoalMl: v.optional(v.number()),
    meals: v.optional(
      v.object({
        breakfast: v.boolean(),
        lunch: v.boolean(),
        dinner: v.boolean(),
      }),
    ),
    steps: v.optional(v.number()),
    distanceKm: v.optional(v.number()),
    activeMinutes: v.optional(v.number()),
    sleepHours: v.optional(v.number()),
    sleepMinutes: v.optional(v.number()),
    bedTime: v.optional(v.string()),
    wakeTime: v.optional(v.string()),
    weightKg: v.optional(v.string()),
    heightCm: v.optional(v.string()),
    mood: v.optional(v.string()),
    moodNote: v.optional(v.string()),
    completedHabitIds: v.optional(v.array(v.string())),
    takenMedIds: v.optional(v.array(v.string())),
    cycleStatus: v.optional(v.string()),
    cycleSymptoms: v.optional(v.array(v.string())),
    logsJson: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const me = await requireUserId(ctx);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(args.date)) {
      throw new ConvexError({ code: "INVALID_DATE", message: "日期格式需为 YYYY-MM-DD" });
    }
    const existing = await ctx.db
      .query("healthRecordsV2")
      .withIndex("by_user_date", (q) => q.eq("userId", me).eq("date", args.date))
      .unique();
    const now = Date.now();
    if (existing) {
      const patch: Record<string, unknown> = { updatedAt: now };
      for (const [k, val] of Object.entries(args)) {
        if (k !== "date" && val !== undefined) {
          patch[k] = val;
        }
      }
      await ctx.db.patch(existing._id, patch);
      return { ok: true, id: existing._id };
    }
    const id = await ctx.db.insert("healthRecordsV2", {
      userId: me,
      date: args.date,
      waterMl: args.waterMl ?? 0,
      waterGoalMl: args.waterGoalMl ?? 2000,
      meals: args.meals ?? { breakfast: false, lunch: false, dinner: false },
      steps: args.steps ?? 0,
      distanceKm: args.distanceKm ?? 0,
      activeMinutes: args.activeMinutes ?? 0,
      sleepHours: args.sleepHours ?? 0,
      sleepMinutes: args.sleepMinutes ?? 0,
      bedTime: args.bedTime,
      wakeTime: args.wakeTime,
      weightKg: args.weightKg,
      heightCm: args.heightCm,
      mood: args.mood,
      moodNote: args.moodNote,
      completedHabitIds: args.completedHabitIds ?? [],
      takenMedIds: args.takenMedIds ?? [],
      cycleStatus: args.cycleStatus,
      cycleSymptoms: args.cycleSymptoms ?? [],
      logsJson: args.logsJson,
      updatedAt: now,
    });
    return { ok: true, id };
  },
});

export const saveMyPlans = mutation({
  args: {
    stepGoal: v.number(),
    distanceGoalKm: v.number(),
    activeMinutesGoal: v.number(),
    sleepGoalHours: v.number(),
    waterGoalMl: v.optional(v.number()),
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
  },
  handler: async (ctx, args) => {
    const me = await requireUserId(ctx);
    const existing = await ctx.db
      .query("healthPlans")
      .withIndex("by_user", (q) => q.eq("userId", me))
      .unique();
    const now = Date.now();
    if (existing) {
      await ctx.db.patch(existing._id, {
        ...args,
        waterGoalMl: args.waterGoalMl ?? existing.waterGoalMl,
        motto: args.motto !== undefined ? args.motto : existing.motto,
        latestWeightKg: args.latestWeightKg !== undefined ? args.latestWeightKg : existing.latestWeightKg,
        latestHeightCm: args.latestHeightCm !== undefined ? args.latestHeightCm : existing.latestHeightCm,
        updatedAt: now,
      });
      return { ok: true };
    }
    await ctx.db.insert("healthPlans", {
      userId: me,
      ...args,
      waterGoalMl: args.waterGoalMl ?? 2000,
      updatedAt: now,
    });
    return { ok: true };
  },
});

export const patchMyPlanPrefs = mutation({
  args: {
    waterGoalMl: v.optional(v.number()),
    motto: v.optional(v.string()),
  },
  handler: async (ctx, { waterGoalMl, motto }) => {
    const me = await requireUserId(ctx);
    const existing = await ctx.db
      .query("healthPlans")
      .withIndex("by_user", (q) => q.eq("userId", me))
      .unique();
    const now = Date.now();
    if (existing) {
      await ctx.db.patch(existing._id, {
        ...(waterGoalMl !== undefined ? { waterGoalMl } : {}),
        ...(motto !== undefined ? { motto: motto.trim().slice(0, 60) } : {}),
        updatedAt: now,
      });
      return { ok: true };
    }
    await ctx.db.insert("healthPlans", {
      userId: me,
      stepGoal: 10000,
      distanceGoalKm: 5,
      activeMinutesGoal: 45,
      sleepGoalHours: 8,
      waterGoalMl: waterGoalMl ?? 2000,
      ...(motto !== undefined ? { motto: motto.trim().slice(0, 60) } : {}),
      habitsJson: "[]",
      medsEnabled: false,
      medPlansJson: "[]",
      cycleEnabled: false,
      cycleDaysInMonth: [],
      dietMealsEnabledJson: "{}",
      dietNutritionGoalsJson: "{}",
      sharedGoalsJson: "[]",
      updatedAt: now,
    });
    return { ok: true };
  },
});

export const getMyAuthorization = query({
  args: { granteeId: v.id("users") },
  handler: async (ctx, { granteeId }) => {
    const me = await requireUserId(ctx);
    const auth = await ctx.db
      .query("healthAuthorizations")
      .withIndex("by_pair", (q) => q.eq("granterId", me).eq("granteeId", granteeId))
      .unique();
    if (!auth) return { active: false, allowedCategories: [] as string[] };
    return {
      active: auth.active,
      allowedCategories: auth.active ? auth.allowedCategories : ([] as string[]),
    };
  },
});

export const setPartnerAuthorization = mutation({
  args: {
    granteeId: v.id("users"),
    active: v.boolean(),
    allowedCategories: v.optional(v.array(v.string())),
  },
  handler: async (ctx, { granteeId, active, allowedCategories }) => {
    const me = await requireUserId(ctx);
    if (me === granteeId) throw new ConvexError({ code: "INVALID", message: "不能授权给自己" });
    if (active && !(await areFriends(ctx, me, granteeId))) {
      throw new ConvexError({ code: "FORBIDDEN", message: "仅可向好友开放健康数据授权" });
    }
    const sanitizedCategories = (allowedCategories ?? [...ALL_CATEGORIES]).filter((c) =>
      (ALL_CATEGORIES as readonly string[]).includes(c),
    );
    const existing = await ctx.db
      .query("healthAuthorizations")
      .withIndex("by_pair", (q) => q.eq("granterId", me).eq("granteeId", granteeId))
      .unique();
    const now = Date.now();
    if (existing) {
      await ctx.db.patch(existing._id, {
        active,
        allowedCategories: sanitizedCategories,
        updatedAt: now,
      });
    } else {
      await ctx.db.insert("healthAuthorizations", {
        granterId: me,
        granteeId,
        active,
        allowedCategories: sanitizedCategories,
        createdAt: now,
        updatedAt: now,
      });
    }
    return { ok: true };
  },
});

export const getPartnerDay = query({
  args: {
    partnerId: v.id("users"),
    date: v.string(),
  },
  handler: async (ctx, { partnerId, date }) => {
    const me = await requireUserId(ctx);
    const viewerId = String(me);
    // 🔒 严格独立授权校验：必须为好友、未拉黑且对方已显式开启有效授权
    if (!(await areFriends(ctx, me, partnerId))) {
      return { viewerId, authorized: false, record: null, allowedCategories: [] };
    }
    if (await isBlockedBetween(ctx, me, partnerId)) {
      return { viewerId, authorized: false, record: null, allowedCategories: [] };
    }
    const auth = await ctx.db
      .query("healthAuthorizations")
      .withIndex("by_pair", (q) => q.eq("granterId", partnerId).eq("granteeId", me))
      .unique();
    if (!auth || !auth.active) {
      return { viewerId, authorized: false, record: null, allowedCategories: [] };
    }
    const record = await ctx.db
      .query("healthRecordsV2")
      .withIndex("by_user_date", (q) => q.eq("userId", partnerId).eq("date", date))
      .unique();
    if (!record) {
      return { viewerId, authorized: true, record: null, allowedCategories: auth.allowedCategories };
    }
    const allow = new Set(auth.allowedCategories);
    // 🔒 服务端字段级裁剪：未授权分类绝不传出到客户端
    return {
      viewerId,
      authorized: true,
      allowedCategories: auth.allowedCategories,
      record: {
        date: record.date,
        waterMl: allow.has("water") ? record.waterMl : 0,
        waterGoalMl: allow.has("water") ? record.waterGoalMl : 2000,
        meals: allow.has("diet") ? record.meals : { breakfast: false, lunch: false, dinner: false },
        steps: allow.has("activity") ? record.steps : 0,
        distanceKm: allow.has("activity") ? record.distanceKm : 0,
        activeMinutes: allow.has("activity") ? record.activeMinutes : 0,
        sleepHours: allow.has("sleep") ? record.sleepHours : 0,
        sleepMinutes: allow.has("sleep") ? record.sleepMinutes : 0,
        weightKg: allow.has("body") ? record.weightKg : undefined,
        heightCm: allow.has("body") ? record.heightCm : undefined,
        mood: allow.has("mental") ? record.mood : undefined,
        completedHabitIds: allow.has("habits") ? record.completedHabitIds : [],
        takenMedIds: allow.has("medication") ? record.takenMedIds : [],
        cycleStatus: allow.has("cycle") ? record.cycleStatus : undefined,
        updatedAt: record.updatedAt,
      },
    };
  },
});
