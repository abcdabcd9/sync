import { ConvexError, v } from "convex/values";
import type { Doc, Id } from "./_generated/dataModel";
import { mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { areFriends, isBlockedBetween, requireUserId } from "./lib/authGuard";

// ──────────────────── 朋友圈 ────────────────────

async function canViewMoment(
  ctx: QueryCtx | MutationCtx,
  me: Id<"users">,
  moment: Doc<"moments">,
  author: Doc<"users"> | null,
): Promise<boolean> {
  if (moment.authorId === me) return true;
  if (moment.visibility === "self") return false;
  if (await isBlockedBetween(ctx, me, moment.authorId)) return false;
  if (moment.visibility === "partner" && author?.partnerId !== me) return false;
  // 即使是 "all"（公开），在熟人社交产品边界内也仅限好友可见，避免暴露给全站陌生人
  if ((moment.visibility === "friends" || moment.visibility === "all") && !(await areFriends(ctx, me, moment.authorId))) {
    return false;
  }
  const [authorMeta, myMeta] = await Promise.all([
    ctx.db
      .query("friendMeta")
      .withIndex("by_owner_friend", (q) => q.eq("ownerId", moment.authorId).eq("friendId", me))
      .unique(),
    ctx.db
      .query("friendMeta")
      .withIndex("by_owner_friend", (q) => q.eq("ownerId", me).eq("friendId", moment.authorId))
      .unique(),
  ]);
  if (authorMeta?.hideMyMoments || myMeta?.hideTheirMoments) return false;
  return true;
}

export const listMoments = query({
  args: { authorId: v.optional(v.id("users")), limit: v.optional(v.number()) },
  handler: async (ctx, { authorId, limit }) => {
    const me = await requireUserId(ctx);
    const cap = Math.min(Math.max(limit ?? 30, 1), 60);
    let rows: Doc<"moments">[] = [];
    if (authorId) {
      rows = await ctx.db
        .query("moments")
        .withIndex("by_author_time", (q) => q.eq("authorId", authorId))
        .order("desc")
        .take(cap);
    } else {
      // 按当前用户的「自己 + 好友列表」定向拉取，杜绝全站陌生人发帖冲空好友朋友圈与全表响应式风暴
      const [lowEdges, highEdges] = await Promise.all([
        ctx.db
          .query("friendships")
          .withIndex("by_low", (q) => q.eq("userLow", me))
          .take(200),
        ctx.db
          .query("friendships")
          .withIndex("by_high", (q) => q.eq("userHigh", me))
          .take(200),
      ]);
      const authorIdSet = new Set<Id<"users">>([me]);
      for (const e of lowEdges) authorIdSet.add(e.userHigh);
      for (const e of highEdges) authorIdSet.add(e.userLow);
      const authorIds = Array.from(authorIdSet);
      const perAuthorCap = Math.min(cap, Math.max(8, Math.ceil((cap * 2) / Math.max(1, authorIds.length))));
      const buckets = await Promise.all(
        authorIds.map((aid) =>
          ctx.db
            .query("moments")
            .withIndex("by_author_time", (q) => q.eq("authorId", aid))
            .order("desc")
            .take(perAuthorCap),
        ),
      );
      rows = buckets.flat().sort((a, b) => b.createdAt - a.createdAt);
    }

    const visible = [];
    for (const m of rows) {
      if (visible.length >= cap) break;
      const author = await ctx.db.get(m.authorId);
      if (!(await canViewMoment(ctx, me, m, author))) continue;
      const authorAvatar = author?.avatarStorageId
        ? (await ctx.storage.getUrl(author.avatarStorageId)) ?? author?.avatarUrl ?? null
        : author?.avatarUrl ?? null;
      const storageUrls = (
        await Promise.all(m.mediaStorageIds.map((sid) => ctx.storage.getUrl(sid)))
      ).filter((u): u is string => typeof u === "string");
      const r2Paths = (m.mediaR2Keys ?? []).map((k) => (k.startsWith("r2:") ? k : `r2:${k}`));
      const mediaUrls = [...storageUrls, ...r2Paths];
      const interactions = await ctx.db
        .query("momentInteractions")
        .withIndex("by_moment", (q) => q.eq("momentId", m._id))
        .take(200);
      const likes = interactions.filter((i) => i.kind === "like").map((i) => i.userId);
      const comments = await Promise.all(
        interactions
          .filter((i) => i.kind === "comment")
          .map(async (c) => {
            const u = await ctx.db.get(c.userId);
            return {
              id: c._id,
              userId: c.userId,
              nickname: u?.nickname ?? "Sync 用户",
              content: c.content ?? "",
              createdAt: c.createdAt,
            };
          }),
      );
      visible.push({
        id: m._id,
        authorId: m.authorId,
        authorName: author?.nickname ?? "Sync 用户",
        authorAvatar,
        content: m.content,
        mediaUrls,
        visibility: m.visibility,
        likes,
        likedByMe: likes.includes(me),
        comments,
        createdAt: m.createdAt,
      });
    }
    return visible;
  },
});

export const createMoment = mutation({
  args: {
    content: v.string(),
    mediaStorageIds: v.optional(v.array(v.id("_storage"))),
    mediaR2Keys: v.optional(v.array(v.string())),
    visibility: v.union(
      v.literal("all"),
      v.literal("friends"),
      v.literal("partner"),
      v.literal("self"),
    ),
  },
  handler: async (ctx, { content, mediaStorageIds, mediaR2Keys, visibility }) => {
    const me = await requireUserId(ctx);
    const clean = content.trim().slice(0, 1000);
    const ids = (mediaStorageIds ?? []).slice(0, 9);
    const remainingSlots = Math.max(0, 9 - ids.length);
    const normalizedR2Keys = (mediaR2Keys ?? [])
      .slice(0, remainingSlots)
      .map((raw) => raw.trim().replace(/^r2:/i, ""))
      .filter(Boolean);
    if (!clean && ids.length === 0 && normalizedR2Keys.length === 0) {
      throw new ConvexError({ code: "EMPTY", message: "动态内容不能为空" });
    }
    for (const sid of ids) {
      const meta = await ctx.db
        .query("mediaObjects")
        .withIndex("by_storage", (q) => q.eq("storageId", sid))
        .first();
      if (!meta || meta.ownerId !== me) {
        throw new ConvexError({ code: "FORBIDDEN", message: "包含无权使用的媒体文件" });
      }
    }
    for (const r2Key of normalizedR2Keys) {
      const meta = await ctx.db
        .query("mediaObjects")
        .withIndex("by_r2Key", (q) => q.eq("r2Key", r2Key))
        .first();
      if (!meta || meta.ownerId !== me) {
        throw new ConvexError({ code: "FORBIDDEN", message: "包含无权使用的云端媒体键" });
      }
    }
    const id = await ctx.db.insert("moments", {
      authorId: me,
      content: clean,
      mediaStorageIds: ids,
      ...(normalizedR2Keys.length > 0 ? { mediaR2Keys: normalizedR2Keys } : {}),
      visibility,
      createdAt: Date.now(),
    });
    return { ok: true, id };
  },
});

export const deleteMoment = mutation({
  args: { momentId: v.id("moments") },
  handler: async (ctx, { momentId }) => {
    const me = await requireUserId(ctx);
    const m = await ctx.db.get(momentId);
    if (!m || m.authorId !== me) {
      throw new ConvexError({ code: "FORBIDDEN", message: "无权删除该动态" });
    }
    const interactions = await ctx.db
      .query("momentInteractions")
      .withIndex("by_moment", (q) => q.eq("momentId", momentId))
      .collect();
    for (const i of interactions) await ctx.db.delete(i._id);
    for (const sid of m.mediaStorageIds) {
      try {
        const meta = await ctx.db
          .query("mediaObjects")
          .withIndex("by_storage", (q) => q.eq("storageId", sid))
          .first();
        if (!meta || meta.ownerId === me) {
          await ctx.storage.delete(sid);
          if (meta) await ctx.db.delete(meta._id);
        }
      } catch {}
    }
    // 同步清理 R2 媒体索引记录，确保已删动态的图片无法再被签出下载链接
    for (const rawKey of m.mediaR2Keys ?? []) {
      try {
        const cleanKey = rawKey.trim().replace(/^r2:/i, "");
        if (!cleanKey) continue;
        const meta = await ctx.db
          .query("mediaObjects")
          .withIndex("by_r2Key", (q) => q.eq("r2Key", cleanKey))
          .first();
        if (meta && meta.ownerId === me) {
          await ctx.db.delete(meta._id);
        }
      } catch {}
    }
    await ctx.db.delete(momentId);
    return { ok: true };
  },
});

export const setMomentLike = mutation({
  args: { momentId: v.id("moments"), liked: v.boolean() },
  handler: async (ctx, { momentId, liked }) => {
    const me = await requireUserId(ctx);
    const m = await ctx.db.get(momentId);
    if (!m) throw new ConvexError({ code: "NOT_FOUND", message: "动态不存在" });
    const author = await ctx.db.get(m.authorId);
    if (!(await canViewMoment(ctx, me, m, author))) {
      throw new ConvexError({ code: "FORBIDDEN", message: "无权互动该动态" });
    }
    const existing = await ctx.db
      .query("momentInteractions")
      .withIndex("by_moment_user_kind", (q) =>
        q.eq("momentId", momentId).eq("userId", me).eq("kind", "like"),
      )
      .unique();
    if (liked && !existing) {
      await ctx.db.insert("momentInteractions", {
        momentId,
        userId: me,
        kind: "like",
        createdAt: Date.now(),
      });
    } else if (!liked && existing) {
      await ctx.db.delete(existing._id);
    }
    return { liked };
  },
});

export const toggleMomentLike = mutation({
  args: { momentId: v.id("moments") },
  handler: async (ctx, { momentId }) => {
    const me = await requireUserId(ctx);
    const m = await ctx.db.get(momentId);
    if (!m) throw new ConvexError({ code: "NOT_FOUND", message: "动态不存在" });
    const author = await ctx.db.get(m.authorId);
    if (!(await canViewMoment(ctx, me, m, author))) {
      throw new ConvexError({ code: "FORBIDDEN", message: "无权互动该动态" });
    }
    const existing = await ctx.db
      .query("momentInteractions")
      .withIndex("by_moment_user_kind", (q) =>
        q.eq("momentId", momentId).eq("userId", me).eq("kind", "like"),
      )
      .unique();
    if (existing) {
      await ctx.db.delete(existing._id);
      return { liked: false };
    }
    await ctx.db.insert("momentInteractions", {
      momentId,
      userId: me,
      kind: "like",
      createdAt: Date.now(),
    });
    return { liked: true };
  },
});

export const addMomentComment = mutation({
  args: { momentId: v.id("moments"), content: v.string() },
  handler: async (ctx, { momentId, content }) => {
    const me = await requireUserId(ctx);
    const m = await ctx.db.get(momentId);
    if (!m) throw new ConvexError({ code: "NOT_FOUND", message: "动态不存在" });
    const author = await ctx.db.get(m.authorId);
    if (!(await canViewMoment(ctx, me, m, author))) {
      throw new ConvexError({ code: "FORBIDDEN", message: "无权评论该动态" });
    }
    const clean = content.trim().slice(0, 300);
    if (!clean) throw new ConvexError({ code: "EMPTY", message: "评论不能为空" });
    const id = await ctx.db.insert("momentInteractions", {
      momentId,
      userId: me,
      kind: "comment",
      content: clean,
      createdAt: Date.now(),
    });
    return { ok: true, id };
  },
});

// ──────────────────── 私密空间笔记 ────────────────────

export const listPrivateNotes = query({
  args: {},
  handler: async (ctx) => {
    const me = await requireUserId(ctx);
    return await ctx.db
      .query("privateNotes")
      .withIndex("by_user_updated", (q) => q.eq("userId", me))
      .order("desc")
      .collect();
  },
});

export const upsertPrivateNote = mutation({
  args: {
    noteId: v.optional(v.id("privateNotes")),
    title: v.string(),
    content: v.string(),
    pinned: v.optional(v.boolean()),
  },
  handler: async (ctx, { noteId, title, content, pinned }) => {
    const me = await requireUserId(ctx);
    const now = Date.now();
    if (noteId) {
      const existing = await ctx.db.get(noteId);
      if (!existing || existing.userId !== me) {
        throw new ConvexError({ code: "FORBIDDEN", message: "无权编辑该笔记" });
      }
      await ctx.db.patch(noteId, {
        title: title.trim().slice(0, 80),
        content: content.slice(0, 10000),
        ...(pinned !== undefined ? { pinned } : {}),
        updatedAt: now,
      });
      return { ok: true, id: noteId };
    }
    const id = await ctx.db.insert("privateNotes", {
      userId: me,
      title: title.trim().slice(0, 80),
      content: content.slice(0, 10000),
      pinned: Boolean(pinned),
      createdAt: now,
      updatedAt: now,
    });
    return { ok: true, id };
  },
});

export const deletePrivateNote = mutation({
  args: { noteId: v.id("privateNotes") },
  handler: async (ctx, { noteId }) => {
    const me = await requireUserId(ctx);
    const existing = await ctx.db.get(noteId);
    if (!existing || existing.userId !== me) {
      throw new ConvexError({ code: "FORBIDDEN", message: "无权删除该笔记" });
    }
    await ctx.db.delete(noteId);
    return { ok: true };
  },
});

// ──────────────────── 举报 ────────────────────

export const submitComplaint = mutation({
  args: {
    targetUserId: v.optional(v.id("users")),
    reason: v.string(),
    detail: v.optional(v.string()),
  },
  handler: async (ctx, { targetUserId, reason, detail }) => {
    const me = await requireUserId(ctx);
    await ctx.db.insert("complaints", {
      reporterId: me,
      targetUserId,
      reason: reason.trim().slice(0, 100),
      detail: detail?.trim().slice(0, 1000),
      createdAt: Date.now(),
    });
    return { ok: true };
  },
});
