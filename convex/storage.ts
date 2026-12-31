import { ConvexError, v } from "convex/values";
import { mutation, query } from "./_generated/server";
import { areFriends, requireUserId } from "./lib/authGuard";

/**
 * 统一受控媒体上传与访问（默认使用 Convex File Storage，后续可无缝切 Cloudflare R2 预签名）
 * 所有文件先登记归属 ownerId，再按作用域校验访问权限后返回 URL。
 */
export const generateUploadUrl = mutation({
  args: {},
  handler: async (ctx) => {
    await requireUserId(ctx);
    return await ctx.storage.generateUploadUrl();
  },
});

export const registerMediaObject = mutation({
  args: {
    storageId: v.id("_storage"),
    scope: v.union(v.literal("avatar"), v.literal("cover"), v.literal("moment"), v.literal("chat")),
    mimeType: v.optional(v.string()),
  },
  handler: async (ctx, { storageId, scope, mimeType }) => {
    const me = await requireUserId(ctx);
    await ctx.db.insert("mediaObjects", {
      ownerId: me,
      storageId,
      scope,
      mimeType,
      createdAt: Date.now(),
    });
    const url = await ctx.storage.getUrl(storageId);
    return { storageId, url };
  },
});

export const getSignedMediaUrl = query({
  args: { storageId: v.id("_storage") },
  handler: async (ctx, { storageId }) => {
    const me = await requireUserId(ctx);
    const meta = await ctx.db
      .query("mediaObjects")
      .withIndex("by_storage", (q) => q.eq("storageId", storageId))
      .unique();
    if (meta && meta.ownerId !== me && meta.scope !== "avatar" && meta.scope !== "cover") {
      const ok = await areFriends(ctx, me, meta.ownerId);
      if (!ok) {
        throw new ConvexError({ code: "FORBIDDEN", message: "无权访问该媒体资源" });
      }
    }
    return await ctx.storage.getUrl(storageId);
  },
});
