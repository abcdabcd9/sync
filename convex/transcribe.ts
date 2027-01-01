import { ConvexError, v } from "convex/values";
import { action, internalMutation } from "./_generated/server";
import { internal } from "./_generated/api";
import { requireUserId } from "./lib/authGuard";

const DAILY_TRANSCRIBE_LIMIT = 60;

export const reserveQuota = internalMutation({
  args: { userId: v.id("users"), date: v.string() },
  handler: async (ctx, { userId, date }) => {
    const existing = await ctx.db
      .query("transcribeQuota")
      .withIndex("by_user_date", (q) => q.eq("userId", userId).eq("date", date))
      .unique();
    const now = Date.now();
    if (existing) {
      if (existing.count >= DAILY_TRANSCRIBE_LIMIT) {
        return { allowed: false, count: existing.count };
      }
      await ctx.db.patch(existing._id, { count: existing.count + 1, updatedAt: now });
      return { allowed: true, count: existing.count + 1 };
    }
    await ctx.db.insert("transcribeQuota", { userId, date, count: 1, updatedAt: now });
    return { allowed: true, count: 1 };
  },
});

export const cleanupTempAudio = internalMutation({
  args: { userId: v.id("users"), storageId: v.id("_storage") },
  handler: async (ctx, { userId, storageId }) => {
    const meta = await ctx.db
      .query("mediaObjects")
      .withIndex("by_storage", (q) => q.eq("storageId", storageId))
      .first();
    if (!meta || meta.ownerId !== userId) return;
    try {
      await ctx.storage.delete(storageId);
    } catch {}
    await ctx.db.delete(meta._id);
  },
});

/**
 * 服务端代理语音转文字（Groq Whisper）
 * GROQ_API_KEY 仅存放于 Convex 服务端环境变量，客户端零密钥。
 */
export const transcribeAudio = action({
  args: {
    storageId: v.id("_storage"),
    language: v.optional(v.string()),
  },
  handler: async (ctx, { storageId, language }): Promise<{ text: string }> => {
    const userId = await requireUserId(ctx);
    const canRead: boolean = await ctx.runQuery(internal.storage.internalCanReadStorageId, {
      requesterId: userId,
      storageId,
    });
    if (!canRead) {
      throw new ConvexError({ code: "FORBIDDEN", message: "无权转写该音频文件" });
    }
    try {
      const apiKey = process.env.GROQ_API_KEY;
      if (!apiKey) {
        throw new ConvexError({ code: "SERVER_CONFIG", message: "服务端未配置语音转写密钥" });
      }
      const today = new Date().toISOString().slice(0, 10);
      const quota = await ctx.runMutation(internal.transcribe.reserveQuota, { userId, date: today });
      if (!quota.allowed) {
        throw new ConvexError({ code: "QUOTA_EXCEEDED", message: "今日语音转写次数已达上限" });
      }

      const blob = await ctx.storage.get(storageId);
      if (!blob) {
        throw new ConvexError({ code: "NOT_FOUND", message: "音频文件不存在" });
      }
      if (blob.size > 24 * 1024 * 1024) {
        throw new ConvexError({ code: "PAYLOAD_TOO_LARGE", message: "录音文件过大，请缩短录音时长" });
      }
      const form = new FormData();
      form.append("file", blob, "audio.m4a");
      form.append("model", "whisper-large-v3-turbo");
      form.append("language", language || "zh");
      form.append("response_format", "json");

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 25_000);
      let resp: Response;
      try {
        resp = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", {
          method: "POST",
          headers: { Authorization: `Bearer ${apiKey}` },
          body: form,
          signal: controller.signal,
        });
      } catch (err) {
        if ((err as { name?: string } | null)?.name === "AbortError") {
          throw new ConvexError({ code: "TIMEOUT", message: "语音识别超时，请重试" });
        }
        throw err;
      } finally {
        clearTimeout(timeoutId);
      }
      if (!resp.ok) {
        throw new ConvexError({ code: "UPSTREAM_ERROR", message: `语音转写上游错误 (${resp.status})` });
      }
      const json = (await resp.json()) as { text?: string };
      return { text: (json.text ?? "").trim() };
    } finally {
      await ctx.runMutation(internal.transcribe.cleanupTempAudio, { userId, storageId }).catch(() => {});
    }
  },
});
