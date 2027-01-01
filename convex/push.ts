import { v } from "convex/values";
import { action } from "./_generated/server";
import { internal } from "./_generated/api";
import { requireUserId } from "./lib/authGuard";

/**
 * 服务端受控推送代理（负责 iOS APNs 与海外安卓 FCM 推送，替代旧 Supabase send-push Edge Function）。
 * 严格校验发送者登录态与社交关系，客户端零接触对方 Push Token。
 */
export const sendPush = action({
  args: {
    targetUserId: v.id("users"),
    title: v.optional(v.string()),
    body: v.string(),
    data: v.optional(v.record(v.string(), v.any())),
  },
  handler: async (
    ctx,
    { targetUserId, title, body, data },
  ): Promise<{ ok: boolean; skipped?: boolean; reason?: string }> => {
    const senderId = await requireUserId(ctx);
    const kind = typeof data?.type === "string" ? data.type : undefined;
    const info:
      | { allowed: false; reason: "NOT_FOUND" | "FORBIDDEN" }
      | {
          allowed: true;
          senderName: string;
          recipientId: string;
          recipientName: string;
          isMultiAccountDevice: boolean;
          targetToken: string | null;
        } = await ctx.runQuery(internal.users.getInternalPushContext, {
      senderId,
      targetUserId,
      kind,
    });
    if (!info.allowed) {
      return { ok: false, reason: info.reason };
    }
    if (!info.targetToken) {
      return { ok: true, skipped: true, reason: "NO_TARGET_TOKEN" };
    }

    const baseTitle = title?.trim() || info.senderName;
    // 同设备登录多个本地账号时，系统推送标题自动标注接收账号，锁屏/后台一目了然
    const resolvedTitle = info.isMultiAccountDevice
      ? `${baseTitle} · 发给 ${info.recipientName}`
      : baseTitle;
    const cleanBody = body.trim().slice(0, 200) || "发来一条新消息";
    const isCall = kind === "call";
    try {
      const resp = await fetch("https://exp.host/--/api/v2/push/send", {
        method: "POST",
        headers: {
          Accept: "application/json",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          to: info.targetToken,
          sound: "default",
          priority: isCall ? "high" : "default",
          channelId: isCall ? "incoming_call" : "default",
          title: resolvedTitle,
          body: cleanBody,
          data: {
            ...(data ?? {}),
            targetName: info.senderName,
            recipientId: info.recipientId,
            recipientName: info.recipientName,
          },
        }),
      });
      if (!resp.ok) {
        return { ok: false, reason: `EXPO_PUSH_${resp.status}` };
      }
      // 检测 Expo 返回的 DeviceNotRegistered，自动清理已卸载/失效设备的陈旧 Token
      try {
        const json = (await resp.json()) as {
          data?: { status?: string; details?: { error?: string } };
        };
        if (
          json?.data?.status === "error" &&
          json?.data?.details?.error === "DeviceNotRegistered"
        ) {
          await ctx.runMutation(internal.users.clearStalePushToken, {
            userId: targetUserId,
            staleToken: info.targetToken,
          });
          return { ok: true, skipped: true, reason: "DEVICE_NOT_REGISTERED" };
        }
      } catch {}
      return { ok: true };
    } catch {
      return { ok: false, reason: "NETWORK_ERROR" };
    }
  },
});
